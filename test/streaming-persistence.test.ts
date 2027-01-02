import { jest } from "@jest/globals";

/**
 * 新对话生成长对话 OOM 的回归：
 * 低占用模式下流式 flush 每 100ms 触发一次 set，原来每次都立即全量序列化
 * 聊天 store + 写 IndexedDB，在 200MB JS 堆预算上 GC 跟不上直接 OOM。
 * 生成期间应合并写盘，结束时立即 flush 保证内容不丢。
 */

const storage = new Map<string, string>();
const setMock = jest.fn(async (name: string, value: string) => {
  storage.set(name, value);
});
const getMock = jest.fn(async (name: string) => storage.get(name) ?? null);
const delMock = jest.fn(async (name: string) => {
  storage.delete(name);
});
const clearMock = jest.fn(async () => {
  storage.clear();
});

jest.unstable_mockModule("idb-keyval", () => ({
  get: getMock,
  set: setMock,
  del: delMock,
  clear: clearMock,
  createStore: () => ({}),
}));

const { indexedDBStorage } = await import("../app/utils/indexedDB-storage");
const {
  persistStorage,
  beginStreamingPersistence,
  endStreamingPersistence,
} = await import("../app/utils/persist-storage");

const CHAT = "chat-next-web-store";

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("流式生成期间的落盘节流", () => {
  beforeEach(() => {
    persistStorage.flushAll();
    storage.clear();
    setMock.mockClear();
    window.localStorage.clear();
    indexedDBStorage.setImmediateWrite(true);
    indexedDBStorage.markHydrated(CHAT);
    jest.useFakeTimers();
  });

  afterEach(() => {
    endStreamingPersistence();
    indexedDBStorage.setImmediateWrite(false);
    jest.useRealTimers();
  });

  test("低占用模式下生成期间不逐次写盘，结束时落盘最后一份", async () => {
    beginStreamingPersistence();

    for (let i = 1; i <= 10; i++) {
      persistStorage.setItem(CHAT, { state: { n: i }, version: 1 });
      await flushMicrotasks();
    }
    expect(setMock).not.toHaveBeenCalled();

    endStreamingPersistence();
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(CHAT)!).state.n).toBe(10);
  });

  test("生成期间间隔达到 1.5s 也会落盘一次（防止超长生成丢内容）", async () => {
    beginStreamingPersistence();
    persistStorage.setItem(CHAT, { state: { n: 1 }, version: 1 });
    await jest.advanceTimersByTimeAsync(1600);
    expect(setMock).toHaveBeenCalledTimes(1);

    persistStorage.setItem(CHAT, { state: { n: 2 }, version: 1 });
    endStreamingPersistence();
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(storage.get(CHAT)!).state.n).toBe(2);
  });

  test("生成结束后低占用模式恢复立即写盘", async () => {
    beginStreamingPersistence();
    endStreamingPersistence();

    persistStorage.setItem(CHAT, { state: { n: 99 }, version: 1 });
    await flushMicrotasks();
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(CHAT)!).state.n).toBe(99);
  });
});
