import { NextRequest, NextResponse } from "next/server";

import {
  buildRealtimeMessage,
  getRealtimeCursor,
  listRealtimeMessages,
  newAttachmentId,
  storeRealtimeImages,
  stripInlineImages,
  takeMessagesBefore,
  realtimeFileKey,
  redisCommand,
  redisPipeline,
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

  /**
   * 首屏只给 15 条，并且**不带图片 base64**：
   * 以前 limit=100 把整段历史（含图片）一起发，弱网下要等好几秒。
   * 往上滚的时候带 before=<最早一条的 createdAt> 再要 15 条。
   */
  const requested = Number(req.nextUrl.searchParams.get("limit"));
  const limit = Math.min(
    REALTIME_MAX_MESSAGES,
    Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 15),
  );
  const beforeParam = req.nextUrl.searchParams.get("before");
  const before = beforeParam ? Number(beforeParam) : NaN;
  const beforeTs = Number.isFinite(before) && before > 0 ? before : null;

  /**
   * 只探不取：`?probe=1` 只回「条数 + 最新时间 + 有没有未读」。
   *
   * 未读红点轮询只需要这几个数字（几十字节），以前却把 15 条消息
   * （几 KB）读回来只为数个数 —— 客户端挂着页面一天就是几 MB。
   */
  if (req.nextUrl.searchParams.get("probe") === "1") {
    const afterParam = Number(req.nextUrl.searchParams.get("after"));
    const after =
      Number.isFinite(afterParam) && afterParam > 0 ? afterParam : 0;
    try {
      const cursor = await getRealtimeCursor();
      return NextResponse.json(
        {
          length: cursor.length,
          latestAt: cursor.latestAt,
          hasNew: cursor.latestAt > after,
        },
        { headers: { "cache-control": "no-store" } },
      );
    } catch (e) {
      console.error("[Realtime] failed to probe", e);
      return NextResponse.json(
        { error: "storage-unavailable" },
        { status: 503 },
      );
    }
  }

  try {
    /**
     * 按需读：以前不管 limit 多少都先把 200 条全读回来，未读轮询每 20 秒
     * 一次就是几万字节的 Upstash 流量。现在从 limit+1 条开始，
     * 只有要翻更早的历史（带 before）时才逐步加倍。
     */
    let readCount = Math.min(REALTIME_MAX_MESSAGES, limit + 1);
    let all = await listRealtimeMessages(readCount);

    while (
      beforeTs !== null &&
      all[0] &&
      all[0].createdAt >= beforeTs &&
      readCount < REALTIME_MAX_MESSAGES
    ) {
      readCount = Math.min(REALTIME_MAX_MESSAGES, readCount * 2);
      all = await listRealtimeMessages(readCount);
    }

    const messages = takeMessagesBefore(all, beforeTs, limit)
      .map(stripInlineImages)
      .filter(Boolean);

    return NextResponse.json({
      messages,
      username: user.username,
      hasMore: all.some((message) =>
        beforeTs === null
          ? message.createdAt < (messages[0]?.createdAt ?? Infinity)
          : message.createdAt < (messages[0]?.createdAt ?? beforeTs),
      ),
    });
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

    // 图片 base64 存到单独 key，消息里只留 URL（列表就轻了）
    const images = await storeRealtimeImages(body?.images);

    const built = buildRealtimeMessage({
      author: user.username,
      content: body?.content,
      images,
      files,
    });

    if (!built.ok) {
      const status = built.error === "content-too-long" ? 413 : 400;
      return NextResponse.json({ error: built.error }, { status });
    }

    // LPUSH + LTRIM 合成一次往返（只留最近 200 条）
    await redisPipeline([
      ["LPUSH", REALTIME_LIST_KEY, JSON.stringify(built.message)],
      ["LTRIM", REALTIME_LIST_KEY, 0, REALTIME_MAX_MESSAGES - 1],
    ]);

    return NextResponse.json({ ok: true, message: built.message });
  } catch (e) {
    console.error("[Realtime] failed to send", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }
}

export const dynamic = "force-dynamic";
