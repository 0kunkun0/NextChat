import { NextRequest, NextResponse } from "next/server";

import { canLogin, computeQuota } from "@/app/utils/server/quota";
import { normalizeLevel } from "@/app/utils/server/users-db";
import { readSessionCookie, verifySession } from "@/app/utils/server/session";
import { readUsersDb } from "@/app/utils/server/users-db";

export const runtime = "nodejs";

/**
 * 当前身份 + 当天配额（前端启动 / 每次发送前刷新用）。
 *
 * 未登录时返回匿名额度（按 IP 计算），但**不暴露 IP**。
 */
export async function GET(req: NextRequest) {
  const token = readSessionCookie(req.headers.get("cookie"));
  const session = await verifySession(token);

  const ip = clientIp(req);

  let db;
  try {
    db = await readUsersDb();
  } catch (e) {
    console.error("[Auth] failed to read users db", e);
    return NextResponse.json(
      { storageUnavailable: true, username: null },
      { status: 200 },
    );
  }

  if (session?.u && canLogin(db.users[session.u])) {
    const quota = computeQuota(db, { username: session.u });
    return NextResponse.json({
      username: session.u,
      anonymous: false,
      // 账号级别：同步设置里用来锁定备份名 / 判定能不能用服务端库
      level: normalizeLevel(db.users[session.u].level),
      limit: quota.limit,
      used: quota.used,
      remaining: quota.remaining,
      blocked: quota.blocked,
      day: quota.day,
      resetAt: quota.resetAt,
    });
  }

  const quota = computeQuota(db, { ip });
  return NextResponse.json({
    username: null,
    anonymous: true,
    level: null,
    limit: quota.limit,
    used: quota.used,
    remaining: quota.remaining,
    blocked: quota.blocked,
    day: quota.day,
    resetAt: quota.resetAt,
  });
}

/** 从请求头里取客户端 IP（和现有 auth.ts 的逻辑保持一致） */
function clientIp(req: NextRequest): string {
  const real = req.headers.get("x-real-ip");
  const forwarded = req.headers.get("x-forwarded-for");
  const ip =
    (req as any).ip ?? real ?? (forwarded ? forwarded.split(",")[0] : "");
  return String(ip ?? "").trim() || "unknown";
}
