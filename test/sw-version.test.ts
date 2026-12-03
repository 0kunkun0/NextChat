import { jest } from "@jest/globals";

import {
  checkBuildHash,
  decideBuildHashChange,
  fetchBuildHash,
  hideRefreshOverlay,
  showRefreshOverlay,
} from "../app/utils/sw-version";

/**
 * 构建标识比对：部署了新版本就清 SW 缓存并刷新。
 *
 * 关键约束：
 *   - 第一次运行（本地没有记录）只**记住**，不能刷新（否则首访就白屏一下）；
 *   - 拿不到服务器标识（离线 / 旧版本还没这个文件）时什么都不做；
 *   - 判定为「变了」时先把新哈希写回，避免刷新失败后每次加载都刷。
 */

const originalFetch = globalThis.fetch;

function mockBuildHash(payload: any, ok = true) {
  (globalThis as any).fetch = jest.fn(async () => ({
    ok,
    json: async () => payload,
  }));
}

afterEach(() => {
  (globalThis as any).fetch = originalFetch;
  window.localStorage.clear();
  hideRefreshOverlay();
});

describe("decideBuildHashChange", () => {
  test("拿不到服务器标识 → unknown", () => {
    expect(decideBuildHashChange(null, null)).toBe("unknown");
    expect(decideBuildHashChange("a", null)).toBe("unknown");
  });

  test("本地没有记录 → first-run（只记录不刷新）", () => {
    expect(decideBuildHashChange(null, "a")).toBe("first-run");
  });

  test("一致 → same，不一致 → changed", () => {
    expect(decideBuildHashChange("a", "a")).toBe("same");
    expect(decideBuildHashChange("a", "b")).toBe("changed");
  });
});

describe("fetchBuildHash", () => {
  test("正常返回 hash", async () => {
    mockBuildHash({ hash: "abc", builtAt: "2026-01-01" });
    await expect(fetchBuildHash()).resolves.toBe("abc");
  });

  test("404 / 字段缺失 / 网络异常 → null", async () => {
    mockBuildHash({}, false);
    await expect(fetchBuildHash()).resolves.toBeNull();

    mockBuildHash({ hash: "" });
    await expect(fetchBuildHash()).resolves.toBeNull();

    (globalThis as any).fetch = jest.fn(async () => {
      throw new Error("offline");
    });
    await expect(fetchBuildHash()).resolves.toBeNull();
  });
});

describe("checkBuildHash", () => {
  test("首次运行只记录哈希，不刷新", async () => {
    mockBuildHash({ hash: "build-1" });
    const changed = await checkBuildHash({ reload: false });

    expect(changed).toBe(false);
    expect(window.localStorage.getItem("sw-build-hash")).toBe("build-1");
  });

  test("哈希一致时什么都不做", async () => {
    window.localStorage.setItem("sw-build-hash", "build-1");
    mockBuildHash({ hash: "build-1" });

    await expect(checkBuildHash({ reload: false })).resolves.toBe(false);
    expect(window.localStorage.getItem("sw-build-hash")).toBe("build-1");
  });

  test("哈希变了：写回新哈希并触发刷新（reload: false 时只清缓存）", async () => {
    window.localStorage.setItem("sw-build-hash", "build-1");
    mockBuildHash({ hash: "build-2" });

    const changed = await checkBuildHash({ reload: false });

    expect(changed).toBe(true);
    // 先写回：即使刷新失败，下次也不会重复刷
    expect(window.localStorage.getItem("sw-build-hash")).toBe("build-2");
    // 遮罩已被收掉（reload: false 分支）
    expect(document.getElementById("sw-refresh-overlay")).toBeNull();
  });

  test("拿不到服务器标识时不动本地状态", async () => {
    window.localStorage.setItem("sw-build-hash", "build-1");
    mockBuildHash({}, false);

    await expect(checkBuildHash({ reload: false })).resolves.toBe(false);
    expect(window.localStorage.getItem("sw-build-hash")).toBe("build-1");
  });
});

describe("刷新遮罩", () => {
  test("显示后能被移除，重复显示不会叠加", () => {
    showRefreshOverlay("正在刷新缓存…");
    showRefreshOverlay("正在更新缓存…");

    const overlays = document.querySelectorAll("#sw-refresh-overlay");
    expect(overlays).toHaveLength(1);
    expect(overlays[0].textContent).toContain("正在更新缓存");

    hideRefreshOverlay();
    expect(document.getElementById("sw-refresh-overlay")).toBeNull();
  });
});
describe("手动刷新缓存：刷新前先更新本地哈希", () => {
  const originalLocation = Object.getOwnPropertyDescriptor(window, "location");

  afterEach(() => {
    if (originalLocation) {
      Object.defineProperty(window, "location", originalLocation);
    }
    jest.useRealTimers();
  });

  test("刷新后本地哈希 = 服务器哈希（不会再自动刷第二次）", async () => {
    jest.useFakeTimers();
    const reload = jest.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { reload },
    });

    window.localStorage.setItem("sw-build-hash", "build-old");
    mockBuildHash({ hash: "build-new" });

    const { refreshServiceWorkerCache } = await import(
      "../app/utils/sw-version"
    );

    const promise = refreshServiceWorkerCache({ reload: true });
    await jest.advanceTimersByTimeAsync(400);
    await promise;

    // 关键：刷新前已经把新哈希写回，否则下一次加载会再次判定“版本变了”
    expect(window.localStorage.getItem("sw-build-hash")).toBe("build-new");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("拿不到服务器哈希时写成空串（下次当首次运行，不自动刷）", async () => {
    jest.useFakeTimers();
    const reload = jest.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { reload },
    });

    window.localStorage.setItem("sw-build-hash", "build-old");
    mockBuildHash({}, false);

    const { refreshServiceWorkerCache } = await import(
      "../app/utils/sw-version"
    );

    const promise = refreshServiceWorkerCache({ reload: true });
    await jest.advanceTimersByTimeAsync(400);
    await promise;

    expect(window.localStorage.getItem("sw-build-hash")).toBe("");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
