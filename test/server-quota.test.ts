import { jest } from "@jest/globals";

import {
  addUsage,
  anonDailyTokens,
  clampLimit,
  computeQuota,
  dayKey,
  msUntilReset,
  usageKeyFor,
} from "../app/utils/server/quota";
import { formatTzOffset, parseTzOffset } from "../app/utils/server/users-db";
import {
  emptyDb,
  normalizeDb,
  normalizeSyncConfig,
  normalizeUsername,
  readUsersDb,
  USERS_DB_KEY,
  writeUsersDb,
  type UsersDb,
} from "../app/utils/server/users-db";
import {
  extractTokensFromJson,
  extractTokensFromSse,
} from "../app/utils/server/usage-tracking";

/** 固定一个「北京时间中午」的时间点，避免测试受本地时区影响 */
const NOON_CN = Date.parse("2026-03-05T04:00:00.000Z"); // UTC+8 12:00

function makeDb(patch: (db: UsersDb) => void = () => {}): UsersDb {
  const db = emptyDb();
  db.users.alice = {
    username: "alice",
    salt: "s",
    passHash: "h",
    dailyTokenLimit: 5000,
    createdAt: 1,
    updatedAt: 1,
  };
  patch(db);
  return db;
}

describe("自然日 / 重置时间（UTC+8）", () => {
  test("北京时间跨零点才算新的一天", () => {
    // 北京 03-05 00:00 == UTC 03-04 16:00
    expect(dayKey(Date.parse("2026-03-04T15:59:59.000Z"))).toBe("2026-03-04");
    expect(dayKey(Date.parse("2026-03-04T16:00:00.000Z"))).toBe("2026-03-05");
  });

  test("重置时间在下一个北京零点", () => {
    const midnight = Date.parse("2026-03-04T16:00:00.000Z");
    expect(msUntilReset(midnight)).toBe(24 * 3600 * 1000);
    expect(msUntilReset(midnight - 1)).toBe(1);
    // 中午离重置还有 12 小时
    expect(msUntilReset(NOON_CN)).toBe(12 * 3600 * 1000);
  });
});

describe("配额计算", () => {
  const originalAnon = process.env.ANON_DAILY_TOKENS;

  afterAll(() => {
    if (originalAnon === undefined) delete process.env.ANON_DAILY_TOKENS;
    else process.env.ANON_DAILY_TOKENS = originalAnon;
  });

  test("未登录：默认每 IP 每天 1000", () => {
    delete process.env.ANON_DAILY_TOKENS;
    expect(anonDailyTokens()).toBe(1000);

    const db = makeDb((d) => {
      d.usage["ip:1.2.3.4"] = { day: dayKey(NOON_CN), tokens: 400 };
    });
    const quota = computeQuota(db, { ip: "1.2.3.4" }, NOON_CN);
    expect(quota.limit).toBe(1000);
    expect(quota.used).toBe(400);
    expect(quota.remaining).toBe(600);
    expect(quota.blocked).toBe(false);
  });

  test("达到上限即禁止（不是因为这次生成超了才截断）", () => {
    const db = makeDb((d) => {
      d.usage["ip:1.2.3.4"] = { day: dayKey(NOON_CN), tokens: 1000 };
    });
    expect(computeQuota(db, { ip: "1.2.3.4" }, NOON_CN).blocked).toBe(true);

    // 超过上限也是禁止
    const over = makeDb((d) => {
      d.usage["ip:1.2.3.4"] = { day: dayKey(NOON_CN), tokens: 1200 };
    });
    expect(computeQuota(over, { ip: "1.2.3.4" }, NOON_CN).blocked).toBe(true);
  });

  test("跨天自动归零", () => {
    const db = makeDb((d) => {
      d.usage["ip:1.2.3.4"] = { day: "2026-03-04", tokens: 1000 };
    });
    const quota = computeQuota(db, { ip: "1.2.3.4" }, NOON_CN);
    expect(quota.used).toBe(0);
    expect(quota.blocked).toBe(false);
  });

  test("登录账号按自己的限额；-1 表示无限", () => {
    const db = makeDb((d) => {
      d.usage["user:alice"] = { day: dayKey(NOON_CN), tokens: 4999 };
    });
    expect(computeQuota(db, { username: "alice" }, NOON_CN).blocked).toBe(
      false,
    );

    const unlimited = makeDb((d) => {
      d.users.alice.dailyTokenLimit = -1;
      d.usage["user:alice"] = { day: dayKey(NOON_CN), tokens: 10_000_000 };
    });
    const quota = computeQuota(unlimited, { username: "alice" }, NOON_CN);
    expect(quota.limit).toBe(-1);
    expect(quota.remaining).toBe(-1);
    expect(quota.blocked).toBe(false);
  });

  test("账号额度和 IP 额度互不干扰", () => {
    const db = makeDb((d) => {
      d.usage["ip:9.9.9.9"] = { day: dayKey(NOON_CN), tokens: 1000 };
    });
    expect(computeQuota(db, { ip: "9.9.9.9" }, NOON_CN).blocked).toBe(true);
    expect(computeQuota(db, { username: "alice" }, NOON_CN).blocked).toBe(
      false,
    );
  });

  test("usageKeyFor / addUsage 累加与归零", () => {
    const db = makeDb();
    expect(usageKeyFor({ username: "alice" })).toBe("user:alice");
    expect(usageKeyFor({ ip: "1.1.1.1" })).toBe("ip:1.1.1.1");
    expect(usageKeyFor({})).toBe("ip:unknown");

    addUsage(db, { ip: "1.1.1.1" }, 300, NOON_CN);
    addUsage(db, { ip: "1.1.1.1" }, 200, NOON_CN);
    expect(db.usage["ip:1.1.1.1"]).toEqual({
      day: dayKey(NOON_CN),
      tokens: 500,
    });

    // 第二天写：重新从 0 开始
    addUsage(db, { ip: "1.1.1.1" }, 50, NOON_CN + 24 * 3600 * 1000);
    expect(db.usage["ip:1.1.1.1"].tokens).toBe(50);

    // 0 / 负数忽略
    addUsage(db, { ip: "2.2.2.2" }, 0, NOON_CN);
    expect(db.usage["ip:2.2.2.2"]).toBeUndefined();
  });
});

describe("用户库规范化", () => {
  test("clampLimit 夹到 [-1, 1e8]", () => {
    expect(clampLimit(-5)).toBe(-1);
    expect(clampLimit(0)).toBe(0);
    expect(clampLimit(1234.9)).toBe(1234);
    expect(clampLimit(1e12)).toBe(100_000_000);
    expect(clampLimit(NaN)).toBe(-1);
  });

  test("normalizeUsername 过滤脏值", () => {
    expect(normalizeUsername("  alice  ")).toBe("alice");
    expect(normalizeUsername("张三")).toBe("张三");
    expect(normalizeUsername("a b")).toBe("");
    expect(normalizeUsername("")).toBe("");
    expect(normalizeUsername("x".repeat(33))).toBe("");
  });

  test("normalizeDb 兼容脏数据", () => {
    const db = normalizeDb({
      users: {
        alice: {
          username: "alice",
          salt: "s",
          passHash: "h",
          dailyTokenLimit: 10,
        },
        bad: { passHash: 123 },
      },
      usage: {
        "ip:1.2.3.4": { day: "2026-03-05", tokens: 12.7 },
        broken: { day: "", tokens: 5 },
      },
    });

    expect(db.users.alice.dailyTokenLimit).toBe(10);
    expect(db.users.bad.dailyTokenLimit).toBe(-1);
    expect(db.usage["ip:1.2.3.4"]).toEqual({ day: "2026-03-05", tokens: 12 });
    expect(db.usage.broken).toBeUndefined();
  });
});

describe("Upstash 读写（fetch 注入）", () => {
  const originalUrl = process.env.UPSTASH_URL;
  const originalToken = process.env.UPSTASH_TOKEN;

  beforeEach(() => {
    process.env.UPSTASH_URL = "https://example.upstash.io/";
    process.env.UPSTASH_TOKEN = "token";
  });

  afterAll(() => {
    if (originalUrl === undefined) delete process.env.UPSTASH_URL;
    else process.env.UPSTASH_URL = originalUrl;
    if (originalToken === undefined) delete process.env.UPSTASH_TOKEN;
    else process.env.UPSTASH_TOKEN = originalToken;
  });

  test("没有配置时返回空库、不请求", async () => {
    delete process.env.UPSTASH_URL;
    const fetchImpl = jest.fn();
    await expect(readUsersDb(fetchImpl as any)).resolves.toEqual(emptyDb());
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("读：URL 去掉尾部斜杠，key 存在就解析", async () => {
    const db = makeDb();
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => ({ result: JSON.stringify(db) }),
    }));

    const loaded = await readUsersDb(fetchImpl as any);
    expect(loaded.users.alice.dailyTokenLimit).toBe(5000);
    const url = (fetchImpl as any).mock.calls[0][0];
    expect(url).toBe(`https://example.upstash.io/get/${USERS_DB_KEY}`);
  });

  test("读：key 不存在返回空库", async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => ({ result: null }),
    }));
    await expect(readUsersDb(fetchImpl as any)).resolves.toEqual(emptyDb());
  });

  test("写：POST 到 set/<key>", async () => {
    const fetchImpl = jest.fn(async () => ({ ok: true }));
    const db = makeDb();
    await writeUsersDb(db, fetchImpl as any);
    expect(db.updatedAt).toBeGreaterThan(0);
    const [url, init] = (fetchImpl as any).mock.calls[0];
    expect(url).toBe(`https://example.upstash.io/set/${USERS_DB_KEY}`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body).users.alice.username).toBe("alice");
  });
});

describe("用量解析", () => {
  test("SSE：取最后一个 usage 的 total_tokens", () => {
    const text = [
      'data: {"choices":[{"delta":{"content":"a"}}]}',
      'data: {"choices":[{"delta":{"content":"b"}}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30}}',
      "data: [DONE]",
    ].join("\n\n");
    expect(extractTokensFromSse(text)).toBe(30);
  });

  test("SSE：没有 total_tokens 时用 prompt+completion", () => {
    const text = 'data: {"usage":{"prompt_tokens":7,"completion_tokens":5}}';
    expect(extractTokensFromSse(text)).toBe(12);
  });

  test("SSE：没有 usage 返回 0", () => {
    expect(extractTokensFromSse('data: {"choices":[]}')).toBe(0);
  });

  test("JSON 响应", () => {
    expect(extractTokensFromJson({ usage: { total_tokens: 42 } })).toBe(42);
    expect(
      extractTokensFromJson({
        usage: { prompt_tokens: 5, completion_tokens: 6 },
      }),
    ).toBe(11);
    expect(extractTokensFromJson({ usage: {} })).toBe(0);
    expect(extractTokensFromJson(null)).toBe(0);
    expect(extractTokensFromJson({})).toBe(0);
  });
});

describe("用户库往返：登录记录与同步配置不能被 normalizeDb 丢掉", () => {
  test("logins / syncConfig 写库再读出来还在", () => {
    const normalized = normalizeDb({
      users: {
        admin: {
          username: "admin",
          salt: "s",
          passHash: "h",
          role: "admin",
          dailyTokenLimit: -1,
          logins: [
            { at: 1000, ip: "1.1.1.1", via: "web" },
            { at: 2000, ip: "2.2.2.2", via: "console" },
            { at: 3000, ip: "3.3.3.3", via: "web" },
          ],
          syncConfig: {
            endpoint: "https://my.upstash.io",
            token: "tok",
            backupName: "admin",
            updatedAt: 123,
          },
        },
      },
    });

    const user = normalized.users.admin;
    expect(user.logins).toHaveLength(3);
    // 新的在前
    expect(user.logins![0].ip).toBe("3.3.3.3");
    expect(user.logins![0].via).toBe("web");
    expect(user.syncConfig).toEqual({
      endpoint: "https://my.upstash.io",
      token: "tok",
      backupName: "admin",
      updatedAt: 123,
    });
  });

  test("logins 超过 10 条只留最新 10 条", () => {
    const logins = Array.from({ length: 15 }, (_, i) => ({
      at: (i + 1) * 1000,
      ip: `10.0.0.${i}`,
      via: "web",
    }));
    const normalized = normalizeDb({
      users: {
        u1: { username: "u1", salt: "s", passHash: "h", logins },
      },
    });
    expect(normalized.users.u1.logins).toHaveLength(10);
    expect(normalized.users.u1.logins![0].at).toBe(15000);
  });

  test("normalizeSyncConfig 过滤脏值", () => {
    expect(normalizeSyncConfig(null)).toBeUndefined();
    expect(normalizeSyncConfig({})).toBeUndefined();
    expect(
      normalizeSyncConfig({ endpoint: "  ", token: "", backupName: "  " }),
    ).toBeUndefined();

    const ok = normalizeSyncConfig({
      endpoint: "  https://a.upstash.io  ",
      token: " t ",
      backupName: " name ",
    });
    expect(ok).toEqual({
      endpoint: "https://a.upstash.io",
      token: "t",
      backupName: "name",
      updatedAt: expect.any(Number),
    });
  });
});

describe("时区（set timezone）", () => {
  test("parseTzOffset 解析各种写法", () => {
    expect(parseTzOffset("+08:00")).toBe(480);
    expect(parseTzOffset("-01:00")).toBe(-60);
    expect(parseTzOffset("+5:30")).toBe(330);
    expect(parseTzOffset("+08")).toBe(480);
    expect(parseTzOffset("-12:00")).toBe(-720);
    expect(parseTzOffset("+14:00")).toBe(840);

    // 非法
    expect(parseTzOffset("08:00")).toBeNull(); // 必须带符号
    expect(parseTzOffset("+15:00")).toBeNull();
    expect(parseTzOffset("-13:00")).toBeNull();
    expect(parseTzOffset("+08:60")).toBeNull();
    expect(parseTzOffset("abc")).toBeNull();
    expect(parseTzOffset("")).toBeNull();
  });

  test("formatTzOffset 补零", () => {
    expect(formatTzOffset(480)).toBe("+08:00");
    expect(formatTzOffset(-60)).toBe("-01:00");
    expect(formatTzOffset(330)).toBe("+05:30");
    expect(formatTzOffset(0)).toBe("+00:00");
  });

  test("自然日 / 重置时间跟随时区", () => {
    // UTC 2026-03-04 20:00
    const now = Date.parse("2026-03-04T20:00:00.000Z");
    expect(dayKey(now, 480)).toBe("2026-03-05"); // UTC+8 → 次日 04:00
    expect(dayKey(now, -60)).toBe("2026-03-04"); // UTC-1 → 19:00
    expect(dayKey(now, 840)).toBe("2026-03-05"); // UTC+14 → 10:00 次日

    // 距离「该时区零点」的时间
    // UTC+8 下是次日 04:00 → 距离 03-06 零点还有 20h
    expect(msUntilReset(now, 480)).toBe(20 * 3600 * 1000);
    expect(msUntilReset(now, -60)).toBe(5 * 3600 * 1000);
    expect(msUntilReset(now, 840)).toBe(14 * 3600 * 1000);
  });

  test("computeQuota 用库里的时区判定当天用量", () => {
    const now = Date.parse("2026-03-04T20:00:00.000Z");
    const db = emptyDb();
    // UTC+8 下这一天是 03-05
    db.tzOffsetMinutes = 480;
    db.usage["ip:1.2.3.4"] = { day: "2026-03-05", tokens: 1000 };

    expect(computeQuota(db, { ip: "1.2.3.4" }, now).blocked).toBe(true);
    // 换成 UTC-1：这一天是 03-04，03-05 的记录不算今天
    db.tzOffsetMinutes = -60;
    expect(computeQuota(db, { ip: "1.2.3.4" }, now).used).toBe(0);
  });

  test("normalizeDb 保留时区，非法值回落到默认 +08:00", () => {
    expect(normalizeDb({ tzOffsetMinutes: 330 }).tzOffsetMinutes).toBe(330);
    expect(normalizeDb({ tzOffsetMinutes: 9999 }).tzOffsetMinutes).toBe(480);
    expect(normalizeDb({}).tzOffsetMinutes).toBe(480);
  });
});
