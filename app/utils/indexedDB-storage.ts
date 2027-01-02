import { StateStorage } from "zustand/middleware";
import { get, set, del, clear } from "idb-keyval";
/**
 * 这里不 import `@/app/utils` 的 safeLocalStorage：
 *   persist-storage → indexedDB-storage → app/utils → … → store → persist-storage
 * 会形成初始化环（测试里表现为 `Cannot access 'persistStorage' before initialization`）。
 * 本地实现一个最小版本，把这个边断掉。
 */
const localStorage = (() => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch (e) {
    console.warn("localStorage is not available:", e);
  }

  return {
    getItem: (_key: string) => null,
    setItem: (_key: string, _value: string) => undefined,
    removeItem: (_key: string) => undefined,
    clear: () => undefined,
  };
})();

/** 写盘合并窗口：流式输出时每秒会触发几十次 set，没必要每次都整包写 */
const WRITE_DELAY = 500;

/**
 * 低占用模式的 localStorage 标记（和 store/low-memory 用同一个 key）。
 *
 * 低占用模式通常是给**内存/性能吃紧的设备**开的，那些设备（尤其移动端）
 * 更容易在后台被系统杀掉。500ms 的合并窗口一旦撞上进程被杀，最后几条
 * 消息就真的丢了 —— 所以这个模式下**不延迟写盘**。
 */
const LOW_MEMORY_FLAG = "low-memory-mode";

function readLowMemoryFlag(): boolean {
  try {
    return window.localStorage.getItem(LOW_MEMORY_FLAG) === "1";
  } catch {
    return false;
  }
}

class IndexedDBStorage implements StateStorage {
  /**
   * 已经完成 hydration 的 store 名字。
   *
   * 以前这里是 `JSON.parse(value)` 取 `_hasHydrated` —— 聊天状态几 MB，
   * 而每次 set（流式输出时每秒几十次）都要付一次全量解析的钱。
   * 现在由 createPersistStore 在 hydration 完成时打标记，零解析。
   */
  private hydrated = new Set<string>();

  /** 待写入的最新值（同一个 store 只保留最后一份，避免堆积） */
  private pending = new Map<string, string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * 是否「立刻写盘」（低占用模式）。
   * 打开后不再等 500ms 合并窗口：宁可多写几次，也不能丢最后一条消息。
   */
  private immediate =
    typeof window === "undefined" ? false : readLowMemoryFlag();

  /** 运行时切换（低占用开关变化时调用） */
  public setImmediateWrite(enabled: boolean) {
    this.immediate = enabled;
    // 切换成立刻写：把已经缓冲的内容马上落盘
    if (enabled) this.flushAll();
  }

  public isImmediateWrite() {
    return this.immediate;
  }

  public markHydrated(name: string) {
    this.hydrated.add(name);
  }

  public isHydrated(name: string) {
    return this.hydrated.has(name);
  }

  /**
   * 直接写盘（序列化由调用方完成）。
   *
   * 正常路径是 `persist-storage` 在自己的合并窗口结束后调这里 ——
   * 序列化集中在那层，才不会每次 set 都把整个 store stringify 一遍。
   */
  /** 上次写盘的内容：和这次一样就跳过（避免重复的 MB 级写） */
  private lastWritten = new Map<string, string>();

  public writeNow(name: string, value: string) {
    if (!this.hydrated.has(name)) {
      console.warn("skip setItem", name);
      return;
    }

    /**
     * 内容没变就不写。
     *
     * 长对话时一次落盘就是几 MB：而 store 里有些更新只是 `lastUpdateTime`
     * 之类的变化，序列化结果可能完全一样 —— 没必要再走一次 IndexedDB。
     */
    /**
     * 低占用模式（iOS 15 上 JS 堆预算约 200MB）下不长期持有几 MB 的上一份
     * 字符串：lastWritten 只为去重存在，常驻一份完整聊天 JSON 太贵。
     */
    if (this.immediate && value.length > 1024 * 1024) {
      this.lastWritten.delete(name);
    } else {
      if (this.lastWritten.get(name) === value) return;
      this.lastWritten.set(name, value);
    }

    const fallback = (error: unknown) => {
      console.warn(
        "[Storage] failed to write, fallback to localStorage",
        error,
      );
      try {
        localStorage.setItem(name, value);
      } catch (e) {
        console.error("[Storage] failed to write to localStorage too", e);
      }
    };

    try {
      /**
       * idb-keyval 在 `indexedDB` 不可用时（隐私模式 / 测试环境 / 被禁用）
       * 是**同步抛错**的，只挂 `.catch` 接不住 —— 会冒泡成未捕获异常，
       * 把页面（或测试进程）直接搞崩。这里两种都兜住。
       */
      const result = set(name, value);
      if (result && typeof (result as any).catch === "function") {
        (result as any).catch(fallback);
      }
    } catch (error) {
      fallback(error);
    }
  }

  public async getItem(name: string): Promise<string | null> {
    /**
     * 服务端渲染时也会 import 这些 store，但服务端没有 IndexedDB / localStorage。
     * 直接返回 null（用默认值渲染），省掉一堆 "localStorage is not available" 噪音。
     */
    if (typeof window === "undefined") return null;

    try {
      const value = (await get(name)) || localStorage.getItem(name);
      return value;
    } catch (error) {
      return localStorage.getItem(name);
    }
  }

  public async setItem(name: string, value: string): Promise<void> {
    if (!this.hydrated.has(name)) {
      // hydration 还没完成就写，会把默认状态盖到已存的备份上
      console.warn("skip setItem", name);
      return;
    }

    this.pending.set(name, value);

    /**
     * 低占用模式：同一个 tick 内的多次 set 合并成一次写，然后**立即**落盘
     * （不再等 500ms）。不用 setTimeout(0)，因为定时器在后台标签页里会被
     * 节流到 1s 以上，而那正是最容易被系统杀掉的时刻。
     */
    if (this.immediate) {
      if (this.timers.has(name)) return;
      this.timers.set(
        name,
        Promise.resolve().then(() => {
          this.timers.delete(name);
          this.flush(name);
        }) as any,
      );
      return;
    }

    if (this.timers.has(name)) {
      return;
    }

    this.timers.set(
      name,
      setTimeout(() => this.flush(name), WRITE_DELAY),
    );
  }

  /** 立刻把缓冲的写入落盘（页面隐藏 / 关闭前调用） */
  public flushAll() {
    for (const name of Array.from(this.pending.keys())) {
      this.flush(name);
    }
  }

  private flush(name: string) {
    const timer = this.timers.get(name);
    if (timer) {
      // 低占用模式下存的是微任务标记（没有 clearTimeout 的必要）
      if (typeof timer === "number") clearTimeout(timer as any);
      this.timers.delete(name);
    }

    const value = this.pending.get(name);
    if (value === undefined) {
      return;
    }
    this.pending.delete(name);
    this.writeNow(name, value);
  }

  public async removeItem(name: string): Promise<void> {
    try {
      await del(name);
    } catch (error) {
      localStorage.removeItem(name);
    }
  }

  public async clear(): Promise<void> {
    try {
      await clear();
    } catch (error) {
      localStorage.clear();
    }
  }
}

export const indexedDBStorage = new IndexedDBStorage();

// 页面被切到后台 / 关闭前，把还没落盘的改动写完，避免丢最后几条消息
if (typeof window !== "undefined") {
  const flush = () => indexedDBStorage.flushAll();

  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flush();
    }
  });
}
