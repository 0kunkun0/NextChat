import { TextDecoder, TextEncoder } from "util";
import { CompressionStream, DecompressionStream } from "stream/web";

import { StoreKey } from "../app/constant";
import { createUpstashClient } from "../app/utils/cloud/upstash";
import { chunkText } from "../app/utils/cloud/chunk-delta";

// jsdom 没有这些 Web API，压缩 / 分块路径依赖它们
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
 * 按会话增量（内容定义分块）的端到端行为：
 *   - 第一次上传：清单 + 各块；
 *   - 改会话末尾：只重传变动的块（而不是整条）；
 *   - 下载：清单 + 缺失的块；
 *   - 内容缩短：不再引用的块被删掉。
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
      // deltaSync 默认 true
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

/** 生成一段有变化的文本（避免全同字符导致切点过于规则） */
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

function makeSession(parts: string[]) {
  return {
    id: "s1",
    topic: "大会话",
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
  };
}

function makeState(parts: string[]) {
  return {
    [StoreKey.Chat]: {
      sessions: [makeSession(parts)],
      currentSessionIndex: 0,
      lastInput: "",
    },
    [StoreKey.Access]: { openaiApiKey: "key" },
    [StoreKey.Config]: { theme: "auto" },
    [StoreKey.Mask]: { masks: {} },
    [StoreKey.Prompt]: { prompts: {} },
  } as any;
}

const BASE_PARTS = Array.from({ length: 8 }, (_, i) => makeText(80_000, i + 1));

function readIndex(server: { kv: Map<string, string> }) {
  return JSON.parse(server.kv.get("backup-v2-index")!);
}

describe("upstash 按会话增量同步（delta 布局）", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("首次上传写清单 + 内容寻址的块，索引标记为 delta", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());

    await client.upload(makeState(BASE_PARTS));

    const index = readIndex(server);
    const entry = index.sessions.find((item: any) => item.id === "s1");
    expect(entry.mode).toBe("delta");
    expect(typeof entry.mh).toBe("string");
    expect(entry.chunkCount).toBeGreaterThan(1);

    // 清单 + 每块一个 key
    expect(server.kv.has("backup-v2-s-s1-m")).toBe(true);
    const chunks = chunkText(JSON.stringify(makeSession(BASE_PARTS)));
    expect(chunks.length).toBe(entry.chunkCount);
    expect(
      server.writes.filter((key: string) => /-d[0-9a-z]+$/.test(key)).length,
    ).toBeGreaterThanOrEqual(chunks.length);
  });

  test("改末尾消息：只重传变动的块", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());

    await client.upload(makeState(BASE_PARTS));
    const totalChunks = readIndex(server).sessions[0].chunkCount;
    expect(totalChunks).toBeGreaterThan(2);

    // 只改最后一条消息
    const edited = BASE_PARTS.slice();
    edited[edited.length - 1] = `${edited[edited.length - 1]}补充一句结尾`;

    const writesBefore = server.writes.length;
    await client.upload(makeState(edited));
    const newWrites = server.writes.slice(writesBefore);

    const writtenChunks = newWrites.filter((key: string) =>
      /-d[0-9a-z]+$/.test(key),
    );
    // 只传变动的块（末尾最多影响 1~2 块），而不是全部
    expect(writtenChunks.length).toBeGreaterThan(0);
    expect(writtenChunks.length).toBeLessThanOrEqual(2);
    expect(writtenChunks.length).toBeLessThan(totalChunks);
    // 清单要更新
    expect(newWrites).toContain("backup-v2-s-s1-m");
  });

  test("全新下载：读清单 + 所有块，内容完全一致", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState(BASE_PARTS));

    const remote = await client.download({}, undefined, { forceFull: true });
    const session = remote?.[StoreKey.Chat]?.sessions?.[0];
    expect(session?.messages?.length).toBe(BASE_PARTS.length);
    expect(session?.messages?.[0]?.content).toBe(BASE_PARTS[0]);
    expect(session?.messages?.at(-1)?.content).toBe(BASE_PARTS.at(-1));
  });

  test("本地已有很多块时，下载只请求缺的块", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState(BASE_PARTS));

    // 本地版本只差最后一条消息（其余块和云端相同）
    const localParts = BASE_PARTS.slice();
    localParts[localParts.length - 1] = "本地改动过的最后一条";

    const remoteChunks = chunkText(JSON.stringify(makeSession(BASE_PARTS)));
    server.gets.length = 0;

    const remote = await client.download(makeState(localParts), undefined, {
      forceFull: true,
    });

    // 内容以云端为准
    expect(
      remote?.[StoreKey.Chat]?.sessions?.[0]?.messages?.at(-1)?.content,
    ).toBe(BASE_PARTS.at(-1));

    const requestedChunkKeys = server.gets.filter((key: string) =>
      /-d[0-9a-z]+$/.test(key),
    );
    expect(requestedChunkKeys.length).toBeGreaterThan(0);
    // 只补差的块，绝大多数块直接复用本地内容
    expect(requestedChunkKeys.length).toBeLessThan(remoteChunks.length);
    // 清单还是要读一次
    expect(server.gets).toContain("backup-v2-s-s1-m");
  });

  test("内容没变时跳过上传，但索引里的 delta 标记不能丢", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());

    await client.upload(makeState(BASE_PARTS));

    // 第二次上传（内容完全没变）：应该什么都不写
    const writesBefore = server.writes.length;
    await client.upload(makeState(BASE_PARTS));
    expect(server.writes.slice(writesBefore)).toEqual([]);

    // 索引仍然标记为 delta，且 mh 还在（否则下载会按老格式读，读不到）
    const entry = readIndex(server).sessions.find(
      (item: any) => item.id === "s1",
    );
    expect(entry.mode).toBe("delta");
    expect(typeof entry.mh).toBe("string");
    expect(entry.chunkCount).toBeGreaterThan(1);

    // 依此索引下载仍然能拿到完整内容
    const remote = await client.download({}, undefined, { forceFull: true });
    expect(remote?.[StoreKey.Chat]?.sessions?.[0]?.messages?.length).toBe(
      BASE_PARTS.length,
    );
  });

  test("内容变短：不再引用的块会被删掉", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());

    await client.upload(makeState(BASE_PARTS));
    const before = Array.from(server.kv.keys()).filter((key) =>
      /-d[0-9a-z]+$/.test(key),
    );
    expect(before.length).toBeGreaterThan(2);

    // 只剩前两条消息
    await client.upload(makeState(BASE_PARTS.slice(0, 2)));
    const after = Array.from(server.kv.keys()).filter((key) =>
      /-d[0-9a-z]+$/.test(key),
    );

    expect(after.length).toBeLessThan(before.length);
    // 云端索引里记录的块数也要同步变小
    expect(readIndex(server).sessions[0].chunkCount).toBeLessThanOrEqual(
      before.length,
    );
  });
});
