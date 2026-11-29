import { hashString } from "../format";

/**
 * 按会话增量同步：把一条会话的 JSON 切成**内容定义分块**（CDC），
 * 每块按内容哈希寻址，云端只存不重复的块。
 *
 * 为什么不用固定大小切片：固定切片下，在前面插入一个字，后面所有块的边界
 * 都会平移 → 全部哈希变化 → 等于整条重传。CDC 用滚动哈希决定切点
 * （切点只取决于局部内容），插入/删除只会影响编辑点附近的 1~2 块。
 *
 * 为什么先切再压：gzip 没有随机访问能力，压缩后再切，改一个字会让
 * 之后所有块的字节都变。所以顺序是「明文切块 → 每块单独压缩」。
 */

/** 分块大小：最小值 / 期望值 / 最大值（字符数） */
export const CHUNK_MIN_CHARS = 24 * 1024;
export const CHUNK_AVG_CHARS = 64 * 1024;
export const CHUNK_MAX_CHARS = 256 * 1024;

/** 期望平均 64K 一块：2^16 */
const GEAR_MASK = (1 << 16) - 1;

/**
 * gear 表（固定种子生成的伪随机序列）。
 * 必须**确定性**：否则同一段内容在不同设备上切出不同边界，增量就失效了。
 */
const GEAR = (() => {
  const table = new Uint32Array(256);
  let seed = 0x9e3779b9;
  for (let i = 0; i < 256; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    table[i] = seed;
  }
  return table;
})();

/** 一条会话对应的块清单（存在 `${key}-m` 这个 key 里） */
export type DeltaManifest = {
  v: 1;
  /** 块内容是否 gzip + base64 存储 */
  gz: boolean;
  /** 按顺序排列的块哈希 */
  hashes: string[];
  /** 原始 JSON 字符数（估算下载体积用） */
  chars: number;
};

/**
 * 把文本切成内容定义分块。
 * @param text 会话 JSON 原文
 */
export function chunkText(text: string): string[] {
  if (!text) return [];

  const chunks: string[] = [];
  let start = 0;
  let rolling = 0;

  for (let i = 0; i < text.length; i += 1) {
    rolling = ((rolling << 1) + GEAR[text.charCodeAt(i) & 0xff]) >>> 0;
    const length = i - start + 1;

    if (length >= CHUNK_MAX_CHARS) {
      chunks.push(text.slice(start, i + 1));
      start = i + 1;
      rolling = 0;
      continue;
    }
    if (length >= CHUNK_MIN_CHARS && (rolling & GEAR_MASK) === 0) {
      chunks.push(text.slice(start, i + 1));
      start = i + 1;
      rolling = 0;
    }
  }

  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

/** 块的存储键（内容寻址） */
export function chunkKey(base: string, hash: string): string {
  return `${base}-d${hash}`;
}

/** 会话清单的存储键 */
export function manifestKey(base: string): string {
  return `${base}-m`;
}

/** 一条会话的增量上传计划 */
export type DeltaPlan = {
  /** 清单键 */
  manifest: string;
  /** 清单内容（含 gz 标记和哈希顺序） */
  manifestJson: string;
  /** 清单自身的哈希：和远端一样就说明整条会话没变 */
  manifestHash: string;
  /** 本地所有块：hash → 明文 */
  chunks: Array<{ hash: string; text: string }>;
  /** 原始字符数 */
  chars: number;
};

/**
 * 为一条会话生成增量计划。
 * @param base 会话的存储前缀（`${sessionKey(id)}`）
 * @param json 会话 JSON 原文
 * @param gz 云端块是否压缩存储
 */
export function buildDeltaPlan(
  base: string,
  json: string,
  gz: boolean,
): DeltaPlan {
  const chunks = chunkText(json).map((text) => ({
    hash: hashString(text),
    text,
  }));
  const hashes = chunks.map((item) => item.hash);

  // 清单里只放哈希顺序和编码方式；换行/空格都不影响“是否相同”这一判断
  const manifestJson = JSON.stringify({ v: 1, gz, hashes } satisfies Omit<
    DeltaManifest,
    "chars"
  >);
  const manifestHash = hashString(manifestJson);

  return {
    manifest: manifestKey(base),
    manifestJson,
    manifestHash,
    chunks,
    chars: json.length,
  };
}

/** 解析远端清单（坏数据返回 null） */
export function parseDeltaManifest(raw: unknown): DeltaManifest | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 1) return null;
    if (!Array.isArray(parsed.hashes)) return null;
    return {
      v: 1,
      gz: parsed.gz === true,
      hashes: parsed.hashes.filter(
        (hash: unknown) => typeof hash === "string",
      ) as string[],
      chars: typeof parsed.chars === "number" ? parsed.chars : 0,
    };
  } catch {
    return null;
  }
}

/** 需要上传的块（远端已有同哈希的就跳过） */
export function pickMissingChunks(
  plan: DeltaPlan,
  remoteHashes: Iterable<string>,
): Array<{ hash: string; text: string }> {
  const known = new Set(remoteHashes);
  const seen = new Set<string>();
  const missing: Array<{ hash: string; text: string }> = [];

  for (const chunk of plan.chunks) {
    if (known.has(chunk.hash) || seen.has(chunk.hash)) continue;
    seen.add(chunk.hash);
    missing.push(chunk);
  }
  return missing;
}

/** 远端不再引用的块（可以删掉，避免云端越积越多） */
export function pickStaleChunks(
  remoteHashes: Iterable<string>,
  plan: DeltaPlan,
): string[] {
  const keep = new Set(plan.chunks.map((chunk) => chunk.hash));
  const stale = new Set<string>();
  for (const hash of remoteHashes) {
    if (!keep.has(hash)) stale.add(hash);
  }
  return Array.from(stale);
}

/**
 * 用清单和块内容拼回完整 JSON。
 * @returns 缺块时返回 null（调用方决定回退到本地还是报错）
 */
export function assembleFromManifest(
  manifest: DeltaManifest,
  read: (hash: string) => string | undefined,
): string | null {
  const parts: string[] = [];
  for (const hash of manifest.hashes) {
    const chunk = read(hash);
    if (typeof chunk !== "string") return null;
    parts.push(chunk);
  }
  return parts.join("");
}
