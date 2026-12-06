import { isIpadWindowed } from "../app/utils";
describe("isIpadWindowed（台前调度红绿灯判断）", () => {
  const originalUA = Object.getOwnPropertyDescriptor(
    window.navigator,
    "userAgent",
  );
  const originalStandalone = Object.getOwnPropertyDescriptor(
    window.navigator,
    "standalone",
  );

  function setEnv(options: {
    userAgent: string;
    maxTouchPoints?: number;
    standalone?: boolean;
    innerWidth: number;
    screenWidth: number;
  }) {
    Object.defineProperty(window.navigator, "userAgent", {
      value: options.userAgent,
      configurable: true,
    });
    Object.defineProperty(window.navigator, "maxTouchPoints", {
      value: options.maxTouchPoints ?? 0,
      configurable: true,
    });
    Object.defineProperty(window.navigator, "standalone", {
      value: options.standalone ?? false,
      configurable: true,
    });
    Object.defineProperty(window, "innerWidth", {
      value: options.innerWidth,
      configurable: true,
    });
    Object.defineProperty(window, "screen", {
      value: { width: options.screenWidth },
      configurable: true,
    });
  }

  afterEach(() => {
    if (originalUA) {
      Object.defineProperty(window.navigator, "userAgent", originalUA);
    }
    if (originalStandalone) {
      Object.defineProperty(window.navigator, "standalone", originalStandalone);
    }
  });

  test("iPad 独立窗口 + 窗口比屏幕窄 → 认为有红绿灯", () => {
    setEnv({
      userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
      standalone: true,
      innerWidth: 900,
      screenWidth: 1366,
    });
    expect(isIpadWindowed()).toBe(true);
  });

  test("iPadOS 默认 UA 是 Macintosh，靠触点识别", () => {
    setEnv({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 5,
      standalone: true,
      innerWidth: 800,
      screenWidth: 1366,
    });
    expect(isIpadWindowed()).toBe(true);
  });

  test("桌面 Mac 不算", () => {
    setEnv({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 0,
      standalone: false,
      innerWidth: 800,
      screenWidth: 1440,
    });
    expect(isIpadWindowed()).toBe(false);
  });

  test("iPad 全屏（窗口 ≈ 屏幕宽）不算", () => {
    setEnv({
      userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
      standalone: true,
      innerWidth: 1366,
      screenWidth: 1366,
    });
    expect(isIpadWindowed()).toBe(false);
  });

  test("iPad 但在浏览器标签页里（非独立窗口）不算", () => {
    setEnv({
      userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
      standalone: false,
      innerWidth: 900,
      screenWidth: 1366,
    });
    expect(isIpadWindowed()).toBe(false);
  });
});
