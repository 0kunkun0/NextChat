import { jest } from "@jest/globals";

import {
  clearDraft,
  createDraftWriter,
  DRAFT_WRITE_DELAY,
  MAX_DRAFT_CHARS,
  readDraft,
  writeDraft,
} from "../app/utils/draft";

/**
 * 输入框草稿：老设备标签页被杀之后，没发出去的内容还能恢复。
 */
describe("draft 草稿存取", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("写入后能读回；空串等于删除", () => {
    writeDraft("s1", "还没写完的一句话");
    expect(readDraft("s1")).toBe("还没写完的一句话");

    writeDraft("s1", "");
    expect(readDraft("s1")).toBe("");
  });

  test("按会话隔离", () => {
    writeDraft("s1", "会话一的草稿");
    writeDraft("s2", "会话二的草稿");
    expect(readDraft("s1")).toBe("会话一的草稿");
    expect(readDraft("s2")).toBe("会话二的草稿");
    expect(readDraft("s3")).toBe("");
  });

  test("超长内容被截断（避免撑爆 localStorage）", () => {
    writeDraft("s1", "x".repeat(MAX_DRAFT_CHARS + 5000));
    expect(readDraft("s1").length).toBe(MAX_DRAFT_CHARS);
  });

  test("clearDraft 能删掉", () => {
    writeDraft("s1", "abc");
    clearDraft("s1");
    expect(readDraft("s1")).toBe("");
  });

  test("sessionId 缺失时安全", () => {
    expect(readDraft(undefined)).toBe("");
    expect(() => writeDraft(undefined, "abc")).not.toThrow();
    expect(() => clearDraft(undefined)).not.toThrow();
  });
});

describe("createDraftWriter 去抖写入", () => {
  beforeEach(() => {
    window.localStorage.clear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("连续输入只写最后一次", () => {
    const writer = createDraftWriter(() => "s1", 300);

    writer.update("a");
    writer.update("ab");
    writer.update("abc");
    expect(readDraft("s1")).toBe("");

    jest.advanceTimersByTime(300);
    expect(readDraft("s1")).toBe("abc");
  });

  test("flush 立刻写入（页面隐藏 / 卸载时用）", () => {
    const writer = createDraftWriter(() => "s1", 300);
    writer.update("未落盘的草稿");
    writer.flush();
    expect(readDraft("s1")).toBe("未落盘的草稿");

    // 再推进定时器不会重复写
    jest.advanceTimersByTime(500);
    expect(readDraft("s1")).toBe("未落盘的草稿");
  });

  test("flush 写入的是「按下键那一刻」的会话 id", () => {
    let sessionId = "s1";
    const writer = createDraftWriter(() => sessionId, 300);

    writer.update("属于 s1 的草稿");
    sessionId = "s2";
    writer.flush();

    expect(readDraft("s1")).toBe("属于 s1 的草稿");
    expect(readDraft("s2")).toBe("");
  });

  test("dispose 后不再写", () => {
    const writer = createDraftWriter(() => "s1", 300);
    writer.update("abc");
    writer.dispose();
    jest.advanceTimersByTime(1000);
    expect(readDraft("s1")).toBe("");
  });

  test("默认去抖时间是 300ms", () => {
    expect(DRAFT_WRITE_DELAY).toBe(300);
  });
});
