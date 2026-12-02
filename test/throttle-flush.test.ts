import { createThrottledFlush } from "../app/utils/throttle-flush";

import { jest } from "@jest/globals";

/**
 * 流式输出时每个 token 都 flush 一次 store → 整棵聊天树重渲染，
 * 低配机上会把 Safari 干到内存不足重载。这里锁住「按间隔合并、最后一次必落」。
 */
describe("createThrottledFlush", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("高频调用只提交一次，且提交的是最后的状态", () => {
    let value = 0;
    const flushed: number[] = [];
    const throttled = createThrottledFlush(() => flushed.push(value), 100);

    for (let i = 1; i <= 10; i += 1) {
      value = i;
      throttled.schedule();
    }
    expect(flushed).toEqual([]);

    jest.advanceTimersByTime(100);
    expect(flushed).toEqual([10]);
  });

  test("间隔够的话每次都会提交", () => {
    let value = 0;
    const flushed: number[] = [];
    const throttled = createThrottledFlush(() => flushed.push(value), 100);

    value = 1;
    throttled.schedule();
    jest.advanceTimersByTime(100);

    value = 2;
    throttled.schedule();
    jest.advanceTimersByTime(100);

    expect(flushed).toEqual([1, 2]);
  });

  test("flushNow 立刻提交并清掉排期", () => {
    let value = 0;
    const flushed: number[] = [];
    const throttled = createThrottledFlush(() => flushed.push(value), 100);

    value = 7;
    throttled.schedule();
    throttled.flushNow();
    expect(flushed).toEqual([7]);

    // 再推进定时器也不该重复提交
    jest.advanceTimersByTime(500);
    expect(flushed).toEqual([7]);
  });

  test("flushNow 即使没有排期也会执行一次（生成结束兜底）", () => {
    const run = jest.fn();
    const throttled = createThrottledFlush(run, 100);

    throttled.flushNow();
    expect(run).toHaveBeenCalledTimes(1);

    // 再推进定时器不会重复提交
    jest.advanceTimersByTime(500);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("dispose 之后不再提交", () => {
    const run = jest.fn();
    const throttled = createThrottledFlush(run, 100);

    throttled.schedule();
    throttled.dispose();
    jest.advanceTimersByTime(500);
    expect(run).not.toHaveBeenCalled();
  });

  test("run 抛错不会把节流器卡死", () => {
    const run = jest
      .fn<() => void>()
      .mockImplementationOnce(() => {
        throw new Error("boom");
      })
      .mockImplementation(() => {});
    const throttled = createThrottledFlush(run, 100);

    throttled.schedule();
    jest.advanceTimersByTime(100);

    throttled.schedule();
    jest.advanceTimersByTime(100);

    expect(run).toHaveBeenCalledTimes(2);
  });
});
