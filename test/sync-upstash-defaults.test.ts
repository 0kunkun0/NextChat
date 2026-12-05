/**
 * @jest-environment node
 */
/**
 * /api/sync/upstash 的安全契约：
 *
 * 只对**已登录账号**下发服务端 Upstash 配置。
 * 匿名用户（哪怕填了正确的访问密码）一律 401 —— 访问密码是给新用户
 * 体验项目用的，不能顺带把数据库地址和令牌交出去。
 */
import { ACCESS_CODE_PREFIX } from "../app/constant";

process.env.CODE = "my-code";
process.env.UPSTASH_URL = "https://example.upstash.io/";
process.env.UPSTASH_TOKEN = "token-value";
delete process.env.UPSTASH_USERNAME;

let POST: (req: any) => Promise<Response>;

beforeAll(async () => {
  ({ POST } = await import("../app/api/sync/upstash/route"));
});

function makeRequest(
  options: { authorization?: string; cookie?: string } = {},
) {
  return {
    headers: {
      get: (name: string) => {
        const key = name.toLowerCase();
        if (key === "authorization") return options.authorization ?? null;
        if (key === "cookie") return options.cookie ?? null;
        return null;
      },
    },
    nextUrl: { pathname: "/api/sync/upstash" },
  } as any;
}

async function call(options: { authorization?: string; cookie?: string } = {}) {
  const res = await POST(makeRequest(options));
  return { status: res.status, body: await res.json() };
}

describe("/api/sync/upstash", () => {
  test("未登录 + 正确的访问密码 → 401（不再下发配置）", async () => {
    const { status, body } = await call({
      authorization: `Bearer ${ACCESS_CODE_PREFIX}my-code`,
    });

    expect(status).toBe(401);
    expect(body.error).toBe(true);
    expect(body.endpoint).toBeUndefined();
    expect(body.apiKey).toBeUndefined();
    expect(body.username).toBeUndefined();
  });

  test("完全不带头 → 401", async () => {
    const { status } = await call();
    expect(status).toBe(401);
  });

  test("错误访问密码 → 401", async () => {
    const { status } = await call({
      authorization: `Bearer ${ACCESS_CODE_PREFIX}nope`,
    });
    expect(status).toBe(401);
  });

  test("随便一个 API Key 也拿不到配置", async () => {
    const { status } = await call({ authorization: "Bearer sk-whatever" });
    expect(status).toBe(401);
  });

  test("无效 cookie（签名对不上）也当未登录处理", async () => {
    const { status } = await call({ cookie: "nextchat_session=forged.token" });
    expect(status).toBe(401);
  });
});
