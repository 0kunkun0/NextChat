import { jest } from "@jest/globals";

/**
 * 低占用模式必须**不延迟写盘**。
 *
 * 正常模式用 500ms 合并窗口（流式输出时每秒几十次 set，全量写太贵）；
 * 但低占用模式常开在内存吃紧的设备上，那些设备（尤其移动端）更容易在
 * 后台被系统杀掉 —— 500ms 窗口撞上被杀，最后几条消息就真的丢了。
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

// knowledge 的 store 也会用 createStore，这里一并给出
jest.unstable_mockModule("idb-keyval", () => ({
  get: getMock,
  set: setMock,
  del: delMock,
  clear: clearMock,
  createStore: () => ({}),
}));

const { indexedDBStorage } = await import("../app/utils/indexedDB-storage");

function reset() {
  storage.clear();
  setMock.mockClear();
  window.localStorage.clear();
  indexedDBStorage.setImmediateWrite(false);
}

describe("indexedDBStorage 写盘时机", () => {
  beforeEach(() => {
    reset();
    jest.useFakeTimers();
    indexedDBStorage.markHydrated("chat-next-web-store");
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("普通模式：500ms 内不写，到点才落盘", async () => {
    await indexedDBStorage.setItem("chat-next-web-store", "v1");

    await jest.advanceTimersByTimeAsync(400);
    expect(setMock).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(200);
    expect(setMock).toHaveBeenCalledWith("chat-next-web-store", "v1");
  });

  test("低占用模式：一个微任务就落盘，不需要等 500ms", async () => {
    indexedDBStorage.setImmediateWrite(true);
    await indexedDBStorage.setItem("chat-next-web-store", "v2");

    // 不推进定时器，只让微任务跑完
    await Promise.resolve();
    await Promise.resolve();

    expect(setMock).toHaveBeenCalledWith("chat-next-web-store", "v2");
  });

  test("低占用模式：同一 tick 多次写只落盘最后一次", async () => {
    indexedDBStorage.setImmediateWrite(true);
    // zustand 的 set 是同步连发的：不 await 才会落在同一个 tick 里
    void indexedDBStorage.setItem("chat-next-web-store", "a");
    void indexedDBStorage.setItem("chat-next-web-store", "b");
    void indexedDBStorage.setItem("chat-next-web-store", "c");

    await Promise.resolve();
    await Promise.resolve();

    expect(setMock).toHaveBeenCalledTimes(1);
    expect(setMock).toHaveBeenCalledWith("chat-next-web-store", "c");
  });

  test("打开低占用模式时会把已缓冲的改动立刻写掉", async () => {
    await indexedDBStorage.setItem("chat-next-web-store", "pending");
    expect(setMock).not.toHaveBeenCalled();

    indexedDBStorage.setImmediateWrite(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(setMock).toHaveBeenCalledWith("chat-next-web-store", "pending");
  });

  test("hydration 之前不写（避免默认状态盖掉已有数据）", async () => {
    indexedDBStorage.setImmediateWrite(true);
    await indexedDBStorage.setItem("not-hydrated", "x");
    await Promise.resolve();
    await Promise.resolve();
    expect(setMock).not.toHaveBeenCalled();
  });
});
