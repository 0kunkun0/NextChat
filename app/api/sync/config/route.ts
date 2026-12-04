import { NextRequest, NextResponse } from "next/server";

import { readSessionCookie, verifySession } from "@/app/utils/server/session";
import {
  normalizeLevel,
  normalizeSyncConfig,
  readUsersDb,
  writeUsersDb,
} from "@/app/utils/server/users-db";

export const runtime = "nodejs";

/**
 * 账号的云端同步配置（1 级账号专属）。
 *
 * - `GET`：登录后自动拉取（换设备不用重填 Upstash 地址 / 令牌 / 备份名）；
 * - `POST`：上传备份时顺手保存当前配置。
 *
 * 只有 1 级账号可用：2 级备份名被锁死、3 级只能用自己的库，都不需要这份配置。
 */

async function resolveUser(req: NextRequest) {
  const session = await verifySession(
    readSessionCookie(req.headers.get("cookie")),
  );
  if (!session?.u) return { error: "unauthorized" as const };

  let db;
  try {
    db = await readUsersDb();
  } catch (e) {
    console.error("[SyncConfig] failed to read users db", e);
    return { error: "storage-unavailable" as const };
  }

  const user = db.users[session.u];
  if (!user || user.disabled) return { error: "no-such-user" as const };
  return { db, user };
}

export async function GET(req: NextRequest) {
  const resolved = await resolveUser(req);
  if ("error" in resolved) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.error === "unauthorized" ? 401 : 403 },
    );
  }

  const { user } = resolved;
  const level = normalizeLevel(user.level);
  const config = normalizeSyncConfig(user.syncConfig);

  return NextResponse.json({
    level,
    // 2/3 级也告诉前端「该用什么备份名」，但不下发令牌
    backupName: level === 2 ? user.username : config?.backupName ?? "",
    endpoint: level === 1 ? config?.endpoint ?? "" : "",
    token: level === 1 ? config?.token ?? "" : "",
    updatedAt: config?.updatedAt ?? 0,
  });
}

export async function POST(req: NextRequest) {
  const resolved = await resolveUser(req);
  if ("error" in resolved) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.error === "unauthorized" ? 401 : 403 },
    );
  }

  const { db, user } = resolved;
  const level = normalizeLevel(user.level);
  if (level !== 1) {
    return NextResponse.json(
      {
        error: "level-not-allowed",
        message: "只有 1 级账号可以保存自定义同步配置",
      },
      { status: 403 },
    );
  }

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid-body" }, { status: 400 });
  }

  const next = normalizeSyncConfig({
    endpoint: body?.endpoint,
    token: body?.token,
    backupName: body?.backupName,
    updatedAt: Date.now(),
  });

  if (!next) {
    return NextResponse.json({ error: "empty-config" }, { status: 400 });
  }

  user.syncConfig = next;
  user.updatedAt = Date.now();

  try {
    await writeUsersDb(db);
  } catch (e) {
    console.error("[SyncConfig] failed to save", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }

  return NextResponse.json({ ok: true, updatedAt: next.updatedAt });
}
