import { create } from "zustand";

import { indexedDBStorage } from "../utils/indexedDB-storage";

/**
 * 低占用模式。
 *
 * 只存本地（localStorage），**不参与云同步**：
 * 这是"这台设备要不要省内存"的偏好，同步到别的设备反而会互相干扰。
 */

const STORAGE_KEY = "low-memory-mode";

function readInitial() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch (e) {
    return false;
  }
}

type LowMemoryStore = {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
};

const initialEnabled = typeof window === "undefined" ? false : readInitial();

// 启动时就按当前状态设置写盘策略（低占用模式 = 不延迟写盘）
if (typeof window !== "undefined") {
  indexedDBStorage.setImmediateWrite(initialEnabled);
}

export const useLowMemoryStore = create<LowMemoryStore>((set) => ({
  enabled: initialEnabled,

  setEnabled(enabled: boolean) {
    try {
      window.localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
    } catch (e) {
      // 隐私模式下写不进去也没关系，当前会话内生效即可
    }
    // 低占用模式：立刻写盘，避免设备被杀掉时丢最后几条消息
    indexedDBStorage.setImmediateWrite(enabled);
    set({ enabled });
  },
}));
