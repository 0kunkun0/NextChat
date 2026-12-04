import { NextRequest, NextResponse } from "next/server";

import { evaluateSyncAccess } from "@/app/utils/server/sync-access";
import { readSessionCookie, verifySession } from "@/app/utils/server/session";
import { normalizeLevel, readUsersDb } from "@/app/utils/server/users-db";

export const runtime = "nodejs";

/**
 * 每次同步前由客户端调用：把「备份名 + Upstash 地址」发上来，
 * 由服务端按账号级别判定能不能用。
 *
 * - 级别 1：随便用；
 * - 级别 2：备份名必须等于账号名（返回 backupName 让客户端锁定输入框）；
 * - 级别 3：地址必填，且不能等于服务端 `UPSTASH_URL`（这里做真实比对）。
 *
 * 没登录（只用访问密码）时不做限制，保持老行为。
 */
export async function POST(req: NextRequest) {
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid-body" }, { status: 400 });
  }

  const token = readSessionCookie(req.headers.get("cookie"));
  const session = await verifySession(token);
  if (!session?.u) {
    return NextResponse.json({ ok: true, level: null, anonymous: true });
  }

  let db;
  try {
    db = await readUsersDb();
  } catch (e) {
    console.error("[Sync] failed to read users db", e);
    // 存储挂了不要卡住同步，交给客户端继续（并打日志）
    return NextResponse.json({ ok: true, level: null, degraded: true });
  }

  const user = db.users[session.u];
  if (!user || user.disabled) {
    return NextResponse.json(
      { ok: false, code: "no-such-user", message: "账号不存在或已被禁用" },
      { status: 403 },
    );
  }

  const level = normalizeLevel(user.level);
  const result = evaluateSyncAccess({
    level,
    account: user.username,
    backupName: String(body?.backupName ?? ""),
    endpoint: String(body?.endpoint ?? ""),
    serverUrl: (process.env.UPSTASH_URL ?? "").trim(),
  });

  const payload = {
    ok: result.ok,
    level,
    code: result.code,
    message: result.message,
    backupName: result.backupName,
  };

  return NextResponse.json(payload, { status: result.ok ? 200 : 403 });
}
