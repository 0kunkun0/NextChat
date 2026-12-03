/**
 * Service Worker 版本自检 / 缓存刷新。
 *
 * 背景：PWA 的页面外壳是「缓存优先 + 后台更新」，所以部署了新版本之后，
 * 用户可能要等很久（甚至一直）看到旧页面。单纯 `registration.update()`
 * 只能更新 SW 脚本本身，缓存里的旧 HTML / 旧 chunk 还在。
 *
 * 现在改成「构建标识比对」：
 *   1. `yarn build` 会写 `public/build-hash.json`（构建时间 + 随机串）；
 *   2. 每次加载页面（可关）拉一次这个文件，和 localStorage 里存的比对；
 *   3. 不一致 → 清 SW 缓存 + 注销 SW + 刷新页面，并先把新哈希写回去，
 *      避免刷新后再次触发（刷新失败也不会无限循环）。
 */

const SW_HASH_KEY = "sw-build-hash";
/** 刷新过程中用来防重入（同一页面里多个调用只做一次） */
let refreshing = false;

export type RefreshOptions = {
  /** 覆盖提示文字 */
  message?: string;
  /** 清完之后是否 reload（默认 true） */
  reload?: boolean;
};

/**
 * 拉取服务器当前的构建标识。
 * @returns 拿不到（离线 / 旧版本还没有这个文件）时返回 null
 */
export async function fetchBuildHash(): Promise<string | null> {
  try {
    const res = await fetch("/build-hash.json", {
      cache: "no-store",
      // 别让 SW 或 CDN 的旧副本参与
      headers: { "cache-control": "no-cache" },
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const hash = (data as any)?.hash;
    return typeof hash === "string" && hash.length > 0 ? hash : null;
  } catch (e) {
    return null;
  }
}

function readLocalHash(): string | null {
  try {
    return window.localStorage.getItem(SW_HASH_KEY);
  } catch {
    return null;
  }
}

function writeLocalHash(hash: string) {
  try {
    window.localStorage.setItem(SW_HASH_KEY, hash);
  } catch {
    // 隐私模式写不进去：下次还会再检查一遍，最多多刷一次
  }
}

/**
 * 检查服务器构建标识是否变化。
 * @param options.reload 不一致时清缓存并刷新（默认 true）
 * @returns true = 检测到新版本（已触发刷新 / 已清理缓存）
 */
/**
 * 把服务器当前的构建标识记到本地（拿不到就记空字符串 = 下次当“首次运行”，不刷新）。
 * 手动「刷新缓存」和自动更新都会先调用它，避免刷新后再次触发。
 */
export async function rememberCurrentBuildHash(): Promise<void> {
  const hash = await fetchBuildHash();
  writeLocalHash(hash ?? "");
}

/** 构建标识比对的判定结果（纯函数，便于单测） */
export type BuildHashDecision = "unknown" | "first-run" | "same" | "changed";

export function decideBuildHashChange(
  local: string | null,
  remote: string | null,
): BuildHashDecision {
  if (!remote) return "unknown";
  if (!local) return "first-run";
  return local === remote ? "same" : "changed";
}

export async function checkBuildHash(
  options: { reload?: boolean } = {},
): Promise<boolean> {
  const hash = await fetchBuildHash();
  const decision = decideBuildHashChange(readLocalHash(), hash);
  if (decision === "unknown" || decision === "same") return false;

  // 首次运行（没有本地记录）：只记录，不刷新
  if (decision === "first-run") {
    writeLocalHash(hash!);
    return false;
  }

  // 先写回，避免刷新失败后每次加载都刷
  writeLocalHash(hash!);
  await refreshServiceWorkerCache({
    message: "检测到新版本，正在更新缓存…",
    reload: options.reload !== false,
  });
  return true;
}

/**
 * 清掉 SW 与其缓存，并显示一个「正在刷新」的界面。
 *
 * 以前是「点了没反应 → 停一下 → 页面重载」，用户以为没点到。
 * 现在先盖一层遮罩，再干活，最后刷新。
 */
export async function refreshServiceWorkerCache(options: RefreshOptions = {}) {
  if (refreshing) return;
  refreshing = true;

  showRefreshOverlay(options.message ?? "正在刷新缓存…");

  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations.map((registration) =>
          registration.unregister().catch(() => false),
        ),
      );
    }
  } catch (e) {
    console.warn("[PWA] failed to unregister service worker", e);
  }

  try {
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch (e) {
    console.warn("[PWA] failed to clear caches", e);
  }

  /**
   * 关键：**先把本地记录的构建标识更新掉，再刷新页面**。
   *
   * 以前这里没更新，于是刷新后下一次加载会发现「本地哈希 ≠ 服务器哈希」，
   * 又自动刷新一次 —— 用户看到的就是“点了刷新，页面自己又刷了一遍”。
   */
  await rememberCurrentBuildHash();

  if (options.reload === false) {
    hideRefreshOverlay();
    refreshing = false;
    return;
  }

  // 给用户看一眼提示（不然「点了立刻白屏」会让人以为崩了）
  await new Promise((resolve) => setTimeout(resolve, 250));
  // 正常会 reload 把状态清掉；万一 reload 被拦（比如测试环境），
  // 这里也放开锁，用户还能再点一次
  refreshing = false;
  if (typeof location !== "undefined") {
    // reload 之后遮罩自然消失
    location.reload();
  }
}

/* ------------------------- 「正在刷新」遮罩 ------------------------- */

const OVERLAY_ID = "sw-refresh-overlay";

export function showRefreshOverlay(message = "正在刷新缓存…") {
  if (typeof document === "undefined") return;
  try {
    const existing = document.getElementById(OVERLAY_ID);
    if (existing) {
      const text = existing.querySelector("[data-role='text']");
      if (text) text.textContent = message;
      return;
    }

    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.setAttribute(
      "style",
      [
        "position:fixed",
        "inset:0",
        "z-index:2147483647",
        "display:flex",
        "flex-direction:column",
        "align-items:center",
        "justify-content:center",
        "gap:14px",
        "background:rgba(0,0,0,0.55)",
        "color:#fff",
        "font-size:14px",
        "backdrop-filter:blur(2px)",
        "font-family:system-ui,-apple-system,'Segoe UI',sans-serif",
      ].join(";"),
    );
    overlay.innerHTML =
      '<div style="width:26px;height:26px;border-radius:50%;border:2.5px solid rgba(255,255,255,0.25);border-top-color:#fff;animation:sw-refresh-spin 0.8s linear infinite"></div>' +
      `<div data-role="text">${message}</div>`;

    const style = document.createElement("style");
    style.textContent =
      "@keyframes sw-refresh-spin{to{transform:rotate(360deg)}}";
    overlay.appendChild(style);

    document.body.appendChild(overlay);
  } catch (e) {
    console.warn("[PWA] failed to show overlay", e);
  }
}

export function hideRefreshOverlay() {
  try {
    document.getElementById(OVERLAY_ID)?.remove();
  } catch (e) {
    // ignore
  }
}
