import { TextDecoder, TextEncoder } from "util";

import { StoreKey } from "../app/constant";
import { createUpstashClient } from "../app/utils/cloud/upstash";
import { chunkText } from "../app/utils/cloud/chunk-delta";
import { hashString } from "../app/utils/format";

if (typeof globalThis.TextEncoder === "undefined") {
  (globalThis as any).TextEncoder = TextEncoder;
}
if (typeof globalThis.TextDecoder === "undefined") {
  (globalThis as any).TextDecoder = TextDecoder;
}

/**
 * 「上传成功、下载读不到」的回归：
 *
 * 老版本把块的上限定成 256KB 明文，编码（base64+gzip 或密文）后约 350KB，
 * 超过单 key 上限 → writeValue 把它切成 `-cN` 分片，而下载端按 `-d<hash>`
 * 单 key 读 → 永远读不到，会话整个丢掉。
 *
 * 这里模拟那种历史数据：把某个块改写成 `-c0/-c1 + -n`，确认下载仍能恢复。
 */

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
          topic: "大会话",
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

describe("delta 块被切成 -cN 的历史数据仍可下载", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("分片存储的块会被读回来（不会整条会话丢掉）", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeStore());

    const parts = [makeText(150_000, 1), makeText(150_000, 2)];
    await client.upload(makeState(parts));

    // 找到第一个块键，模拟老版本：拆成两片 + `-n`，删掉单 key
    const chunkKey = Array.from(server.kv.keys())
      .filter((key) => /-d[0-9a-z]+$/.test(key))
      .sort()[0];
    expect(chunkKey).toBeTruthy();

    const payload = server.kv.get(chunkKey)!;
    const half = Math.ceil(payload.length / 2);
    server.kv.set(`${chunkKey}-c0`, payload.slice(0, half));
    server.kv.set(`${chunkKey}-c1`, payload.slice(half));
    server.kv.set(`${chunkKey}-n`, "2");
    server.kv.delete(chunkKey);

    const remote = await client.download({}, undefined, { forceFull: true });
    const session = remote?.[StoreKey.Chat]?.sessions?.[0];

    expect(session?.messages?.length).toBe(parts.length);
    expect(session?.messages?.[0]?.content).toBe(parts[0]);
    expect(session?.messages?.[1]?.content).toBe(parts[1]);
  });

  test("本地已有大部分块时也能和分片块共存", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeStore());

    const parts = [makeText(150_000, 3), makeText(150_000, 4)];
    await client.upload(makeState(parts));

    const chunkKey = Array.from(server.kv.keys())
      .filter((key) => /-d[0-9a-z]+$/.test(key))
      .sort()[1];
    const payload = server.kv.get(chunkKey)!;
    const half = Math.ceil(payload.length / 2);
    server.kv.set(`${chunkKey}-c0`, payload.slice(0, half));
    server.kv.set(`${chunkKey}-c1`, payload.slice(half));
    server.kv.set(`${chunkKey}-n`, "2");
    server.kv.delete(chunkKey);

    const remote = await client.download({}, undefined, { forceFull: true });
    expect(remote?.[StoreKey.Chat]?.sessions?.[0]?.messages?.length).toBe(
      parts.length,
    );
  });
});
