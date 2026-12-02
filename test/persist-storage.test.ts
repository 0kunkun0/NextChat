import { jest } from "@jest/globals";

/**
 * 关键性能修复的回归测试：
 * `createJSONStorage` 会在**每次 set()** 就把整个 store 序列化一遍
 * （500ms 合并窗口只推迟了写盘，没推迟 JSON.stringify）。
 * 聊天状态十几 MB 时，流式输出每个 token 都要付一次全量序列化 → 主线程卡死。
 *
 * 现在改成对象级存储：set 时只存引用，写盘时序列化一次。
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
const { persistStorage } = await import("../app/utils/persist-storage");

const STORE = "chat-next-web-store";

function reset() {
  // 先把上一个用例残留的缓冲写掉，再清 mock（否则会算进下一个用例）
  persistStorage.flushAll();
  storage.clear();
  setMock.mockClear();
  getMock.mockClear();
  window.localStorage.clear();
  indexedDBStorage.setImmediateWrite(false);
}

/** 统计 JSON.stringify 的调用次数（只统计体积大的对象） */
function spyStringify() {
  const original = JSON.stringify;
  const spy = jest.fn((value: any, ...rest: any[]) => original(value, ...rest));
  (JSON as any).stringify = spy;
  return {
    spy,
    restore: () => {
      (JSON as any).stringify = original;
    },
  };
}

describe("persistStorage", () => {
  beforeEach(() => {
    reset();
    jest.useFakeTimers();
    indexedDBStorage.markHydrated(STORE);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("setItem 不立刻序列化、不立刻写盘", async () => {
    const { spy, restore } = spyStringify();
    try {
      const value = { state: { big: "x".repeat(1000) } };
      persistStorage.setItem(STORE, value);
      expect(setMock).not.toHaveBeenCalled();
      // 用引用比较：jest / console 自身也可能调用 JSON.stringify
      expect(spy.mock.calls.some((call) => call[0] === value)).toBe(false);
    } finally {
      restore();
    }
  });

  test("合并窗口结束后只序列化一次、只写一次", async () => {
    const value = { state: { sessions: ["a", "b"] } };
    persistStorage.setItem(STORE, value);
    persistStorage.setItem(STORE, value);
    persistStorage.setItem(STORE, { ...value, version: 2 });

    const { spy, restore } = spyStringify();
    try {
      await jest.advanceTimersByTimeAsync(600);
    } finally {
      restore();
    }

    expect(setMock).toHaveBeenCalledTimes(1);
    // 只序列化那一次（写入时）
    const bigStringifyCalls = spy.mock.calls.filter((call) =>
      JSON.stringify(call[0] ?? null).includes("sessions"),
    );
    expect(bigStringifyCalls.length).toBeLessThanOrEqual(1);

    const raw = storage.get(STORE)!;
    expect(JSON.parse(raw)).toEqual({ ...value, version: 2 });
  });

  test("getItem 解析回对象，坏数据返回 null", async () => {
    storage.set(STORE, JSON.stringify({ state: { a: 1 }, version: 1 }));
    await expect(persistStorage.getItem(STORE)).resolves.toEqual({
      state: { a: 1 },
      version: 1,
    });

    storage.set(STORE, "{not json");
    await expect(persistStorage.getItem(STORE)).resolves.toBeNull();
  });

  test("低占用模式：一个微任务就落盘", async () => {
    indexedDBStorage.setImmediateWrite(true);
    persistStorage.setItem(STORE, { state: { a: 1 } });
    expect(setMock).not.toHaveBeenCalled();

    await Promise.resolve();
    await Promise.resolve();

    expect(setMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(STORE)!)).toEqual({ state: { a: 1 } });
  });

  test("flushAll 能立刻把待写内容落盘（页面隐藏时用）", () => {
    persistStorage.setItem(STORE, { state: { a: 2 } });
    persistStorage.flushAll();

    expect(setMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(STORE)!)).toEqual({ state: { a: 2 } });
  });

  test("hydration 之前不写盘", () => {
    indexedDBStorage.markHydrated("other-store");
    persistStorage.setItem("not-hydrated", { state: {} });
    persistStorage.flushAll();
    expect(setMock).not.toHaveBeenCalled();
  });

  test("removeItem 会取消还在排队的写入", async () => {
    persistStorage.setItem(STORE, { state: { a: 3 } });
    await persistStorage.removeItem(STORE);
    await jest.advanceTimersByTimeAsync(600);
    expect(setMock).not.toHaveBeenCalled();
  });
});
