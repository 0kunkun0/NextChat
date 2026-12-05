/**
 * @jest-environment node
 */
/**
 * 服务端没配访问密码时，这个接口也不能变成公开的「取钥匙」入口。
 *
 * 现在的契约：只认**登录会话** —— 未登录一律 401（和有没有访问密码无关），
 * 所以这里断言 401，而不是以前那种「没配置 CODE 就 403」。
 */
let POST: (req: any) => Promise<Response>;

beforeAll(async () => {
  // 不设置 CODE，模拟服务端完全没配访问密码
  delete process.env.CODE;
  process.env.UPSTASH_URL = "https://example.upstash.io";
  process.env.UPSTASH_TOKEN = "token-value";
  ({ POST } = await import("../app/api/sync/upstash/route"));
});

test("未登录时拒绝下发服务端同步配置", async () => {
  const res = await POST({
    headers: {
      get: () => null,
    },
    nextUrl: { pathname: "/api/sync/upstash" },
  } as any);

  expect(res.status).toBe(401);
  const body = await res.json();
  expect(body.error).toBe(true);
  expect(body.apiKey).toBeUndefined();
});
