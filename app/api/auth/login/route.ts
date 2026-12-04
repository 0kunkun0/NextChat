import { NextRequest, NextResponse } from "next/server";

import {
  isPasswordAcceptable,
  verifyPassword,
} from "@/app/utils/server/password";
import { canLogin, computeQuota } from "@/app/utils/server/quota";
import {
  sessionCookieHeader,
  signSession,
  readSessionCookie,
  sessionSecretConfigured,
  verifySession,
} from "@/app/utils/server/session";
import {
  normalizeUsername,
  readUsersDb,
  recordLogin,
  writeUsersDb,
} from "@/app/utils/server/users-db";

export const runtime = "nodejs";

/** 从请求头里取客户端 IP（Railway 走 x-forwarded-for） */
function clientIp(req: NextRequest): string {
  const real = req.headers.get("x-real-ip");
  const forwarded = req.headers.get("x-forwarded-for");
  return (
    String(real ?? (forwarded ? forwarded.split(",")[0] : "")).trim() ||
    "unknown"
  );
}

function fail(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * 登录：用户名 + 密码 → 签名会话 cookie。
 *
 * 用户库在 Upstash 的 `nextchat-users` 里（见 utils/server/users-db）。
 */
export async function POST(req: NextRequest) {
  if (!sessionSecretConfigured()) {
    return fail(500, "server-not-configured");
  }

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return fail(400, "invalid-body");
  }

  const username = normalizeUsername(body?.username);
  const password = String(body?.password ?? "");

  if (!username || !isPasswordAcceptable(password)) {
    // 统一提示，不区分「用户不存在」和「密码错」
    return fail(401, "invalid-credentials");
  }

  let db;
  try {
    db = await readUsersDb();
  } catch (e) {
    console.error("[Auth] failed to read users db", e);
    return fail(503, "storage-unavailable");
  }

  const user = db.users[username];
  if (!canLogin(user)) {
    return fail(401, "invalid-credentials");
  }

  const ok = await verifyPassword(password, user.salt, user.passHash);
  if (!ok) {
    return fail(401, "invalid-credentials");
  }

  // 同一把钥匙也用来做「反代 cookie 会话」，顺便保证旧用户不会因为登录丢访问码
  // 带上角色：网页里登录之后，管理控制台可以直接用（不用再输入一次 login）
  const role = user.role === "admin" ? "admin" : "user";
  const token = await signSession(username, Date.now(), role);
  if (!token) return fail(500, "server-not-configured");

  // 记一条登录记录（时间 + IP，只留最近 10 条），账号页 / 控制台都能看到
  recordLogin(user, clientIp(req), "web");
  try {
    await writeUsersDb(db);
  } catch (e) {
    // 记录登录失败不影响登录本身
    console.warn("[Auth] failed to record login", e);
  }

  const quota = computeQuota(db, { username });

  const res = NextResponse.json({
    username,
    level: user.level ?? 2,
    limit: quota.limit,
    used: quota.used,
    remaining: quota.remaining,
    blocked: quota.blocked,
    day: quota.day,
    resetAt: quota.resetAt,
  });
  res.headers.append("Set-Cookie", sessionCookieHeader(token));
  return res;
}

/** GET 用于校验当前 cookie（前端刷新页面时用，顺带返回配额） */
export async function GET(req: NextRequest) {
  const token = readSessionCookie(req.headers.get("cookie"));
  const session = await verifySession(token);
  if (!session) {
    return NextResponse.json({ username: null });
  }

  let db;
  try {
    db = await readUsersDb();
  } catch {
    return NextResponse.json({ username: session.u, storageUnavailable: true });
  }

  const user = db.users[session.u];
  if (!canLogin(user)) {
    return NextResponse.json({ username: null });
  }

  const quota = computeQuota(db, { username: session.u });
  return NextResponse.json({
    username: session.u,
    level: user.level ?? 2,
    limit: quota.limit,
    used: quota.used,
    remaining: quota.remaining,
    blocked: quota.blocked,
    day: quota.day,
    resetAt: quota.resetAt,
  });
}
