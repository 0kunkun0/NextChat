import { NextRequest, NextResponse } from "next/server";

import { executeConsoleCommand } from "@/app/utils/server/console";
import {
  readSessionCookie,
  signSession,
  verifySession,
} from "@/app/utils/server/session";
import { readUsersDb, writeUsersDb } from "@/app/utils/server/users-db";

export const runtime = "nodejs";

/**
 * 管理控制台的执行入口。Web 控制台和命令行工具共用这一个接口。
 *
 * 请求：`POST { "line": "list user" }`
 *   - 鉴权：`Authorization: Bearer <consoleToken>`（由 `login` 命令返回）
 *   - 也接受浏览器 cookie（网页里登录过的话）
 *
 * 响应：`{ lines, token?, user?, role?, changed?, download?, clear? }`
 */

type Body = { line?: string };

async function readDb() {
  try {
    return await readUsersDb();
  } catch (e) {
    console.error("[Console] failed to read users db", e);
    return null;
  }
}

/** 从请求头里取客户端 IP（登录记录用） */
function clientIp(req: NextRequest): string {
  const real = req.headers.get("x-real-ip");
  const forwarded = req.headers.get("x-forwarded-for");
  return (
    String(real ?? (forwarded ? forwarded.split(",")[0] : "")).trim() ||
    "unknown"
  );
}

function unauthorized() {
  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

async function resolvePrincipal(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "").trim();
  const token = bearer || readSessionCookie(req.headers.get("cookie")) || "";

  const session = await verifySession(token);
  if (!session?.u) return null;
  return {
    username: session.u,
    role: (session.r === "admin" ? "admin" : "user") as "admin" | "user",
  };
}

export async function POST(req: NextRequest) {
  let body: Body | null = null;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "invalid-body" }, { status: 400 });
  }

  const line = String(body?.line ?? "");
  if (!line.trim()) {
    return NextResponse.json({ lines: [] });
  }

  const db = await readDb();
  if (!db) {
    return NextResponse.json(
      {
        lines: [
          "错误：服务端没有配置用户系统（需要 UPSTASH_URL / UPSTASH_TOKEN / AUTH_SECRET）",
        ],
      },
      { status: 200 },
    );
  }

  // 「init」在还没有用户时不需要登录，其它命令按需鉴权
  const principal = await resolvePrincipal(req);

  try {
    const result = await executeConsoleCommand(line, db, principal, {
      save: async (next) => {
        await writeUsersDb(next);
      },
      signToken: async (username, role) =>
        signSession(username, Date.now(), role),
    });
    return NextResponse.json(result);
  } catch (e) {
    console.error("[Console] command failed", e);
    return NextResponse.json(
      { lines: [`错误：执行失败（${(e as Error)?.message ?? "unknown"}）`] },
      { status: 200 },
    );
  }
}

/** 给网页控制台探活 / 显示是否已初始化 */
export async function GET(req: NextRequest) {
  const db = await readDb();
  if (!db) {
    return NextResponse.json({
      configured: false,
      initialized: false,
      userCount: 0,
    });
  }
  const principal = await resolvePrincipal(req);
  return NextResponse.json({
    configured: true,
    initialized: Object.keys(db.users).length > 0,
    userCount: Object.keys(db.users).length,
    user: principal?.username ?? null,
    role: principal?.role ?? null,
  });
}
