import { NextRequest, NextResponse } from "next/server";

import {
  readRealtimeImage,
  resolveRealtimeUser,
} from "@/app/utils/server/realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 聊天图片（base64 存独立的 key）。
 *
 * 图片地址带 id、内容不会变 → 可以长缓存，浏览器也会自己懒加载。
 * 需要登录，避免图片被随便爬。
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await resolveRealtimeUser(req);
  if (!user) {
    return new NextResponse("login-required", { status: 401 });
  }

  const id = String(params.id ?? "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!id) return new NextResponse("not-found", { status: 404 });

  try {
    const dataUrl = await readRealtimeImage(id);
    if (!dataUrl) return new NextResponse("not-found", { status: 404 });

    const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
    if (!match) return new NextResponse("not-found", { status: 404 });

    const mime = match[1] || "application/octet-stream";
    const bytes = Buffer.from(match[2], "base64");

    return new NextResponse(bytes as any, {
      status: 200,
      headers: {
        "content-type": mime,
        "content-length": String(bytes.length),
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  } catch (e) {
    console.error("[Realtime] failed to read image", e);
    return new NextResponse("storage-unavailable", { status: 503 });
  }
}
