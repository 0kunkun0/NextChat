import { NextRequest } from "next/server";

import {
  getRealtimeLength,
  getRealtimeSnapshot,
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

      /**
       * 每次只问「现在有几条」（LLEN，几个字节）；条数变了才真的拉列表。
       *
       * ⚠️ 这里以前还有「每 60 秒强制全量同步一次」——那是纯浪费：
       * 50 条消息约 15KB，60 秒一次 = 每小时 900KB/人，一天 21MB/人，
       * 几个人开着页面一周就是几百 MB 到 GB（Upstash 免费额度 10GB/月）。
       * 现在只在以下情况拉全量：
       *   1. 建立连接后的第一次；
       *   2. 条数发生变化（有新消息，或被 LTRIM 截断）；
       *   3. 每 10 分钟兜底一次（防止客户端离线太久漏了状态）。
       */
      let lastLength = -1;
      let lastFullSync = 0;
      const FULL_SYNC_FALLBACK_MS = 10 * 60 * 1000;

      const push = async () => {
        if (closed) return;
        try {
          const length = await getRealtimeLength();
          const now = Date.now();
          const needFull =
            lastLength < 0 ||
            length !== lastLength ||
            now - lastFullSync > FULL_SYNC_FALLBACK_MS;
          if (!needFull) return;

          const messages = (await getRealtimeSnapshot(50)).map(
            stripInlineImages,
          );
          lastLength = length;
          lastFullSync = now;
          send({ messages });
        } catch (e) {
          send({ error: "storage-unavailable" });
        }
      };

      // 先推一次历史，再定时探测（客户端自己按 id 去重）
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
