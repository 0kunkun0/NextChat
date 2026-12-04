import { NextRequest, NextResponse } from "next/server";

import {
  hashPassword,
  isPasswordAcceptable,
} from "@/app/utils/server/password";
import { dayKey } from "@/app/utils/server/quota";
import {
  clampLimit,
  normalizeUsername,
  readUsersDb,
  writeUsersDb,
  type UserRecord,
} from "@/app/utils/server/users-db";

export const runtime = "nodejs";

/**
 * 远程管理接口（给命令行工具用）。
 *
 * 鉴权：请求头 `x-remote-token`（或 `Authorization: Bearer <token>`）
 * 必须等于环境变量 `REMOTE_CTRL_TOKEN`，否则 403。
 *
 * 请求体：`{ "op": "...", ... }`
 *   list                       → 列出用户（不含哈希）
 *   add        {username,password,dailyTokenLimit,note}
 *   set-limit  {username,dailyTokenLimit}
 *   set-password {username,password}
 *   enable / disable {username}
 *   remove     {username}
 *   usage      → 今天的用量列表
 *   reset-usage {username?}    → 清掉某个用户（或全部）的当天用量
 */

function tokenFromRequest(req: NextRequest): string {
  const direct = req.headers.get("x-remote-token");
  if (direct) return direct.trim();

  const auth = req.headers.get("authorization") ?? "";
  return auth.replace(/^Bearer\s+/i, "").trim();
}

function authorized(req: NextRequest): boolean {
  const expected = (process.env.REMOTE_CTRL_TOKEN ?? "").trim();
  if (!expected) return false;
  return tokenFromRequest(req) === expected;
}

function forbidden() {
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

function publicUser(user: UserRecord) {
  return {
    username: user.username,
    dailyTokenLimit: user.dailyTokenLimit,
    disabled: user.disabled === true,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    note: user.note,
  };
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return forbidden();

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid-body" }, { status: 400 });
  }

  const op = String(body?.op ?? "").trim();
  if (!op) return NextResponse.json({ error: "missing-op" }, { status: 400 });

  let db;
  try {
    db = await readUsersDb();
  } catch (e) {
    console.error("[Remote] failed to read users db", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }

  const now = Date.now();

  switch (op) {
    case "list": {
      return NextResponse.json({
        users: Object.values(db.users).map(publicUser),
        day: dayKey(now),
      });
    }

    case "usage": {
      return NextResponse.json({
        day: dayKey(now),
        usage: Object.entries(db.usage)
          .filter(([, record]) => record.day === dayKey(now))
          .map(([key, record]) => ({ key, tokens: record.tokens })),
      });
    }

    case "add": {
      const username = normalizeUsername(body?.username);
      const password = String(body?.password ?? "");
      if (!username) {
        return NextResponse.json(
          { error: "invalid-username" },
          { status: 400 },
        );
      }
      if (!isPasswordAcceptable(password)) {
        return NextResponse.json(
          { error: "invalid-password" },
          { status: 400 },
        );
      }
      if (db.users[username]) {
        return NextResponse.json({ error: "user-exists" }, { status: 409 });
      }

      const { salt, passHash } = await hashPassword(password);
      db.users[username] = {
        username,
        salt,
        passHash,
        dailyTokenLimit: clampLimit(
          body?.dailyTokenLimit === undefined ? -1 : body.dailyTokenLimit,
        ),
        createdAt: now,
        updatedAt: now,
        note: typeof body?.note === "string" ? body.note : undefined,
      };
      await writeUsersDb(db);
      return NextResponse.json({
        ok: true,
        user: publicUser(db.users[username]),
      });
    }

    case "set-limit": {
      const username = normalizeUsername(body?.username);
      const user = username ? db.users[username] : undefined;
      if (!user)
        return NextResponse.json({ error: "no-such-user" }, { status: 404 });

      user.dailyTokenLimit = clampLimit(body?.dailyTokenLimit);
      user.updatedAt = now;
      await writeUsersDb(db);
      return NextResponse.json({ ok: true, user: publicUser(user) });
    }

    case "set-password": {
      const username = normalizeUsername(body?.username);
      const password = String(body?.password ?? "");
      const user = username ? db.users[username] : undefined;
      if (!user)
        return NextResponse.json({ error: "no-such-user" }, { status: 404 });
      if (!isPasswordAcceptable(password)) {
        return NextResponse.json(
          { error: "invalid-password" },
          { status: 400 },
        );
      }

      const { salt, passHash } = await hashPassword(password);
      user.salt = salt;
      user.passHash = passHash;
      user.updatedAt = now;
      await writeUsersDb(db);
      return NextResponse.json({ ok: true });
    }

    case "enable":
    case "disable": {
      const username = normalizeUsername(body?.username);
      const user = username ? db.users[username] : undefined;
      if (!user)
        return NextResponse.json({ error: "no-such-user" }, { status: 404 });

      user.disabled = op === "disable";
      user.updatedAt = now;
      await writeUsersDb(db);
      return NextResponse.json({ ok: true, user: publicUser(user) });
    }

    case "remove": {
      const username = normalizeUsername(body?.username);
      if (!username || !db.users[username]) {
        return NextResponse.json({ error: "no-such-user" }, { status: 404 });
      }
      delete db.users[username];
      delete db.usage[`user:${username}`];
      await writeUsersDb(db);
      return NextResponse.json({ ok: true });
    }

    case "reset-usage": {
      const username = normalizeUsername(body?.username);
      if (username) {
        delete db.usage[`user:${username}`];
      } else {
        for (const key of Object.keys(db.usage)) {
          if (key.startsWith("user:")) delete db.usage[key];
        }
      }
      await writeUsersDb(db);
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: "unknown-op" }, { status: 400 });
  }
}
