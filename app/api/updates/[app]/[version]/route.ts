import { NextRequest, NextResponse } from "next/server";

import {
  normalizeAppId,
  normalizeVersion,
  readUpdateFile,
} from "@/app/utils/server/updates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 下载某个版本的 APK。
 *
 * 路径里带版本号 → 内容不会再变，可以放心长缓存；
 * 同时用 sha256 当 ETag，客户端回头再要时能拿到 304。
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { app: string; version: string } },
) {
  const app = normalizeAppId(params.app);
  const version = normalizeVersion(params.version);
  if (!app || !version) {
    return NextResponse.json({ error: "invalid-path" }, { status: 400 });
  }

  try {
    const found = await readUpdateFile(app, version);
    if (!found) {
      return NextResponse.json({ error: "not-found" }, { status: 404 });
    }

    const { base64, release } = found;
    const bytes = Buffer.from(base64, "base64");
    const etag = `"${release.sha256}"`;

    if (req.headers.get("if-none-match") === etag) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          etag,
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    }

    return new NextResponse(bytes as any, {
      status: 200,
      headers: {
        "content-type": "application/vnd.android.package-archive",
        "content-length": String(bytes.length),
        "content-disposition": `attachment; filename="${app}-${version}.apk"`,
        etag,
        // 版本化 URL：内容永久不变
        "cache-control": "public, max-age=31536000, immutable",
        "x-sha256": release.sha256,
      },
    });
  } catch (e) {
    console.error("[Update] failed to read apk", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }
}
