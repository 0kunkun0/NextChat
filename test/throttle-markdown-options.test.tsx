import { act, renderHook } from "@testing-library/react";
import { jest } from "@jest/globals";

import { useThrottleMarkdownRender } from "../app/utils/use-throttle-markdown";

/**
 * 低占用模式把 markdown 重解析的窗口拉长（maxWait 1200 / rate 4）。
 *
 * 排期本身依赖「上次渲染耗时」，在冻结的假时钟里无法精确断言中间态，
 * 所以这里锁两个稳定性质：
 *   1. 传了更激进的参数后，**最终**一定渲染出最新内容（不会丢）；
 *   2. 流式结束后立刻返回完整内容（不受节流影响）。
 */
describe("useThrottleMarkdownRender：低占用模式参数", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("低占用参数下最终会渲染出最新内容", () => {
    const { result, rerender } = renderHook(
      ({ content }) =>
        useThrottleMarkdownRender(content, true, { maxWait: 1200, rate: 4 }),
      { initialProps: { content: "a" } },
    );

    rerender({ content: "ab" });
    rerender({ content: "abc" });

    act(() => {
      jest.advanceTimersByTime(3000);
    });

    expect(result.current).toBe("abc");
  });

  test("流式结束后立刻返回完整内容（不受参数影响）", () => {
    const { result, rerender } = renderHook(
      ({ content, streaming }) =>
        useThrottleMarkdownRender(content, streaming, {
          maxWait: 1200,
          rate: 4,
        }),
      { initialProps: { content: "第一段", streaming: true } },
    );

    rerender({ content: "第一段第二段", streaming: true });
    rerender({ content: "第一段第二段第三段", streaming: false });

    expect(result.current).toBe("第一段第二段第三段");
  });
});
