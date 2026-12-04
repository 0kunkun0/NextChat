/**
 * 服务端会话令牌：HMAC-SHA256 签名的无状态 token，放在 httpOnly cookie 里。
 *
 * 为什么不用数据库存 session：这是个自托管小工具，无状态签名足够，
 * 也省掉每次请求读一次 Upstash。
 *
 * 环境变量：`AUTH_SECRET`（没有就用 `REMOTE_CTRL_TOKEN` 兜底；都没有则拒绝签发，
 * 避免用一个可预测的空密钥签名）。
 */

export const SESSION_COOKIE = "nextchat_session";
/** 会话有效期：30 天 */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SessionPayload = {
  /** 用户名 */
  u: string;
  /** 过期时间（毫秒） */
  exp: number;
  /** 角色（管理控制台用） */
  r?: "admin" | "user";
};

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function secret(): string {
  return (
    process.env.AUTH_SECRET ??
    process.env.REMOTE_CTRL_TOKEN ??
    ""
  ).trim();
}

export function sessionSecretConfigured(): boolean {
  return secret().length >= 8;
}

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret()) as any,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** 签发会话 token；未配置密钥时返回 null */
export async function signSession(
  username: string,
  now = Date.now(),
  role?: "admin" | "user",
): Promise<string | null> {
  if (!sessionSecretConfigured()) return null;

  const payload: SessionPayload = {
    u: username,
    exp: now + SESSION_TTL_MS,
    ...(role ? { r: role } : {}),
  };
  const body = toBase64Url(
    new TextEncoder().encode(JSON.stringify(payload)) as any,
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(),
    new TextEncoder().encode(body) as any,
  );
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/** 校验会话 token；无效 / 过期 / 密钥未配置都返回 null */
export async function verifySession(
  token: string | undefined | null,
  now = Date.now(),
): Promise<SessionPayload | null> {
  if (!token || !sessionSecretConfigured()) return null;

  const [body, signature] = token.split(".");
  if (!body || !signature) return null;

  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(),
      fromBase64Url(signature) as any,
      new TextEncoder().encode(body) as any,
    );
    if (!ok) return null;

    const payload = JSON.parse(
      new TextDecoder().decode(fromBase64Url(body) as any),
    ) as SessionPayload;

    if (!payload?.u || typeof payload.exp !== "number") return null;
    if (payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

/** 从 cookie 头里取会话 token */
export function readSessionCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return decodeURIComponent(rest.join("="));
  }
  return null;
}

/** 生成 Set-Cookie 头（httpOnly + SameSite=Lax） */
export function sessionCookieHeader(
  token: string,
  maxAgeSeconds = 30 * 24 * 3600,
) {
  return `${SESSION_COOKIE}=${encodeURIComponent(
    token,
  )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

/** 删除会话 cookie */
export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
