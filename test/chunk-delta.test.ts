import {
  CHUNK_MAX_CHARS,
  CHUNK_MIN_CHARS,
  assembleFromManifest,
  buildDeltaPlan,
  chunkText,
  parseDeltaManifest,
  pickMissingChunks,
  pickStaleChunks,
} from "../app/utils/cloud/chunk-delta";

/**
 * 按会话增量（内容定义分块）的核心性质。
 *
 * 目标：改一条 6MB 会话里的末尾几句话，只传变动的 1~2 块，
 * 而不是整条重传。
 */
function makeText(length: number, seed = 0): string {
  // 伪随机但确定的内容：让切点分布接近真实 JSON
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

describe("chunkText", () => {
  test("确定性：同一内容切出完全相同的块", () => {
    const text = makeText(400_000);
    expect(chunkText(text)).toEqual(chunkText(text));
  });

  test("拼回去和原文一致", () => {
    const text = makeText(300_000, 7);
    expect(chunkText(text).join("")).toBe(text);
  });

  test("块大小在 [min, max] 之间（最后一块除外）", () => {
    const text = makeText(500_000, 3);
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.slice(0, -1).forEach((chunk) => {
      expect(chunk.length).toBeGreaterThanOrEqual(CHUNK_MIN_CHARS);
      expect(chunk.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    });
  });

  test("空文本返回空数组", () => {
    expect(chunkText("")).toEqual([]);
  });
});

describe("增量：编辑只影响局部块", () => {
  const base = makeText(600_000, 11);

  test("在末尾追加：只有末尾的块变化", () => {
    const before = chunkText(base);
    const after = chunkText(`${base}新增的一段结尾内容`);
    const beforeSet = new Set(before);

    const unchanged = after.filter((chunk) => beforeSet.has(chunk)).length;
    // 前面的块全部原样复用，只有最后一块可能变
    expect(unchanged).toBeGreaterThanOrEqual(after.length - 2);
  });

  test("在中间插入：只影响插入点附近（同步后重新对齐）", () => {
    const middle = Math.floor(base.length / 2);
    const edited = `${base.slice(0, middle)}【插入一段新内容】${base.slice(
      middle,
    )}`;

    const before = chunkText(base);
    const after = chunkText(edited);
    const beforeSet = new Set(before);
    const afterSet = new Set(after);

    // 变动的块数远小于总块数
    const changed = after.filter((chunk) => !beforeSet.has(chunk)).length;
    expect(changed).toBeLessThan(Math.max(3, Math.ceil(after.length * 0.25)));
    expect(before.length).toBeGreaterThanOrEqual(5);

    // 插入点之后的块能重新对齐（内容相同 → 哈希相同）
    const reused = after.filter((chunk) => beforeSet.has(chunk)).length;
    expect(reused).toBeGreaterThan(after.length / 2);
    expect(beforeSet.size).toBe(before.length);
    expect(afterSet.size).toBe(after.length);
  });
});

describe("buildDeltaPlan / 差集", () => {
  const json = JSON.stringify({ messages: [makeText(200_000, 5)] });

  test("清单哈希稳定，块去重", () => {
    const a = buildDeltaPlan("k", json, true);
    const b = buildDeltaPlan("k", json, true);
    expect(a.manifestHash).toBe(b.manifestHash);
    expect(a.manifest).toBe("k-m");
    expect(a.chunks.length).toBeGreaterThan(0);
    expect(a.chars).toBe(json.length);
  });

  test("远端缺哪些块就传哪些（已有的跳过）", () => {
    const plan = buildDeltaPlan("k", json, true);
    const remote = plan.chunks.map((chunk) => chunk.hash).slice(0, -1);

    const missing = pickMissingChunks(plan, remote);
    expect(missing).toHaveLength(1);
    expect(missing[0].hash).toBe(plan.chunks.at(-1)!.hash);
  });

  test("远端多余的块会被标记为可删", () => {
    const plan = buildDeltaPlan("k", json, true);
    const stale = pickStaleChunks(
      ["old-1", "old-2", ...plan.chunks.map((c) => c.hash)],
      plan,
    );
    expect(stale.sort()).toEqual(["old-1", "old-2"]);
  });
});

describe("assembleFromManifest / 解析", () => {
  const json = JSON.stringify({ messages: [makeText(150_000, 9)] });

  test("按清单顺序拼回原文", () => {
    const plan = buildDeltaPlan("k", json, true);
    const manifest = parseDeltaManifest(
      JSON.stringify({
        v: 1,
        gz: true,
        hashes: plan.chunks.map((c) => c.hash),
      }),
    );
    expect(manifest).toBeTruthy();

    const store = new Map(plan.chunks.map((c) => [c.hash, c.text]));
    const restored = assembleFromManifest(manifest!, (hash) => store.get(hash));
    expect(restored).toBe(json);
  });

  test("缺块返回 null", () => {
    const plan = buildDeltaPlan("k", json, true);
    const manifest = parseDeltaManifest(
      JSON.stringify({
        v: 1,
        gz: true,
        hashes: plan.chunks.map((c) => c.hash),
      }),
    );
    const store = new Map(plan.chunks.slice(1).map((c) => [c.hash, c.text]));
    expect(
      assembleFromManifest(manifest!, (hash) => store.get(hash)),
    ).toBeNull();
  });

  test("坏清单返回 null", () => {
    expect(parseDeltaManifest("not json")).toBeNull();
    expect(parseDeltaManifest(JSON.stringify({ v: 2, hashes: [] }))).toBeNull();
    expect(parseDeltaManifest(undefined)).toBeNull();
  });
});
