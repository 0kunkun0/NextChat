import { NextRequest } from "next/server";

import {
  parseRealtimeMessage,
  redisCommand,
  REALTIME_LIST_KEY,
  resolveRealtimeUser,
  stripInlineImages,
} from "@/app/utils/server/realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 实时聊天的 SSE 推送。
 *
 * 为什么不用 WebSocket：Next 的 route handler 拿不到 HTTP upgrade，
 * 要上 WS 得换成自定义 server（`server.js` + Dockerfile 改造）。
 * SSE 在现有部署（Railway 直连 Node）上零改造，浏览器断线会自动重连，
 * 效果是「消息秒到」，客户端还保留了轮询兜底。
 *
 * 事件格式：`data: {"messages":[...]}\n\n`（客户端按 id 去重）
 */
const PUSH_INTERVAL = 2000;

export async function GET(req: NextRequest) {
  const user = await resolveRealtimeUser(req);
  if (!user) {
    return new Response(JSON.stringify({ error: "login-required" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
          );
        } catch {
          closed = true;
        }
      };

      const push = async () => {
        if (closed) return;
        try {
          const raw = await redisCommand(["LRANGE", REALTIME_LIST_KEY, 0, 49]);
          const messages = Array.isArray(raw)
            ? (raw as unknown[])
                .map(parseRealtimeMessage)
                .filter((item): item is NonNullable<typeof item> => !!item)
                // 图片 base64 不跟着推，客户端按需去取
                .map(stripInlineImages)
            : [];
          send({ messages });
        } catch (e) {
          send({ error: "storage-unavailable" });
        }
      };

      // 先推一次历史，再定时推增量（客户端自己按 id 去重）
      void push();
      timer = setInterval(() => void push(), PUSH_INTERVAL);

      // 客户端断开：停掉定时器并关闭流
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          // 已经关了
        }
      };

      req.signal.addEventListener("abort", cleanup);
    },

    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      // 让中间的反代不要缓冲
      "x-accel-buffering": "no",
    },
  });
}
