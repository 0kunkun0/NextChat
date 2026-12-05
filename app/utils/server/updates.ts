import { createHash } from "node:crypto";

import { redisCommand } from "./realtime";
import { usersDbConfig } from "./users-db";

/**
 * 应用自动更新（APK）——服务端只做代理，Upstash 的 URL / Token 永远不出服务器。
 *
 * 存储（Upstash）：
 *   `nextchat-update:<app>:meta`          → UpdateMeta（当前版本 + 历史列表）
 *   `nextchat-update:<app>:file:<version>` → APK 的 base64
 *
 * 客户端只跟 NextChat 域名打交道：
 *   GET /api/updates/<app>            → 清单（版本 / sha256 / 下载地址）
 *   GET /api/updates/<app>/<version>  → APK 二进制
 *   POST /api/updates/<app>           → 上传（x-remote-token，走管理控制台）
 */

export const MAX_APK_BYTES = 8 * 1024 * 1024;
/** 每个应用保留多少个历史版本 */
export const MAX_VERSIONS_KEPT = 5;

export type UpdateRelease = {
  version: string;
  /** 字节数 */
  size: number;
  /** APK 的 SHA-256（十六进制小写） */
  sha256: string;
  notes?: string;
  /** 强制更新（客户端忽略用户“稍后”按钮） */
  force?: boolean;
  /** 低于这个版本必须更新 */
  minVersion?: string;
  /** 上传时间 */
  publishedAt: number;
};

export type UpdateMeta = {
  app: string;
  /** 当前最新版本 */
  latest: UpdateRelease | null;
  /** 历史版本（新的在前） */
  history: UpdateRelease[];
  updatedAt: number;
};

export type UpdateManifest = UpdateRelease & {
  app: string;
  /** 相对路径，客户端拼上自己的 baseUrl 即可 */
  path: string;
  /** 绝对地址（服务端按请求的 Host 拼好，方便直接下载） */
  url: string;
};

export const UPDATE_KEY_PREFIX = "nextchat-update";

export function metaKey(app: string): string {
  return `${UPDATE_KEY_PREFIX}:${app}:meta`;
}

export function fileKey(app: string, version: string): string {
  return `${UPDATE_KEY_PREFIX}:${app}:file:${version}`;
}

/** 应用标识只允许字母数字下划线横线（避免拼出奇怪的 key） */
export function normalizeAppId(input: unknown): string {
  return String(input ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 40);
}

/** 版本号只保留常见字符，最长 40 */
export function normalizeVersion(input: unknown): string {
  return String(input ?? "")
    .trim()
    .replace(/[^0-9A-Za-z._+-]/g, "")
    .slice(0, 40);
}

/**
 * 版本比较：支持 `1.2.3`、`1.2.3-beta.1`、`2026.12.05` 这类写法。
 * 返回 >0 表示 a 比 b 新。
 */
export function compareVersions(a: string, b: string): number {
  const split = (value: string) =>
    value
      .split(/[.+-]/)
      .map((part) => (/^\d+$/.test(part) ? Number(part) : part));

  const left = split(a);
  const right = split(b);

  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const l = left[i];
    const r = right[i];
    if (l === undefined) {
      // 对方多出来的段：数字说明是补零版本（1.2.0 > 1.2），
      // 字符串说明是预发布标签（1.2.3 > 1.2.3-beta）
      return typeof r === "number" ? -1 : 1;
    }
    if (r === undefined) {
      return typeof l === "number" ? 1 : -1;
    }
    if (l === r) continue;

    // 数字和字符串混在一起时：数字优先（1.0.1 > 1.0.beta）
    if (typeof l === "number" && typeof r === "number") return l - r;
    if (typeof l === "number") return 1;
    if (typeof r === "number") return -1;
    return l > r ? 1 : -1;
  }
  return 0;
}

export function sha256Hex(buffer: Uint8Array): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function emptyMeta(app: string): UpdateMeta {
  return { app, latest: null, history: [], updatedAt: 0 };
}

export function normalizeMeta(input: unknown, app: string): UpdateMeta {
  const meta = emptyMeta(app);
  if (!input || typeof input !== "object") return meta;
  const raw = input as any;

  const normalizeRelease = (value: any): UpdateRelease | null => {
    if (!value || typeof value !== "object") return null;
    const version = normalizeVersion(value.version);
    const sha256 = String(value.sha256 ?? "").toLowerCase();
    if (!version || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    return {
      version,
      size: Math.max(0, Math.floor(Number(value.size) || 0)),
      sha256,
      notes:
        typeof value.notes === "string"
          ? value.notes.slice(0, 2000)
          : undefined,
      force: value.force === true,
      minVersion:
        typeof value.minVersion === "string"
          ? normalizeVersion(value.minVersion) || undefined
          : undefined,
      publishedAt: Number(value.publishedAt) || 0,
    };
  };

  if (Array.isArray(raw.history)) {
    meta.history = raw.history
      .map(normalizeRelease)
      .filter((item: UpdateRelease | null): item is UpdateRelease => !!item)
      .slice(0, MAX_VERSIONS_KEPT);
  }

  const latest = normalizeRelease(raw.latest);
  meta.latest =
    latest ??
    (meta.history.length > 0
      ? [...meta.history].sort((a, b) =>
          compareVersions(b.version, a.version),
        )[0]
      : null);

  meta.updatedAt = Number(raw.updatedAt) || 0;
  return meta;
}

/* ------------------------------- Upstash 读写 ------------------------------ */

function requireConfig() {
  const config = usersDbConfig();
  if (!config) throw new Error("UPSTASH_NOT_CONFIGURED");
  return config;
}

async function redisGet(key: string): Promise<string | null> {
  const config = requireConfig();
  const res = await fetch(`${config.url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${config.token}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`UPSTASH_GET_${res.status}`);
  const body = (await res.json().catch(() => null)) as any;
  return typeof body?.result === "string" ? body.result : null;
}

async function redisSet(key: string, value: string): Promise<void> {
  const config = requireConfig();
  const res = await fetch(`${config.url}/set/${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}` },
    body: value,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`UPSTASH_SET_${res.status}`);
}

export async function readUpdateMeta(app: string): Promise<UpdateMeta> {
  const raw = await redisGet(metaKey(app));
  if (!raw) return emptyMeta(app);
  try {
    return normalizeMeta(JSON.parse(raw), app);
  } catch {
    return emptyMeta(app);
  }
}

export async function writeUpdateMeta(meta: UpdateMeta): Promise<void> {
  meta.updatedAt = Date.now();
  await redisSet(metaKey(meta.app), JSON.stringify(meta));
}

/** 读 APK 的 base64（不存在返回 null） */
export async function readUpdateFile(
  app: string,
  version: string,
): Promise<{ base64: string; release: UpdateRelease } | null> {
  const meta = await readUpdateMeta(app);
  const release = [meta.latest, ...meta.history].find(
    (item) => item && item.version === version,
  );
  if (!release) return null;

  const base64 = await redisGet(fileKey(app, version));
  if (!base64) return null;
  return { base64, release };
}

/** 发布一个版本：存文件 + 更新 meta（保留最近 N 个版本） */
export async function publishUpdate(params: {
  app: string;
  version: string;
  bytes: Uint8Array;
  notes?: string;
  force?: boolean;
  minVersion?: string;
}): Promise<{ meta: UpdateMeta; release: UpdateRelease }> {
  const { app, version, bytes } = params;

  const release: UpdateRelease = {
    version,
    size: bytes.length,
    sha256: sha256Hex(bytes),
    notes: params.notes,
    force: params.force === true,
    minVersion: params.minVersion,
    publishedAt: Date.now(),
  };

  const base64 = Buffer.from(bytes).toString("base64");
  await redisSet(fileKey(app, version), base64);

  const meta = await readUpdateMeta(app);
  const history = meta.history.filter((item) => item.version !== version);
  history.unshift(release);

  // 超出保留数量的旧版本：连文件一起删掉
  const kept = history.slice(0, MAX_VERSIONS_KEPT);
  const removed = history.slice(MAX_VERSIONS_KEPT);
  meta.history = kept;
  meta.latest = release;
  await writeUpdateMeta(meta);

  for (const item of removed) {
    await redisCommand(["DEL", fileKey(app, item.version)]).catch(() => null);
  }

  return { meta, release };
}

/** 回滚到某个历史版本（不删文件） */
export async function rollbackUpdate(
  app: string,
  version: string,
): Promise<UpdateMeta | null> {
  const meta = await readUpdateMeta(app);
  const target = meta.history.find((item) => item.version === version);
  if (!target) return null;

  meta.latest = target;
  await writeUpdateMeta(meta);
  return meta;
}

/** 删除某个版本的文件 + 从历史里移除 */
export async function deleteUpdateVersion(
  app: string,
  version: string,
): Promise<UpdateMeta> {
  const meta = await readUpdateMeta(app);
  meta.history = meta.history.filter((item) => item.version !== version);
  if (meta.latest?.version === version) {
    meta.latest =
      [...meta.history].sort((a, b) =>
        compareVersions(b.version, a.version),
      )[0] ?? null;
  }
  await writeUpdateMeta(meta);
  await redisCommand(["DEL", fileKey(app, version)]).catch(() => null);
  return meta;
}

/** 生成给客户端看的清单 */
export function buildManifest(
  meta: UpdateMeta,
  origin: string,
): UpdateManifest | null {
  if (!meta.latest) return null;
  const path = `/api/updates/${meta.app}/${meta.latest.version}`;
  return {
    ...meta.latest,
    app: meta.app,
    path,
    url: `${origin.replace(/\/+$/, "")}${path}`,
  };
}
