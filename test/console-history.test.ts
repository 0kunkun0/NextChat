import {
  isClearHistoryCommand,
  isSensitiveCommand,
  redactCommand,
} from "../app/utils/console-history";

/**
 * 控制台历史里不能出现密码：`login admin 密码` 按 ↑ 就能翻出来是事故。
 */
describe("isSensitiveCommand", () => {
  test("识别带密码的命令", () => {
    expect(isSensitiveCommand("login admin Admin@123")).toBe(true);
    expect(isSensitiveCommand("  LOGIN  admin  x  ")).toBe(true);
    expect(isSensitiveCommand("set password my-pass")).toBe(true);
    expect(isSensitiveCommand("set user password alice my-pass")).toBe(true);
  });

  test("普通命令不算敏感", () => {
    expect(isSensitiveCommand("get timezone")).toBe(false);
    expect(isSensitiveCommand("list user")).toBe(false);
    expect(isSensitiveCommand("login")).toBe(false); // 只有命令本身，没密码
    expect(isSensitiveCommand("set user level alice 1")).toBe(false);
    expect(isSensitiveCommand("upload all /tmp/users.json")).toBe(false);
  });
});

describe("redactCommand", () => {
  test("login 打码", () => {
    expect(redactCommand("login admin Admin@123")).toBe("login admin ******");
    expect(redactCommand("  login  bob   p@ss word  ")).toBe(
      "login bob ******",
    );
    // 没密码就不补
    expect(redactCommand("login admin")).toBe("login admin");
  });

  test("set password / set user password 打码", () => {
    expect(redactCommand("set password my-pass")).toBe("set password ******");
    expect(redactCommand("set user password alice my-pass")).toBe(
      "set user password alice ******",
    );
  });

  test("普通命令原样返回", () => {
    expect(redactCommand("get status")).toBe("get status");
    expect(redactCommand("set timezone +08:00")).toBe("set timezone +08:00");
    expect(redactCommand("upload all /tmp/x.json")).toBe(
      "upload all /tmp/x.json",
    );
  });
});

describe("isClearHistoryCommand", () => {
  test("支持 history clear / history -c / clear history", () => {
    expect(isClearHistoryCommand("history clear")).toBe(true);
    expect(isClearHistoryCommand("HISTORY -C")).toBe(true);
    expect(isClearHistoryCommand("clear history")).toBe(true);
    expect(isClearHistoryCommand("history")).toBe(false);
    expect(isClearHistoryCommand("clear")).toBe(false); // clear 是清屏
  });
});
