import type { AccountLevel } from "./users-db";

/**
 * 账号级别对「云端同步」的访问规则（纯函数，便于单测）。
 *
 * 级别（数字越小越高）：
 *   1 = 自由填写备份名 / 地址
 *   2 = 备份名锁定为账号本身的名字（默认）
 *   3 = 只能用**自己的** Upstash：地址必填，且不能等于服务端 UPSTASH_URL
 */

export type SyncAccessCode =
  | "name-locked"
  | "own-db-required"
  | "server-db-forbidden";

export type SyncAccessResult = {
  ok: boolean;
  code?: SyncAccessCode;
  /** 给用户看的说明 */
  message?: string;
  /** 服务端要求的备份名（级别 2 时等于账号名） */
  backupName?: string;
};

/** 把 Upstash 地址归一化后比较（大小写、末尾斜杠、协议差异都算同一个） */
export function normalizeEndpoint(value: string | undefined | null): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";

  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withProtocol);
    return `${url.protocol}//${url.host}${url.pathname.replace(
      /\/+$/,
      "",
    )}`.toLowerCase();
  } catch {
    return raw.replace(/\/+$/, "").toLowerCase();
  }
}

export function evaluateSyncAccess(input: {
  level: AccountLevel;
  account: string;
  backupName: string;
  endpoint: string;
  /** 服务端配置的 UPSTASH_URL（没配就是空串） */
  serverUrl: string;
}): SyncAccessResult {
  const account = input.account.trim();
  const backupName = input.backupName.trim();
  const endpoint = normalizeEndpoint(input.endpoint);
  const serverUrl = normalizeEndpoint(input.serverUrl);

  switch (input.level) {
    case 1:
      return { ok: true, backupName: backupName || account };

    case 2:
      /**
       * 备份名固定为账号名。
       *
       * 这里**不报错**，而是直接回填账号名：旧配置里可能存着别的名字，
       * 直接拒绝会让同步一直失败；回填后客户端会自己改过来。
       */
      return {
        ok: true,
        ...(backupName && backupName !== account
          ? { code: "name-locked" as const }
          : {}),
        backupName: account,
        message:
          backupName && backupName !== account
            ? `2 级账号的备份名固定为账号名「${account}」，已自动改回`
            : undefined,
      };

    case 3:
      if (!endpoint) {
        return {
          ok: false,
          code: "own-db-required",
          message:
            "3 级账号必须填写自己的 Upstash 地址和令牌（不能用服务端的）",
        };
      }
      if (serverUrl && endpoint === serverUrl) {
        return {
          ok: false,
          code: "server-db-forbidden",
          message: "3 级账号不能使用服务端配置的 Upstash 地址",
        };
      }
      return { ok: true, backupName };

    default:
      return { ok: true, backupName };
  }
}

/**
 * 服务端默认 Upstash 配置里的「备份名」该给谁：
 *   - 2 级账号：固定用账号名（不能被服务端的默认备份名覆盖）
 *   - 其它账号 / 未登录：用服务端配置的默认备份名
 */
export function resolveDefaultBackupName(params: {
  level: number | null;
  account?: string | null;
  serverDefault?: string | null;
}): string {
  if (params.level === 2 && params.account) return params.account;
  return (params.serverDefault ?? "").trim();
}
