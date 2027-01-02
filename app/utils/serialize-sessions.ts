/**
 * 聊天 store 的序列化优化。
 *
 * 问题：整个聊天 store 里几十个会话 + 一条超长对话，`JSON.stringify` 一次要
 * 遍历所有消息。流式输出时每 150ms 就要序列化一次，低配机/手机上就是持续
 * 卡顿（用户反馈"加载了长对话之后整个页面很卡"）。
 *
 * 做法：会话对象是不可变的 —— 改一条消息只会换掉**当前会话**的对象引用，
 * 其它会话对象还是原来那个。于是按对象引用缓存每个会话的 JSON，
 * 每次只重新序列化变化的那个，再把结果拼进最终字符串。
 *
 * 存储格式完全不变（还是同一个 JSON），不需要迁移。
 */

const PLACEHOLDER_PREFIX = "__nextchat_session__";

/** 缓存超过这个体积就干脆整体序列化，避免低配机上多占一倍内存 */
export const SESSION_CACHE_MAX_CHARS = 8 * 1024 * 1024;

export type SessionJsonCache = {
  /** session 对象（引用不变 = 内容不变）→ 它的 JSON */
  entries: WeakMap<object, string>;
  /** 缓存里字符串的总长度 */
  chars: number;
};

export function createSessionJsonCache(): SessionJsonCache {
  return { entries: new WeakMap(), chars: 0 };
}

/**
 * 带会话级缓存的序列化。
 *
 * @returns JSON 字符串；结构不符合预期时返回 null（调用方退回普通 stringify）
 */
export function serializeWithSessionCache(
  value: unknown,
  cache: SessionJsonCache,
  maxChars: number = SESSION_CACHE_MAX_CHARS,
): string | null {
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;
  const sessions = record.sessions;
  if (!Array.isArray(sessions)) return null;

  // 先确认所有会话都是对象，否则走普通路径
  for (const session of sessions) {
    if (!session || typeof session !== "object") return null;
  }

  // 缓存太大：清掉重来（宁可多算一次，也不要在手机上多占内存）
  if (cache.chars > maxChars) {
    cache.entries = new WeakMap();
    cache.chars = 0;
  }

  const parts: string[] = [];
  for (const session of sessions) {
    let json = cache.entries.get(session as object);
    if (json === undefined) {
      json = JSON.stringify(session);
      cache.entries.set(session as object, json);
      cache.chars += json.length;
    }
    parts.push(json);
  }

  // 用一个本次唯一的占位符把外层小对象序列化，再把占位符替换成会话 JSON
  const nonce = `${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`;
  const placeholders = sessions.map(
    (_session, index) => `${PLACEHOLDER_PREFIX}${nonce}_${index}__`,
  );

  let outer: string;
  try {
    outer = JSON.stringify({ ...record, sessions: placeholders });
  } catch {
    return null;
  }

  const pattern = new RegExp(`"${PLACEHOLDER_PREFIX}${nonce}_(\\d+)__"`, "g");
  return outer.replace(pattern, (_match, index: string) => {
    return parts[Number(index)] ?? "null";
  });
}
