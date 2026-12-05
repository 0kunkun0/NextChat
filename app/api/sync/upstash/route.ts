import { NextRequest, NextResponse } from "next/server";

import { getServerSideConfig } from "@/app/config/server";
import { resolveDefaultBackupName } from "@/app/utils/server/sync-access";

/**
 * 把服务端 .env 里配的 Upstash 备份地址 / 令牌按需发给前端。
 *
 * 为什么不用 NEXT_PUBLIC_*：
 * 那些值会被打进前端 bundle，任何人打开 F12 就能拿到 Upstash 令牌
 * （等于拿到全部备份）。
 *
 * 只对**已登录账号**下发（见下方鉴权）：访问密码是给新用户体验用的，
 * 拿着访问密码的匿名用户不能顺带把数据库令牌也拿走。
 *
 * 用 Node runtime（不导出 runtime），process.env 是运行时读取的，
 * 改完 .env 重启即可生效，不需要重新 build。
 */

async function handle(req: NextRequest) {
  const serverConfig = getServerSideConfig();

  /**
   * 鉴权：只认**登录会话**。
   *
   *   未登录            → 401（哪怕填了访问密码也不行）
   *   1 / 2 级账号      → 放行（1 级用默认备份名，2 级用账号名）
   *   3 级账号          → 403（只能用自己库）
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

  /**
   * 只对**已登录账号**（1/2 级）下发服务端 Upstash 配置。
   *
   * 匿名用户即使是拿着访问密码的体验用户也不行：
   * 访问密码是给新用户试用的，不能顺带把数据库的令牌也交出去。
   */
  if (accountLevel === null) {
    return NextResponse.json(
      {
        error: true,
        msg: "请先登录账号，再获取服务端的同步配置",
      },
      { status: 401 },
    );
  }

  if (accountLevel === 3) {
    return NextResponse.json(
      {
        error: true,
        msg: "3 级账号不能使用服务端的 Upstash 配置，请填写自己的地址和令牌",
      },
      { status: 403 },
    );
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
