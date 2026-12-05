import {
  evaluateSyncAccess,
  normalizeEndpoint,
  resolveDefaultBackupName,
} from "../app/utils/server/sync-access";

/**
 * 账号级别对云端同步的限制：
 *   1 级 = 备份名自定义
 *   2 级 = 备份名 = 账号名
 *   3 级 = 只能用自己的 Upstash，且不能和服务端地址相同
 */
describe("normalizeEndpoint", () => {
  test("统一协议、大小写和末尾斜杠", () => {
    expect(normalizeEndpoint("https://A.upstash.io/")).toBe(
      "https://a.upstash.io",
    );
    expect(normalizeEndpoint("a.upstash.io")).toBe("https://a.upstash.io");
    expect(normalizeEndpoint("  https://a.upstash.io/api/  ")).toBe(
      "https://a.upstash.io/api",
    );
    expect(normalizeEndpoint("")).toBe("");
  });
});

describe("evaluateSyncAccess", () => {
  const serverUrl = "https://server.upstash.io";

  test("1 级：备份名和地址都随便填", () => {
    const result = evaluateSyncAccess({
      level: 1,
      account: "alice",
      backupName: "my-backup",
      endpoint: "",
      serverUrl,
    });
    expect(result.ok).toBe(true);
    expect(result.backupName).toBe("my-backup");
  });

  test("2 级：备份名固定为账号名（写错也会被回填，不报错）", () => {
    const ok = evaluateSyncAccess({
      level: 2,
      account: "alice",
      backupName: "alice",
      endpoint: "",
      serverUrl,
    });
    expect(ok.ok).toBe(true);

    const locked = evaluateSyncAccess({
      level: 2,
      account: "alice",
      backupName: "someone-else",
      endpoint: "",
      serverUrl,
    });
    // 写错不会让同步失败：服务端直接回填账号名，code 只作提示
    expect(locked.ok).toBe(true);
    expect(locked.code).toBe("name-locked");
    expect(locked.backupName).toBe("alice");
  });

  test("2 级：备份名留空时按账号名算（服务端会回填）", () => {
    const result = evaluateSyncAccess({
      level: 2,
      account: "alice",
      backupName: "",
      endpoint: "",
      serverUrl,
    });
    expect(result.ok).toBe(true);
    expect(result.backupName).toBe("alice");
  });

  test("3 级：必须填地址", () => {
    const result = evaluateSyncAccess({
      level: 3,
      account: "alice",
      backupName: "alice",
      endpoint: "",
      serverUrl,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("own-db-required");
  });

  test("3 级：地址不能和服务端 UPSTASH_URL 相同（含写法差异）", () => {
    const same = evaluateSyncAccess({
      level: 3,
      account: "alice",
      backupName: "alice",
      endpoint: "https://SERVER.upstash.io/",
      serverUrl,
    });
    expect(same.ok).toBe(false);
    expect(same.code).toBe("server-db-forbidden");

    const own = evaluateSyncAccess({
      level: 3,
      account: "alice",
      backupName: "alice",
      endpoint: "https://my-own.upstash.io",
      serverUrl,
    });
    expect(own.ok).toBe(true);
  });

  test("服务端没配 UPSTASH_URL 时，3 级只要求填地址", () => {
    const result = evaluateSyncAccess({
      level: 3,
      account: "alice",
      backupName: "alice",
      endpoint: "https://any.upstash.io",
      serverUrl: "",
    });
    expect(result.ok).toBe(true);
  });
});

describe("resolveDefaultBackupName（2 级账号的备份名锁死）", () => {
  test("2 级账号用账号名，忽略服务端默认备份名", () => {
    expect(
      resolveDefaultBackupName({
        level: 2,
        account: "alice",
        serverDefault: "chat-next-web-store",
      }),
    ).toBe("alice");
  });

  test("1 级 / 未登录用服务端默认备份名", () => {
    expect(
      resolveDefaultBackupName({
        level: 1,
        account: "admin",
        serverDefault: "chat-next-web-store",
      }),
    ).toBe("chat-next-web-store");

    expect(
      resolveDefaultBackupName({
        level: null,
        serverDefault: "  chat-next-web-store  ",
      }),
    ).toBe("chat-next-web-store");
  });

  test("服务端没配备份名时返回空串", () => {
    expect(resolveDefaultBackupName({ level: 1, serverDefault: null })).toBe(
      "",
    );
  });
});
