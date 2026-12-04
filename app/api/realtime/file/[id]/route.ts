import { NextRequest, NextResponse } from "next/server";

import {
  realtimeFileKey,
  resolveRealtimeUser,
} from "@/app/utils/server/realtime";
import { usersDbConfig } from "@/app/utils/server/users-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 下载实时聊天里的附件（需要登录）。
 * 内容以 base64 存在 `nextchat-rt-file:<id>`，这里解出来原样返回。
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await resolveRealtimeUser(req);
  if (!user) {
    return NextResponse.json({ error: "login-required" }, { status: 401 });
  }

  const id = String(params.id ?? "").trim();
  if (!/^[a-z0-9]+$/i.test(id)) {
    return NextResponse.json({ error: "invalid-id" }, { status: 400 });
  }

  const config = usersDbConfig();
  if (!config) {
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }

  try {
    const res = await fetch(
      `${config.url}/get/${encodeURIComponent(realtimeFileKey(id))}`,
      {
        headers: { Authorization: `Bearer ${config.token}` },
        cache: "no-store",
      },
    );
    if (!res.ok) {
      return NextResponse.json(
        { error: `upstream-${res.status}` },
        { status: 502 },
      );
    }

    const body = (await res.json().catch(() => null)) as any;
    const raw = body?.result;
    if (typeof raw !== "string" || !raw) {
      return NextResponse.json({ error: "not-found" }, { status: 404 });
    }

    // 存的是 base64（可能带 data: 前缀）
    const base64 = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
    const bytes = Buffer.from(base64, "base64");

    const name = req.nextUrl.searchParams.get("name") || "attachment";
    return new NextResponse(bytes as any, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(
          name,
        )}`,
        "content-length": String(bytes.length),
        "cache-control": "private, max-age=3600",
      },
    });
  } catch (e) {
    console.error("[Realtime] failed to read file", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }
}
