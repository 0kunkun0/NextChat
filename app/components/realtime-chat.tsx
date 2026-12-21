import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";

import Locale from "../locales";
import { useAppConfig } from "../store";
import { useAuthStore } from "../store/auth";
import { useRealtimeChatStore } from "../store/realtime";
import { IconButton } from "./button";
import { Markdown } from "./markdown";
import { Modal, showToast } from "./ui-lib";
import { copyToClipboard, useMobileScreen } from "../utils";
import { compressImage } from "../utils/chat";

import CopyIcon from "../icons/copy.svg";
import EyeIcon from "../icons/eye.svg";
import UploadIcon from "../icons/upload.svg";
import ImageIcon from "../icons/image.svg";
import SendWhiteIcon from "../icons/send-white.svg";
import LoadingIcon from "../icons/three-dots.svg";
import CloseIcon from "../icons/close.svg";
import LeftIcon from "../icons/left.svg";
import { useNavigate } from "react-router-dom";
import { Path } from "../constant";

import styles from "./realtime-chat.module.scss";

/**
 * 用户之间的实时聊天（发现频道里的「实时聊天」）。
 *
 * - **不经过 LLM**：纯用户发帖（分享经验 / 发公告）；
 * - 数据存在服务端 Upstash，靠轮询同步（没有 WebSocket，Railway/edge 都能跑）；
 * - 必须登录账号，未登录显示提示；
 * - 别人的消息：头像 + 用户名 + Markdown 气泡（左侧）；自己的：右侧；
 * - 气泡操作只有「复制」和「查看原始内容」。
 */

type RealtimeFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
};

type RealtimeMessage = {
  id: string;
  author: string;
  content: string;
  images?: string[];
  files?: RealtimeFile[];
  createdAt: number;
  /** 老消息里被列表接口剥掉的内联图片数量（按需再取） */
  hiddenImages?: number;
};

/** 轮询间隔：2.5s，够“实时”又不至于把 Upstash 打爆 */
const POLL_INTERVAL = 2500;

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString([], {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function RealtimeChat(
  props: {
    /** 侧边面板里用时由父组件控制关闭 */
    onClose?: () => void;
    /** 兼容旧的语音面板接口（目前未实现） */
    onStartVoice?: () => void;
  } = {},
) {
  const auth = useAuthStore();
  // 跟随设置页里配置的聊天字体（和 LLM 消息保持一致）
  const appConfig = useAppConfig();
  const chatFontFamily = appConfig.fontFamily || undefined;
  const isMobile = useMobileScreen();
  const navigate = useNavigate();

  const [messages, setMessages] = useState<RealtimeMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [rawMessage, setRawMessage] = useState<RealtimeMessage | null>(null);
  /** 还有没有更早的消息（往上滚继续加载） */
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  /** 老消息里被剥掉的内联图片：id → data URL 列表 */
  const [legacyImages, setLegacyImages] = useState<Record<string, string[]>>(
    {},
  );
  /** 未登录时展示的管理员公告（最后一条 admin 消息） */
  const [announcement, setAnnouncement] = useState<RealtimeMessage | null>(
    null,
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);

  /**
   * 直接打开本页时 auth store 还没完成首次 refresh：
   * 以前会先闪一句「请先在设置里登录」，部分设备 refresh 慢就一直卡着，
   * 得点进设置页触发一次刷新才恢复。这里按初始化状态显示 loading。
   */
  const authReady = auth.initialized;
  const loggedIn = !!auth.username;

  /**
   * 老消息（历史数据）里被列表接口剥掉的图片：按 id 批量取回来。
   * 一次最多 20 条，这里按 5 条一批，避免拖慢首屏。
   */
  const legacyFetchedRef = useRef<Set<string>>(new Set());
  const loadLegacyImages = useCallback(async (list: RealtimeMessage[]) => {
    const pending = list
      .filter(
        (item) =>
          (item.hiddenImages ?? 0) > 0 &&
          !legacyFetchedRef.current.has(item.id),
      )
      .map((item) => item.id)
      .slice(0, 15);
    if (pending.length === 0) return;

    for (let i = 0; i < pending.length; i += 5) {
      const batch = pending.slice(i, i + 5);
      batch.forEach((id) => legacyFetchedRef.current.add(id));
      try {
        const res = await fetch(
          `/api/realtime/attachments?ids=${batch.join(",")}`,
          { cache: "no-store" },
        );
        if (!res.ok) continue;
        const data = await res.json().catch(() => null);
        if (data?.images && typeof data.images === "object") {
          setLegacyImages((prev) => ({ ...prev, ...data.images }));
        }
      } catch {
        // 取不到就先不显示，用户下次进来还会再试
      }
    }
  }, []);

  /** 只在第一次拉取时用响应里的 hasMore（轮询会重复算错） */
  const hasLoadedOnceRef = useRef(false);

  /** 首屏 / 刷新：只拉最近 15 条（不含图片 base64） */
  const fetchMessages = useCallback(async () => {
    try {
      const res = await fetch("/api/realtime?limit=15", { cache: "no-store" });
      if (!res.ok) {
        if (res.status === 401) setLoading(false);
        return;
      }
      const data = await res.json().catch(() => null);
      const incoming: RealtimeMessage[] = Array.isArray(data?.messages)
        ? data.messages
        : [];
      if (!hasLoadedOnceRef.current) {
        hasLoadedOnceRef.current = true;
        setHasMore(data?.hasMore === true);
      }

      setMessages((prev) => {
        const map = new Map<string, RealtimeMessage>();
        for (const item of [...prev, ...incoming]) {
          if (item?.id) map.set(item.id, item);
        }
        return Array.from(map.values()).sort(
          (a, b) => a.createdAt - b.createdAt,
        );
      });

      void loadLegacyImages(incoming);
    } catch (e) {
      console.warn("[Realtime] poll failed", e);
    } finally {
      setLoading(false);
    }
  }, [loadLegacyImages]);

  /**
   * 往上滚到顶：再拉 15 条更早的，并保持当前阅读位置不跳。
   */
  const loadOlder = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const oldest = messages[0];
    if (!oldest) return;

    setLoadingMore(true);
    const dom = scrollRef.current;
    const prevHeight = dom?.scrollHeight ?? 0;

    try {
      const res = await fetch(
        `/api/realtime?limit=15&before=${oldest.createdAt}`,
        { cache: "no-store" },
      );
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      const incoming: RealtimeMessage[] = Array.isArray(data?.messages)
        ? data.messages
        : [];
      setHasMore(data?.hasMore === true);

      if (incoming.length > 0) {
        setMessages((prev) => {
          const map = new Map<string, RealtimeMessage>();
          for (const item of [...incoming, ...prev]) {
            if (item?.id) map.set(item.id, item);
          }
          return Array.from(map.values()).sort(
            (a, b) => a.createdAt - b.createdAt,
          );
        });
        void loadLegacyImages(incoming);

        // 撑住滚动位置：新内容插在前面，不要看到跳动
        requestAnimationFrame(() => {
          const node = scrollRef.current;
          if (!node) return;
          node.scrollTop += node.scrollHeight - prevHeight;
        });
      }
    } catch (e) {
      console.warn("[Realtime] load older failed", e);
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loadingMore, loadLegacyImages, messages]);

  useEffect(() => {
    void auth.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 登录后开始接收消息：
   *   1. 优先 SSE（/api/realtime/stream），消息几乎秒到；
   *   2. SSE 不可用（反代缓冲、断线太频繁）就退回轮询；
   *   3. 打开页面就标记已读，侧边栏小红点清零。
   */
  /**
   * 未登录也能看到「最后一条管理员公告」：告诉还没账号的人怎么找管理员要账号。
   * 只拉这一条，不会暴露其它聊天内容。
   */
  useEffect(() => {
    if (!authReady || loggedIn) {
      setAnnouncement(null);
      return;
    }

    let disposed = false;
    void (async () => {
      try {
        const res = await fetch("/api/realtime/announcement", {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (!disposed) {
          setAnnouncement(data?.message ?? null);
        }
      } catch (e) {
        console.warn("[Realtime] failed to load announcement", e);
      }
    })();

    return () => {
      disposed = true;
    };
  }, [authReady, loggedIn]);

  /**
   * 页面在后台时不保持 SSE / 轮询：Upstash 是按流量计费的，
   * 一个挂着的后台标签页一天就能跑掉几百 MB。
   */
  const [documentVisible, setDocumentVisible] = useState(
    typeof document === "undefined" ? true : !document.hidden,
  );
  useEffect(() => {
    const onVisibility = () => setDocumentVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (!loggedIn) {
      setLoading(false);
      return;
    }

    // 后台标签页：断开 SSE、不轮询，切回来时这个 effect 会重新跑
    if (!documentVisible) return;

    useRealtimeChatStore.getState().markSeen();
    void fetchMessages();

    let source: EventSource | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let failures = 0;
    let disposed = false;

    /**
     * 轮询兜底也要「先探再取」：只问条数 / 最新时间（几十字节），
     * 没变化就不拉列表。SSE 正常工作时会同时跑一个慢速探测（不拉内容），
     * 所以就算 SSE 被反代缓住，也不会像以前那样每 2.5 秒全量拉一次。
     */
    let lastLatestAt = 0;
    const pollOnce = async () => {
      if (disposed) return;
      try {
        const res = await fetch(`/api/realtime?probe=1&after=${lastLatestAt}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (typeof data?.latestAt === "number") lastLatestAt = data.latestAt;
        if (data?.hasNew === true) await fetchMessages();
      } catch {
        // 网络抖动：下一轮再试
      }
    };

    const startPolling = () => {
      if (timer || disposed) return;
      timer = setInterval(() => void pollOnce(), POLL_INTERVAL);
    };

    if (typeof EventSource !== "undefined") {
      try {
        source = new EventSource("/api/realtime/stream");
        source.onmessage = (event) => {
          failures = 0;
          try {
            const data = JSON.parse(event.data);
            const incoming: RealtimeMessage[] = Array.isArray(data?.messages)
              ? data.messages
              : [];
            if (incoming.length) {
              const newest = incoming[incoming.length - 1];
              if (newest?.createdAt) lastLatestAt = newest.createdAt;

              setMessages((prev) => {
                const map = new Map<string, RealtimeMessage>();
                for (const item of [...prev, ...incoming]) {
                  if (item?.id) map.set(item.id, item);
                }
                return Array.from(map.values()).sort(
                  (a, b) => a.createdAt - b.createdAt,
                );
              });
              // 老消息的内联图片按需取回来
              void loadLegacyImages(incoming);
              setLoading(false);
            }
          } catch {
            // 忽略半包
          }
        };
        source.onerror = () => {
          failures += 1;
          // 连续失败就关掉 SSE，退回轮询（避免一直重连打日志）
          if (failures >= 3) {
            source?.close();
            source = undefined;
            startPolling();
          }
        };
      } catch {
        startPolling();
      }
    }

    // 兜底：SSE 没建起来 / 被中间层缓冲时也能靠轻量探测拿到新消息
    startPolling();
    const onFocus = () => void pollOnce();
    window.addEventListener("focus", onFocus);

    return () => {
      disposed = true;
      source?.close();
      if (timer) clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [loggedIn, fetchMessages, documentVisible]);

  // 新消息到达：贴底时自动滚到底
  useEffect(() => {
    const dom = scrollRef.current;
    if (!dom || !stickToBottomRef.current) return;
    dom.scrollTop = dom.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const dom = scrollRef.current;
    if (!dom) return;
    stickToBottomRef.current =
      dom.scrollHeight - dom.scrollTop - dom.clientHeight < 80;

    // 滚到顶部附近：加载更早的消息
    if (dom.scrollTop < 60) void loadOlder();
  };

  const pickImages = async (picked: FileList | null) => {
    if (!picked) return;
    for (const file of Array.from(picked)) {
      if (!file.type.startsWith("image/")) continue;
      try {
        // 超过 800KB 自动压缩（canvas 等比缩放 + JPEG），而不是直接拒绝。
        // compressImage 内部会先处理 HEIC/HEIF，所以 iPad 的 HEIF 也能走通。
        const dataUrl =
          file.size > 800 * 1024
            ? await compressImage(file, 800 * 1024)
            : await readAsDataUrl(file);
        setImages((prev) => (prev.length >= 3 ? prev : [...prev, dataUrl]));
      } catch (e) {
        console.error("[Realtime] image read/compress failed", file.type, e);
        showToast(Locale.Realtime.ImageTooLarge);
      }
    }
  };

  const pickFiles = (picked: FileList | null) => {
    if (!picked) return;
    const next = Array.from(picked);
    setFiles((prev) => [...prev, ...next].slice(0, 3));
  };

  const send = async () => {
    const content = text.trim();
    if (!content && images.length === 0 && files.length === 0) return;
    if (sending) return;

    /**
     * 乐观发送：先把气泡画出来，再等服务端确认。
     *
     * 以前是「等 POST 回来才显示」—— 一次请求要过公网到 Railway 再到 Upstash，
     * 慢的时候要好几秒，看起来就像卡住了。现在本地先加一条 pending 消息，
     * 成功后用服务端返回的那条替换（拿到真实 id / 附件 id），失败再移除。
     */
    const tempId = `local-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;
    const optimistic: RealtimeMessage & { pending?: boolean } = {
      id: tempId,
      author: auth.username ?? "",
      content,
      images,
      createdAt: Date.now(),
      pending: true,
    };

    const draft = { content, images: [...images], files: [...files] };
    setMessages((prev) => [...prev, optimistic]);
    setText("");
    setImages([]);
    setFiles([]);
    stickToBottomRef.current = true;
    setSending(true);

    const removeOptimistic = () =>
      setMessages((prev) => prev.filter((item) => item.id !== tempId));

    try {
      const fileAttachments: Array<{
        name: string;
        mime: string;
        size: number;
        data: string;
      }> = [];

      for (const file of draft.files) {
        if (file.size > 1.5 * 1024 * 1024) {
          showToast(Locale.Realtime.FileTooLarge(file.name));
          continue;
        }
        fileAttachments.push({
          name: file.name,
          mime: file.type || "application/octet-stream",
          size: file.size,
          data: await readAsDataUrl(file),
        });
      }

      const res = await fetch("/api/realtime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: draft.content,
          images: draft.images,
          fileAttachments,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        showToast(data?.error ?? `HTTP ${res.status}`);
        removeOptimistic();
        // 把用户写的内容还回去，别让一段话白白消失
        setText((current) => (current ? current : draft.content));
        return;
      }

      const data = await res.json().catch(() => null);
      if (data?.message) {
        setMessages((prev) =>
          [...prev.filter((item) => item.id !== tempId), data.message].sort(
            (a, b) => a.createdAt - b.createdAt,
          ),
        );
      } else {
        removeOptimistic();
      }
    } catch (e) {
      showToast((e as Error).message);
      removeOptimistic();
      setText((current) => (current ? current : draft.content));
    } finally {
      setSending(false);
    }
  };

  const placeholder = useMemo(
    () =>
      loggedIn ? Locale.Realtime.Placeholder : Locale.Realtime.LoginRequired,
    [loggedIn],
  );

  return (
    <div className={styles["realtime"]} style={{ fontFamily: chatFontFamily }}>
      <div className={styles["realtime-header"]}>
        <IconButton
          className={styles["realtime-back"]}
          icon={<LeftIcon />}
          text=""
          aria={Locale.Realtime.Back}
          onClick={() => {
            if (props.onClose) {
              props.onClose();
              return;
            }
            navigate(Path.Home);
          }}
        />
        <div className={styles["realtime-heading"]}>
          <div className={styles["realtime-title"]}>
            {Locale.Realtime.Title}
          </div>
          <div className={styles["realtime-subtitle"]}>
            {Locale.Realtime.SubTitle}
          </div>
        </div>
        <div className={styles["realtime-user"]}>
          {loggedIn ? auth.username : Locale.Realtime.NotLoggedIn}
        </div>
      </div>

      <div
        className={styles["realtime-body"]}
        ref={scrollRef}
        onScroll={onScroll}
      >
        {(!authReady || loading) && (
          <div className={styles["realtime-loading"]}>
            <LoadingIcon />
          </div>
        )}

        {authReady && !loggedIn && announcement && (
          <div className={styles["realtime-row"]}>
            <div className={styles["realtime-avatar"]}>
              {announcement.author.slice(0, 1).toUpperCase()}
            </div>
            <div className={styles["realtime-main"]}>
              <div className={styles["realtime-author"]}>
                {announcement.author} · {Locale.Realtime.Announcement}
              </div>
              <div className={styles["realtime-bubble"]}>
                <Markdown
                  content={announcement.content}
                  fontFamily={chatFontFamily}
                />
              </div>
              <div className={styles["realtime-time"]}>
                {formatTime(announcement.createdAt)}
              </div>
            </div>
          </div>
        )}

        {authReady && !loading && messages.length === 0 && (
          <div className={styles["realtime-empty"]}>
            {loggedIn ? Locale.Realtime.Empty : Locale.Realtime.LoginRequired}
          </div>
        )}

        {messages.map((message) => {
          const mine = message.author === auth.username;
          return (
            <div
              key={message.id}
              className={
                mine ? styles["realtime-row-mine"] : styles["realtime-row"]
              }
            >
              {!mine && (
                <div className={styles["realtime-avatar"]}>
                  {message.author.slice(0, 1).toUpperCase()}
                </div>
              )}

              <div className={styles["realtime-main"]}>
                <div className={styles["realtime-author"]}>
                  {message.author}
                </div>

                <div
                  className={clsx(
                    mine
                      ? styles["realtime-bubble-mine"]
                      : styles["realtime-bubble"],
                    // 还没收到服务端确认的消息：淡一点，避免“以为发出去了”
                    (message as RealtimeMessage & { pending?: boolean })
                      .pending && styles["realtime-sending"],
                  )}
                >
                  {(() => {
                    // 新消息：URL（浏览器懒加载）；老消息：内联 base64 需按批取回来
                    const imageList = message.images?.length
                      ? message.images
                      : legacyImages[message.id] ?? [];
                    const hidden =
                      imageList.length === 0 && (message.hiddenImages ?? 0) > 0;

                    if (imageList.length === 0 && !hidden) return null;

                    return (
                      <div className={styles["realtime-images"]}>
                        {imageList.map((src, index) => (
                          <img
                            key={index}
                            src={src}
                            alt="image"
                            loading="lazy"
                            decoding="async"
                          />
                        ))}
                        {hidden ? (
                          <span
                            className={styles["realtime-image-placeholder"]}
                          >
                            {Locale.Realtime.LoadingImages}
                          </span>
                        ) : null}
                      </div>
                    );
                  })()}

                  {message.content ? (
                    <Markdown
                      content={message.content}
                      fontFamily={chatFontFamily}
                    />
                  ) : null}

                  {message.files?.length ? (
                    <div className={styles["realtime-files"]}>
                      {message.files.map((file) => (
                        <a
                          key={file.id}
                          href={`/api/realtime/file/${
                            file.id
                          }?name=${encodeURIComponent(file.name)}`}
                          download={file.name}
                        >
                          📎 {file.name}
                        </a>
                      ))}
                    </div>
                  ) : null}

                  {/* 气泡上只保留「复制」和「查看原始内容」 */}
                  {/* 气泡上只保留「复制」和「查看原始内容」 */}
                  <div className={styles["realtime-actions"]}>
                    <button
                      type="button"
                      className={styles["realtime-action"]}
                      onClick={() => {
                        void copyToClipboard(message.content);
                        showToast(Locale.Realtime.Copied);
                      }}
                    >
                      <CopyIcon />
                      <span>{Locale.Realtime.Copy}</span>
                    </button>
                    <button
                      type="button"
                      className={styles["realtime-action"]}
                      onClick={() => setRawMessage(message)}
                    >
                      <EyeIcon />
                      <span>{Locale.Realtime.Raw}</span>
                    </button>
                  </div>
                </div>

                <div className={styles["realtime-time"]}>
                  {formatTime(message.createdAt)}
                </div>
              </div>

              {/* 自己的消息：头像放右侧，和左侧对齐 */}
              {mine && (
                <div
                  className={clsx(
                    styles["realtime-avatar"],
                    styles["realtime-avatar-mine"],
                  )}
                >
                  {message.author.slice(0, 1).toUpperCase()}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className={styles["realtime-composer"]}>
        {images.length > 0 && (
          <div className={styles["realtime-pending"]}>
            {images.map((src, index) => (
              <div key={index} className={styles["realtime-pending-image"]}>
                <img src={src} alt="pending" />
                <span
                  onClick={() =>
                    setImages((prev) => prev.filter((_, i) => i !== index))
                  }
                >
                  ×
                </span>
              </div>
            ))}
          </div>
        )}

        {files.length > 0 && (
          <div className={styles["realtime-pending"]}>
            {files.map((file, index) => (
              <div
                key={`${file.name}-${index}`}
                className={styles["realtime-pending-file"]}
              >
                📎 {file.name}
                <span
                  onClick={() =>
                    setFiles((prev) => prev.filter((_, i) => i !== index))
                  }
                >
                  ×
                </span>
              </div>
            ))}
          </div>
        )}

        <div className={styles["realtime-input-row"]}>
          <textarea
            className={styles["realtime-input"]}
            value={text}
            placeholder={placeholder}
            disabled={!loggedIn}
            onChange={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              // 桌面端 Enter 发送，Shift+Enter 换行
              if (!isMobile && e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
          />

          <div className={styles["realtime-buttons"]}>
            <IconButton
              icon={<ImageIcon />}
              text={Locale.Realtime.SendImage}
              disabled={!loggedIn}
              onClick={() => imageInputRef.current?.click()}
            />
            <IconButton
              icon={<UploadIcon />}
              text={Locale.Realtime.SendFile}
              disabled={!loggedIn}
              onClick={() => fileInputRef.current?.click()}
            />
            <IconButton
              type="primary"
              icon={<SendWhiteIcon />}
              text={Locale.Realtime.Send}
              disabled={!loggedIn || sending}
              onClick={() => void send()}
            />
          </div>
        </div>

        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            void pickImages(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            pickFiles(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
      </div>

      {rawMessage && (
        <div className="modal-mask">
          <Modal
            title={Locale.Realtime.RawTitle}
            onClose={() => setRawMessage(null)}
            actions={[
              <IconButton
                key="close"
                icon={<CloseIcon />}
                text={Locale.UI.Close}
                onClick={() => setRawMessage(null)}
              />,
            ]}
          >
            <pre className={styles["realtime-raw"]}>{rawMessage.content}</pre>
          </Modal>
        </div>
      )}
    </div>
  );
}
