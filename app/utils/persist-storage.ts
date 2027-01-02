import type { PersistStorage } from "zustand/middleware";

import { indexedDBStorage } from "./indexedDB-storage";
import { StoreKey } from "../constant";
import {
  createSessionJsonCache,
  SESSION_CACHE_MAX_CHARS,
  serializeWithSessionCache,
} from "./serialize-sessions";

/**
 * zustand `persist` 的存储适配层：**对象直接进来，序列化推迟到真正写盘时**。
 *
 * 背景：以前用 `createJSONStorage(() => indexedDBStorage)`，而
 * `createJSONStorage` 在**每次 `set()`** 就把整个 store `JSON.stringify` 一遍，
 * 我们的 500ms 合并窗口只是推迟了写盘，并没有推迟序列化。
 *
 * 聊天状态是十几 MB 级别时，流式输出每个 token 都会 `set` →
 * 每次都序列化十几 MB → 主线程被堵死（低配机上就是“打字卡、启动慢”）。
 *
 * 现在：
 *   - `setItem` 只把**对象引用**放进队列（几乎零成本）；
 *   - 到合并窗口结束时才 `JSON.stringify` 一次；
 *   - 同一窗口内多次 set 只保留最后一份、只序列化一次。
 *
 * 低占用模式沿用 indexedDBStorage 的「不延迟写盘」策略：一个微任务就落盘。
 */

/** 写盘合并窗口：流式输出时每秒会触发几十次 set，没必要每次都整包写 */
const WRITE_DELAY = 500;

/**
 * 聊天历史（唯一的大 store）的合并窗口。
 *
 * 不用 500ms：用户编辑完消息、切走应用、标签页被系统回收，都可能落在窗口里 →
 * 最后那一次修改直接丢。150ms 仍然能把流式输出（store 层已按 100ms 合并）
 * 压成一次写，丢数据的窗口缩到可以忽略。
 */
const CHAT_WRITE_DELAY = 150;

/**
 * 「小 store」：配置、同步配置、提示词、面具这些只有几 KB，
 * 没必要等合并窗口 —— 用户点一下开关就应该落盘（否则切走应用就丢了）。
 */
/**
 * 流式生成期间聊天 store 的落盘间隔。
 *
 * 低占用模式（iOS 15 上 JS 堆预算只有 ~200MB）下，原来每个 100ms 的流式
 * flush 都立即把整个聊天 store 重新序列化 + 写 IndexedDB，一秒钟十几 MB
 * 的字符串分配，GC 跟不上直接 OOM；而静态查看老对话完全不触发这条路径，
 * 这正是「新对话生成长对话会 OOM、老对话再长也不 OOM」的根因。
 *
 * 生成期间合并到 1.5s 一次；生成结束 / 出错 / 页面隐藏时立刻 flush，
 * 既不丢内容，又把序列化频率压低约 15 倍。
 */
const STREAMING_CHAT_WRITE_DELAY = 1500;
/** 低占用模式下会话 JSON 缓存上限（正常模式沿用 8MB） */
const LOW_MEMORY_SESSION_CACHE_MAX_CHARS = 2 * 1024 * 1024;
let streamingDepth = 0;

export function beginStreamingPersistence() {
  streamingDepth += 1;
}

export function endStreamingPersistence() {
  streamingDepth = Math.max(0, streamingDepth - 1);
  if (streamingDepth === 0) {
    persistStorage.flushNamed(StoreKey.Chat);
  }
}

const SMALL_STORES = new Set([
  "app-config",
  "sync",
  "chat-update",
  "chat-next-web-plugin",
  "prompt-store",
  "mask-store",
  "access-control",
  "sd-list",
  "mcp-store",
]);

function delayForStore(name: string): number {
  if (SMALL_STORES.has(name)) return 0;
  return CHAT_WRITE_DELAY;
}

type Pending = {
  value: unknown;
  timer?: ReturnType<typeof setTimeout>;
  /** 低占用模式下用微任务标记（没有 clearTimeout 的必要） */
  microtask?: boolean;
};

class ObjectPersistStorage<S = any> implements PersistStorage<S> {
  private pending = new Map<string, Pending>();

  async getItem(name: string): Promise<any> {
    const raw = await indexedDBStorage.getItem(name);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      console.warn("[Storage] failed to parse", name, e);
      return null;
    }
  }

  setItem(name: string, value: any): void {
    /**
     * 服务端渲染时也会有代码 import 这些 store（例如 pages 里用到 prompt / sync），
     * 但服务端既没有 IndexedDB 也没有 localStorage —— 直接跳过，别制造
     * “indexedDB is not defined / localStorage is not available” 的噪音。
     */
    if (typeof window === "undefined") return;

    if (!indexedDBStorage.isHydrated(name)) {
      // hydration 还没完成就写，会把默认状态盖到已存的备份上
      console.warn("skip setItem", name);
      return;
    }

    const existing = this.pending.get(name);
    if (existing) {
      // 同一窗口内：只更新最新值，不重复排期
      existing.value = value;
      return;
    }

    const entry: Pending = { value };
    this.pending.set(name, entry);

    /**
     * 流式生成中的聊天 store：即使是低占用模式也按 1.5s 合并，
     * 避免每 100ms 全量序列化把 200MB 堆预算撑爆。
     */
    const isStreamingChat = streamingDepth > 0 && name === StoreKey.Chat;
    if (isStreamingChat) {
      entry.timer = setTimeout(
        () => this.flush(name),
        STREAMING_CHAT_WRITE_DELAY,
      );
      return;
    }

    /**
     * 低占用模式：同一个 tick 内的多次 set 合并成一次写，然后**立即**落盘。
     * 不用 setTimeout(0)：后台标签页里定时器会被节流到 1s 以上，
     * 而那正是最容易被系统杀掉的时刻。
     */
    if (indexedDBStorage.isImmediateWrite()) {
      entry.microtask = true;
      Promise.resolve().then(() => this.flush(name));
      return;
    }

    const delay = delayForStore(name);
    if (delay === 0) {
      // 小 store：一个微任务就写（不含定时器，后台标签页也能落盘）
      entry.microtask = true;
      Promise.resolve().then(() => this.flush(name));
      return;
    }

    entry.timer = setTimeout(() => this.flush(name), delay);
  }

  removeItem(name: string): Promise<void> {
    this.cancel(name);
    this.pending.delete(name);
    return indexedDBStorage.removeItem(name);
  }

  /** 立刻把缓冲的写入落盘（页面隐藏 / 关闭前调用） */
  flushAll(): void {
    for (const name of Array.from(this.pending.keys())) {
      this.flush(name);
    }
  }

  /** 只 flush 指定 store（流式生成结束时立即落盘聊天数据） */
  flushNamed(name: string): void {
    this.flush(name);
  }

  private cancel(name: string) {
    const entry = this.pending.get(name);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = undefined;
  }

  private flush(name: string) {
    const entry = this.pending.get(name);
    if (!entry) return;
    this.cancel(name);
    this.pending.delete(name);

    // 这里是**唯一**做序列化的地方
    let raw: string;
    try {
      /**
       * 聊天 store 走「会话级缓存」：长对话时只有改动的那个会话需要重新
       * 序列化，不必每次把整个 store（所有会话）重算一遍。
       * 其它 store 体积小，直接 stringify。
       */
      const cacheLimit = indexedDBStorage.isImmediateWrite()
        ? LOW_MEMORY_SESSION_CACHE_MAX_CHARS
        : SESSION_CACHE_MAX_CHARS;
      raw =
        (name === StoreKey.Chat
          ? serializeWithSessionCache(entry.value, chatJsonCache, cacheLimit)
          : null) ?? JSON.stringify(entry.value);
    } catch (e) {
      console.error("[Storage] failed to serialize", name, e);
      return;
    }

    indexedDBStorage.writeNow(name, raw);
  }
}

/** 聊天 store 的会话级 JSON 缓存（见 serialize-sessions.ts） */
const chatJsonCache = createSessionJsonCache();

export const persistStorage = new ObjectPersistStorage();

// 页面被切到后台 / 关闭前，把还没落盘的改动写完，避免丢最后几条消息
if (typeof window !== "undefined") {
  const flush = () => {
    persistStorage.flushAll();
    indexedDBStorage.flushAll();
  };

  window.addEventListener("pagehide", flush);
  // 切到别的应用 / 点别的窗口：iOS 上很可能再也不回来，先把缓冲写掉
  window.addEventListener("blur", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flush();
    }
  });
}
