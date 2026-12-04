import { NextRequest } from "next/server";

import { canLogin, computeQuota, type QuotaPrincipal } from "./quota";
import { readSessionCookie, verifySession } from "./session";
import { readUsersDb, usersDbConfig } from "./users-db";

/**
 * 转发给模型之前做的配额检查（edge runtime 也能跑）。
 *
 * 规则：
 *   - 没配置 Upstash / AUTH_SECRET：直接放行（保持老部署可用），只打一次日志；
 *   - 已登录：按账号每日限额；
 *   - 未登录：按 IP 每天 `ANON_DAILY_TOKENS`（默认 1000）。
 *
 * 「检查时机」按需求：**每次发请求前**看当天累计用量是否已经到上限，
 * 到上限就 403，不再继续（而不是等这一条生成超了才截断）。
 */

export const QUOTA_EXCEEDED_CODE = "quota_exceeded";

let warned = false;

export type QuotaGate = {
  principal: QuotaPrincipal;
  /** 是否允许本次请求 */
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
  blocked: boolean;
  day: string;
  resetAt: number;
};

function clientIp(req: NextRequest): string {
  const real = req.headers.get("x-real-ip");
  const forwarded = req.headers.get("x-forwarded-for");
  const ip =
    (req as any).ip ?? real ?? (forwarded ? forwarded.split(",")[0] : "");
  return String(ip ?? "").trim() || "unknown";
}

/** 解析当前请求的身份（cookie 优先，否则按 IP） */
export async function resolvePrincipal(
  req: NextRequest,
): Promise<QuotaPrincipal> {
  const token = readSessionCookie(req.headers.get("cookie"));
  const session = await verifySession(token);
  if (session?.u) return { username: session.u, ip: clientIp(req) };
  return { ip: clientIp(req) };
}

/**
 * @returns null 表示「不限制」（没配置存储/密钥）
 */
export async function checkQuota(req: NextRequest): Promise<QuotaGate | null> {
  if (!usersDbConfig()) {
    if (!warned) {
      warned = true;
      console.warn(
        "[Quota] UPSTASH_URL / UPSTASH_TOKEN 未配置，token 配额不生效",
      );
    }
    return null;
  }

  const principal = await resolvePrincipal(req);

  let db;
  try {
    db = await readUsersDb();
  } catch (e) {
    // 存储挂了不要让整个应用不可用：放行，但记录
    console.warn("[Quota] failed to read users db, allowing request", e);
    return null;
  }

  // 登录态但用户已被删除 / 禁用：按匿名额度算
  if (principal.username && !canLogin(db.users[principal.username])) {
    principal.username = undefined;
  }

  const quota = computeQuota(db, principal);
  return {
    principal,
    allowed: !quota.blocked,
    limit: quota.limit,
    used: quota.used,
    remaining: quota.remaining,
    blocked: quota.blocked,
    day: quota.day,
    resetAt: quota.resetAt,
  };
}

/** 统一格式的 403 响应 */
export function quotaExceededResponse(gate: QuotaGate): Response {
  return new Response(
    JSON.stringify({
      error: {
        message:
          gate.limit === -1
            ? "quota exceeded"
            : `今日额度已用完（${gate.used}/${gate.limit} tokens），明天再来吧`,
        type: QUOTA_EXCEEDED_CODE,
        limit: gate.limit,
        used: gate.used,
        resetAt: gate.resetAt,
      },
    }),
    {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8" },
    },
  );
}
