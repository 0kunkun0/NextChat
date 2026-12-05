import {
  CHAT_EDGE_THRESHOLD,
  CHAT_TOP_LOAD_THRESHOLD,
  canLoadEarlier,
  clampRenderIndex,
  getChatScrollState,
  getStreamingPinTarget,
  isScrollContentShort,
  prevPageIndex,
} from "../app/utils/chat-scroll";

const base = { clientHeight: 800, isMobile: false, hasMoreBelow: false };

describe("getChatScrollState", () => {
  test("is not at the top when scrolled past the load threshold", () => {
    const state = getChatScrollState({
      ...base,
      scrollTop: CHAT_TOP_LOAD_THRESHOLD + 1,
      scrollHeight: 4000,
    });
    expect(state.isTouchTopEdge).toBe(false);
  });

  test("loads earlier messages slightly before the very top", () => {
    const state = getChatScrollState({
      ...base,
      scrollTop: CHAT_TOP_LOAD_THRESHOLD - 10,
      scrollHeight: 4000,
    });
    expect(state.isTouchTopEdge).toBe(true);
  });

  test("the bottom of a partial window is not the real bottom", () => {
    // 已加载部分的底部，但后面还有没渲染的消息
    const state = getChatScrollState({
      ...base,
      scrollTop: 4000 - 800,
      scrollHeight: 4000,
      hasMoreBelow: true,
    });

    expect(state.isTouchBottomEdge).toBe(true);
    // 关键：不能当成真正的底部，否则会自动滚到最新一条
    expect(state.isHitBottom).toBe(false);
  });

  test("the real bottom is detected", () => {
    const state = getChatScrollState({
      ...base,
      scrollTop: 4000 - 800,
      scrollHeight: 4000,
      hasMoreBelow: false,
    });
    expect(state.isHitBottom).toBe(true);
  });

  test("mobile uses a slightly tighter bottom tolerance", () => {
    // 距离底部 8px：桌面算到底，移动端不算
    const params = {
      ...base,
      scrollTop: 4000 - 800 - 8,
      scrollHeight: 4000,
      hasMoreBelow: false,
    };
    expect(getChatScrollState(params).isHitBottom).toBe(true);
    expect(getChatScrollState({ ...params, isMobile: true }).isHitBottom).toBe(
      false,
    );
  });
});

describe("getStreamingPinTarget", () => {
  test("把气泡顶部钉到容器顶部（留一点间隙）", () => {
    const result = getStreamingPinTarget({
      scrollTop: 0,
      clientHeight: 800,
      scrollHeight: 5000,
      messageTop: 1200,
    });
    expect(result.target).toBe(1200 - 12);
    expect(result.shouldScroll).toBe(true);
  });

  test("可滚动范围不够时停在最大滚动位置（内容还会继续长，下一帧再顶）", () => {
    // 内容才 1000、视口 800：最多只能滚 200，虽然气泡顶部在 600
    const result = getStreamingPinTarget({
      scrollTop: 0,
      clientHeight: 800,
      scrollHeight: 1000,
      messageTop: 600,
    });
    expect(result.target).toBe(200);
    expect(result.shouldScroll).toBe(true);
  });

  test("不会越过可滚动范围", () => {
    const result = getStreamingPinTarget({
      scrollTop: 0,
      clientHeight: 800,
      scrollHeight: 900,
      messageTop: 5000,
    });
    expect(result.target).toBe(100);
  });

  test("已经在目标位置时不再滚动", () => {
    const result = getStreamingPinTarget({
      scrollTop: 588,
      clientHeight: 800,
      scrollHeight: 5000,
      messageTop: 600,
    });
    expect(result.shouldScroll).toBe(false);
  });

  test("目标在当前上方时不回滚（不把用户往回拽）", () => {
    const result = getStreamingPinTarget({
      scrollTop: 2000,
      clientHeight: 800,
      scrollHeight: 5000,
      messageTop: 600,
    });
    expect(result.target).toBe(588);
    expect(result.shouldScroll).toBe(false);
  });

  test("气泡从最顶部开始时目标是 0", () => {
    const result = getStreamingPinTarget({
      scrollTop: 0,
      clientHeight: 800,
      scrollHeight: 3000,
      messageTop: 5,
    });
    expect(result.target).toBe(0);
    expect(result.shouldScroll).toBe(false);
  });

  test("内容比视口还短时目标为 0", () => {
    const result = getStreamingPinTarget({
      scrollTop: 0,
      clientHeight: 800,
      scrollHeight: 400,
      messageTop: 300,
    });
    expect(result.target).toBe(0);
  });
});
describe("isScrollContentShort", () => {
  test("detects content shorter than the viewport", () => {
    expect(isScrollContentShort({ clientHeight: 800, scrollHeight: 700 })).toBe(
      true,
    );
  });

  test("counts content that barely overflows as short", () => {
    // 只比视口高一点点时滚动条几乎没有行程，滚不到“顶部”触发加载
    expect(isScrollContentShort({ clientHeight: 800, scrollHeight: 900 })).toBe(
      true,
    );
  });

  test("tall content is not short", () => {
    expect(
      isScrollContentShort({ clientHeight: 800, scrollHeight: 2000 }),
    ).toBe(false);
  });
});
/**
 * 渲染窗口分页：16~29 条的短会话曾经看不到第一条消息。
 *
 * 旧逻辑：起始下标被夹在 	otal - pageSize，而「能不能往前翻」又要求
 * index - pageSize >= 0。16 条会话的起始下标是 1，于是 index 永远减不到 0，
 * 第 0 条消息永远渲染不出来（编辑弹窗里却能看到它）。
 */
describe("渲染窗口分页", () => {
  const PAGE = 15;

  test("16 条会话初始只隐藏第 1 条，但可以往前翻到 0", () => {
    const initial = clampRenderIndex(16, PAGE, 16 - PAGE);
    expect(initial).toBe(1);
    // 旧逻辑这里是 false（1 - 15 < 0）→ 永远加载不出来
    expect(canLoadEarlier(initial)).toBe(true);

    const prev = prevPageIndex(initial, PAGE);
    expect(prev).toBe(0);
    expect(clampRenderIndex(16, PAGE, prev)).toBe(0);

    // 窗口从 0 开始，第一条就在里面
    const start = clampRenderIndex(16, PAGE, prev);
    const window = Array.from({ length: 16 }, (_, i) => i).slice(
      start,
      start + 3 * PAGE,
    );
    expect(window[0]).toBe(0);
    expect(window).toHaveLength(16);
  });

  test("20 条会话同样能翻到 0", () => {
    const initial = clampRenderIndex(20, PAGE, 20 - PAGE);
    expect(initial).toBe(5);
    expect(canLoadEarlier(initial)).toBe(true);
    expect(prevPageIndex(initial, PAGE)).toBe(0);
  });

  test("够长的会话往上翻一页只退一页，不会越界", () => {
    expect(prevPageIndex(40, PAGE)).toBe(25);
    expect(clampRenderIndex(40, PAGE, 25)).toBe(25);
  });

  test("下标上限保证底部那一屏仍在窗口里，下限是 0", () => {
    expect(clampRenderIndex(16, PAGE, 999)).toBe(1);
    expect(clampRenderIndex(16, PAGE, -5)).toBe(0);
    // 消息不足一页
    expect(clampRenderIndex(3, PAGE, 0)).toBe(0);
    expect(clampRenderIndex(3, PAGE, 2)).toBe(0);
  });

  test("窗口前面没有消息时不再往前翻", () => {
    expect(canLoadEarlier(0)).toBe(false);
  });
});
