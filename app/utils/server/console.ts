import { helpLines } from "../console-help";
import {
  appendRealtimeMessage,
  buildRealtimeMessage,
  cleanupRealtime,
  listRealtimeMessages,
  MAX_CLEANUP_MINUTES,
  MIN_CLEANUP_MINUTES,
  parseCleanupMinutes,
  type RealtimeMessage,
} from "./realtime";
import { hashPassword, isPasswordAcceptable, verifyPassword } from "./password";
import {
  clampLimit,
  DEFAULT_TZ_OFFSET_MINUTES,
  formatTimeInTz,
  formatTzOffset,
  normalizeLevel,
  parseTzOffset,
  recordLogin,
  type AccountLevel,
  type LoginRecord,
  type UsersDb,
} from "./users-db";
import { computeQuota, dayKey } from "./quota";
import { normalizeUsername, MAX_DAILY_TOKEN_LIMIT } from "./users-db";

/**
 * 管理控制台的命令引擎。
 *
 * 设计上**只有一份命令实现**：Web 控制台和命令行工具都是把一行文本 POST 到
 * `/api/console/exec`，由这里解析执行。这样两边行为永远一致。
 *
 * 与 cmd_example.pseudo 的差异（有意为之）：
 *   - 所有修改**立即写库**（不再需要 `save` 才生效）。`save` 保留为兼容命令，
 *     会打印“已实时保存”，避免用户因为忘记 save 丢配置。
 *
 * 命令：
 *   init                              初始化用户系统（创建 admin / Admin@123）
 *   login <user> <pwd>                登录，返回会话令牌
 *   logout                            退出（客户端丢弃令牌）
 *   get realtime [条数]               查看最近的实时聊天消息（默认 10，最多 50）
 *   send realtime <内容>             以当前账号发一条实时聊天消息
 *   get limit                         查看自己的每日额度
 *   set password <pwd>                修改自己的密码
 *   get user <user>                   查看某个用户（管理员）
 *   add user <user> <pwd> [limit]     添加用户（管理员，默认 1000）
 *   list user                         列出所有用户（管理员）
 *   set timezone <±HH:MM>             设置时区（每日额度按该时区零点重置，管理员）
 *   set realtime save <分钟>          清理实时聊天 X 分钟前的消息和附件（管理员）
 *   set user level <user> <1|2|3>     改账号级别（1 最高，3 最低）
 *   set user limit <user> <limit>     改额度（管理员）
 *   set user password <user> <pwd>    改密码（管理员）
 *   set user enable|disable <user>    启用 / 禁用（管理员）
 *   del user <user>                   删除用户（管理员）
 *   download all                      导出用户库 JSON（管理员）
 *   upload all <json>                 导入用户库 JSON（管理员）
 *   save / help / clear               辅助命令
 */

export type ConsoleRole = "admin" | "user";

export type ConsolePrincipal = {
  username: string;
  role: ConsoleRole;
} | null;

export type ConsoleResult = {
  /** 要打印到控制台的行 */
  lines: string[];
  /** 本次登录成功时返回的会话令牌 */
  token?: string;
  /** 登录后的用户名 / 角色（客户端显示提示符用） */
  user?: string;
  role?: ConsoleRole;
  /** 是否有改动（改动已由调用方写库） */
  changed?: boolean;
  /** 需要客户端保存成文件的内容（download all） */
  download?: { filename: string; content: string };
  /** 是否执行了清屏 */
  clear?: boolean;
};

export type ConsoleDeps = {
  /** 持久化用户库（由路由注入 Upstash 写入） */
  save: (db: UsersDb) => Promise<void>;
  /** 客户端 IP（写登录记录用） */
  ip?: string;
  /**
   * 实时聊天的读写（命令行 / 网页共用）。
   * 默认走 Upstash；测试里可以注入内存实现。
   */
  realtime?: {
    list: (limit: number) => Promise<RealtimeMessage[]>;
    send: (message: RealtimeMessage) => Promise<unknown>;
  };
  /** 签发控制台会话令牌 */
  signToken: (username: string, role: ConsoleRole) => Promise<string | null>;
};

export const ADMIN_DEFAULT_PASSWORD = "Admin@123";
export const DEFAULT_USER_LIMIT = 1000;

const HELP_LINES = helpLines();

/** 把命令行按空白切分（支持双引号包住带空格的参数） */
export function tokenize(line: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (const char of line.trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** 登录记录 → 控制台输出（时间按库里的时区算，默认 UTC+8） */
function formatLoginHistory(
  username: string,
  logins: LoginRecord[] | undefined,
  offsetMinutes = DEFAULT_TZ_OFFSET_MINUTES,
): string[] {
  const records = logins ?? [];
  if (records.length === 0) {
    return [`${username}：还没有登录记录`];
  }
  return [
    `${username} 最近 ${records.length} 次登录（保留 10 条）：`,
    ...records.map((record) => {
      const time = formatTimeInTz(record.at, offsetMinutes);
      const via = record.via === "console" ? "控制台" : "网页";
      return `  ${time}    ${record.ip || "未知 IP"}    ${via}`;
    }),
  ];
}

/** 级别 → 文案（数字越小越高） */
export function formatLevel(level: AccountLevel | undefined): string {
  switch (normalizeLevel(level)) {
    case 1:
      return "1 级（最高：可自定义备份名）";
    case 3:
      return "3 级（最低：只能用自己的 Upstash）";
    default:
      return "2 级（默认：备份名为账号名）";
  }
}

function formatLimit(limit: number): string {
  return limit === -1 ? "不限（-1）" : String(limit);
}

function error(message: string): ConsoleResult {
  return { lines: [`错误：${message}`] };
}

function requireLogin(principal: ConsolePrincipal): ConsoleResult | null {
  if (!principal) return error("请先登录：login <用户名> <密码>");
  return null;
}

function requireAdmin(principal: ConsolePrincipal): ConsoleResult | null {
  const notLoggedIn = requireLogin(principal);
  if (notLoggedIn) return notLoggedIn;
  if (principal!.role !== "admin") return error("该命令需要管理员权限");
  return null;
}

function parseLimit(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  if (value < -1 || value > MAX_DAILY_TOKEN_LIMIT) return null;
  return clampLimit(value);
}

export async function executeConsoleCommand(
  line: string,
  db: UsersDb,
  principal: ConsolePrincipal,
  deps: ConsoleDeps,
  now = Date.now(),
): Promise<ConsoleResult> {
  /**
   * `upload all <JSON>` 的内容里一定有引号 / 空格 / 换行，不能走分词 ——
   * 直接从原文里截取后半段。
   */
  const uploadMatch = /^\s*upload\s+all\s+([\s\S]+)$/i.exec(line);
  if (uploadMatch) {
    return handleUpload(uploadMatch[1].trim(), db, principal, deps, now);
  }

  const tokens = tokenize(line);
  if (tokens.length === 0) return { lines: [] };

  const [cmd, ...args] = tokens;
  const lower = cmd.toLowerCase();

  /* ------------------------------ 基础命令 ------------------------------ */

  if (lower === "help" || cmd === "?") {
    return { lines: HELP_LINES };
  }

  if (lower === "clear" || lower === "cls") {
    return { lines: [], clear: true };
  }

  if (lower === "exit" || lower === "quit") {
    return { lines: ["（命令行工具里输入 exit 即可退出）"] };
  }

  if (lower === "save") {
    return {
      lines: ["已保存（所有修改都会实时写入数据库，无需手动提交）"],
    };
  }

  if (lower === "init") {
    if (Object.keys(db.users).length > 0) {
      return error("用户系统已经初始化过了");
    }
    const { salt, passHash } = await hashPassword(ADMIN_DEFAULT_PASSWORD);
    db.users.admin = {
      username: "admin",
      salt,
      passHash,
      dailyTokenLimit: -1,
      role: "admin",
      level: 1,
      createdAt: now,
      updatedAt: now,
    };
    await deps.save(db);
    return {
      lines: [
        "初始化完成。",
        `管理员账号：admin    初始密码：${ADMIN_DEFAULT_PASSWORD}`,
        "请立刻用 set password <新密码> 修改密码。",
      ],
      changed: true,
    };
  }

  if (lower === "login") {
    const [username, password] = args;
    if (!username || !password) {
      return error("用法：login <用户名> <密码>");
    }
    const user = db.users[normalizeUsername(username)];
    if (!user || user.disabled) return error("用户名或密码不正确");
    const ok = await verifyPassword(password, user.salt, user.passHash);
    if (!ok) return error("用户名或密码不正确");

    const role: ConsoleRole = user.role === "admin" ? "admin" : "user";
    const token = await deps.signToken(user.username, role);
    if (!token) {
      return error("服务端未配置会话密钥（AUTH_SECRET / REMOTE_CTRL_TOKEN）");
    }
    // 记一条登录（时间 + IP），只保留最近 10 条
    recordLogin(user, deps.ip, "console", now);
    await deps.save(db);

    const quota = computeQuota(db, { username: user.username }, now);
    return {
      lines: [
        `登录成功：${user.username}（${
          role === "admin" ? "管理员" : "普通用户"
        }）`,
        `今日额度：${formatLimit(quota.limit)}，已用 ${quota.used}`,
      ],
      token,
      user: user.username,
      role,
    };
  }

  if (lower === "logout") {
    return {
      lines: ["已退出登录（本地令牌已丢弃）"],
      user: "",
      role: undefined,
    };
  }

  if (lower === "get" && args[0]?.toLowerCase() === "status") {
    const notLoggedIn = requireLogin(principal);
    if (notLoggedIn) return notLoggedIn;
    const user = db.users[principal!.username];
    if (!user) return error("当前账号不存在（可能已被管理员删除）");
    return {
      lines: formatLoginHistory(
        user.username,
        user.logins,
        db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES,
      ),
    };
  }

  if (
    lower === "list" &&
    args[0]?.toLowerCase() === "user" &&
    args[1]?.toLowerCase() === "status"
  ) {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;

    const users = Object.values(db.users).sort((a, b) =>
      a.username.localeCompare(b.username),
    );
    if (users.length === 0) return { lines: ["（还没有任何用户）"] };

    const lines: string[] = [];
    for (const user of users) {
      lines.push(
        ...formatLoginHistory(
          user.username,
          user.logins,
          db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES,
        ),
        "",
      );
    }
    return { lines };
  }

  if (lower === "get" && args[0]?.toLowerCase() === "realtime") {
    const notLoggedIn = requireLogin(principal);
    if (notLoggedIn) return notLoggedIn;

    const requested = Number(args[1]);
    const limit = Number.isFinite(requested)
      ? Math.min(50, Math.max(1, Math.floor(requested)))
      : 10;

    const service = deps.realtime ?? {
      list: listRealtimeMessages,
      send: appendRealtimeMessage,
    };

    try {
      const messages = await service.list(limit);
      if (messages.length === 0) {
        return { lines: ["（实时聊天还没有消息）"] };
      }

      const offset = db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES;
      const lines = [`最近 ${messages.length} 条实时聊天（时间 / 用户）：`];
      for (const message of messages) {
        const time = formatTimeInTz(message.createdAt, offset);
        const body = message.content.replace(/\s+/g, " ").slice(0, 300);
        const files = message.files?.length
          ? `（附件 ${message.files.length} 个）`
          : "";
        const images = message.images?.length
          ? `（图片 ${message.images.length} 张）`
          : "";
        lines.push(`[${time}] ${message.author}: ${body}${images}${files}`);
      }
      return { lines };
    } catch (e) {
      return error(`读取实时聊天失败：${(e as Error)?.message ?? "unknown"}`);
    }
  }

  if (lower === "send" && args[0]?.toLowerCase() === "realtime") {
    const notLoggedIn = requireLogin(principal);
    if (notLoggedIn) return notLoggedIn;

    const content = args.slice(1).join(" ").trim();
    if (!content) {
      return error("用法：send realtime <内容>");
    }

    const built = buildRealtimeMessage({
      author: principal!.username,
      content,
      now,
    });
    if (!built.ok) {
      return error(
        built.error === "content-too-long"
          ? `内容太长（上限 ${5000} 字）`
          : "消息内容不合法",
      );
    }

    const service = deps.realtime ?? {
      list: listRealtimeMessages,
      send: appendRealtimeMessage,
    };

    try {
      await service.send(built.message);
      const time = formatTimeInTz(
        built.message.createdAt,
        db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES,
      );
      return {
        lines: [`已发送（${time}）：${built.message.author}: ${content}`],
        changed: true,
      };
    } catch (e) {
      return error(`发送失败：${(e as Error)?.message ?? "unknown"}`);
    }
  }

  if (lower === "get" && args[0]?.toLowerCase() === "timezone") {
    const offset = db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES;
    return {
      lines: [
        `当前时区：UTC${formatTzOffset(offset)}`,
        "每日 token 额度按该时区的零点重置（默认 UTC+08:00）",
      ],
    };
  }

  if (lower === "set" && args[0]?.toLowerCase() === "timezone") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;

    const raw = args[1];
    if (!raw) {
      return error("用法：set timezone +08:00（UTC-12:00 ~ UTC+14:00）");
    }

    const offset = parseTzOffset(raw);
    if (offset === null) {
      return error(
        `时区格式不对：${raw}。应为 +08:00 / -01:00 这种 UTC 偏移（UTC-12:00 ~ UTC+14:00）`,
      );
    }

    db.tzOffsetMinutes = offset;
    await deps.save(db);
    return {
      lines: [
        `已把时区设为 UTC${formatTzOffset(offset)}`,
        "每日 token 额度将从该时区的零点起重新计算",
      ],
      changed: true,
    };
  }

  if (lower === "get" && args[0]?.toLowerCase() === "level") {
    const notLoggedIn = requireLogin(principal);
    if (notLoggedIn) return notLoggedIn;
    const user = db.users[principal!.username];
    if (!user) return error("当前账号不存在（可能已被管理员删除）");
    return {
      lines: [`当前账号：${user.username}`, `级别：${formatLevel(user.level)}`],
    };
  }

  if (lower === "get" && args[0]?.toLowerCase() === "limit") {
    const notLoggedIn = requireLogin(principal);
    if (notLoggedIn) return notLoggedIn;
    const user = db.users[principal!.username];
    if (!user) return error("当前账号不存在（可能已被管理员删除）");
    const quota = computeQuota(db, { username: user.username }, now);
    return {
      lines: [
        `当前账号：${user.username}`,
        `每日额度：${formatLimit(quota.limit)}`,
        `今日已用：${quota.used}`,
      ],
    };
  }

  /**
   * `set realtime save <分钟>`：清理实时聊天里 X 分钟之前的消息和附件。
   * 只给管理员用（会把别人的历史消息一起删掉）。
   */
  if (lower === "set" && args[0]?.toLowerCase() === "realtime") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;

    if (args[1]?.toLowerCase() !== "save") {
      return error(
        `用法：set realtime save <分钟>（${MIN_CLEANUP_MINUTES} ~ ${MAX_CLEANUP_MINUTES}）`,
      );
    }

    const minutes = parseCleanupMinutes(args[2]);
    if (minutes === null) {
      return error(
        `分钟数必须是 ${MIN_CLEANUP_MINUTES} ~ ${MAX_CLEANUP_MINUTES} 的整数`,
      );
    }

    try {
      const result = await cleanupRealtime(minutes);
      return {
        lines: [
          `已清理 ${minutes} 分钟之前的消息：删除 ${result.removedMessages} 条、附件 ${result.removedFiles} 个`,
          `当前保留 ${result.kept} 条消息`,
        ],
        changed: result.removedMessages > 0 || result.removedFiles > 0,
      };
    } catch (e) {
      return error(`清理失败：${(e as Error)?.message ?? "unknown"}`);
    }
  }

  if (lower === "set" && args[0]?.toLowerCase() === "password") {
    const notLoggedIn = requireLogin(principal);
    if (notLoggedIn) return notLoggedIn;
    const password = args[1];
    if (!isPasswordAcceptable(password ?? "")) {
      return error("密码至少 6 位、最多 128 位");
    }
    const user = db.users[principal!.username];
    if (!user) return error("当前账号不存在");
    const { salt, passHash } = await hashPassword(password!);
    user.salt = salt;
    user.passHash = passHash;
    user.updatedAt = now;
    await deps.save(db);
    return { lines: ["密码已修改"], changed: true };
  }

  /* ------------------------------ 管理员命令 ------------------------------ */

  if (lower === "add" && args[0]?.toLowerCase() === "user") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;

    const [, name, password, limitRaw] = args;
    const username = normalizeUsername(name);
    if (!username)
      return error("用户名不合法（1-32 位，字母数字 . - _ @ 或中文）");
    if (!isPasswordAcceptable(password ?? "")) {
      return error("密码至少 6 位、最多 128 位");
    }
    if (db.users[username]) return error(`用户 ${username} 已存在`);

    const limit =
      limitRaw === undefined ? DEFAULT_USER_LIMIT : parseLimit(limitRaw);
    if (limit === null) {
      return error(`limit 必须是 -1 ~ ${MAX_DAILY_TOKEN_LIMIT} 的整数`);
    }

    const { salt, passHash } = await hashPassword(password!);
    db.users[username] = {
      username,
      salt,
      passHash,
      dailyTokenLimit: limit,
      role: "user",
      level: 2,
      createdAt: now,
      updatedAt: now,
    };
    await deps.save(db);
    return {
      lines: [`已添加用户 ${username}（每日额度 ${formatLimit(limit)}）`],
      changed: true,
    };
  }

  if (lower === "list" && args[0]?.toLowerCase() === "user") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;

    const users = Object.values(db.users).sort((a, b) =>
      a.username.localeCompare(b.username),
    );
    if (users.length === 0) return { lines: ["（还没有任何用户）"] };

    const lines = [
      `用户列表（${users.length} 个，今天 ${dayKey(
        now,
        db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES,
      )}）：`,
      "用户名            角色    级别  额度        今日已用  状态",
    ];
    for (const user of users) {
      const quota = computeQuota(db, { username: user.username }, now);
      lines.push(
        [
          user.username.padEnd(16, " "),
          (user.role === "admin" ? "管理员" : "用户").padEnd(6, " "),
          String(normalizeLevel(user.level)).padEnd(4, " "),
          formatLimit(user.dailyTokenLimit).padEnd(10, " "),
          String(quota.used).padEnd(8, " "),
          user.disabled ? "已禁用" : "正常",
        ].join(" "),
      );
    }
    return { lines };
  }

  if (lower === "get" && args[0]?.toLowerCase() === "user") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;
    const username = normalizeUsername(args[1]);
    const user = db.users[username];
    if (!user) return error(`用户 ${args[1] ?? ""} 不存在`);
    const quota = computeQuota(db, { username: user.username }, now);
    return {
      lines: [
        `用户名：${user.username}`,
        `角色：${user.role === "admin" ? "管理员" : "用户"}`,
        `级别：${formatLevel(user.level)}`,
        `每日额度：${formatLimit(user.dailyTokenLimit)}`,
        `今日已用：${quota.used}`,
        `状态：${user.disabled ? "已禁用" : "正常"}`,
        `创建时间：${formatTimeInTz(
          user.createdAt || 0,
          db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES,
        )}`,
      ],
    };
  }

  if (lower === "set" && args[0]?.toLowerCase() === "user") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;

    const action = (args[1] ?? "").toLowerCase();
    const username = normalizeUsername(args[2]);
    const user = db.users[username];
    if (!user) return error(`用户 ${args[2] ?? ""} 不存在`);

    if (action === "level") {
      const raw = String(args[3] ?? "").trim();
      const level = Number(raw);
      if (level !== 1 && level !== 2 && level !== 3) {
        return error("级别只能是 1 / 2 / 3（数字越小越高）");
      }
      user.level = level as AccountLevel;
      user.updatedAt = now;
      await deps.save(db);
      return {
        lines: [`已把 ${user.username} 的级别改为 ${formatLevel(user.level)}`],
        changed: true,
      };
    }

    if (action === "limit") {
      const limit = parseLimit(args[3]);
      if (limit === null) {
        return error(`limit 必须是 -1 ~ ${MAX_DAILY_TOKEN_LIMIT} 的整数`);
      }
      user.dailyTokenLimit = limit;
      user.updatedAt = now;
      await deps.save(db);
      return {
        lines: [`已把 ${user.username} 的每日额度改为 ${formatLimit(limit)}`],
        changed: true,
      };
    }

    if (action === "password") {
      const password = args[3];
      if (!isPasswordAcceptable(password ?? "")) {
        return error("密码至少 6 位、最多 128 位");
      }
      const { salt, passHash } = await hashPassword(password!);
      user.salt = salt;
      user.passHash = passHash;
      user.updatedAt = now;
      await deps.save(db);
      return { lines: [`已修改 ${user.username} 的密码`], changed: true };
    }

    if (action === "enable" || action === "disable") {
      user.disabled = action === "disable";
      user.updatedAt = now;
      await deps.save(db);
      return {
        lines: [`已${action === "disable" ? "禁用" : "启用"} ${user.username}`],
        changed: true,
      };
    }

    return error(
      "用法：set user level|limit|password|enable|disable <用户> ...",
    );
  }

  if (lower === "del" && args[0]?.toLowerCase() === "user") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;

    const username = normalizeUsername(args[1]);
    const user = db.users[username];
    if (!user) return error(`用户 ${args[1] ?? ""} 不存在`);
    if (user.username === principal!.username) {
      return error("不能删除当前登录的账号");
    }
    if (user.role === "admin") {
      const admins = Object.values(db.users).filter(
        (item) => item.role === "admin" && !item.disabled,
      );
      if (admins.length <= 1) return error("至少要保留一个可用的管理员账号");
    }

    delete db.users[username];
    delete db.usage[`user:${username}`];
    await deps.save(db);
    return { lines: [`已删除用户 ${username}`], changed: true };
  }

  if (lower === "download" && args[0]?.toLowerCase() === "all") {
    const notAdmin = requireAdmin(principal);
    if (notAdmin) return notAdmin;
    return {
      lines: [
        `已导出 ${Object.keys(db.users).length} 个用户`,
        "（包含密码哈希，请妥善保管）",
      ],
      download: {
        filename: `nextchat-users-${dayKey(
          now,
          db.tzOffsetMinutes ?? DEFAULT_TZ_OFFSET_MINUTES,
        )}.json`,
        content: JSON.stringify(db, null, 2),
      },
    };
  }

  if (lower === "upload") {
    return error(
      "用法：upload all <JSON 内容>（命令行工具支持 upload all <文件路径>）",
    );
  }

  return {
    lines: [
      `未知命令：${cmd}`,
      "输入 help 或 ? 查看可用命令",
      // 排障用：如果这里没有你刚加的命令，说明服务端还在跑旧代码
      `当前服务端支持：${SUPPORTED_COMMANDS.join("、")}`,
    ],
  };
}

/** 未知命令时提示当前服务端认识哪些（也用来判断服务端是不是旧版本） */
const SUPPORTED_COMMANDS = [
  "init",
  "login",
  "logout",
  "get limit",
  "get status",
  "get level",
  "get timezone",
  "set password",
  "set timezone",
  "set realtime save",
  "add user",
  "list user",
  "list user status",
  "get user",
  "set user level|limit|password|enable|disable",
  "del user",
  "download all",
  "upload all",
  "save",
  "help",
];

/** 导入时只保留认识的字段，避免把脏数据写进库 */
function normalizeImportedDb(input: any): {
  users: UsersDb["users"];
  usage: UsersDb["usage"];
} {
  const users: UsersDb["users"] = {};
  const usage: UsersDb["usage"] = {};

  for (const [key, value] of Object.entries<any>(input.users ?? {})) {
    if (!value || typeof value !== "object") continue;
    const username = normalizeUsername(value.username ?? key);
    if (!username || !value.salt || !value.passHash) continue;
    users[username] = {
      username,
      salt: String(value.salt),
      passHash: String(value.passHash),
      dailyTokenLimit: clampLimit(
        value.dailyTokenLimit === undefined
          ? DEFAULT_USER_LIMIT
          : value.dailyTokenLimit,
      ),
      role: value.role === "admin" ? "admin" : "user",
      createdAt: Number(value.createdAt) || Date.now(),
      updatedAt: Number(value.updatedAt) || Date.now(),
      disabled: value.disabled === true,
      note: typeof value.note === "string" ? value.note : undefined,
    };
  }

  for (const [key, value] of Object.entries<any>(input.usage ?? {})) {
    if (!value || typeof value !== "object") continue;
    const day = String(value.day ?? "");
    const tokens = Number(value.tokens);
    if (!day || !Number.isFinite(tokens)) continue;
    usage[key] = { day, tokens: Math.max(0, Math.floor(tokens)) };
  }

  return { users, usage };
}

/**
 * `upload all <JSON>` 的独立处理：payload 原样接收（可能很长 / 带换行）。
 */
async function handleUpload(
  payload: string,
  db: UsersDb,
  principal: ConsolePrincipal,
  deps: ConsoleDeps,
  now: number,
): Promise<ConsoleResult> {
  const notAdmin = requireAdmin(principal);
  if (notAdmin) return notAdmin;

  // 命令行工具可能会包一层引号，去掉它
  let text = payload;
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1);
  }

  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return error("JSON 解析失败");
  }

  const users = parsed?.users;
  if (!users || typeof users !== "object" || !Object.keys(users).length) {
    return error("JSON 里没有 users，拒绝导入");
  }

  const normalized = normalizeImportedDb(parsed);
  if (Object.keys(normalized.users).length === 0) {
    return error("没有可导入的合法用户（需要 salt / passHash）");
  }

  for (const key of Object.keys(db.users)) delete db.users[key];
  for (const key of Object.keys(db.usage)) delete db.usage[key];
  Object.assign(db.users, normalized.users);
  Object.assign(db.usage, normalized.usage);
  await deps.save(db);
  return {
    lines: [`已导入 ${Object.keys(normalized.users).length} 个用户`],
    changed: true,
  };
}
