"use client";

require("../polyfill");

import { useEffect, useRef, useState } from "react";
import styles from "./home.module.scss";

import BotIcon from "../icons/bot.svg";
import LoadingIcon from "../icons/three-dots.svg";

import { getCSSVar, isIpadWindowed, useMobileScreen } from "../utils";

import dynamic from "next/dynamic";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  NARROW_SIDEBAR_WIDTH,
  Path,
  SlotID,
} from "../constant";
import { ErrorBoundary } from "./error";
import { TopClock } from "./top-clock";

import Locale, { getISOLang } from "../locales";
import { IconButton } from "./button";
import MenuIcon from "../icons/menu.svg";
import { useLayoutStore } from "../store/layout";
import { useRealtimeChatStore } from "../store/realtime";

import {
  HashRouter as Router,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { SideBar, useHotKey, useSideBarWidth } from "./sidebar";
import { useAppConfig } from "../store/config";
import { AuthPage } from "./auth";
import { getClientConfig } from "../config/client";
import { type ClientApi, getClientApi } from "../client/api";
import { useAccessStore, useChatStore } from "../store";
import { useDebugLogStore } from "../store/debug-log";
import { useAuthStore } from "../store/auth";
import clsx from "clsx";
import { initializeMcpSystem, isMcpEnabled } from "../mcp/actions";

export function Loading(props: { noLogo?: boolean }) {
  return (
    <div className={clsx("no-dark", styles["loading-content"])}>
      {!props.noLogo && <BotIcon />}
      <LoadingIcon />
    </div>
  );
}

const Artifacts = dynamic(async () => (await import("./artifacts")).Artifacts, {
  loading: () => <Loading noLogo />,
});

const Settings = dynamic(async () => (await import("./settings")).Settings, {
  loading: () => <Loading noLogo />,
});

const Chat = dynamic(async () => (await import("./chat")).Chat, {
  loading: () => <Loading noLogo />,
});

const NewChat = dynamic(async () => (await import("./new-chat")).NewChat, {
  loading: () => <Loading noLogo />,
});

const MaskPage = dynamic(async () => (await import("./mask")).MaskPage, {
  loading: () => <Loading noLogo />,
});

const PluginPage = dynamic(async () => (await import("./plugin")).PluginPage, {
  loading: () => <Loading noLogo />,
});

const SearchChat = dynamic(
  async () => (await import("./search-chat")).SearchChatPage,
  {
    loading: () => <Loading noLogo />,
  },
);

const Sd = dynamic(async () => (await import("./sd")).Sd, {
  loading: () => <Loading noLogo />,
});

const RealtimeChatPage = dynamic(
  async () => (await import("./realtime-chat")).RealtimeChat,
  {
    loading: () => <Loading noLogo />,
  },
);

const McpMarketPage = dynamic(
  async () => (await import("./mcp-market")).McpMarketPage,
  {
    loading: () => <Loading noLogo />,
  },
);

export function useSwitchTheme() {
  const config = useAppConfig();

  useEffect(() => {
    document.body.classList.remove("light");
    document.body.classList.remove("dark");

    if (config.theme === "dark") {
      document.body.classList.add("dark");
    } else if (config.theme === "light") {
      document.body.classList.add("light");
    }

    const metaDescriptionDark = document.querySelector(
      'meta[name="theme-color"][media*="dark"]',
    );
    const metaDescriptionLight = document.querySelector(
      'meta[name="theme-color"][media*="light"]',
    );

    if (config.theme === "auto") {
      metaDescriptionDark?.setAttribute("content", "#151515");
      metaDescriptionLight?.setAttribute("content", "#fafafa");
    } else {
      const themeColor = getCSSVar("--theme-color");
      metaDescriptionDark?.setAttribute("content", themeColor);
      metaDescriptionLight?.setAttribute("content", themeColor);
    }
  }, [config.theme]);
}

function useHtmlLang() {
  useEffect(() => {
    const lang = getISOLang();
    const htmlLang = document.documentElement.lang;

    if (lang !== htmlLang) {
      document.documentElement.lang = lang;
    }
  }, []);
}

const useHasHydrated = () => {
  const [hasHydrated, setHasHydrated] = useState<boolean>(false);

  useEffect(() => {
    setHasHydrated(true);
  }, []);

  return hasHydrated;
};

const loadAsyncGoogleFont = () => {
  const linkEl = document.createElement("link");
  const proxyFontUrl = "/google-fonts";
  const remoteFontUrl = "https://fonts.googleapis.com";
  const googleFontUrl =
    getClientConfig()?.buildMode === "export" ? remoteFontUrl : proxyFontUrl;
  linkEl.rel = "stylesheet";
  linkEl.href =
    googleFontUrl +
    "/css2?family=" +
    encodeURIComponent("Noto Sans:wght@300;400;700;900") +
    "&display=swap";
  document.head.appendChild(linkEl);
};

export function WindowContent(props: { children: React.ReactNode }) {
  return (
    <div className={styles["window-content"]} id={SlotID.AppBody}>
      {props?.children}
    </div>
  );
}

function Screen() {
  const config = useAppConfig();
  const location = useLocation();
  /**
   * 侧边栏默认收起：左上角一个圆形按钮，点开才展开
   * （参考 DeepSeek 官方 chat-demo 的交互）。
   *
   * 状态放在非持久化的 layout store 里：刷新页面就回到收起状态，
   * 不会因为上次忘了关就一进来占着半屏。
   */
  const sidebarOpen = useLayoutStore((state) => state.sidebarOpen);
  const setSidebarOpen = useLayoutStore((state) => state.setSidebarOpen);
  // 收起侧边栏时未读红点挂在左上角按钮上
  const unread = useRealtimeChatStore((state) => state.unread);
  const isArtifact = location.pathname.includes(Path.Artifacts);
  const isAuth = location.pathname === Path.Auth;
  const isSd = location.pathname === Path.Sd;
  const isSdNew = location.pathname === Path.SdNew;

  const isMobileScreen = useMobileScreen();
  const shouldTightBorder =
    getClientConfig()?.isApp || (config.tightBorder && !isMobileScreen);

  // 侧边栏宽度随时同步到 CSS 变量（收起时也要对，展开才不会算错）
  useSideBarWidth();
  // 快捷键（Alt+↑/↓ 切会话）以前挂在侧边栏上：现在侧边栏默认收起，
  // 挂到常驻的 Screen 上，收起时也还能用。
  useHotKey();

  /**
   * 侧边栏实际宽度（和 sidebar.tsx 里的规则保持一致）：
   * 拖窄到 MIN 以下就固定成 NARROW_SIDEBAR_WIDTH。
   *
   * 这里**直接算成 px 内联到容器上**，不再依赖 `--sidebar-width` 这个全局变量：
   * 之前变量一旦是旧值 / 100vw，内容区宽度就会算成 0，表现为「展开后一片空白，
   * 拖一下侧边栏才恢复」。
   */
  const sidebarPx =
    config.sidebarWidth < MIN_SIDEBAR_WIDTH
      ? NARROW_SIDEBAR_WIDTH
      : Math.min(
          MAX_SIDEBAR_WIDTH,
          config.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH,
        );

  const contentWidth =
    isMobileScreen || !sidebarOpen ? "100%" : `calc(100% - ${sidebarPx}px)`;

  useEffect(() => {
    // 字体只是外观：首帧之后再拉，别占着启动时的网络/CPU
    runWhenIdle(loadAsyncGoogleFont, 2500);
  }, []);

  /**
   * 收起时给 body 打个 class：
   *   - 让窗口内容占满整宽（否则会留一条侧边栏的空白）；
   *   - 给页头左侧留出按钮位置，避免和标题 / 返回键叠在一起。
   */
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.body.classList.toggle("sidebar-collapsed", !sidebarOpen);
    return () => document.body.classList.remove("sidebar-collapsed");
  }, [sidebarOpen]);

  /**
   * 默认展开：宽屏（桌面 / iPad 横屏）直接展开侧边栏，窄屏（手机）保持收起，
   * 需要时点左上角按钮再打开 —— 手机上默认盖住整屏反而不好用。
   * 只在首次挂载时决定一次，用户手动收起后不会被重置。
   */
  const didInitSidebarRef = useRef(false);
  useEffect(() => {
    if (didInitSidebarRef.current) return;
    didInitSidebarRef.current = true;
    useLayoutStore.getState().setSidebarOpen(!isMobileScreen);
  }, [isMobileScreen]);

  /**
   * 窄屏下切换页面（对话 / 实时聊天 / 设置…）后收起侧边栏：
   * 侧边栏自己也有点击收起，这里是双保险（比如通过键盘/其它入口跳转）。
   */

  /**
   * 左上角展开按钮：把它的中心对齐到「页头」的垂直中心。
   *
   * 页头高度不固定（有没有副标题、iPad 台前调度有没有留白，都会变），
   * 写死 top 永远对不齐，所以直接量一次并监听尺寸变化。
   */
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const align = () => {
      const container = containerRef.current;
      const header = container?.querySelector(
        ".window-header",
      ) as HTMLElement | null;
      if (!container || !header) return;
      const containerRect = container.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      // 按钮 30px：top = 页头中心 - 15
      const top =
        headerRect.top - containerRect.top + headerRect.height / 2 - 15;
      container.style.setProperty(
        "--sidebar-fab-top",
        `${Math.max(4, Math.round(top))}px`,
      );
    };
    align();
    const header = containerRef.current?.querySelector(
      ".window-header",
    ) as HTMLElement | null;
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(align) : null;
    if (header && observer) observer.observe(header);
    window.addEventListener("resize", align);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", align);
    };
  }, [location.pathname, sidebarOpen, isMobileScreen, config.showChatSubTitle]);
  useEffect(() => {
    if (isMobileScreen) useLayoutStore.getState().setSidebarOpen(false);
  }, [location.pathname, isMobileScreen]);

  /**
   * iPad 台前调度 / 分屏：系统会在窗口左上角画「红绿灯」按钮，盖住网页内容。
   * 打个 body class，让 CSS 给这块系统区域留位置（标题右移、按钮挪到红绿灯右边）。
   */
  useEffect(() => {
    if (typeof document === "undefined") return;
    const apply = () => {
      document.body.classList.toggle(
        "ipad-windowed",
        isIpadWindowed() || !!useAppConfig.getState().ipadWindowedUi,
      );
    };
    apply();
    window.addEventListener("resize", apply);
    return () => {
      window.removeEventListener("resize", apply);
      document.body.classList.remove("ipad-windowed");
    };
  }, [config.ipadWindowedUi]);

  if (isArtifact) {
    return (
      <Routes>
        <Route path="/artifacts/:id" element={<Artifacts />} />
      </Routes>
    );
  }
  const renderContent = () => {
    if (isAuth) return <AuthPage />;
    if (isSd) return <Sd />;
    if (isSdNew) return <Sd />;
    return (
      <>
        {/*
          侧边栏常驻挂载（不能条件渲染）：条件渲染是「一次性出现」，CSS 过渡动画
          根本没机会播放。收起时用负 margin / 位移把它滑出容器，配合 transition。
        */}
        <SideBar className={sidebarOpen ? styles["sidebar-show"] : undefined} />
        {sidebarOpen && (
          // 点空白处收起（桌面端侧边栏是布局的一部分，遮罩只在移动端起作用）
          <div
            className={styles["sidebar-backdrop"]}
            onClick={() => setSidebarOpen(false)}
          />
        )}
        {!sidebarOpen && (
          <div className={styles["sidebar-fab-wrap"]}>
            <IconButton
              icon={<MenuIcon />}
              className={styles["sidebar-fab"]}
              aria={Locale.Home.OpenSidebar}
              onClick={() => setSidebarOpen(true)}
              shadow
            />
            {/*
              收起时把实时聊天的未读红点挂在这个按钮上：
              不然侧边栏一收，红点就看不见了，"实时"也就没意义了。
            */}
            {unread > 0 && (
              <span
                className={styles["sidebar-fab-badge"]}
                aria-label={Locale.Realtime.Unread(unread)}
              >
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </div>
        )}
        <WindowContent>
          <Routes>
            <Route path={Path.Home} element={<Chat />} />
            <Route path={Path.NewChat} element={<NewChat />} />
            <Route path={Path.Masks} element={<MaskPage />} />
            <Route path={Path.Plugins} element={<PluginPage />} />
            <Route path={Path.SearchChat} element={<SearchChat />} />
            <Route path={Path.Chat} element={<Chat />} />
            <Route path={Path.Settings} element={<Settings />} />
            <Route path={Path.McpMarket} element={<McpMarketPage />} />
            <Route path={Path.Realtime} element={<RealtimeChatPage />} />
          </Routes>
        </WindowContent>
      </>
    );
  };

  return (
    <div
      ref={containerRef}
      className={clsx(styles.container, {
        [styles["tight-container"]]: shouldTightBorder,
        [styles["rtl-screen"]]: undefined,
      })}
      style={
        {
          "--window-content-width": contentWidth,
          // 容器自己也带一份，避免元素上的旧值盖住 documentElement 上的新值
          "--sidebar-width": isMobileScreen ? "100vw" : `${sidebarPx}px`,
        } as React.CSSProperties
      }
    >
      {renderContent()}
    </div>
  );
}

/**
 * 启动耗时打点：出问题时让用户能直接看出「慢在哪一步」。
 * 配合 layout 里的看门狗（window.__bootStartedAt）。
 */
function useStartupMetrics() {
  useEffect(() => {
    const bootedAt = (window as any).__bootStartedAt ?? Date.now();
    const mark = (label: string) =>
      console.info(`[Startup] ${label}`, {
        sinceBootMs: Date.now() - bootedAt,
        sinceNavMs: Math.round(performance.now()),
      });

    mark("react committed");

    const watch = (name: string, store: any) => {
      try {
        if (store?.persist?.hasHydrated?.()) {
          mark(`${name} store already hydrated`);
          return;
        }
        store?.persist?.onFinishHydration?.(() =>
          mark(`${name} store hydrated`),
        );
      } catch (e) {
        // 打点失败不影响启动
      }
    };
    watch("config", useAppConfig);
    watch("chat", useChatStore);

    requestAnimationFrame(() =>
      requestAnimationFrame(() => mark("first paint after commit")),
    );
  }, []);
}

/** 空闲时再跑：别和首屏抢 CPU / 网络 */
function runWhenIdle(task: () => void, timeoutMs = 3000) {
  const anyWindow = window as any;
  if (typeof anyWindow.requestIdleCallback === "function") {
    anyWindow.requestIdleCallback(task, { timeout: timeoutMs });
  } else {
    setTimeout(task, 1200);
  }
}

export function useLoadData() {
  const config = useAppConfig();

  const api: ClientApi = getClientApi(config.modelConfig.providerName);

  useEffect(() => {
    // 拉模型列表是纯后台工作：放到空闲时，别和首屏渲染抢
    runWhenIdle(() => {
      (async () => {
        const models = await api.llm.models();
        config.mergeModels(models);
      })();
    });

    // 上次生成到一半就刷新了：把残留的 streaming 消息标成未完成，
    // 这样界面上可以直接点「继续生成」补齐
    const repair = () => useChatStore.getState().repairInterruptedMessages();
    if (useChatStore.persist.hasHydrated()) {
      repair();
    } else {
      useChatStore.persist.onFinishHydration(repair);
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function Home() {
  useStartupMetrics();
  useSwitchTheme();
  useLoadData();
  useHtmlLang();

  // 恢复上次打开过的调试日志开关（尽早装钩子，后面的日志才抓得到）
  useDebugLogStore.getState().init();

  // React 已经接管界面：给 <html> 打个标记，由 CSS 隐藏启动动画。
  // 注意不要直接 remove 那个节点——它是 React 渲染的，手动删会破坏 DOM 引用。
  useEffect(() => {
    document.documentElement.classList.add("app-ready");
  }, []);

  useEffect(() => {
    console.log("[Config] got config from build time", getClientConfig());
    useAccessStore.getState().fetch();

    const initMcp = async () => {
      try {
        const enabled = await isMcpEnabled();
        if (enabled) {
          console.log("[MCP] initializing...");
          await initializeMcpSystem();
          console.log("[MCP] initialized");
        }
      } catch (err) {
        console.error("[MCP] failed to initialize:", err);
      }
    };
    runWhenIdle(initMcp, 4000);

    // 尽早拿一次账号状态（登录态 / 级别 / 配额）：新建对话的授权提示、
    // 同步设置的锁定都依赖它，别等到打开设置页才拉。
    runWhenIdle(() => void useAuthStore.getState().refresh(), 1200);
  }, []);

  if (!useHasHydrated()) {
    return <Loading />;
  }

  return (
    <ErrorBoundary>
      <Router>
        <Screen />
      </Router>
      {/* 右上角小时钟：始终显示，跟随设备时间，可在设置里关掉 */}
      <TopClock />
    </ErrorBoundary>
  );
}
