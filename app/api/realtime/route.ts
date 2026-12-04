import { NextRequest, NextResponse } from "next/server";

import {
  buildRealtimeMessage,
  mergeRealtimeMessages,
  newAttachmentId,
  parseRealtimeMessage,
  realtimeFileKey,
  redisCommand,
  REALTIME_LIST_KEY,
  REALTIME_MAX_MESSAGES,
  resolveRealtimeUser,
} from "@/app/utils/server/realtime";

export const runtime = "nodejs";

/**
 * 用户实时聊天（不经过 LLM）。
 *
 * GET  /api/realtime?limit=100   拉最近消息（需要登录）
 * POST /api/realtime              发消息 / 传附件（需要登录）
 *
 * 存储用服务端 Upstash 的 Redis List（LPUSH / LRANGE），
 * 附件内容单独存 `nextchat-rt-file:<id>`，避免把大段 base64 塞进列表里。
 */

export async function GET(req: NextRequest) {
  const user = await resolveRealtimeUser(req);
  if (!user) {
    return NextResponse.json({ error: "login-required" }, { status: 401 });
  }

  const requested = Number(req.nextUrl.searchParams.get("limit"));
  const limit = Math.min(
    REALTIME_MAX_MESSAGES,
    Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 80),
  );

  try {
    // LPUSH 进来的顺序是「最新在前」，读出来翻转成时间升序
    const raw = await redisCommand(["LRANGE", REALTIME_LIST_KEY, 0, limit - 1]);
    const messages = Array.isArray(raw)
      ? mergeRealtimeMessages(
          (raw as unknown[])
            .map(parseRealtimeMessage)
            .filter((item): item is NonNullable<typeof item> => !!item),
        )
      : [];

    return NextResponse.json({ messages, username: user.username });
  } catch (e) {
    console.error("[Realtime] failed to read", e);
    return NextResponse.json(
      { error: "storage-unavailable", messages: [] },
      { status: 503 },
    );
  }
}

export async function POST(req: NextRequest) {
  const user = await resolveRealtimeUser(req);
  if (!user) {
    return NextResponse.json({ error: "login-required" }, { status: 401 });
  }

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid-body" }, { status: 400 });
  }

  try {
    // 附件：内容存单独的 key，消息里只放元信息（下载时再取）
    const files: Array<{
      id: string;
      name: string;
      mime: string;
      size: number;
    }> = [];
    const attachments = Array.isArray(body?.fileAttachments)
      ? body.fileAttachments.slice(0, 3)
      : [];

    for (const item of attachments) {
      if (!item || typeof item.data !== "string") continue;
      if (item.data.length > 2_000_000) {
        return NextResponse.json(
          { error: "attachment-too-large" },
          { status: 413 },
        );
      }
      const id = newAttachmentId();
      await redisCommand(["SET", realtimeFileKey(id), item.data]);
      files.push({
        id,
        name: String(item.name ?? "file").slice(0, 120),
        mime: String(item.mime ?? "application/octet-stream").slice(0, 120),
        size: Number(item.size) || 0,
      });
    }

    const built = buildRealtimeMessage({
      author: user.username,
      content: body?.content,
      images: body?.images,
      files,
    });

    if (!built.ok) {
      const status = built.error === "content-too-long" ? 413 : 400;
      return NextResponse.json({ error: built.error }, { status });
    }

    await redisCommand([
      "LPUSH",
      REALTIME_LIST_KEY,
      JSON.stringify(built.message),
    ]);
    // 只留最近 200 条（避免无限增长）
    await redisCommand([
      "LTRIM",
      REALTIME_LIST_KEY,
      0,
      REALTIME_MAX_MESSAGES - 1,
    ]);

    return NextResponse.json({ ok: true, message: built.message });
  } catch (e) {
    console.error("[Realtime] failed to send", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }
}

export const dynamic = "force-dynamic";
