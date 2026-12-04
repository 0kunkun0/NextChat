import { addUsage, type QuotaPrincipal } from "./quota";
import { readUsersDb, writeUsersDb } from "./users-db";

/**
 * 从响应里抽取 token 用量并记账。
 *
 * 为什么要在服务端做：
 *   - 配额必须由服务端说了算（客户端上报的数字可以随便改）；
 *   - DeepSeek 在 `stream_options.include_usage` 时会在最后一个 SSE 块里给出
 *     `usage.total_tokens`，这里旁路解析，不影响正常转发。
 *
 * 拿不到 usage（例如某些 provider 不返回）时记 0，并在控制台留一条日志。
 */

/** 从 SSE 文本里取最后一个有效 usage 的 total_tokens */
export function extractTokensFromSse(text: string): number {
  let tokens = 0;
  // 只找 `"usage"` 后面的对象，避免把别处的数字误当用量
  const matches = text.matchAll(/"usage"\s*:\s*\{[^}]*\}/g);
  for (const match of matches) {
    const raw = match[0];
    const total = /"total_tokens"\s*:\s*(\d+)/.exec(raw);
    if (total) {
      tokens = Number(total[1]) || tokens;
      continue;
    }
    const prompt = /"prompt_tokens"\s*:\s*(\d+)/.exec(raw);
    const completion = /"completion_tokens"\s*:\s*(\d+)/.exec(raw);
    if (prompt || completion) {
      tokens =
        (Number(prompt?.[1] ?? 0) || 0) + (Number(completion?.[1] ?? 0) || 0);
    }
  }
  return Math.max(0, tokens);
}

/** 从普通 JSON 响应里取 usage */
export function extractTokensFromJson(body: any): number {
  const usage = body?.usage;
  if (!usage || typeof usage !== "object") return 0;

  const total = Number(usage.total_tokens);
  if (Number.isFinite(total) && total > 0) return Math.floor(total);

  const prompt = Number(usage.prompt_tokens) || 0;
  const completion = Number(usage.completion_tokens) || 0;
  return Math.max(0, Math.floor(prompt + completion));
}

/** 把用量写进 Upstash（失败只记日志，不影响响应） */
export async function reportUsage(
  principal: QuotaPrincipal,
  tokens: number,
): Promise<void> {
  if (tokens <= 0) return;

  try {
    const db = await readUsersDb();
    addUsage(db, principal, tokens);
    await writeUsersDb(db);
    console.log(
      `[Quota] +${tokens} tokens for`,
      principal.username ? `user:${principal.username}` : `ip:${principal.ip}`,
    );
  } catch (e) {
    console.warn("[Quota] failed to report usage", e);
  }
}

/**
 * 包一层响应：透明转发内容，同时统计本次请求的 token 用量。
 *
 * - `text/event-stream`：边转发边把内容攒下来（只保留尾部 64KB），流结束时解析；
 * - 其它（JSON）：读完整个 body 再解析，然后原样返回。
 */
export function withUsageTracking(
  response: Response,
  principal: QuotaPrincipal,
): Response {
  const contentType = response.headers.get("content-type") ?? "";

  if (!response.body) return response;

  if (contentType.includes("text/event-stream")) {
    const decoder = new TextDecoder();
    let tail = "";

    const transform = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        try {
          tail += decoder.decode(chunk, { stream: true });
          // 只留尾部：usage 在最后一块，没必要留全量
          if (tail.length > 65536) tail = tail.slice(-65536);
        } catch {
          // 解码失败不影响转发
        }
      },
      flush() {
        const tokens = extractTokensFromSse(tail);
        tail = "";
        if (tokens > 0) {
          void reportUsage(principal, tokens);
        } else {
          console.warn("[Quota] no usage found in stream, skipped");
        }
      },
    });

    return new Response(response.body.pipeThrough(transform), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  // 非流式：克隆一份读 body，原响应照常返回
  response
    .clone()
    .json()
    .then((body) => {
      const tokens = extractTokensFromJson(body);
      if (tokens > 0) void reportUsage(principal, tokens);
    })
    .catch(() => {
      // 不是 JSON（比如文件下载），忽略
    });

  return response;
}
