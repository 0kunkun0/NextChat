import { jest } from "@jest/globals";

/**
 * 「编辑消息 → 切走 → 回来发现回到旧内容」的回归。
 *
 * 根因：写盘是延迟合并且带 hydration 门禁，编辑后 500ms 内切走应用 /
 * 标签页被系统回收，这次修改就留在缓冲里丢了。
 *
 * 现在：小 store 一个微任务落盘；聊天历史 150ms；用户明确动作（编辑 / 发送 /
 * 删除 / 切换会话）会显式 flush；窗口失焦 / 页面隐藏也会 flush。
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

const CHAT = "chat-next-web-store";
const CONFIG = "app-config";

function reset() {
  persistStorage.flushAll();
  storage.clear();
  setMock.mockClear();
  window.localStorage.clear();
  indexedDBStorage.setImmediateWrite(false);
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("写入时机：别把用户的修改留在缓冲里", () => {
  beforeEach(() => {
    reset();
    jest.useFakeTimers();
    indexedDBStorage.markHydrated(CHAT);
    indexedDBStorage.markHydrated(CONFIG);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("小 store（配置）一个微任务就落盘", async () => {
    persistStorage.setItem(CONFIG, { state: { fontSize: 18 }, version: 4 });

    await flushMicrotasks();

    expect(setMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(CONFIG)!).state.fontSize).toBe(18);
  });

  test("聊天历史 150ms 内落盘（不再等 500ms）", async () => {
    persistStorage.setItem(CHAT, { state: { sessions: [] }, version: 1 });

    await jest.advanceTimersByTimeAsync(140);
    expect(setMock).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(20);
    expect(setMock).toHaveBeenCalledTimes(1);
  });

  test("显式 flushPersistence 立刻落盘（编辑保存后调用）", () => {
    persistStorage.setItem(CHAT, {
      state: { sessions: [{ id: "s1" }] },
      version: 1,
    });
    expect(setMock).not.toHaveBeenCalled();

    persistStorage.flushAll();

    expect(setMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(CHAT)!).state.sessions[0].id).toBe("s1");
  });

  test("页面失焦/隐藏时 flush 能兜住最后的修改", () => {
    persistStorage.setItem(CHAT, { state: { sessions: [] }, version: 1 });
    window.dispatchEvent(new Event("blur"));
    expect(setMock).toHaveBeenCalledTimes(1);
  });
});
