import { NextRequest, NextResponse } from "next/server";

import {
  listRealtimeMessages,
  type RealtimeMessage,
} from "@/app/utils/server/realtime";
import { readUsersDb } from "@/app/utils/server/users-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 未登录也能看「管理员公告」：最近一条 admin 发的实时聊天消息。
 *
 * 用途：告诉还没账号的人怎么找管理员要账号 / 改额度。
 * 只返回这一条，不会泄露其它聊天内容。
 */
export async function GET(_req: NextRequest) {
  try {
    const messages = await listRealtimeMessages(50);
    if (messages.length === 0) {
      return NextResponse.json({ message: null });
    }

    // 找出管理员用户名（role === admin）
    const admins = new Set<string>(["admin"]);
    try {
      const db = await readUsersDb();
      for (const user of Object.values(db.users)) {
        if (user.role === "admin" && !user.disabled) admins.add(user.username);
      }
    } catch (e) {
      // 用户库读不到就只按用户名 "admin" 判断
      console.warn("[Realtime] failed to read admins", e);
    }

    const latestAdminMessage: RealtimeMessage | undefined = [...messages]
      .reverse()
      .find((message) => admins.has(message.author));

    return NextResponse.json({
      message: latestAdminMessage ?? null,
    });
  } catch (e) {
    console.error("[Realtime] failed to read announcement", e);
    return NextResponse.json(
      { message: null, error: "storage-unavailable" },
      { status: 200 },
    );
  }
}
