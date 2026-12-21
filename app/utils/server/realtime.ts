import { readSessionCookie, verifySession } from "./session";
import { readUsersDb, usersDbConfig } from "./users-db";
import type { NextRequest } from "next/server";

/**
 * 用户之间的实时聊天（分享经验 / 发公告，不经过 LLM）。
 *
 * 存储：服务端的 Upstash，用一个 Redis **List**：
 *   `nextchat-realtime`  LPUSH 新消息（index 0 = 最新），LRANGE 读最近 N 条
 *   `nextchat-rt-file:<id>`  附件内容（base64）
 * 用 LPUSH 而不是「读-改-写 JSON」是为了避免多个人同时发言时互相覆盖。
 *
 * 这里只放纯函数和通用的读写工具，路由在 `app/api/realtime`。
 */

export const REALTIME_LIST_KEY = "nextchat-realtime";
export const REALTIME_FILE_PREFIX = "nextchat-rt-file";
/** 最多保留多少条（也是单次读取上限） */
export const REALTIME_MAX_MESSAGES = 200;
/** 单条文本上限 */
export const MAX_CONTENT_CHARS = 5000;
/** 单张图片 / 附件的 base64 上限（约 1.5MB 原始数据） */
export const MAX_ATTACHMENT_BASE64 = 2_000_000;
/** 一条消息最多几个附件 */
export const MAX_ATTACHMENTS = 3;

export type RealtimeFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
};

export type RealtimeMessage = {
  id: string;
  author: string;
  /** 文本内容（Markdown） */
  content: string;
  /**
   * 图片：新消息存的是 `/api/realtime/image/<id>` 这种 URL（base64 在单独的 key 里），
   * 老消息可能还是内联的 data URL。
   */
  images?: string[];
  /** 文件附件（内容另存 key） */
  files?: RealtimeFile[];
  createdAt: number;
  /** 列表接口里被剥掉的内联图片数量（客户端之后再单独取） */
  hiddenImages?: number;
};

export const REALTIME_IMAGE_PREFIX = "nextchat-rt-image";

export function realtimeImageKey(id: string): string {
  return `${REALTIME_IMAGE_PREFIX}:${id}`;
}

/**
 * 把内联 data URL 图片拆成独立 key，返回可直接渲染的 URL 列表。
 *
 * 以前图片 base64 直接塞在消息 JSON 里：拉 100 条历史动辄几 MB，
 * 手机弱网首屏要卡好几秒。现在列表里只有 URL，浏览器自己懒加载。
 */
export async function storeRealtimeImages(images: unknown): Promise<string[]> {
  if (!Array.isArray(images)) return [];

  const urls: string[] = [];
  for (const item of images) {
    if (typeof item !== "string" || !item.startsWith("data:")) {
      // 已经是 URL 的直接保留
      if (typeof item === "string" && item.startsWith("/")) urls.push(item);
      continue;
    }
    const id = newAttachmentId();
    await redisCommand(["SET", realtimeImageKey(id), item]);
    urls.push(`/api/realtime/image/${id}`);
  }
  return urls;
}

export async function readRealtimeImage(id: string): Promise<string | null> {
  const value = await redisCommand(["GET", realtimeImageKey(id)]);
  return typeof value === "string" && value.startsWith("data:") ? value : null;
}

/**
 * 列表响应里剥掉老消息的内联图片（只留数量），避免首屏传输几 MB。
 */
export function stripInlineImages(message: RealtimeMessage): RealtimeMessage {
  const images = message.images ?? [];
  const inline = images.filter((item) => item.startsWith("data:"));
  if (inline.length === 0) return message;

  const keep = images.filter((item) => !item.startsWith("data:"));
  return {
    ...message,
    images: keep,
    hiddenImages: (message.hiddenImages ?? 0) + inline.length,
  };
}

/**
 * 取「比 before 更早的最近 limit 条」（messages 需按时间升序）。
 * before 为空表示取最新的。
 */
export function takeMessagesBefore(
  messages: RealtimeMessage[],
  before: number | null,
  limit: number,
): RealtimeMessage[] {
  const filtered =
    before === null
      ? messages
      : messages.filter((message) => message.createdAt < before);
  return filtered.slice(Math.max(0, filtered.length - limit));
}

export type RealtimeAuth = { username: string };

/**
 * 用户库的短缓存。
 *
 * 实时聊天每发一条就要确认「这个账号还在吗」，而读一次用户库是整库 GET。
 * 缓存 15 秒：既能挡住被删/被禁用的账号（最多延迟 15s），
 * 又不会让连发几条消息时反复走网络。
 */
let userDbCache: {
  at: number;
  users: Record<string, { username: string; disabled?: boolean }>;
} | null = null;
const USER_DB_CACHE_MS = 15_000;

async function readUsersCached() {
  const now = Date.now();
  if (userDbCache && now - userDbCache.at < USER_DB_CACHE_MS) {
    return userDbCache.users;
  }

  const db = await readUsersDb();
  userDbCache = { at: now, users: db.users };
  return db.users;
}

/**
 * 校验登录态。实时聊天必须登录账号才能用（用户要求）。
 * 返回 null 表示未登录。
 */
export async function resolveRealtimeUser(
  req: NextRequest,
): Promise<RealtimeAuth | null> {
  const session = await verifySession(
    readSessionCookie(req.headers.get("cookie")),
  );
  if (!session?.u) return null;

  try {
    const users = await readUsersCached();
    const user = users[session.u];
    if (!user || user.disabled) return null;
    return { username: user.username };
  } catch (e) {
    console.warn("[Realtime] failed to read users db", e);
    // 存储异常时按会话放行，避免聊天完全不可用
    return { username: session.u };
  }
}

function randomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 生成一条待写入的消息（只保留认识的字段，超长直接拒绝） */
export function buildRealtimeMessage(input: {
  author: string;
  content: unknown;
  images?: unknown;
  files?: unknown;
  now?: number;
}): { ok: true; message: RealtimeMessage } | { ok: false; error: string } {
  const content = String(input.content ?? "").trim();
  const images = Array.isArray(input.images)
    ? input.images.filter((item): item is string => typeof item === "string")
    : [];
  const files = Array.isArray(input.files)
    ? input.files.filter(
        (item): item is RealtimeFile =>
          !!item &&
          typeof item === "object" &&
          typeof (item as any).name === "string" &&
          typeof (item as any).id === "string",
      )
    : [];

  if (!content && images.length === 0 && files.length === 0) {
    return { ok: false, error: "empty-message" };
  }
  if (content.length > MAX_CONTENT_CHARS) {
    return { ok: false, error: "content-too-long" };
  }
  if (images.length + files.length > MAX_ATTACHMENTS) {
    return { ok: false, error: "too-many-attachments" };
  }
  for (const image of images) {
    const isDataUrl = image.startsWith("data:image/");
    // storeRealtimeImages 会把 data URL 拆成 `/api/realtime/image/<id>` 再入库，
    // 所以这里除了 data URL，还要认这种已入库的 URL 形态。
    const isStoredUrl = image.startsWith("/api/realtime/image/");
    if (!isDataUrl && !isStoredUrl) {
      return { ok: false, error: "invalid-image" };
    }
    if (isDataUrl && image.length > MAX_ATTACHMENT_BASE64) {
      return { ok: false, error: "attachment-too-large" };
    }
  }

  const now = input.now ?? Date.now();
  return {
    ok: true,
    message: {
      id: randomId(),
      author: input.author,
      content,
      ...(images.length ? { images } : {}),
      ...(files.length
        ? {
            files: files.slice(0, MAX_ATTACHMENTS).map((file) => ({
              id: String(file.id),
              name: String(file.name).slice(0, 120),
              mime: String(file.mime ?? "application/octet-stream").slice(
                0,
                120,
              ),
              size: Math.max(0, Math.floor(Number(file.size) || 0)),
            })),
          }
        : {}),
      createdAt: now,
    },
  };
}

/** 容错解析（别人可能手改过数据 / 旧版本） */
export function parseRealtimeMessage(raw: unknown): RealtimeMessage | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const message = parsed as RealtimeMessage;
    if (
      !message.id ||
      !message.author ||
      typeof message.createdAt !== "number"
    ) {
      return null;
    }
    return {
      id: String(message.id),
      author: String(message.author),
      content: String(message.content ?? ""),
      images: Array.isArray(message.images)
        ? message.images.filter((item) => typeof item === "string")
        : undefined,
      files: Array.isArray(message.files)
        ? message.files.filter((file) => file && file.id && file.name)
        : undefined,
      createdAt: Number(message.createdAt),
    };
  } catch {
    return null;
  }
}

/** 合并两批消息：按 id 去重，按时间升序 */
export function mergeRealtimeMessages(
  ...batches: RealtimeMessage[][]
): RealtimeMessage[] {
  const map = new Map<string, RealtimeMessage>();
  for (const batch of batches) {
    for (const message of batch) {
      if (!message?.id) continue;
      const existing = map.get(message.id);
      // 后到的覆盖（内容可能被补全，例如图片加载完）
      if (!existing || message.createdAt >= existing.createdAt) {
        map.set(message.id, message);
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => a.createdAt - b.createdAt);
}

/** 只保留最近 N 条 */
export function trimMessages(
  messages: RealtimeMessage[],
  limit = REALTIME_MAX_MESSAGES,
): RealtimeMessage[] {
  if (messages.length <= limit) return messages;
  return messages.slice(messages.length - limit);
}

/** 直接给 Upstash 发一条 Redis 命令（REST 的 JSON 数组格式） */
export async function redisCommand(args: (string | number)[]): Promise<any> {
  const config = usersDbConfig();
  if (!config) throw new Error("UPSTASH_NOT_CONFIGURED");

  const res = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    cache: "no-store",
  });

  if (!res.ok) throw new Error(`UPSTASH_${res.status}`);
  const body = (await res.json().catch(() => null)) as any;
  return body?.result ?? null;
}

/**
 * 一次请求跑多条命令（Upstash REST 的 /pipeline）。
 *
 * 发消息时「LPUSH + LTRIM」以前是两次串行往返 —— 弱网下多出来的那一次
 * 就够用户感觉"点了半天才发出去"。合并成一次能砍掉一半延迟。
 */
export async function redisPipeline(
  commands: (string | number)[][],
): Promise<any[]> {
  if (commands.length === 0) return [];

  const config = usersDbConfig();
  if (!config) throw new Error("UPSTASH_NOT_CONFIGURED");

  const res = await fetch(`${config.url}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commands),
    cache: "no-store",
  });

  if (!res.ok) throw new Error(`UPSTASH_PIPELINE_${res.status}`);
  const body = (await res.json().catch(() => null)) as any;
  return Array.isArray(body) ? body : [];
}

/** 清理参数：只能 1 ~ 999999 分钟 */
export const MIN_CLEANUP_MINUTES = 1;
export const MAX_CLEANUP_MINUTES = 999999;

export function parseCleanupMinutes(input: unknown): number | null {
  const value = Number(String(input ?? "").trim());
  if (!Number.isInteger(value)) return null;
  if (value < MIN_CLEANUP_MINUTES || value > MAX_CLEANUP_MINUTES) return null;
  return value;
}

/** 按时间把消息分成「保留」和「要删」两组（纯函数，便于单测） */
export function partitionByAge(
  messages: RealtimeMessage[],
  minutes: number,
  now = Date.now(),
): { keep: RealtimeMessage[]; remove: RealtimeMessage[] } {
  const cutoff = now - minutes * 60 * 1000;
  const keep: RealtimeMessage[] = [];
  const remove: RealtimeMessage[] = [];
  for (const message of messages) {
    if (message.createdAt >= cutoff) keep.push(message);
    else remove.push(message);
  }
  return { keep, remove };
}

/**
 * 清理 X 分钟之前的消息，并删除它们用到的附件。
 * 只有管理员能触发（见 console 命令 `set realtime save X`）。
 */
export async function cleanupRealtime(
  minutes: number,
  now = Date.now(),
): Promise<{ removedMessages: number; removedFiles: number; kept: number }> {
  const raw = await redisCommand(["LRANGE", REALTIME_LIST_KEY, 0, -1]);
  const messages = Array.isArray(raw)
    ? (raw as unknown[])
        .map(parseRealtimeMessage)
        .filter((item): item is RealtimeMessage => !!item)
    : [];

  // LRANGE 给的是「最新在前」，重写时要保持这个顺序
  const { keep, remove } = partitionByAge(messages, minutes, now);

  let removedFiles = 0;
  for (const message of remove) {
    for (const file of message.files ?? []) {
      try {
        await redisCommand(["DEL", realtimeFileKey(file.id)]);
        removedFiles += 1;
      } catch (e) {
        console.warn("[Realtime] failed to delete file", file.id, e);
      }
    }
  }

  if (remove.length > 0) {
    await redisCommand(["DEL", REALTIME_LIST_KEY]);
    // 从旧到新 LPUSH，最终 index 0 依然是最新
    for (const message of [...keep].reverse()) {
      await redisCommand(["LPUSH", REALTIME_LIST_KEY, JSON.stringify(message)]);
    }
  }

  return {
    removedMessages: remove.length,
    removedFiles,
    kept: keep.length,
  };
}

/** 读最近 N 条消息（时间升序，方便直接打印） */
/**
 * 消息列表的短缓存。
 *
 * SSE 每个在线客户端以前每 2 秒都会 LRANGE 50 条 —— 一天下来就是几百 MB
 * 的 Upstash 流量（免费额度 10GB/月，很容易打满）。现在：
 *   - `getRealtimeLength()`：只读 LLEN（几个字节），2 秒内多客户端共享一次；
 *   - `getRealtimeSnapshot()`：整表 LRANGE 的结果缓存 2 秒，同样共享。
 * 客户端只在自己这次读到“未读数变了”时才真正拉一次列表。
 */
const LIST_CACHE_MS = 2000;
let lengthCache: { at: number; value: number } | null = null;
let snapshotCache: { at: number; messages: RealtimeMessage[] } | null = null;
let cursorCache: {
  at: number;
  value: { length: number; latestAt: number };
} | null = null;

/** 当前消息条数（带 2 秒缓存，多客户端共享） */
export async function getRealtimeLength(): Promise<number> {
  const now = Date.now();
  if (lengthCache && now - lengthCache.at < LIST_CACHE_MS) {
    return lengthCache.value;
  }
  const raw = await redisCommand(["LLEN", REALTIME_LIST_KEY]);
  const value = typeof raw === "number" ? raw : Number(raw) || 0;
  lengthCache = { at: now, value };
  return value;
}

/**
 * 列表长度 + 最新一条时间的「令牌」（LLEN + LINDEX，几十字节）。
 *
 * 轮询只需要知道「有没有新消息」，不需要内容：以前每 30 秒把 15 条消息
 * （几 KB）读回来只为数个数，一天就是几 MB。
 */
export async function getRealtimeCursor(): Promise<{
  length: number;
  latestAt: number;
}> {
  const now = Date.now();
  if (cursorCache && now - cursorCache.at < LIST_CACHE_MS) {
    return cursorCache.value;
  }

  const [lenRaw, headRaw] = await redisPipeline([
    ["LLEN", REALTIME_LIST_KEY],
    ["LINDEX", REALTIME_LIST_KEY, 0],
  ]);
  const length = Number((lenRaw as any)?.result ?? lenRaw) || 0;
  const head =
    (headRaw as any)?.result ?? (typeof headRaw === "string" ? headRaw : null);
  const parsed = typeof head === "string" ? parseRealtimeMessage(head) : null;
  const value = { length, latestAt: parsed?.createdAt ?? 0 };
  cursorCache = { at: now, value };
  return value;
}

/** 最近若干条消息（带 2 秒缓存，多客户端共享） */
export async function getRealtimeSnapshot(
  limit = 50,
): Promise<RealtimeMessage[]> {
  const now = Date.now();
  if (snapshotCache && now - snapshotCache.at < LIST_CACHE_MS) {
    return snapshotCache.messages;
  }
  const messages = await listRealtimeMessages(limit);
  snapshotCache = { at: now, messages };
  return messages;
}

/** 写入消息后清掉缓存，保证自己发完立刻能看到 */
export function invalidateRealtimeCache(): void {
  lengthCache = null;
  snapshotCache = null;
  cursorCache = null;
}

export async function listRealtimeMessages(
  limit = 20,
): Promise<RealtimeMessage[]> {
  const count = Math.min(
    REALTIME_MAX_MESSAGES,
    Math.max(1, Math.floor(limit) || 20),
  );
  const raw = await redisCommand(["LRANGE", REALTIME_LIST_KEY, 0, count - 1]);
  if (!Array.isArray(raw)) return [];

  return mergeRealtimeMessages(
    (raw as unknown[])
      .map(parseRealtimeMessage)
      .filter((item): item is RealtimeMessage => !!item),
  );
}

/** 追加一条消息（LPUSH + 截断），返回最终的消息 */
export async function appendRealtimeMessage(
  message: RealtimeMessage,
): Promise<RealtimeMessage> {
  // LPUSH + 截断合并成一次往返
  await redisPipeline([
    ["LPUSH", REALTIME_LIST_KEY, JSON.stringify(message)],
    ["LTRIM", REALTIME_LIST_KEY, 0, REALTIME_MAX_MESSAGES - 1],
  ]);
  invalidateRealtimeCache();
  return message;
}

export function realtimeFileKey(id: string): string {
  return `${REALTIME_FILE_PREFIX}:${id}`;
}

/** 生成附件 id（也用于 key） */
export function newAttachmentId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
