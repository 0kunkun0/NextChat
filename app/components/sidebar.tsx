import React, { Fragment, useEffect, useMemo, useRef, useState } from "react";

import styles from "./home.module.scss";

import { IconButton } from "./button";
import SettingsIcon from "../icons/settings.svg";
import GithubIcon from "../icons/github.svg";
import ChatGptIcon from "../icons/chatgpt.svg";
import AddIcon from "../icons/add.svg";
import DeleteIcon from "../icons/delete.svg";
import MaskIcon from "../icons/mask.svg";
import McpIcon from "../icons/mcp.svg";
import DragIcon from "../icons/drag.svg";
import DiscoveryIcon from "../icons/discovery.svg";
import RealtimeIcon from "../icons/chat.svg";
import ReloadIcon from "../icons/reload.svg";
import CloseIcon from "../icons/close.svg";

import Locale from "../locales";

import { useAppConfig, useChatStore } from "../store";

import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  NARROW_SIDEBAR_WIDTH,
  Path,
  REPO_URL,
} from "../constant";

import { Link, useLocation, useNavigate } from "react-router-dom";
import { refreshServiceWorkerCache } from "../utils/sw-version";
import { isIOS, useMobileScreen } from "../utils";
import dynamic from "next/dynamic";
import { Selector, showConfirm } from "./ui-lib";
import clsx from "clsx";
import { isMcpEnabled } from "../mcp/actions";
import { useRealtimeChatStore } from "../store/realtime";
import { useAuthStore } from "../store/auth";
import { useLayoutStore } from "../store/layout";

const DISCOVERY = [
  { name: Locale.Plugin.Name, path: Path.Plugins },
  { name: "Stable Diffusion", path: Path.Sd },
  { name: Locale.SearchChat.Page.Title, path: Path.SearchChat },
];

const ChatList = dynamic(async () => (await import("./chat-list")).ChatList, {
  loading: () => null,
});

export function useHotKey() {
  const chatStore = useChatStore();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey) {
        if (e.key === "ArrowUp") {
          chatStore.nextSession(-1);
        } else if (e.key === "ArrowDown") {
          chatStore.nextSession(1);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
}

export function useDragSideBar() {
  const limit = (x: number) => Math.min(MAX_SIDEBAR_WIDTH, x);

  const config = useAppConfig();
  const startX = useRef(0);
  const startDragWidth = useRef(config.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH);
  const lastUpdateTime = useRef(Date.now());

  const toggleSideBar = () => {
    config.update((config) => {
      if (config.sidebarWidth < MIN_SIDEBAR_WIDTH) {
        config.sidebarWidth = DEFAULT_SIDEBAR_WIDTH;
      } else {
        config.sidebarWidth = NARROW_SIDEBAR_WIDTH;
      }
    });
  };

  const onDragStart = (e: MouseEvent) => {
    // Remembers the initial width each time the mouse is pressed
    startX.current = e.clientX;
    startDragWidth.current = config.sidebarWidth;
    const dragStartTime = Date.now();

    const handleDragMove = (e: MouseEvent) => {
      if (Date.now() < lastUpdateTime.current + 20) {
        return;
      }
      lastUpdateTime.current = Date.now();
      const d = e.clientX - startX.current;
      const nextWidth = limit(startDragWidth.current + d);
      config.update((config) => {
        if (nextWidth < MIN_SIDEBAR_WIDTH) {
          config.sidebarWidth = NARROW_SIDEBAR_WIDTH;
        } else {
          config.sidebarWidth = nextWidth;
        }
      });
    };

    const handleDragEnd = () => {
      // In useRef the data is non-responsive, so `config.sidebarWidth` can't get the dynamic sidebarWidth
      window.removeEventListener("pointermove", handleDragMove);
      window.removeEventListener("pointerup", handleDragEnd);

      // if user click the drag icon, should toggle the sidebar
      const shouldFireClick = Date.now() - dragStartTime < 300;
      if (shouldFireClick) {
        toggleSideBar();
      }
    };

    window.addEventListener("pointermove", handleDragMove);
    window.addEventListener("pointerup", handleDragEnd);
  };

  const isMobileScreen = useMobileScreen();
  const shouldNarrow =
    !isMobileScreen && config.sidebarWidth < MIN_SIDEBAR_WIDTH;

  return {
    onDragStart,
    shouldNarrow,
  };
}

/**
 * 把当前侧边栏宽度同步到 CSS 变量 `--sidebar-width`。
 *
 * 以前这个副作用写在 `useDragSideBar` 里 —— 只有侧边栏挂载时才执行。
 * 现在侧边栏默认收起，收起的状态下变量可能还是旧值（甚至 100vw），
 * 一旦展开就会出现「内容区宽度算错、要拖一下才恢复」。所以放到常驻的
 * Screen 里，任何状态都保证是对的。
 */
export function useSideBarWidth() {
  const config = useAppConfig();
  const isMobileScreen = useMobileScreen();
  const shouldNarrow =
    !isMobileScreen && config.sidebarWidth < MIN_SIDEBAR_WIDTH;

  useEffect(() => {
    const barWidth = shouldNarrow
      ? NARROW_SIDEBAR_WIDTH
      : Math.min(
          MAX_SIDEBAR_WIDTH,
          config.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH,
        );
    document.documentElement.style.setProperty(
      "--sidebar-width",
      isMobileScreen ? "100vw" : `${barWidth}px`,
    );
  }, [config.sidebarWidth, isMobileScreen, shouldNarrow]);
}

export function SideBarContainer(props: {
  children: React.ReactNode;
  onDragStart: (e: MouseEvent) => void;
  shouldNarrow: boolean;
  className?: string;
}) {
  const isMobileScreen = useMobileScreen();
  const isIOSMobile = useMemo(
    () => isIOS() && isMobileScreen,
    [isMobileScreen],
  );
  const { children, className, onDragStart, shouldNarrow } = props;
  return (
    <div
      className={clsx(styles.sidebar, className, {
        [styles["narrow-sidebar"]]: shouldNarrow,
      })}
      style={{
        // #3016 disable transition on ios mobile screen
        transition: isMobileScreen && isIOSMobile ? "none" : undefined,
      }}
      /**
       * 窄屏上侧边栏是覆盖层：点里面的对话 / 设置 / 面具之后自动收起，
       * 否则会一直挡着内容。拖拽手柄带 data-sidebar-keep-open。
       *
       * 必须在**冒泡阶段 + 延后一帧**收起：捕获阶段就卸载侧边栏的话，
       * 里面的 <Link> / onClick 还没执行，点击就“点了没反应”
       * （会话不切换、实时聊天不跳转）。
       */
      onClick={(e) => {
        if (!isMobileScreen) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("[data-sidebar-keep-open]")) return;
        window.setTimeout(() => {
          useLayoutStore.getState().setSidebarOpen(false);
        }, 0);
      }}
    >
      {children}
      <div
        className={styles["sidebar-drag"]}
        data-sidebar-keep-open
        onPointerDown={(e) => onDragStart(e as any)}
      >
        <DragIcon />
      </div>
    </div>
  );
}

export function SideBarHeader(props: {
  title?: string | React.ReactNode;
  subTitle?: string | React.ReactNode;
  logo?: React.ReactNode;
  children?: React.ReactNode;
  shouldNarrow?: boolean;
  /** 收起侧边栏（展开时左上角按钮的反向操作） */
  onClose?: () => void;
}) {
  const { title, subTitle, logo, children, shouldNarrow, onClose } = props;
  return (
    <Fragment>
      <div
        className={clsx(styles["sidebar-header"], {
          [styles["sidebar-header-narrow"]]: shouldNarrow,
        })}
        data-tauri-drag-region
      >
        <div className={styles["sidebar-title-container"]}>
          <div className={styles["sidebar-title"]} data-tauri-drag-region>
            {title}
          </div>
          <div className={styles["sidebar-sub-title"]}>{subTitle}</div>
        </div>
        <div className={clsx(styles["sidebar-logo"], "no-dark")}>{logo}</div>
        {onClose && (
          <IconButton
            icon={<CloseIcon />}
            className={styles["sidebar-close"]}
            aria={Locale.Home.CloseSidebar}
            onClick={onClose}
            shadow
          />
        )}
      </div>
      {children}
    </Fragment>
  );
}

export function SideBarBody(props: {
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => void;
}) {
  const { onClick, children } = props;
  return (
    <div className={styles["sidebar-body"]} onClick={onClick}>
      {children}
    </div>
  );
}

export function SideBarTail(props: {
  primaryAction?: React.ReactNode;
  secondaryAction?: React.ReactNode;
}) {
  const { primaryAction, secondaryAction } = props;

  return (
    <div className={styles["sidebar-tail"]}>
      <div className={styles["sidebar-actions"]}>{primaryAction}</div>
      <div className={styles["sidebar-actions"]}>{secondaryAction}</div>
    </div>
  );
}

export function SideBar(props: { className?: string }) {
  useHotKey();
  const { onDragStart, shouldNarrow } = useDragSideBar();
  const [showDiscoverySelector, setshowDiscoverySelector] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const config = useAppConfig();
  const chatStore = useChatStore();
  const [mcpEnabled, setMcpEnabled] = useState(false);

  /**
   * 实时聊天未读：登录后每 20s 问一次；已经在实时聊天页就不用算。
   * 点侧边栏按钮进页面时会把 lastSeenAt 推到当前时间，红点清零。
   */
  const unread = useRealtimeChatStore((state) => state.unread);
  const username = useAuthStore((state) => state.username);
  useEffect(() => {
    if (!username) {
      useRealtimeChatStore.getState().reset();
      return;
    }

    if (location.pathname === Path.Realtime) {
      useRealtimeChatStore.getState().markSeen();
      return;
    }

    void useRealtimeChatStore.getState().pollUnread();
    // 30 秒一次就够“实时”了；后台标签页不轮询（省 Upstash 流量）
    const timer = setInterval(
      () => void useRealtimeChatStore.getState().pollUnread(),
      30000,
    );
    return () => clearInterval(timer);
  }, [username, location.pathname]);

  useEffect(() => {
    // 检查 MCP 是否启用
    const checkMcpStatus = async () => {
      const enabled = await isMcpEnabled();
      setMcpEnabled(enabled);
      console.log("[SideBar] MCP enabled:", enabled);
    };
    checkMcpStatus();
  }, []);

  return (
    <SideBarContainer
      onDragStart={onDragStart}
      shouldNarrow={shouldNarrow}
      {...props}
    >
      <SideBarHeader
        title="NextChat"
        subTitle="ikun."
        logo={<ChatGptIcon />}
        shouldNarrow={shouldNarrow}
        onClose={() => useLayoutStore.getState().setSidebarOpen(false)}
      >
        <div className={styles["sidebar-header-bar"]}>
          {config.showSidebarMask !== false && (
            <IconButton
              icon={<MaskIcon />}
              text={shouldNarrow ? undefined : Locale.Mask.Name}
              className={styles["sidebar-bar-button"]}
              onClick={() => {
                if (config.dontShowMaskSplashScreen !== true) {
                  navigate(Path.NewChat, { state: { fromHome: true } });
                } else {
                  navigate(Path.Masks, { state: { fromHome: true } });
                }
              }}
              shadow
            />
          )}
          {mcpEnabled && (
            <IconButton
              icon={<McpIcon />}
              text={shouldNarrow ? undefined : Locale.Mcp.Name}
              className={styles["sidebar-bar-button"]}
              onClick={() => {
                navigate(Path.McpMarket, { state: { fromHome: true } });
              }}
              shadow
            />
          )}
          <div className={styles["sidebar-bar-button-wrap"]}>
            <IconButton
              icon={<RealtimeIcon />}
              text={shouldNarrow ? undefined : Locale.Realtime.Title}
              className={styles["sidebar-bar-button"]}
              onClick={() => {
                useRealtimeChatStore.getState().markSeen();
                navigate(Path.Realtime, { state: { fromHome: true } });
              }}
              shadow
            />
            {unread > 0 && (
              <span
                className={styles["sidebar-unread-badge"]}
                aria-label={Locale.Realtime.Unread(unread)}
              >
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </div>
          {/*
            发现按钮 + 下拉都要标记 data-sidebar-keep-open：
            窄屏上点它们不能触发「收起侧边栏」，否则下拉一弹出就被收走了。
          */}
          <div
            className={styles["sidebar-bar-button-wrap"]}
            data-sidebar-keep-open
          >
            <IconButton
              icon={<DiscoveryIcon />}
              text={shouldNarrow ? undefined : Locale.Discovery.Name}
              className={styles["sidebar-bar-button"]}
              onClick={() => setshowDiscoverySelector(true)}
              shadow
            />
          </div>
          {/* 清掉本地 SW / 缓存并重载：改了代码但 PWA 还在跑旧版本时用 */}
          <IconButton
            icon={<ReloadIcon />}
            text={shouldNarrow ? undefined : Locale.Chat.Actions.RefreshCache}
            className={styles["sidebar-bar-button"]}
            onClick={() => {
              // 先盖一层「正在刷新缓存…」，否则点了没反应、然后突然白屏
              void refreshServiceWorkerCache();
            }}
            shadow
          />
        </div>
        {showDiscoverySelector && (
          <div data-sidebar-keep-open>
            <Selector
              items={[
                ...DISCOVERY.map((item) => {
                  return {
                    title: item.name,
                    value: item.path,
                  };
                }),
              ]}
              onClose={() => setshowDiscoverySelector(false)}
              onSelection={(s) => {
                navigate(s[0], { state: { fromHome: true } });
              }}
            />
          </div>
        )}
      </SideBarHeader>
      <SideBarBody
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            navigate(Path.Home);
          }
        }}
      >
        <ChatList narrow={shouldNarrow} />
      </SideBarBody>
      <SideBarTail
        primaryAction={
          <>
            <div className={clsx(styles["sidebar-action"], styles.mobile)}>
              <IconButton
                icon={<DeleteIcon />}
                className={styles["sidebar-bar-button"]}
                onClick={async () => {
                  if (await showConfirm(Locale.Home.DeleteChat)) {
                    chatStore.deleteSession(chatStore.currentSessionIndex);
                  }
                }}
              />
            </div>
            <div className={styles["sidebar-action"]}>
              <Link to={Path.Settings}>
                <IconButton
                  aria={Locale.Settings.Title}
                  icon={<SettingsIcon />}
                  className={styles["sidebar-bar-button"]}
                  shadow
                />
              </Link>
            </div>
            <div className={styles["sidebar-action"]}>
              <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
                <IconButton
                  aria={Locale.Export.MessageFromChatGPT}
                  icon={<GithubIcon />}
                  className={styles["sidebar-bar-button"]}
                  shadow
                />
              </a>
            </div>
          </>
        }
        secondaryAction={
          <IconButton
            icon={<AddIcon />}
            text={shouldNarrow ? undefined : Locale.Home.NewChat}
            className={styles["sidebar-bar-button"]}
            onClick={() => {
              if (config.dontShowMaskSplashScreen) {
                chatStore.newSession();
                navigate(Path.Chat);
              } else {
                navigate(Path.NewChat);
              }
            }}
            shadow
          />
        }
      />
    </SideBarContainer>
  );
}
