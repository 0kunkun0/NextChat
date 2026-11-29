import { TextDecoder, TextEncoder } from "util";
import { CompressionStream, DecompressionStream } from "stream/web";

import { StoreKey } from "../app/constant";
import { createUpstashClient } from "../app/utils/cloud/upstash";
import { hashString } from "../app/utils/format";

// jsdom 没有这些 Web API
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

/**
 * 逐块加密 + 按会话增量。
 *
 * 这里用假的加解密钩子（可逆变换 + 前缀），只验证协议接线：
 *   - 云端存的是密文块，不是明文；
 *   - 块名由 hashChunk(明文) 决定，所以编辑后能命中旧块；
 *   - 没有解密钩子时必须报 encryption-locked，而不是把半截数据写进本地。
 */
function makeSyncStore() {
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

function installFakeUpstash() {
  const kv = new Map<string, string>();
  const writes: string[] = [];
  const gets: string[] = [];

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
          writes.push(command[1]);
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
        gets.push(command[1]);
        return { result: kv.has(command[1]) ? kv.get(command[1])! : null };
      });
      return respond(results);
    }

    if (action === "set") {
      kv.set(key, String(init.body ?? ""));
      writes.push(key);
      return respond({ result: "OK" });
    }

    gets.push(key);
    return respond({ result: kv.has(key) ? kv.get(key)! : null });
  };

  return { kv, writes, gets };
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
          stat: { tokenCount: 0, wordCount: 0, charCount: 0 },
          lastSummarizeIndex: 0,
          memoryPrompt: "",
          messages: parts.map((part, index) => ({
            id: `m${index}`,
            role: index % 2 === 0 ? "user" : "assistant",
            content: part,
            date: "2026/1/1 00:00:00",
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

/**
 * 假的加解密：XOR 一个常数（可逆、结果不含明文），块名用「长度 + 头尾片段」模拟 HMAC。
 * 不用 btoa：它只接受 Latin-1，中文内容会直接抛 InvalidCharacterError。
 */
const xor = (text: string) =>
  text
    .split("")
    .map((ch) => String.fromCharCode(ch.charCodeAt(0) ^ 0x5a))
    .join("");

/** 假的加解密：明文 → "enc:" + XOR，块名 → "kh" + 长度 + 头尾 */
const hooks = {
  prepare: async (session: any) => {
    const plaintext = JSON.stringify(session);
    return {
      json: JSON.stringify({ enc: true, data: xor(plaintext) }),
      hash: `k${hashString(plaintext)}`,
      plain: plaintext,
    };
  },
  encryptChunk: async (plain: string) => `enc:${xor(plain)}`,
  decryptChunk: async (payload: string) => {
    if (!payload.startsWith("enc:")) throw new Error("DECRYPT_FAILED");
    return xor(payload.slice(4));
  },
  // 真实的 HMAC 输出是十六进制；假实现也得是「安全字符」，否则 key 名里会出现引号/空格
  hashChunk: async (plain: string) => `k${hashString(plain)}`,
  decode: async (json: string) => xor(JSON.parse(json).data),
};

const PARTS = Array.from({ length: 8 }, (_, i) => makeText(60_000, i + 1));

function readIndex(server: { kv: Map<string, string> }) {
  return JSON.parse(server.kv.get("backup-v2-index")!);
}

describe("加密 + 按会话增量（逐块加密）", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("云端只存密文块，索引标记 delta 且清单 enc:true", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());

    await client.upload(makeState(PARTS), undefined, hooks);

    const index = readIndex(server);
    const entry = index.sessions.find((item: any) => item.id === "s1");
    expect(entry.mode).toBe("delta");
    expect(entry.chunkCount).toBeGreaterThan(1);

    const manifest = JSON.parse(server.kv.get("backup-v2-s-s1-m")!);
    expect(manifest.enc).toBe(true);

    // 所有块 payload 都是 enc: 前缀，且不含明文片段
    const chunkEntries = Array.from(server.kv.entries()).filter(([key]) =>
      /-d[0-9a-z]+$/.test(key),
    );
    expect(chunkEntries.length).toBeGreaterThan(1);
    for (const [, payload] of chunkEntries) {
      expect(payload.startsWith("enc:")).toBe(true);
      expect(payload).not.toContain(PARTS[0].slice(0, 32));
    }
  });

  test("改末尾消息：加密下也只重传变动的块", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());

    await client.upload(makeState(PARTS), undefined, hooks);
    const totalChunks = readIndex(server).sessions[0].chunkCount;

    const edited = PARTS.slice();
    edited[edited.length - 1] = `${edited.at(-1)}补充结尾`;

    const before = server.writes.length;
    await client.upload(makeState(edited), undefined, hooks);
    const newChunks = server.writes
      .slice(before)
      .filter((key: string) => /-d[0-9a-z]+$/.test(key));

    expect(newChunks.length).toBeGreaterThan(0);
    expect(newChunks.length).toBeLessThanOrEqual(2);
    expect(newChunks.length).toBeLessThan(totalChunks);
  });

  test("下载：解密全部块并还原内容", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState(PARTS), undefined, hooks);
    const remote = await client.download({}, undefined, {
      forceFull: true,
      ...hooks,
    });
    const session = remote?.[StoreKey.Chat]?.sessions?.[0];
    expect(session?.messages?.length).toBe(PARTS.length);
    expect(session?.messages?.at(-1)?.content).toBe(PARTS.at(-1));
  });

  test("本地已有大部分块：只请求缺的块（哈希必须用 hashChunk）", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState(PARTS), undefined, hooks);

    const localParts = PARTS.slice();
    localParts[localParts.length - 1] = "本地不同的一条";

    server.gets.length = 0;
    const remote = await client.download(makeState(localParts), undefined, {
      forceFull: true,
      ...hooks,
    });

    expect(
      remote?.[StoreKey.Chat]?.sessions?.[0]?.messages?.at(-1)?.content,
    ).toBe(PARTS.at(-1));

    const requestedChunks = server.gets.filter((key: string) =>
      /-d[0-9a-z]+$/.test(key),
    );
    expect(requestedChunks.length).toBeGreaterThan(0);
    // 绝大部分块直接复用本地，不下载
    expect(requestedChunks.length).toBeLessThan(
      readIndex(server).sessions[0].chunkCount,
    );
  });

  test("没有解密钩子（未解锁）：报错而不是写半截数据", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState(PARTS), undefined, hooks);

    await expect(
      client.download({}, undefined, { forceFull: true }),
    ).rejects.toThrow(/encryption-locked/);
  });
});
