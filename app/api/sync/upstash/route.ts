import md5 from "spark-md5";
import { NextRequest, NextResponse } from "next/server";

import { getServerSideConfig } from "@/app/config/server";
import { resolveDefaultBackupName } from "@/app/utils/server/sync-access";
import { ACCESS_CODE_PREFIX } from "@/app/constant";

/**
 * 把服务端 .env 里配的 Upstash 备份地址 / 令牌按需发给前端。
 *
 * 为什么不用 NEXT_PUBLIC_*：
 * 那些值会被打进前端 bundle，任何人打开 F12 就能拿到 Upstash 令牌
 * （等于拿到全部备份），连访问密码都挡不住。改成点按钮才请求：
 * - 只认访问密码（CODE），不能用一个随便的 API Key 绕过；
 * - 服务端没配访问密码时直接拒绝，否则这个按钮就成了公开的“取钥匙”入口。
 *
 * 用 Node runtime（不导出 runtime），process.env 是运行时读取的，
 * 改完 .env 重启即可生效，不需要重新 build。
 */

/** 从 Authorization 里取出访问密码（`Bearer nk-xxx`） */
function parseAccessCode(authorization: string) {
  const token = authorization
    .trim()
    .replace(/^Bearer\s+/i, "")
    .trim();
  return token.startsWith(ACCESS_CODE_PREFIX)
    ? token.slice(ACCESS_CODE_PREFIX.length).trim()
    : "";
}

async function handle(req: NextRequest) {
  const serverConfig = getServerSideConfig();

  /**
   * 鉴权顺序（都通过才发钥匙）：
   *   1. 已登录账号：1/2 级直接放行（登录后不用再填访问密码）；
   *      3 级拒绝 —— 它只能用自己库。
   *   2. 没登录：退回「访问密码」校验（老用法）。
   */
  let accountLevel: number | null = null;
  let accountName: string | null = null;

  try {
    const { readSessionCookie, verifySession } = await import(
      "@/app/utils/server/session"
    );
    const session = await verifySession(
      readSessionCookie(req.headers.get("cookie")),
    );
    if (session?.u) {
      const { normalizeLevel, readUsersDb } = await import(
        "@/app/utils/server/users-db"
      );
      const db = await readUsersDb();
      const user = db.users[session.u];
      if (user && !user.disabled) {
        accountName = user.username;
        accountLevel = normalizeLevel(user.level);
      }
    }
  } catch (e) {
    console.warn("[Sync] session check failed", e);
  }

  if (accountLevel !== null) {
    if (accountLevel === 3) {
      return NextResponse.json(
        {
          error: true,
          msg: "3 级账号不能使用服务端的 Upstash 配置，请填写自己的地址和令牌",
        },
        { status: 403 },
      );
    }
  } else {
    // 没有登录态：按访问密码校验（和以前一样）
    if (!serverConfig.needCode) {
      return NextResponse.json(
        {
          error: true,
          msg: "server has no access code (CODE); refusing to expose sync credentials",
        },
        { status: 403 },
      );
    }

    // 注意：不要直接用 auth()，它允许“用户自带的 API Key”通过校验，
    // 而这里返回的是备份的钥匙，必须只对知道访问密码的人开放。
    const accessCode = parseAccessCode(req.headers.get("Authorization") ?? "");
    const hashedCode = md5.hash(accessCode).trim();

    if (!accessCode || !serverConfig.codes.has(hashedCode)) {
      return NextResponse.json(
        {
          error: true,
          msg: accessCode ? "wrong access code" : "empty access code",
        },
        { status: 401 },
      );
    }
  }

  const endpoint = serverConfig.upstashUrl?.trim();
  const token = serverConfig.upstashToken?.trim();

  if (!endpoint || !token) {
    return NextResponse.json(
      {
        error: true,
        msg: "server did not configure UPSTASH_URL / UPSTASH_TOKEN",
      },
      { status: 404 },
    );
  }

  /**
   * 2 级账号的备份名被锁死为账号名：
   * 这里直接返回账号名，前端就不会用服务端的默认备份名去覆盖它。
   */
  const username = resolveDefaultBackupName({
    level: accountLevel,
    account: accountName,
    serverDefault: serverConfig.upstashUsername,
  });

  return NextResponse.json({
    // 去掉末尾斜杠，避免拼出 //set/ 这种路径
    endpoint: endpoint.replace(/\/+$/, ""),
    username,
    apiKey: token,
    level: accountLevel,
  });
}

export const POST = handle;
export const GET = handle;
