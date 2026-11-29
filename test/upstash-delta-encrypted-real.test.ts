import { TextDecoder, TextEncoder } from "util";
import { CompressionStream, DecompressionStream } from "stream/web";
import { webcrypto } from "crypto";

import { StoreKey } from "../app/constant";
import { createUpstashClient } from "../app/utils/cloud/upstash";
import { buildKeyedDeltaPlan } from "../app/utils/cloud/chunk-delta";
import { decryptText, encryptText, keyedHash } from "../app/utils/crypto";

// jsdom 缺这些 Web API；这里用 Node 的实现补齐，尽量贴近真实浏览器
if (typeof globalThis.TextEncoder === "undefined") {
  (globalThis as any).TextEncoder = TextEncoder;
}
if (typeof globalThis.TextDecoder === "undefined") {
  (globalThis as any).TextDecoder = TextDecoder;
}
if (typeof globalThis.CompressionStream === "undefined") {
  (globalThis as any).CompressionStream = CompressionStream;
}
if (typeof globalThis.DecompressionStream === "undefined") {
  (globalThis as any).DecompressionStream = DecompressionStream;
}
// jsdom 的 crypto 没有 subtle：直接换成 Node 的 webcrypto
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});

/**
 * 真实 WebCrypto 下的「加密 + 增量」往返。
 *
 * 之前只有假加解密钩子的测试，掩盖了一类真问题：
 * 加密后的 payload 比明文大 1/3，超过单 key 上限时会被切成 `-cN` 子键，
 * 而下载端是按 `-d<hash>` 单 key 读的 —— 结果「上传成功、下载读不到」。
 */

const encoder = new TextEncoder();

async function makeKeys() {
  const material = crypto.getRandomValues(new Uint8Array(64));
  const encKey = await crypto.subtle.importKey(
    "raw",
    material.slice(0, 32) as any,
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const macKey = await crypto.subtle.importKey(
    "raw",
    material.slice(32, 64) as any,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return { encKey, macKey } as any;
}

function installFakeUpstash() {
  const kv = new Map<string, string>();
  (globalThis as any).fetch = async (url: string, init: any = {}) => {
    const u = new URL(String(url), "http://localhost");
    const match =
      u.pathname.match(/^\/api\/upstash\/(get|set|pipeline)\/(.+?)\/?$/) ??
      u.pathname.match(/^\/(get|set|pipeline)(?:\/(.+?))?\/?$/);
    if (!match) throw new Error("unexpected url: " + url);
    const [, action, key] = match;

    const respond = (body: any) =>
      ({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => body,
        text: async () => "",
      }) as any;

    if (action === "pipeline") {
      const commands = JSON.parse(String(init.body ?? "[]")) as string[][];
      const results = commands.map((command) => {
        if (command[0] === "SET") {
          kv.set(command[1], command[2]);
          return { result: "OK" };
        }
        if (command[0] === "DEL") {
          let count = 0;
          for (const item of command.slice(1)) {
            if (kv.delete(item)) count += 1;
          }
          return { result: count };
        }
        if (command[0] === "EXISTS") {
          return { result: command.slice(1).filter((k) => kv.has(k)).length };
        }
        return { result: kv.has(command[1]) ? kv.get(command[1])! : null };
      });
      return respond(results);
    }

    if (action === "set") {
      kv.set(key, String(init.body ?? ""));
      return respond({ result: "OK" });
    }

    return respond({ result: kv.has(key) ? kv.get(key)! : null });
  };
  return { kv };
}

function makeText(length: number, seed: number): string {
  let value = seed + 1;
  const out: string[] = [];
  let size = 0;
  while (size < length) {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    const piece = value.toString(36);
    out.push(piece);
    size += piece.length;
  }
  return out.join("").slice(0, length);
}

function makeState(parts: string[]) {
  return {
    [StoreKey.Chat]: {
      sessions: [
        {
          id: "s1",
          topic: "加密大会话",
          lastUpdate: 1,
          mask: {},
          messages: parts.map((content, index) => ({
            id: `m${index}`,
            role: "user",
            content,
            date: "2026/1/1",
          })),
        },
      ],
      currentSessionIndex: 0,
      lastInput: "",
    },
    [StoreKey.Access]: { openaiApiKey: "key" },
    [StoreKey.Config]: { theme: "auto" },
    [StoreKey.Mask]: { masks: {} },
    [StoreKey.Prompt]: { prompts: {} },
  } as any;
}

function makeStore() {
  return {
    provider: "upstash",
    useProxy: false,
    proxyUrl: "",
    useCompression: true,
    upstash: {
      endpoint: "https://example.upstash.io",
      username: "backup",
      apiKey: "token",
      chunkSizeKB: 256,
    },
  } as any;
}

describe("真实加密下的增量同步往返", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("加密块超过单 key 上限时也要能读回来", async () => {
    const server = installFakeUpstash();
    const keys = await makeKeys();
    const client = createUpstashClient(makeStore());

    const hooks = {
      prepare: async (session: any) => {
        const plain = JSON.stringify(session);
        return {
          json: JSON.stringify({
            enc: true,
            data: await encryptText(keys.encKey, plain),
          }),
          hash: await keyedHash(keys.macKey, plain),
          plain,
        };
      },
      encryptChunk: (plain: string) => encryptText(keys.encKey, plain),
      decryptChunk: (payload: string) => decryptText(keys.encKey, payload),
      hashChunk: (plain: string) => keyedHash(keys.macKey, plain),
      decode: async (json: string) => {
        const parsed = JSON.parse(json);
        return decryptText(keys.encKey, parsed.data);
      },
    };

    // 400KB 明文 → 加密后每块 payload 约 350KB，超过 256KB 的单 key 上限
    // 均匀内容会让 CDC 切出「满尺寸」块（256KB 明文 → 加密后约 350KB）
    const parts = ["x".repeat(260_000), makeText(120_000, 1)];
    await client.upload(makeState(parts), undefined, hooks);

    // 看一下云端实际写了什么键
    const plan = await buildKeyedDeltaPlan(
      "backup-v2-s-s1",
      JSON.stringify(makeState(parts)[StoreKey.Chat].sessions[0]),
      hooks.hashChunk,
    );
    const expectedChunkKeys = plan.chunks.map(
      (chunk) => `backup-v2-s-s1-d${chunk.hash}`,
    );
    const chunkKeys = Array.from(server.kv.keys()).filter(
      (key) => /-d[0-9a-z]+$/.test(key) || /-c\d+$/.test(key),
    );

    const remote = await client.download({}, undefined, {
      forceFull: true,
      ...hooks,
    });

    const session = remote?.[StoreKey.Chat]?.sessions?.[0];
    expect(chunkKeys.length).toBeGreaterThan(0);
    expect(expectedChunkKeys.length).toBeGreaterThan(0);
    expect(session?.messages?.length).toBe(parts.length);
    expect(session?.messages?.[0]?.content).toBe(parts[0]);
  });
});
