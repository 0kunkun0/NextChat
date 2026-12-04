import { create } from "zustand";

/**
 * 账号 / 每日 token 配额（服务端说了算）。
 *
 * - 会话是服务端签名的 httpOnly cookie，前端只保存「谁登录了 + 今天用了多少」；
 * - 发送前用本地的 `blocked` 做一次快速判断，真正的拦截在服务端（403）；
 * - `refresh()` 在启动、登录 / 登出、每次生成结束后调用。
 */

export type QuotaInfo = {
  username: string | null;
  anonymous: boolean;
  /** -1 = 不限额 */
  limit: number;
  used: number;
  remaining: number;
  blocked: boolean;
  day: string;
  resetAt: number;
};

type AuthState = QuotaInfo & {
  loading: boolean;
  /** 是否已经向服务端问过一次（避免首屏闪烁） */
  initialized: boolean;
  /** 服务端没配置用户库：不限制，界面只显示提示 */
  storageUnavailable: boolean;

  refresh: () => Promise<void>;
  login: (
    username: string,
    password: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  /** 本地快速判断：今天还能不能发（服务端仍会再判一次） */
  canSend: () => boolean;
};

const EMPTY: QuotaInfo = {
  username: null,
  anonymous: true,
  limit: -1,
  used: 0,
  remaining: -1,
  blocked: false,
  day: "",
  resetAt: 0,
};

function pickQuota(data: any): Partial<QuotaInfo> {
  if (!data || typeof data !== "object") return {};
  return {
    username: typeof data.username === "string" ? data.username : null,
    anonymous: data.anonymous === true || !data.username,
    limit: Number.isFinite(data.limit) ? Number(data.limit) : -1,
    used: Number.isFinite(data.used) ? Number(data.used) : 0,
    remaining: Number.isFinite(data.remaining) ? Number(data.remaining) : -1,
    blocked: data.blocked === true,
    day: typeof data.day === "string" ? data.day : "",
    resetAt: Number.isFinite(data.resetAt) ? Number(data.resetAt) : 0,
  };
}

export const useAuthStore = create<AuthState>((set, get) => ({
  ...EMPTY,
  loading: false,
  initialized: false,
  storageUnavailable: false,

  async refresh() {
    set({ loading: true });
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      const data = await res.json().catch(() => null);
      set({
        ...pickQuota(data),
        storageUnavailable: data?.storageUnavailable === true,
        initialized: true,
      });
    } catch (e) {
      console.warn("[Auth] failed to refresh", e);
    } finally {
      set({ loading: false, initialized: true });
    }
  },

  async login(username, password) {
    set({ loading: true });
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        return { ok: false, error: data?.error ?? `HTTP ${res.status}` };
      }

      const data = await res.json().catch(() => null);
      set({ ...pickQuota(data), initialized: true });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? "network" };
    } finally {
      set({ loading: false });
    }
  },

  async logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch (e) {
      console.warn("[Auth] logout failed", e);
    }
    set({ ...EMPTY, initialized: true });
    void get().refresh();
  },

  canSend() {
    const state = get();
    if (state.storageUnavailable) return true;
    if (!state.initialized) return true;
    if (state.limit === -1) return true;
    return !state.blocked;
  },
}));
