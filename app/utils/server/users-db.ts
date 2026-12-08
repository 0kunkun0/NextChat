/**
 * 服务端用户库：存到 Upstash（REST）的 `nextchat-users` 这个 key 里。
 *
 * 只依赖 fetch / WebCrypto，所以 edge 和 node 两种 runtime 都能用。
 *
 * 环境变量：
 *   - `UPSTASH_URL`   Upstash REST 地址（https://xxx.upstash.io）
 *   - `UPSTASH_TOKEN` Upstash REST token（写权限）
 */

export type UserRecord = {
  username: string;
  /** PBKDF2 盐（base64url） */
  salt: string;
  /** PBKDF2 结果（base64url） */
  passHash: string;
  /**
   * 每日 token 限额：
   *   -1  = 无限
   *   0..1e8 = 每天上限
   */
  dailyTokenLimit: number;
  createdAt: number;
  updatedAt: number;
  disabled?: boolean;
  note?: string;
  /** 角色：管理控制台里 admin 才能管理其它账号 */
  role?: "admin" | "user";
  /**
   * 账号级别（数字越小越高，默认 2）：
   *   1 = 可以自由填写云端备份名
   *   2 = 备份名锁定为账号本身的名字
   *   3 = 不允许使用服务端配置的 Upstash，必须自带地址（且不能和服务端相同）
   */
  level?: AccountLevel;
  /** 最近登录记录（时间 + IP，只保留最近 10 条） */
  logins?: LoginRecord[];
  /**
   * 账号自己的云端同步配置（只有 1 级账号会存）。
   * 登录后前端会自动拉下来填到同步设置里，换设备就不用重填。
   */
  syncConfig?: SyncConfigRecord;
};

/** 账号保存的 Upstash 同步配置 */
export type SyncConfigRecord = {
  endpoint: string;
  token: string;
  backupName: string;
  updatedAt: number;
};

/** 一条登录记录 */
export type LoginRecord = {
  /** 时间戳（毫秒） */
  at: number;
  /** 客户端 IP */
  ip?: string;
  /** 来源：web = 网页账号登录，console = 控制台 login 命令 */
  via?: "web" | "console";
};

/** 一条用量记录：按「自然日」累加 */
export type UsageRecord = {
  /** YYYY-MM-DD（UTC+8） */
  day: string;
  tokens: number;
};

export type UsersDb = {
  version: 1;
  users: Record<string, UserRecord>;
  /**
   * 时区偏移（分钟），用于「自然日」的划分（每日额度重置）。
   * 默认 +480 = UTC+8；控制台用 `set timezone +08:00` 修改。
   */
  tzOffsetMinutes?: number;
  /** key: `user:<username>` 或 `ip:<ip>` */
  usage: Record<string, UsageRecord>;
  updatedAt: number;
};

export const USERS_DB_KEY = "nextchat-users";

/** 账号级别：1 最高，3 最低 */
export type AccountLevel = 1 | 2 | 3;
export const DEFAULT_ACCOUNT_LEVEL: AccountLevel = 2;

/** 把任意输入收敛成 1/2/3（非法值按默认 2） */
export function normalizeLevel(input: unknown): AccountLevel {
  const value = Number(input);
  if (value === 1 || value === 3) return value;
  return DEFAULT_ACCOUNT_LEVEL;
}
/** 用户每日限额的合法上限（需求：-1 ~ 1e8） */
export const MAX_DAILY_TOKEN_LIMIT = 100_000_000;

/** 默认时区：UTC+8（分钟） */
export const DEFAULT_TZ_OFFSET_MINUTES = 8 * 60;
/** 允许的时区范围：UTC-12:00 ~ UTC+14:00 */
export const MIN_TZ_OFFSET_MINUTES = -12 * 60;
export const MAX_TZ_OFFSET_MINUTES = 14 * 60;

/** 把任意输入收敛成合法的时区偏移（分钟），非法返回 null */
export function normalizeTzOffset(input: unknown): number | null {
  const value = Number(input);
  if (!Number.isInteger(value)) return null;
  if (value < MIN_TZ_OFFSET_MINUTES || value > MAX_TZ_OFFSET_MINUTES) {
    return null;
  }
  return value;
}

/**
 * 解析 `+08:00` / `-01:00` / `+08` 这种偏移量 → 分钟。
 * 非法返回 null。
 */
export function parseTzOffset(input: unknown): number | null {
  const raw = String(input ?? "").trim();
  const match = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(raw);
  if (!match) return null;

  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? 0);
  if (minutes > 59 || hours > 14) return null;

  return normalizeTzOffset(sign * (hours * 60 + minutes));
}

/**
 * 按给定时区偏移格式化时间，用于「登录记录」这类服务端输出。
 *
 * 不用 toLocaleString()：那取决于**服务器进程的时区**（Docker 里是 UTC），
 * 于是傍晚登录会显示成中午 12 点。这里显式用偏移量算。
 */
export function formatTimeInTz(
  at: number,
  offsetMinutes = DEFAULT_TZ_OFFSET_MINUTES,
): string {
  const date = new Date(at + offsetMinutes * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(
      date.getUTCDate(),
    )}`,
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(
      date.getUTCSeconds(),
    )}`,
  ].join(" ");
}

/** 分钟 → `+08:00` */
export function formatTzOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const hours = String(Math.floor(abs / 60)).padStart(2, "0");
  const minutes = String(abs % 60).padStart(2, "0");
  return `${sign}${hours}:${minutes}`;
}

export function emptyDb(): UsersDb {
  return {
    version: 1,
    users: {},
    usage: {},
    updatedAt: 0,
    tzOffsetMinutes: DEFAULT_TZ_OFFSET_MINUTES,
  };
}

export function usersDbConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_URL ?? "").trim().replace(/\/+$/, "");
  const token = (process.env.UPSTASH_TOKEN ?? "").trim();
  if (!url || !token) return null;
  return { url, token };
}

/** 读用户库；key 不存在时返回空库 */
/**
 * 用户库的短缓存（3 秒）。
 *
 * 每次聊天请求都会走 `computeQuota` → 读整个用户库 JSON；账号多的时候
 * 每请求几 KB 到几十 KB，一天下来很可观（Upstash 按流量计费）。
 * 3 秒内的重复读取直接复用，写库时同步更新缓存。
 *
 * 只用默认 fetch（真实网络）时缓存；测试注入 fetch 时不缓存，保证可测。
 */
const DB_CACHE_MS = 3000;
let readCache: { at: number; db: UsersDb } | null = null;

export function invalidateUsersDbCache(): void {
  readCache = null;
}

function cloneDb(db: UsersDb): UsersDb {
  try {
    return JSON.parse(JSON.stringify(db)) as UsersDb;
  } catch {
    return db;
  }
}

export async function readUsersDb(
  fetchImpl: typeof fetch = fetch,
): Promise<UsersDb> {
  const config = usersDbConfig();
  if (!config) return emptyDb();

  if (
    fetchImpl === fetch &&
    readCache &&
    Date.now() - readCache.at < DB_CACHE_MS
  ) {
    return cloneDb(readCache.db);
  }

  const res = await fetchImpl(
    `${config.url}/get/${encodeURIComponent(USERS_DB_KEY)}`,
    {
      headers: { Authorization: `Bearer ${config.token}` },
      cache: "no-store",
    },
  );
  if (!res.ok) {
    throw new Error(`UPSTASH_GET_${res.status}`);
  }
  const body = (await res.json().catch(() => null)) as any;
  const raw = body?.result;
  if (typeof raw !== "string" || raw.length === 0) return emptyDb();

  try {
    const parsed = JSON.parse(raw);
    const db = normalizeDb(parsed);
    if (fetchImpl === fetch) {
      readCache = { at: Date.now(), db: cloneDb(db) };
    }
    return db;
  } catch {
    throw new Error("USERS_DB_CORRUPT");
  }
}

/** 覆盖写用户库 */
export async function writeUsersDb(
  db: UsersDb,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const config = usersDbConfig();
  if (!config) throw new Error("UPSTASH_NOT_CONFIGURED");

  db.updatedAt = Date.now();
  const res = await fetchImpl(
    `${config.url}/set/${encodeURIComponent(USERS_DB_KEY)}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}` },
      body: JSON.stringify(db),
      cache: "no-store",
    },
  );
  if (!res.ok) {
    throw new Error(`UPSTASH_SET_${res.status}`);
  }

  // 写成功：缓存直接更新成刚写进去的内容，后续 3 秒的读不会再打 Upstash
  if (fetchImpl === fetch) {
    readCache = { at: Date.now(), db: cloneDb(db) };
  }
}

/** 容错：外部数据可能是手写的 / 旧版本 */
export function normalizeDb(input: unknown): UsersDb {
  const db = emptyDb();
  if (!input || typeof input !== "object") return db;
  const raw = input as any;

  const tz = normalizeTzOffset(raw.tzOffsetMinutes);
  db.tzOffsetMinutes = tz ?? DEFAULT_TZ_OFFSET_MINUTES;

  if (raw.users && typeof raw.users === "object") {
    for (const [key, value] of Object.entries<any>(raw.users)) {
      if (!value || typeof value !== "object") continue;
      const username = String(value.username ?? key).trim();
      if (!username) continue;
      const limit = Number(value.dailyTokenLimit);
      db.users[username] = {
        username,
        salt: String(value.salt ?? ""),
        passHash: String(value.passHash ?? ""),
        dailyTokenLimit: Number.isFinite(limit) ? clampLimit(limit) : -1,
        createdAt: Number(value.createdAt) || 0,
        updatedAt: Number(value.updatedAt) || 0,
        disabled: value.disabled === true,
        note: typeof value.note === "string" ? value.note : undefined,
        role: value.role === "admin" ? "admin" : "user",
        // admin 默认最高级（1 级），普通账号默认 2 级
        level:
          value.level === undefined
            ? value.role === "admin"
              ? 1
              : DEFAULT_ACCOUNT_LEVEL
            : normalizeLevel(value.level),
        logins: normalizeLogins(value.logins),
        syncConfig: normalizeSyncConfig(value.syncConfig),
      };
    }
  }

  if (raw.usage && typeof raw.usage === "object") {
    for (const [key, value] of Object.entries<any>(raw.usage)) {
      if (!value || typeof value !== "object") continue;
      const day = String(value.day ?? "");
      const tokens = Number(value.tokens);
      if (!day || !Number.isFinite(tokens)) continue;
      db.usage[key] = { day, tokens: Math.max(0, Math.floor(tokens)) };
    }
  }

  return db;
}

export const MAX_LOGIN_RECORDS = 10;

/** 登录记录：只留最近 10 条，脏数据直接丢掉 */
export function normalizeLogins(input: unknown): LoginRecord[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((item) => item && typeof item === "object")
    .map((item: any) => ({
      at: Number(item.at) || 0,
      ip: typeof item.ip === "string" ? item.ip : undefined,
      via: item.via === "console" ? ("console" as const) : ("web" as const),
    }))
    .filter((item) => item.at > 0)
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_LOGIN_RECORDS);
}

/** 同步配置：只保留认识的字段，空值视为没配 */
export function normalizeSyncConfig(
  input: unknown,
): SyncConfigRecord | undefined {
  if (!input || typeof input !== "object") return undefined;
  const raw = input as any;
  const endpoint = String(raw.endpoint ?? "")
    .trim()
    .slice(0, 500);
  const token = String(raw.token ?? "")
    .trim()
    .slice(0, 500);
  const backupName = String(raw.backupName ?? "")
    .trim()
    .slice(0, 200);
  if (!endpoint && !token && !backupName) return undefined;
  return {
    endpoint,
    token,
    backupName,
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

/** 记录一次登录（就地修改，调用方负责写库） */
export function recordLogin(
  user: { logins?: LoginRecord[] },
  ip: string | undefined,
  via: LoginRecord["via"],
  now = Date.now(),
): void {
  const previous = normalizeLogins(user.logins);
  user.logins = [{ at: now, ip, via }, ...previous].slice(0, MAX_LOGIN_RECORDS);
}

/** 限额夹到 [-1, 1e8]，非 -1 的负数按 0 处理 */
export function clampLimit(limit: number): number {
  const value = Math.trunc(Number(limit));
  if (!Number.isFinite(value)) return -1;
  if (value < 0) return -1;
  return Math.min(MAX_DAILY_TOKEN_LIMIT, value);
}

/** 用户名规范化：去空白、限长、只允许常见字符 */
export function normalizeUsername(input: unknown): string {
  const name = String(input ?? "").trim();
  if (!name) return "";
  if (name.length > 32) return "";
  if (!/^[\w.\-@\u4e00-\u9fa5]+$/.test(name)) return "";
  return name;
}
