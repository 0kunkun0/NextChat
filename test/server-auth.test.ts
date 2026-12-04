import { webcrypto } from "crypto";
import { TextDecoder, TextEncoder } from "util";
import { jest } from "@jest/globals";

// jsdom 的 crypto 没有 subtle，这里用 Node 的实现
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
// jsdom 也没有 TextEncoder / TextDecoder
if (typeof globalThis.TextEncoder === "undefined") {
  (globalThis as any).TextEncoder = TextEncoder;
}
if (typeof globalThis.TextDecoder === "undefined") {
  (globalThis as any).TextDecoder = TextDecoder;
}

import {
  hashPassword,
  isPasswordAcceptable,
  verifyPassword,
} from "../app/utils/server/password";
import {
  clearSessionCookieHeader,
  readSessionCookie,
  sessionCookieHeader,
  sessionSecretConfigured,
  signSession,
  verifySession,
} from "../app/utils/server/session";

describe("服务端密码哈希", () => {
  test("哈希后能用原密码校验通过", async () => {
    const { salt, passHash } = await hashPassword("hunter2-ok");
    expect(salt).not.toBe(passHash);
    await expect(verifyPassword("hunter2-ok", salt, passHash)).resolves.toBe(
      true,
    );
  });

  test("错误密码 / 空值一律失败", async () => {
    const { salt, passHash } = await hashPassword("correct-horse");
    await expect(verifyPassword("wrong-pass", salt, passHash)).resolves.toBe(
      false,
    );
    await expect(verifyPassword("", salt, passHash)).resolves.toBe(false);
    await expect(verifyPassword("correct-horse", "", passHash)).resolves.toBe(
      false,
    );
    await expect(verifyPassword("correct-horse", salt, "")).resolves.toBe(
      false,
    );
  });

  test("同一密码两次哈希不同（每次新盐）", async () => {
    const a = await hashPassword("same-password");
    const b = await hashPassword("same-password");
    expect(a.salt).not.toBe(b.salt);
    expect(a.passHash).not.toBe(b.passHash);
  });

  test("密码长度下限", () => {
    expect(isPasswordAcceptable("12345")).toBe(false);
    expect(isPasswordAcceptable("123456")).toBe(true);
    expect(isPasswordAcceptable("x".repeat(129))).toBe(false);
  });
});

describe("会话令牌", () => {
  const originalSecret = process.env.AUTH_SECRET;
  const originalToken = process.env.REMOTE_CTRL_TOKEN;

  beforeEach(() => {
    process.env.AUTH_SECRET = "test-secret-123456";
    delete process.env.REMOTE_CTRL_TOKEN;
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = originalSecret;
    if (originalToken !== undefined)
      process.env.REMOTE_CTRL_TOKEN = originalToken;
  });

  test("签发后能验出用户名", async () => {
    const token = await signSession("alice");
    expect(token).toBeTruthy();
    const payload = await verifySession(token!);
    expect(payload?.u).toBe("alice");
  });

  test("篡改 token 无效", async () => {
    const token = await signSession("alice");
    const [body, signature] = token!.split(".");
    // 改 body 后签名对不上
    const forged = `${body}x.${signature}`;
    await expect(verifySession(forged)).resolves.toBeNull();
    await expect(verifySession(`${body}.${signature}x`)).resolves.toBeNull();
  });

  test("过期 token 无效", async () => {
    const token = await signSession("bob", Date.now() - 40 * 24 * 3600 * 1000);
    await expect(verifySession(token!)).resolves.toBeNull();
  });

  test("没有配置密钥时不签发", async () => {
    delete process.env.AUTH_SECRET;
    delete process.env.REMOTE_CTRL_TOKEN;
    expect(sessionSecretConfigured()).toBe(false);
    await expect(signSession("alice")).resolves.toBeNull();
  });

  test("REMOTE_CTRL_TOKEN 可以兜底当密钥", async () => {
    delete process.env.AUTH_SECRET;
    process.env.REMOTE_CTRL_TOKEN = "remote-token-123456";
    expect(sessionSecretConfigured()).toBe(true);
    const token = await signSession("carol");
    expect((await verifySession(token!))?.u).toBe("carol");
  });

  test("cookie 读写", () => {
    const header = sessionCookieHeader("abc.def");
    expect(header).toContain("nextchat_session=abc.def");
    expect(header).toContain("HttpOnly");

    expect(readSessionCookie("a=1; nextchat_session=xyz; b=2")).toBe("xyz");
    expect(readSessionCookie(null)).toBeNull();
    expect(readSessionCookie("a=1")).toBeNull();

    expect(clearSessionCookieHeader()).toContain("Max-Age=0");
  });
});
