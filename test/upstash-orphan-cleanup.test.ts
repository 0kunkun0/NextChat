import { TextDecoder, TextEncoder } from "util";
import { CompressionStream, DecompressionStream } from "stream/web";

import { StoreKey } from "../app/constant";
import { createUpstashClient } from "../app/utils/cloud/upstash";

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
 * 清理云端孤儿块。
 *
 * 孤儿来自：换加密密码后 HMAC 变了、删会话、从 delta 退回整条布局。
 * 清理时必须**只删块**，索引、会话 key、别的备份前缀都不能碰。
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
  const deleted: string[] = [];

  (globalThis as any).fetch = async (url: string, init: any = {}) => {
    const u = new URL(String(url), "http://localhost");
    const match =
      u.pathname.match(
        /^\/api\/upstash\/(get|set|pipeline|keys|scan)\/(.*)$/,
      ) ?? u.pathname.match(/^\/(get|set|pipeline|keys|scan)(?:\/(.*))?$/);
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

    // KEYS：路径是 keys/<encodeURIComponent(prefix)>*，返回数组本身
    // SCAN：路径是 scan/<cursor>/match/<encodeURIComponent(prefix)>*/count/500
    if (action === "keys") {
      const pattern = decodeURIComponent(key ?? "");
      const prefix = pattern.replace(/\*$/, "");
      return respond(
        Array.from(kv.keys()).filter((item) => item.startsWith(prefix)),
      );
    }
    if (action === "scan") {
      const rest = u.pathname.split("/").slice(3);
      const cursor = rest[0] ?? "0";
      const pattern = decodeURIComponent(rest[2] ?? "");
      const prefix = pattern.replace(/\*$/, "");
      if (Number(cursor) > 0) return respond({ result: ["0", []] });
      const matched = Array.from(kv.keys()).filter((item) =>
        item.startsWith(prefix),
      );
      return respond({ result: ["0", matched] });
    }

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
            if (kv.delete(item)) {
              count += 1;
              deleted.push(item);
            }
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

  return { kv, deleted };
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
      sessions: parts.map((content, index) => ({
        id: `s${index}`,
        topic: `会话 ${index}`,
        lastUpdate: index,
        mask: {},
        messages: [
          { id: `m${index}`, role: "user", content, date: "2026/1/1" },
        ],
      })),
      currentSessionIndex: 0,
      lastInput: "",
    },
    [StoreKey.Access]: { openaiApiKey: "key" },
    [StoreKey.Config]: { theme: "auto" },
    [StoreKey.Mask]: { masks: {} },
    [StoreKey.Prompt]: { prompts: {} },
  } as any;
}

describe("cleanupOrphanChunks", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("删掉不再被引用的块，保留在用的块和索引", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());

    // 两条 delta 会话
    await client.upload(
      makeState([makeText(300_000, 1), makeText(300_000, 2)]),
    );

    const before = Array.from(server.kv.keys());
    const indexKey = "backup-v2-index";
    expect(before).toContain(indexKey);

    // 手工塞进几个「孤儿」：旧密码留下的块、已删会话的清单、旧分片
    server.kv.set("backup-v2-s-s1-doldhash123", "enc:stale");
    server.kv.set("backup-v2-s-gone-m", JSON.stringify({ v: 1, hashes: [] }));
    server.kv.set("backup-v2-s-gone-ddeadbeef", "enc:stale");
    server.kv.set("backup-v2-s-s0-c99", "legacy-chunk");
    server.kv.set("backup-v2-s-s0-n", "2");

    const result = await client.cleanupOrphanChunks();

    expect(result.deleted).toBeGreaterThanOrEqual(3);
    expect(server.kv.has("backup-v2-s-s1-doldhash123")).toBe(false);
    expect(server.kv.has("backup-v2-s-gone-m")).toBe(false);
    expect(server.kv.has("backup-v2-s-gone-ddeadbeef")).toBe(false);
    // 属于「还在的会话」的分片 key 一律保留：可能是 delta 块的片段，
    // 误删就等于丢数据（清理只保证「不泄漏」，不追求删到一干二净）
    expect(server.kv.has("backup-v2-s-s0-c99")).toBe(true);

    // 索引和在用的块、清单都还在
    expect(server.kv.has(indexKey)).toBe(true);
    const manifest = JSON.parse(server.kv.get("backup-v2-s-s0-m")!);
    for (const hash of manifest.hashes) {
      expect(server.kv.has(`backup-v2-s-s0-d${hash}`)).toBe(true);
    }
  });

  test("没有孤儿时什么都不删", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState([makeText(200_000, 3)]));

    const keysBefore = Array.from(server.kv.keys()).sort();
    const result = await client.cleanupOrphanChunks();

    expect(result.deleted).toBe(0);
    expect(Array.from(server.kv.keys()).sort()).toEqual(keysBefore);
  });

  test("delta 会话的分片块（-cN/-n）不能被当成孤儿删掉", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState([makeText(300_000, 9)]));

    // 模拟历史数据：某个块被写成了分片
    const chunkKey = Array.from(server.kv.keys())
      .filter((key) => /-d[0-9a-z]+$/.test(key))
      .sort()[0];
    const payload = server.kv.get(chunkKey)!;
    server.kv.set(`${chunkKey}-c0`, payload.slice(0, 20));
    server.kv.set(`${chunkKey}-c1`, payload.slice(20));
    server.kv.set(`${chunkKey}-n`, "2");

    await client.cleanupOrphanChunks();

    // 分片块属于还在的 delta 会话：必须保留
    expect(server.kv.has(`${chunkKey}-c0`)).toBe(true);
    expect(server.kv.has(`${chunkKey}-c1`)).toBe(true);
    expect(server.kv.has(`${chunkKey}-n`)).toBe(true);
  });

  test("整个会话被删掉后，它的块才允许清理", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState([makeText(300_000, 10)]));

    // 从索引里抹掉这条会话（模拟云端已删）
    const index = JSON.parse(server.kv.get("backup-v2-index")!);
    index.sessions = [];
    server.kv.set("backup-v2-index", JSON.stringify(index));

    const result = await client.cleanupOrphanChunks();
    expect(result.deleted).toBeGreaterThan(0);
    expect(
      Array.from(server.kv.keys()).filter((key) => /-d[0-9a-z]+$/.test(key)),
    ).toEqual([]);
  });
  test("绝不碰别的备份前缀", async () => {
    const server = installFakeUpstash();
    const client = createUpstashClient(makeSyncStore());
    await client.upload(makeState([makeText(200_000, 4)]));

    // 另一个备份（不同 username 前缀）的数据
    server.kv.set("other-backup-v2-s-x-dhash", "enc:other");
    server.kv.set("other-backup-v2-index", "{}");

    await client.cleanupOrphanChunks();

    expect(server.kv.has("other-backup-v2-s-x-dhash")).toBe(true);
    expect(server.kv.has("other-backup-v2-index")).toBe(true);
  });
});
