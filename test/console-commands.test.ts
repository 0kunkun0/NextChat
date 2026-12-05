import { webcrypto } from "crypto";
import { TextDecoder, TextEncoder } from "util";

Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
if (typeof globalThis.TextEncoder === "undefined") {
  (globalThis as any).TextEncoder = TextEncoder;
}
if (typeof globalThis.TextDecoder === "undefined") {
  (globalThis as any).TextDecoder = TextDecoder;
}

import { jest } from "@jest/globals";

import {
  ADMIN_DEFAULT_PASSWORD,
  executeConsoleCommand,
  tokenize,
  type ConsoleDeps,
  type ConsolePrincipal,
} from "../app/utils/server/console";
import { hashPassword } from "../app/utils/server/password";
import { formatTimeInTz } from "../app/utils/server/users-db";
import type { RealtimeMessage } from "../app/utils/server/realtime";
import { emptyDb, type UsersDb } from "../app/utils/server/users-db";

const ADMIN: ConsolePrincipal = { username: "admin", role: "admin" };

function makeDeps() {
  const saved: UsersDb[] = [];
  const deps: ConsoleDeps = {
    save: jest.fn(async (db: UsersDb) => {
      saved.push(JSON.parse(JSON.stringify(db)));
    }),
    signToken: jest.fn(async (username: string, role: "admin" | "user") => {
      return `token:${username}:${role}`;
    }),
  };
  return { deps, saved };
}

async function seededDb(): Promise<UsersDb> {
  const db = emptyDb();
  const { salt, passHash } = await hashPassword(ADMIN_DEFAULT_PASSWORD);
  db.users.admin = {
    username: "admin",
    salt,
    passHash,
    dailyTokenLimit: -1,
    role: "admin",
    level: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  return db;
}

async function run(
  line: string,
  db: UsersDb,
  principal: ConsolePrincipal,
  deps: ConsoleDeps,
) {
  return executeConsoleCommand(line, db, principal, deps);
}

describe("tokenize", () => {
  test("按空白切分，支持引号", () => {
    expect(tokenize("add user alice 123456 500")).toEqual([
      "add",
      "user",
      "alice",
      "123456",
      "500",
    ]);
    expect(tokenize('set password "a b c"')).toEqual([
      "set",
      "password",
      "a b c",
    ]);
    expect(tokenize("   ")).toEqual([]);
  });
});

describe("控制台：初始化 / 登录", () => {
  test("init 在空库上创建 admin，并禁用再次初始化", async () => {
    const { deps, saved } = makeDeps();
    const db = emptyDb();

    const result = await run("init", db, null, deps);
    expect(result.lines.join("\n")).toContain("初始化完成");
    expect(db.users.admin?.role).toBe("admin");
    expect(db.users.admin?.dailyTokenLimit).toBe(-1);
    expect(saved).toHaveLength(1);

    const again = await run("init", db, null, deps);
    expect(again.lines.join("\n")).toContain("已经初始化");
  });

  test("login 成功返回令牌和角色；密码错 / 被禁用则失败", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();

    const ok = await run(
      `login admin ${ADMIN_DEFAULT_PASSWORD}`,
      db,
      null,
      deps,
    );
    expect(ok.token).toBe("token:admin:admin");
    expect(ok.user).toBe("admin");
    expect(ok.role).toBe("admin");
    // 响应里不能出现密码哈希
    expect(JSON.stringify(ok)).not.toContain(db.users.admin.passHash);

    const bad = await run("login admin wrong-pass", db, null, deps);
    expect(bad.token).toBeUndefined();
    expect(bad.lines.join("")).toContain("不正确");

    db.users.admin.disabled = true;
    const disabled = await run(
      `login admin ${ADMIN_DEFAULT_PASSWORD}`,
      db,
      null,
      deps,
    );
    expect(disabled.token).toBeUndefined();
  });

  test("未登录不能查看额度 / 改密码", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    expect((await run("get limit", db, null, deps)).lines.join("")).toContain(
      "请先登录",
    );
    expect(
      (await run("set password newpass", db, null, deps)).lines.join(""),
    ).toContain("请先登录");
  });
});

describe("控制台：普通用户命令", () => {
  test("get limit 显示额度与已用", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    db.users.admin.dailyTokenLimit = 5000;
    const result = await run("get limit", db, ADMIN, deps);
    const text = result.lines.join("\n");
    expect(text).toContain("5000");
    expect(text).toContain("今日已用");
  });

  test("set password 改自己的密码（并写库）", async () => {
    const { deps, saved } = makeDeps();
    const db = await seededDb();
    const oldHash = db.users.admin.passHash;

    const result = await run("set password new-password", db, ADMIN, deps);
    expect(result.changed).toBe(true);
    expect(db.users.admin.passHash).not.toBe(oldHash);
    expect(saved).toHaveLength(1);

    const login = await run("login admin new-password", db, null, deps);
    expect(login.token).toBeTruthy();
  });

  test("弱密码被拒绝", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    expect(
      (await run("set password 123", db, ADMIN, deps)).lines.join(""),
    ).toContain("至少 6 位");
  });
});

describe("控制台：管理员命令", () => {
  test("普通用户执行管理命令被拒绝", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    const user: ConsolePrincipal = { username: "admin", role: "user" };
    const result = await run("list user", db, user, deps);
    expect(result.lines.join("")).toContain("管理员权限");
  });

  test("add user 默认额度 1000，并校验参数", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();

    const added = await run("add user alice alice-pass", db, ADMIN, deps);
    expect(added.lines.join("")).toContain("alice");
    expect(db.users.alice.dailyTokenLimit).toBe(1000);
    expect(db.users.alice.role).toBe("user");

    const dup = await run("add user alice other-pass", db, ADMIN, deps);
    expect(dup.lines.join("")).toContain("已存在");

    const badLimit = await run("add user bob bob-pass 1e12", db, ADMIN, deps);
    expect(badLimit.lines.join("")).toContain("limit");

    const okLimit = await run("add user carol carol-pass 300", db, ADMIN, deps);
    expect(okLimit.changed).toBe(true);
    expect(db.users.carol.dailyTokenLimit).toBe(300);
  });

  test("set user limit / password / enable / disable", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass", db, ADMIN, deps);

    const limit = await run("set user limit alice 42", db, ADMIN, deps);
    expect(limit.changed).toBe(true);
    expect(db.users.alice.dailyTokenLimit).toBe(42);

    const unlimited = await run("set user limit alice -1", db, ADMIN, deps);
    expect(unlimited.lines.join("")).toContain("不限");
    expect(db.users.alice.dailyTokenLimit).toBe(-1);

    const bad = await run("set user limit alice 100000000000", db, ADMIN, deps);
    expect(bad.lines.join("")).toContain("limit");
    expect(db.users.alice.dailyTokenLimit).toBe(-1);

    const pass = await run(
      "set user password alice brand-new",
      db,
      ADMIN,
      deps,
    );
    expect(pass.changed).toBe(true);
    expect(
      (await run("login alice brand-new", db, null, deps)).token,
    ).toBeTruthy();

    await run("set user disable alice", db, ADMIN, deps);
    expect(db.users.alice.disabled).toBe(true);
    expect(
      (await run("login alice brand-new", db, null, deps)).token,
    ).toBeUndefined();

    await run("set user enable alice", db, ADMIN, deps);
    expect(db.users.alice.disabled).toBe(false);
  });

  test("del user：不能删自己，也不能删掉最后一个管理员", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass", db, ADMIN, deps);

    const self = await run("del user admin", db, ADMIN, deps);
    expect(self.lines.join("")).toContain("不能删除当前登录的账号");

    const removed = await run("del user alice", db, ADMIN, deps);
    expect(removed.changed).toBe(true);
    expect(db.users.alice).toBeUndefined();
  });

  test("list user 输出包含用户名和额度", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass 250", db, ADMIN, deps);

    const result = await run("list user", db, ADMIN, deps);
    const text = result.lines.join("\n");
    expect(text).toContain("admin");
    expect(text).toContain("alice");
    expect(text).toContain("250");
  });

  test("download all 导出 JSON；upload all 覆盖导入", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass 250", db, ADMIN, deps);

    const exported = await run("download all", db, ADMIN, deps);
    expect(exported.download?.filename).toContain("nextchat-users-");
    const parsed = JSON.parse(exported.download!.content);
    expect(Object.keys(parsed.users).sort()).toEqual(["admin", "alice"]);

    const upload = await run(
      `upload all ${JSON.stringify(parsed)}`,
      db,
      ADMIN,
      deps,
    );
    expect(upload.changed).toBe(true);
    expect(Object.keys(db.users).sort()).toEqual(["admin", "alice"]);
  });

  test("upload all 拒绝没有 users 的 JSON", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    const result = await run('upload all {"foo":1}', db, ADMIN, deps);
    expect(result.lines.join("")).toContain("没有 users");
  });
});

describe("控制台：辅助命令与未知命令", () => {
  test("help / save / 未知命令", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();

    expect((await run("help", db, null, deps)).lines.length).toBeGreaterThan(5);
    expect((await run("?", db, null, deps)).lines.length).toBeGreaterThan(5);
    expect((await run("save", db, null, deps)).lines.join("")).toContain(
      "实时写入",
    );

    const unknown = await run("frobnicate", db, null, deps);
    expect(unknown.lines.join("")).toContain("未知命令");
    expect(unknown.lines.join("")).toContain("help");
  });

  test("logout 让客户端清掉令牌", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    const result = await run("logout", db, ADMIN, deps);
    expect(result.user).toBe("");
    expect(result.role).toBeUndefined();
  });
});

describe("控制台：登录记录（get status / list user status）", () => {
  function depsWithIp(ip = "1.2.3.4") {
    const saved: string[] = [];
    const deps: ConsoleDeps = {
      save: async (db) => {
        saved.push(db.users.admin?.logins?.[0]?.ip ?? "");
      },
      signToken: async (username, role) => `token:${username}:${role}`,
      ip,
    };
    return { deps, saved };
  }

  test("登录会记录时间和 IP", async () => {
    const { deps } = depsWithIp("9.9.9.9");
    const db = await seededDb();
    await run(`login admin ${ADMIN_DEFAULT_PASSWORD}`, db, null, deps);

    expect(db.users.admin.logins).toHaveLength(1);
    expect(db.users.admin.logins![0].ip).toBe("9.9.9.9");
    expect(db.users.admin.logins![0].via).toBe("console");
  });

  test("只保留最近 10 条", async () => {
    const { deps } = depsWithIp();
    const db = await seededDb();
    for (let i = 0; i < 12; i += 1) {
      await run(`login admin ${ADMIN_DEFAULT_PASSWORD}`, db, null, deps);
    }
    expect(db.users.admin.logins).toHaveLength(10);
  });

  test("get status 需要登录，并输出 IP", async () => {
    const { deps } = depsWithIp("5.5.5.5");
    const db = await seededDb();
    await run(`login admin ${ADMIN_DEFAULT_PASSWORD}`, db, null, deps);

    expect((await run("get status", db, null, deps)).lines.join("")).toContain(
      "请先登录",
    );

    const result = await run("get status", db, ADMIN, deps);
    const text = result.lines.join("\n");
    expect(text).toContain("5.5.5.5");
    expect(text).toContain("登录");
  });

  test("list user status 仅管理员可用，列出所有用户", async () => {
    const { deps } = depsWithIp("8.8.8.8");
    const db = await seededDb();
    await run("add user alice alice-pass", db, ADMIN, deps);
    await run(`login admin ${ADMIN_DEFAULT_PASSWORD}`, db, null, deps);
    await run("login alice alice-pass", db, null, deps);

    const denied = await run(
      "list user status",
      db,
      {
        username: "alice",
        role: "user",
      },
      deps,
    );
    expect(denied.lines.join("")).toContain("管理员权限");

    const result = await run("list user status", db, ADMIN, deps);
    const text = result.lines.join("\n");
    expect(text).toContain("admin");
    expect(text).toContain("alice");
    expect(text).toContain("8.8.8.8");
  });
});

describe("控制台：账号级别", () => {
  test("init 创建的 admin 是 1 级（最高）", async () => {
    const { deps } = makeDeps();
    const db = emptyDb();
    await run("init", db, null, deps);
    expect(db.users.admin.level).toBe(1);
  });

  test("add user 默认 2 级", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass", db, ADMIN, deps);
    expect(db.users.alice.level).toBe(2);
  });

  test("set user level 改级别，非法值被拒绝", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass", db, ADMIN, deps);

    const ok = await run("set user level alice 3", db, ADMIN, deps);
    expect(ok.changed).toBe(true);
    expect(db.users.alice.level).toBe(3);

    const back = await run("set user level alice 1", db, ADMIN, deps);
    expect(back.lines.join("")).toContain("1 级");
    expect(db.users.alice.level).toBe(1);

    const bad = await run("set user level alice 5", db, ADMIN, deps);
    expect(bad.lines.join("")).toContain("只能是 1 / 2 / 3");
    expect(db.users.alice.level).toBe(1);
  });

  test("普通用户改不了级别", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass", db, ADMIN, deps);
    const result = await run(
      "set user level alice 3",
      db,
      {
        username: "alice",
        role: "user",
      },
      deps,
    );
    expect(result.lines.join("")).toContain("管理员权限");
    expect(db.users.alice.level).toBe(2);
  });

  test("get level 显示自己的级别，list user 显示级别列", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();

    const mine = await run("get level", db, ADMIN, deps);
    expect(mine.lines.join("")).toContain("1 级");

    const list = await run("list user", db, ADMIN, deps);
    expect(list.lines.join("\n")).toContain("级别");
  });
});

describe("控制台：set user level 与 set realtime save", () => {
  test("set user level 的各种写法都有明确结果（不会是未知命令）", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    await run("add user alice alice-pass", db, ADMIN, deps);

    // 正常
    const ok = await run("set user level alice 3", db, ADMIN, deps);
    expect(db.users.alice.level).toBe(3);
    expect(ok.lines.join("")).not.toContain("未知命令");

    // 多个空格也认得
    const spaced = await run(
      "  set   user   level   alice   1  ",
      db,
      ADMIN,
      deps,
    );
    expect(spaced.lines.join("")).not.toContain("未知命令");
    expect(db.users.alice.level).toBe(1);

    // 缺参数：给用法/校验提示，而不是未知命令
    const missing = await run("set user level alice", db, ADMIN, deps);
    expect(missing.lines.join("")).toContain("1 / 2 / 3");

    // 用户不存在
    const nobody = await run("set user level nobody 1", db, ADMIN, deps);
    expect(nobody.lines.join("")).toContain("不存在");
  });

  test("set realtime save 校验参数与权限", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();

    // 参数非法（不触网）
    const bad = await run("set realtime save abc", db, ADMIN, deps);
    expect(bad.lines.join("")).toContain("1 ~ 999999");

    const zero = await run("set realtime save 0", db, ADMIN, deps);
    expect(zero.lines.join("")).toContain("1 ~ 999999");

    const tooBig = await run("set realtime save 1000000", db, ADMIN, deps);
    expect(tooBig.lines.join("")).toContain("1 ~ 999999");

    // 写法不对
    const wrong = await run("set realtime xxx 10", db, ADMIN, deps);
    expect(wrong.lines.join("")).toContain("用法：set realtime save");

    // 非管理员被拒
    const denied = await run(
      "set realtime save 10",
      db,
      {
        username: "alice",
        role: "user",
      },
      deps,
    );
    expect(denied.lines.join("")).toContain("管理员权限");
  });

  test("set realtime save 正常执行会走清理逻辑（未配置存储时报错而不是崩）", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    const saved = process.env.UPSTASH_URL;
    delete process.env.UPSTASH_URL;
    try {
      const result = await run("set realtime save 60", db, ADMIN, deps);
      expect(result.lines.join("")).toMatch(/清理失败|已清理/);
    } finally {
      if (saved !== undefined) process.env.UPSTASH_URL = saved;
    }
  });
});

describe("控制台：时区命令", () => {
  test("set timezone 设置 / get timezone 查看（管理员）", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    expect(db.tzOffsetMinutes).toBeDefined();

    const set = await run("set timezone -01:00", db, ADMIN, deps);
    expect(set.changed).toBe(true);
    expect(db.tzOffsetMinutes).toBe(-60);
    expect(set.lines.join("")).toContain("-01:00");

    const get = await run("get timezone", db, null, deps);
    expect(get.lines.join("")).toContain("-01:00");

    const plus = await run("set timezone +05:30", db, ADMIN, deps);
    expect(plus.lines.join("")).toContain("+05:30");
    expect(db.tzOffsetMinutes).toBe(330);
  });

  test("非法时区 / 缺参数 / 权限", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();

    expect(
      (await run("set timezone abc", db, ADMIN, deps)).lines.join(""),
    ).toContain("时区格式不对");
    expect(
      (await run("set timezone +15:00", db, ADMIN, deps)).lines.join(""),
    ).toContain("时区格式不对");
    expect(
      (await run("set timezone +08:60", db, ADMIN, deps)).lines.join(""),
    ).toContain("时区格式不对");
    expect(
      (await run("set timezone", db, ADMIN, deps)).lines.join(""),
    ).toContain("用法：set timezone");

    const denied = await run(
      "set timezone +09:00",
      db,
      {
        username: "alice",
        role: "user",
      },
      deps,
    );
    expect(denied.lines.join("")).toContain("管理员权限");
  });
});

describe("登录记录按库里的时区显示", () => {
  const before = process.env.UPSTASH_URL;
  beforeEach(() => {
    delete process.env.UPSTASH_URL;
  });
  afterAll(() => {
    if (before !== undefined) process.env.UPSTASH_URL = before;
  });

  test("formatTimeInTz 使用偏移量而不是服务器时区", () => {
    // UTC 2026-12-05T08:43:00Z
    const at = Date.parse("2026-12-05T08:43:00.000Z");
    expect(formatTimeInTz(at, 480)).toBe("2026-12-05 16:43:00"); // UTC+8
    expect(formatTimeInTz(at, -60)).toBe("2026-12-05 07:43:00"); // UTC-1
    expect(formatTimeInTz(at, 0)).toBe("2026-12-05 08:43:00");
    expect(formatTimeInTz(at, 840)).toBe("2026-12-05 22:43:00"); // UTC+14
  });

  test("get status 输出的是本地偏移时间（UTC+8 → 傍晚显示傍晚）", async () => {
    const { deps } = makeDeps();
    const db = await seededDb();
    db.tzOffsetMinutes = 480;

    // UTC 10:30 = 北京时间 18:30
    const at = Date.parse("2026-12-05T10:30:00.000Z");
    await executeConsoleCommand("login admin Admin@123", db, null, deps, at);

    const result = await run("get status", db, ADMIN, deps);
    expect(result.lines.join("\\n")).toContain("18:30");
  });
});

describe("控制台：实时聊天命令", () => {
  function makeRealtime() {
    const messages: RealtimeMessage[] = [];
    return {
      messages,
      service: {
        list: async (limit: number) =>
          [...messages].sort((a, b) => a.createdAt - b.createdAt).slice(-limit),
        send: async (message: RealtimeMessage) => {
          messages.push(message);
        },
      },
    };
  }

  function depsWithRealtime(service: any) {
    const { deps } = makeDeps();
    return { ...deps, realtime: service };
  }

  test("send realtime 以当前账号发送，get realtime 列出来（时间按库时区）", async () => {
    const { messages, service } = makeRealtime();
    const deps = depsWithRealtime(service);
    const db = await seededDb();
    db.tzOffsetMinutes = 480;

    const sent = await executeConsoleCommand(
      "send realtime 大家好，这是公告",
      db,
      ADMIN,
      deps,
      Date.parse("2026-12-05T10:30:00.000Z"), // 北京 18:30
    );
    expect(sent.changed).toBe(true);
    expect(messages).toHaveLength(1);
    expect(messages[0].author).toBe("admin");
    expect(messages[0].content).toBe("大家好，这是公告");

    const listed = await run("get realtime 5", db, ADMIN, deps);
    const text = listed.lines.join("\n");
    expect(text).toContain("admin");
    expect(text).toContain("大家好，这是公告");
    expect(text).toContain("18:30");
  });

  test("send realtime 需要登录、需要内容", async () => {
    const { service } = makeRealtime();
    const deps = depsWithRealtime(service);
    const db = await seededDb();

    expect(
      (await run("send realtime hi", db, null, deps)).lines.join(""),
    ).toContain("请先登录");

    expect(
      (await run("send realtime", db, ADMIN, deps)).lines.join(""),
    ).toContain("用法：send realtime");

    expect(
      (await run("get realtime", db, null, deps)).lines.join(""),
    ).toContain("请先登录");
  });

  test("空列表 / 条数限制", async () => {
    const { service } = makeRealtime();
    const deps = depsWithRealtime(service);
    const db = await seededDb();

    expect(
      (await run("get realtime", db, ADMIN, deps)).lines.join(""),
    ).toContain("还没有消息");

    // 发 3 条，只取最近 2 条
    for (const text of ["一", "二", "三"]) {
      await executeConsoleCommand(
        `send realtime ${text}`,
        db,
        ADMIN,
        deps,
        Date.now(),
      );
    }
    const listed = await run("get realtime 2", db, ADMIN, deps);
    expect(listed.lines.join("\n")).toContain("三");
    expect(listed.lines.join("\n")).not.toContain("一:");
  });
});
