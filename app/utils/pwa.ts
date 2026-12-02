import { refreshServiceWorkerCache } from "./sw-version";

/**
 * 彻底清掉本地 PWA 缓存（保留原 API 名，error.tsx 还在用）。
 *
 * 实现已挪到 `utils/sw-version`：那里会先盖一层「正在刷新缓存…」的遮罩，
 * 再注销 SW、清 Cache Storage，最后刷新页面 —— 否则用户点了没反应，
 * 过一会儿突然白屏，很容易以为崩了。
 */
export async function clearServiceWorkerCache(
  options: { reload?: boolean; message?: string } = {},
) {
  await refreshServiceWorkerCache(options);
}
