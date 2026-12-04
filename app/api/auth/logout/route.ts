import { NextResponse } from "next/server";

import { clearSessionCookieHeader } from "@/app/utils/server/session";

export const runtime = "nodejs";

/**
 * 退出登录。
 *
 * 会话是 HMAC 签名的无状态 token，服务端不需要记录，清 cookie 即可。
 * 同时提供 GET 方便在浏览器里直接点开链接退出。
 */
function clear() {
  const res = NextResponse.json({ ok: true });
  res.headers.append("Set-Cookie", clearSessionCookieHeader());
  return res;
}

export async function POST() {
  return clear();
}

export async function GET() {
  return clear();
}
