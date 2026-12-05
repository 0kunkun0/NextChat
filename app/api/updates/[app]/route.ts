import { NextRequest, NextResponse } from "next/server";

import {
  buildManifest,
  MAX_APK_BYTES,
  normalizeAppId,
  normalizeVersion,
  publishUpdate,
  readUpdateMeta,
  rollbackUpdate,
  deleteUpdateVersion,
} from "@/app/utils/server/updates";
import { readSessionCookie, verifySession } from "@/app/utils/server/session";
import { readUsersDb } from "@/app/utils/server/users-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 应用自动更新的清单 / 上传接口。
 *
 * GET  /api/updates/<app>          → 版本清单（公开，客户端用）
 * POST /api/updates/<app>          → 上传 APK（只允许管理令牌或管理员会话）
 * DELETE /api/updates/<app>        → 回滚到某个历史版本（?version=1.2.3）
 */

/** 上传鉴权：x-remote-token 等于 REMOTE_CTRL_TOKEN，或管理员会话 */
async function canManage(req: NextRequest): Promise<boolean> {
  const expected = (process.env.REMOTE_CTRL_TOKEN ?? "").trim();
  const provided = (req.headers.get("x-remote-token") ?? "").trim();
  if (expected && provided && provided === expected) return true;

  // 管理员账号登录后也可以（Web 管理控制台里操作时用）
  try {
    const session = await verifySession(
      readSessionCookie(req.headers.get("cookie")),
    );
    if (!session?.u) return false;
    const db = await readUsersDb();
    const user = db.users[session.u];
    return !!user && !user.disabled && user.role === "admin";
  } catch {
    return false;
  }
}

function requestOrigin(req: NextRequest): string {
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  const host =
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    req.nextUrl.host;
  return `${proto}://${host}`;
}

function forbidden() {
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

export async function GET(
  req: NextRequest,
  { params }: { params: { app: string } },
) {
  const app = normalizeAppId(params.app);
  if (!app) {
    return NextResponse.json({ error: "invalid-app" }, { status: 400 });
  }

  try {
    const meta = await readUpdateMeta(app);
    const manifest = buildManifest(meta, requestOrigin(req));
    if (!manifest) {
      return NextResponse.json({ error: "no-release", app }, { status: 404 });
    }

    return NextResponse.json(manifest, {
      headers: {
        // 清单绝不能被缓存：否则客户端永远看到旧版本
        "cache-control": "no-store, max-age=0",
      },
    });
  } catch (e) {
    console.error("[Update] failed to read manifest", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: { app: string } },
) {
  if (!(await canManage(req))) return forbidden();

  const app = normalizeAppId(params.app);
  if (!app) {
    return NextResponse.json({ error: "invalid-app" }, { status: 400 });
  }

  const version = normalizeVersion(req.headers.get("x-version"));
  if (!version) {
    return NextResponse.json({ error: "missing-version" }, { status: 400 });
  }

  let bytes: Uint8Array;
  try {
    const buffer = await req.arrayBuffer();
    bytes = new Uint8Array(buffer);
  } catch {
    return NextResponse.json({ error: "invalid-body" }, { status: 400 });
  }

  if (bytes.length === 0) {
    return NextResponse.json({ error: "empty-body" }, { status: 400 });
  }
  if (bytes.length > MAX_APK_BYTES) {
    return NextResponse.json({ error: "too-large" }, { status: 413 });
  }

  // 客户端传了 sha256 就顺带校验一下，避免上传过程损坏
  const declared = (req.headers.get("x-sha256") ?? "").trim().toLowerCase();
  if (declared) {
    const actual = (await import("node:crypto"))
      .createHash("sha256")
      .update(bytes)
      .digest("hex");
    if (declared !== actual) {
      return NextResponse.json(
        { error: "sha256-mismatch", expected: declared, actual },
        { status: 400 },
      );
    }
  }

  const force =
    (req.headers.get("x-force") ?? "").toLowerCase() === "true" ||
    req.headers.get("x-force") === "1";
  const minVersion = normalizeVersion(req.headers.get("x-min-version"));
  const notes = req.headers.get("x-notes")
    ? decodeURIComponent(req.headers.get("x-notes") as string).slice(0, 2000)
    : undefined;

  try {
    const { meta, release } = await publishUpdate({
      app,
      version,
      bytes,
      notes,
      force,
      minVersion: minVersion || undefined,
    });

    const manifest = buildManifest(meta, requestOrigin(req));
    return NextResponse.json({ ok: true, release, manifest });
  } catch (e) {
    console.error("[Update] failed to publish", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { app: string } },
) {
  if (!(await canManage(req))) return forbidden();

  const app = normalizeAppId(params.app);
  if (!app) {
    return NextResponse.json({ error: "invalid-app" }, { status: 400 });
  }

  const version = normalizeVersion(req.nextUrl.searchParams.get("version"));
  if (!version) {
    return NextResponse.json({ error: "missing-version" }, { status: 400 });
  }

  try {
    const mode = req.nextUrl.searchParams.get("mode");

    // mode=delete：彻底删掉这个版本；否则回滚到它
    if (mode === "delete") {
      const meta = await deleteUpdateVersion(app, version);
      return NextResponse.json({
        ok: true,
        manifest: buildManifest(meta, requestOrigin(req)),
      });
    }

    const meta = await rollbackUpdate(app, version);
    if (!meta) {
      return NextResponse.json({ error: "no-such-version" }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      manifest: buildManifest(meta, requestOrigin(req)),
    });
  } catch (e) {
    console.error("[Update] failed to modify release", e);
    return NextResponse.json({ error: "storage-unavailable" }, { status: 503 });
  }
}
