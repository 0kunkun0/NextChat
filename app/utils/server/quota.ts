import {
  clampLimit,
  DEFAULT_TZ_OFFSET_MINUTES,
  type UserRecord,
  type UsersDb,
} from "./users-db";

// 限额校验在 users-db 里，这里转出一次，调用方不用同时 import 两个模块
export { clampLimit } from "./users-db";

/**
 * 每日 token 配额。
 *
 * 规则（按需求）：
 *   - 只填了访问密码（未登录）：**每 IP 每天 1000 token**（`ANON_DAILY_TOKENS` 可覆盖）；
 *   - 登录账号：按 `dailyTokenLimit`（-1 表示无限，范围 -1 ~ 1e8）；
 *   - 检查时机：**每次发给模型之前**检查当天已用量是否已经超限，
 *     而不是等某次生成超了才截断（也就是“先欠着，下次不许用”）。
 *
 * 自然日按 UTC+8（服务端固定用 +8，避免服务器时区不同导致额度重置时间漂移）。
 */

export const ANON_DAILY_TOKENS_DEFAULT = 1000;

/** 一天的长度 */
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** 当前自然日（按给定时区，默认 UTC+8）：YYYY-MM-DD */
export function dayKey(
  now = Date.now(),
  offsetMinutes = DEFAULT_TZ_OFFSET_MINUTES,
): string {
  return new Date(now + offsetMinutes * MINUTE_MS).toISOString().slice(0, 10);
}

/** 距离下一次额度重置（给定时区的零点）还有多少毫秒 */
export function msUntilReset(
  now = Date.now(),
  offsetMinutes = DEFAULT_TZ_OFFSET_MINUTES,
): number {
  const shifted = now + offsetMinutes * MINUTE_MS;
  const nextDayStart = Math.floor(shifted / DAY_MS) * DAY_MS + DAY_MS;
  return nextDayStart - shifted;
}

export function anonDailyTokens(): number {
  const raw = Number(process.env.ANON_DAILY_TOKENS);
  if (!Number.isFinite(raw) || raw < 0) return ANON_DAILY_TOKENS_DEFAULT;
  return Math.floor(raw);
}

/** 配额计算所需的输入 */
export type QuotaPrincipal = {
  /** 已登录用户名（未登录为空） */
  username?: string;
  /** 客户端 IP（未登录时用它区分额度） */
  ip?: string;
};

export type QuotaState = {
  /** 当天限额（-1 = 无限） */
  limit: number;
  /** 当天已用 */
  used: number;
  /** 还能用多少（无限为 -1） */
  remaining: number;
  /** 今天是否已经不能再用 */
  blocked: boolean;
  /** 额度归属的 key（写进 usage 表的键） */
  usageKey: string;
  day: string;
  /** 重置时间点（毫秒时间戳） */
  resetAt: number;
};

/** usage 表里这条记录属于谁 */
export function usageKeyFor(principal: QuotaPrincipal): string {
  if (principal.username) return `user:${principal.username}`;
  return `ip:${principal.ip || "unknown"}`;
}

/**
 * 计算配额状态（纯函数，不写库）。
 * @param db 用户库（用来读限额与已用量）
 * @param principal 当前身份
 * @param now 当前时间
 */
export function computeQuota(
  db: UsersDb,
  principal: QuotaPrincipal,
  now = Date.now(),
): QuotaState {
  const offsetMinutes = db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES;
  const day = dayKey(now, offsetMinutes);
  const usageKey = usageKeyFor(principal);

  const user = principal.username ? db.users[principal.username] : undefined;
  const limit = principal.username
    ? clampLimit(user?.dailyTokenLimit ?? 0)
    : anonDailyTokens();

  const record = db.usage[usageKey];
  const used = record && record.day === day ? Math.max(0, record.tokens) : 0;

  const unlimited = limit === -1;
  const blocked = !unlimited && used >= limit;

  return {
    limit,
    used,
    remaining: unlimited ? -1 : Math.max(0, limit - used),
    blocked,
    usageKey,
    day,
    resetAt: now + msUntilReset(now, offsetMinutes),
  };
}

/**
 * 把一次请求的 token 用量记进库（就地修改，调用方随后写库）。
 * 跨天自动归零。
 */
export function addUsage(
  db: UsersDb,
  principal: QuotaPrincipal,
  tokens: number,
  now = Date.now(),
): void {
  const amount = Math.max(0, Math.floor(tokens));
  if (amount === 0) return;

  const day = dayKey(now, db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES);
  const key = usageKeyFor(principal);
  const record = db.usage[key];

  if (!record || record.day !== day) {
    db.usage[key] = { day, tokens: amount };
    return;
  }
  db.usage[key] = { day, tokens: record.tokens + amount };
}

/** 当天是否还能用（服务端每次转发前调用） */
export function isAllowed(
  db: UsersDb,
  principal: QuotaPrincipal,
  now = Date.now(),
) {
  return !computeQuota(db, principal, now).blocked;
}

/** 用户是否可登录（存在、未禁用、有密码） */
export function canLogin(user: UserRecord | undefined): boolean {
  return !!user && !user.disabled && !!user.passHash && !!user.salt;
}
