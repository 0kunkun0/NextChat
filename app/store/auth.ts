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
  /**
   * 账号级别（1 最高，2 默认，3 最低）。未登录为 null。
   * 级别规则见 app/utils/server/sync-access.ts。
   */
  level: number | null;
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
  level: null,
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
    level: Number.isFinite(data.level) ? Number(data.level) : null,
    limit: Number.isFinite(data.limit) ? Number(data.limit) : -1,
    used: Number.isFinite(data.used) ? Number(data.used) : 0,
    remaining: Number.isFinite(data.remaining) ? Number(data.remaining) : -1,
    blocked: data.blocked === true,
    day: typeof data.day === "string" ? data.day : "",
    resetAt: Number.isFinite(data.resetAt) ? Number(data.resetAt) : 0,
  };
}

/**
 * 登录后自动准备云端同步配置：
 *
 *   1. 1 级账号：用账号保存的 Upstash 配置（换设备 / 清缓存后不用重填）；
 *   2. 没保存过（或 2 级账号）：直接拉**服务端默认值**（URL + Token），
 *      登录态就能拿，**不需要再填访问密码**；
 *   3. 2 级账号的备份名固定为账号名，不会被服务端默认备份名覆盖；
 *   4. 3 级账号什么都不填（只能用自己库）。
 *
 * 只在本地对应字段为空时写入，避免把用户手改的内容盖掉。
 */
async function applyServerSyncConfig(): Promise<void> {
  try {
    // 动态 import：避免 auth ←→ sync 两个 store 在模块初始化时互相依赖
    const { useSyncStore } = await import("./sync");
    const store = useSyncStore.getState();

    const res = await fetch("/api/sync/config", { cache: "no-store" });
    const data = res.ok ? await res.json().catch(() => null) : null;
    const level = Number(data?.level);
    if (!Number.isFinite(level) || level < 1 || level > 3) return;

    // 3 级：只能用自己库，不填任何服务端配置
    if (level === 3) return;

    // 1 级有保存过的配置：直接用它
    if (level === 1 && (data.endpoint || data.token || data.backupName)) {
      store.update((config) => {
        if (data.endpoint) config.upstash.endpoint = data.endpoint;
        if (data.token) config.upstash.apiKey = data.token;
        if (data.backupName) config.upstash.username = data.backupName;
      });
      console.log("[Auth] applied saved sync config from server");
      return;
    }

    /**
     * 没有保存过配置（或 2 级账号）：拉服务端默认的 Upstash 地址 / 令牌。
     * 这个接口现在允许「已登录账号」直接访问，不用再填访问密码。
     */
    const defaultsRes = await fetch("/api/sync/upstash", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (!defaultsRes.ok) return;

    const defaults = await defaultsRes.json().catch(() => null);
    if (!defaults || defaults.error) return;

    const accountName = data?.username as string | null;
    const backupName =
      level === 2 && accountName
        ? accountName
        : String(defaults.username ?? "");

    store.update((config) => {
      config.provider = "upstash" as typeof config.provider;
      if (defaults.endpoint) {
        config.upstash.endpoint = String(defaults.endpoint).replace(/\/+$/, "");
      }
      if (defaults.apiKey) config.upstash.apiKey = String(defaults.apiKey);
      // 2 级：备份名锁定为账号名；1 级用服务端默认值（或已有值）
      if (level === 2 && accountName) {
        config.upstash.username = accountName;
      } else if (backupName) {
        config.upstash.username = backupName;
      }
    });
    console.log("[Auth] applied server sync defaults");
  } catch (e) {
    console.warn("[Auth] failed to load sync config", e);
  }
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

      // 已在登录态（刷新页面 / 换设备）也要恢复同步配置（1/2 级）
      if (data?.username && (data?.level === 1 || data?.level === 2)) {
        void applyServerSyncConfig();
      }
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

      // 登录后立刻带出 Upstash 配置（1/2 级，不需要访问密码）
      if (data?.level === 1 || data?.level === 2) {
        await applyServerSyncConfig();
      }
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
