import { useEffect } from "react";

import { useAppConfig } from "../store/config";
import { checkBuildHash } from "../utils/sw-version";

/**
 * 每次加载页面时检查「服务器是不是构建过新版本」。
 *
 * 只有生产环境 + 开启了「自动更新缓存」才做；开发环境 chunk 一直在变，
 * 而且本来就不注册 SW。
 *
 * 检测到新版本时会清掉 SW 缓存并刷新页面（带「正在更新缓存…」遮罩）。
 */
export function SwVersionWatcher() {
  const autoUpdateSW = useAppConfig((state) => state.autoUpdateSW);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (autoUpdateSW === false) return;

    // 稍等一拍：别和首屏渲染抢网络
    const timer = setTimeout(() => {
      void checkBuildHash();
    }, 1500);

    return () => clearTimeout(timer);
  }, [autoUpdateSW]);

  return null;
}
