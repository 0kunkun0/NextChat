"use client";
import { useEffect } from "react";

/**
 * 每次加载页面时检查「服务器是不是构建过新版本」。
 *
 * 只有生产环境 + 开启了「自动更新缓存」才做；开发环境 chunk 一直在变，
 * 而且本来就不注册 SW。
 *
 * 注意：**不要在模块顶层 import config store**。
 * 这个组件挂在 `app/layout.tsx`（Server Component）里，会被 SSR 一遍；
 * 一旦静态引入 store，`/_not-found` 预渲染时模块初始化顺序就变了，
 * 会炸成 `ReferenceError: Cannot access 'y' before initialization`（循环初始化）。
 * 所以在 effect 里动态 import —— 只在浏览器、只在实际需要时才加载。
 */
export function SwVersionWatcher() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof window === "undefined") return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      try {
        const [{ useAppConfig }, { checkBuildHash }] = await Promise.all([
          import("../store/config"),
          import("../utils/sw-version"),
        ]);
        if (cancelled) return;
        if (useAppConfig.getState().autoUpdateSW === false) return;

        // 稍等一拍：别和首屏渲染抢网络
        timer = setTimeout(() => {
          void checkBuildHash();
        }, 1500);
      } catch (e) {
        console.warn("[SW] version watcher failed to start", e);
      }
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  return null;
}
