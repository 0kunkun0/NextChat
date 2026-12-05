import { NextRequest, NextResponse } from "next/server";

import {
  listRealtimeMessages,
  resolveRealtimeUser,
} from "@/app/utils/server/realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 批量取「老消息」里被列表接口剥掉的内联图片。
 *
 * 新消息的图片已经改成 URL（浏览器自己懒加载），这里只服务历史数据：
 * 客户端加载了哪几条，就带 ids 来换哪几条的图片，一次最多 20 条。
 */
export async function GET(req: NextRequest) {
  const user = await resolveRealtimeUser(req);
  if (!user) {
    return NextResponse.json({ error: "login-required" }, { status: 401 });
  }

  const ids = (req.nextUrl.searchParams.get("ids") ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);

  if (ids.length === 0) {
    return NextResponse.json({ images: {} });
  }

  try {
    const messages = await listRealtimeMessages(200);
    const wanted = new Set(ids);
    const images: Record<string, string[]> = {};

    for (const message of messages) {
      if (!wanted.has(message.id)) continue;
      const inline = (message.images ?? []).filter((item) =>
        item.startsWith("data:"),
      );
      if (inline.length > 0) images[message.id] = inline;
    }

    return NextResponse.json({ images });
  } catch (e) {
    console.error("[Realtime] failed to read attachments", e);
    return NextResponse.json({ images: {} }, { status: 503 });
  }
}
