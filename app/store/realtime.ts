import { create } from "zustand";

import { useAuthStore } from "./auth";

/**
 * 实时聊天的未读状态（侧边栏小红点）。
 *
 * - `lastSeenAt` 存 localStorage：刷新页面后仍然知道上次读到哪；
 * - `pollUnread()` 只在**不在实时聊天页 / 已登录**时跑（侧边栏负责触发）；
 * - 打开实时聊天页时调 `markSeen()` 清零。
 */

const SEEN_KEY = "nextchat-realtime-seen";

function readSeenAt(): number {
  try {
    const raw = window.localStorage.getItem(SEEN_KEY);
    return Number(raw) || 0;
  } catch {
    return 0;
  }
}

function writeSeenAt(value: number) {
  try {
    window.localStorage.setItem(SEEN_KEY, String(value));
  } catch {
    // 隐私模式忽略
  }
}

type RealtimeChatState = {
  /** 未读条数（只统计别人发的、比 lastSeenAt 新的） */
  unread: number;
  lastSeenAt: number;

  markSeen: (at?: number) => void;
  reset: () => void;
  pollUnread: () => Promise<void>;
};

export const useRealtimeChatStore = create<RealtimeChatState>((set, get) => ({
  unread: 0,
  lastSeenAt: typeof window === "undefined" ? 0 : readSeenAt(),

  markSeen(at) {
    const now = at ?? Date.now();
    writeSeenAt(now);
    set({ lastSeenAt: now, unread: 0 });
  },

  reset() {
    set({ unread: 0 });
  },

  async pollUnread() {
    // 页面在后台时不用轮询：回来时会立刻再问一次
    if (typeof document !== "undefined" && document.hidden) return;

    const me = useAuthStore.getState().username;
    if (!me) {
      if (get().unread !== 0) set({ unread: 0 });
      return;
    }

    try {
      /**
       * 先「探」一下：只问条数 / 最新时间（几十字节）。
       * 没有比我上次已读更新的消息，就完全不用拉列表 ——
       * 以前每 30 秒都要读回 15 条消息只为数个数，一天就是几 MB。
       */
      const since = get().lastSeenAt;
      const probeRes = await fetch(`/api/realtime?probe=1&after=${since}`, {
        cache: "no-store",
      });
      if (!probeRes.ok) return;
      const probe = await probeRes.json().catch(() => null);
      if (probe?.hasNew !== true) {
        if (get().unread !== 0) set({ unread: 0 });
        return;
      }

      // 确实有新消息：这时才把最近 15 条拉回来数未读
      const res = await fetch("/api/realtime?limit=15", { cache: "no-store" });
      if (!res.ok) return;

      const data = await res.json().catch(() => null);
      const messages: Array<{ author?: string; createdAt?: number }> =
        Array.isArray(data?.messages) ? data.messages : [];

      const unread = messages.filter(
        (message) =>
          message.author &&
          message.author !== me &&
          Number(message.createdAt) > since,
      ).length;

      set({ unread });
    } catch (e) {
      console.warn("[Realtime] unread poll failed", e);
    }
  },
}));
