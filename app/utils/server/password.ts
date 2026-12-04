/**
 * 服务端密码哈希（PBKDF2-SHA256，WebCrypto 实现，edge / node 通用）。
 *
 * 存库的是 `salt` + `passHash`，永远不存明文。
 */

const PBKDF2_ITERATIONS = 120_000;
const KEY_LENGTH_BITS = 256;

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

function randomSalt(): Uint8Array {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytes;
}

async function derive(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password) as any,
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt as any,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    KEY_LENGTH_BITS,
  );
  return new Uint8Array(bits);
}

/** 生成盐 + 哈希（创建用户 / 改密码时用） */
export async function hashPassword(
  password: string,
): Promise<{ salt: string; passHash: string }> {
  const salt = randomSalt();
  const hash = await derive(password, salt);
  return { salt: toBase64Url(salt), passHash: toBase64Url(hash) };
}

/** 校验密码（失败一律返回 false，不暴露细节） */
export async function verifyPassword(
  password: string,
  salt: string,
  expectedHash: string,
): Promise<boolean> {
  if (!salt || !expectedHash) return false;
  try {
    const actual = await derive(password, fromBase64Url(salt));
    const expected = fromBase64Url(expectedHash);
    if (expected.length !== actual.length) return false;

    // 常数时间比较
    let diff = 0;
    for (let i = 0; i < actual.length; i += 1) {
      diff |= actual[i] ^ expected[i];
    }
    return diff === 0;
  } catch {
    return false;
  }
}

/** 密码强度下限（服务端校验，避免 1 位密码） */
export function isPasswordAcceptable(password: string): boolean {
  return (
    typeof password === "string" &&
    password.length >= 6 &&
    password.length <= 128
  );
}
