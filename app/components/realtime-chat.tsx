import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import Locale from "../locales";
import { useAuthStore } from "../store/auth";
import { IconButton } from "./button";
import { Markdown } from "./markdown";
import { Modal, showToast } from "./ui-lib";
import { copyToClipboard, useMobileScreen } from "../utils";

import CopyIcon from "../icons/copy.svg";
import EyeIcon from "../icons/eye.svg";
import UploadIcon from "../icons/upload.svg";
import ImageIcon from "../icons/image.svg";
import SendWhiteIcon from "../icons/send-white.svg";
import LoadingIcon from "../icons/three-dots.svg";
import CloseIcon from "../icons/close.svg";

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
  const isMobile = useMobileScreen();

  const [messages, setMessages] = useState<RealtimeMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [rawMessage, setRawMessage] = useState<RealtimeMessage | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);

  const loggedIn = !!auth.username;

  /** 拉一次消息并合并（按 id 去重，按时间排序） */
  const fetchMessages = useCallback(async () => {
    try {
      const res = await fetch("/api/realtime?limit=100", { cache: "no-store" });
      if (!res.ok) {
        if (res.status === 401) setLoading(false);
        return;
      }
      const data = await res.json().catch(() => null);
      const incoming: RealtimeMessage[] = Array.isArray(data?.messages)
        ? data.messages
        : [];

      setMessages((prev) => {
        const map = new Map<string, RealtimeMessage>();
        for (const item of [...prev, ...incoming]) {
          if (item?.id) map.set(item.id, item);
        }
        return Array.from(map.values()).sort(
          (a, b) => a.createdAt - b.createdAt,
        );
      });
    } catch (e) {
      console.warn("[Realtime] poll failed", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void auth.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 登录后才轮询（没登录会一直 401）
  useEffect(() => {
    if (!loggedIn) {
      setLoading(false);
      return;
    }
    void fetchMessages();
    const timer = setInterval(() => void fetchMessages(), POLL_INTERVAL);
    const onFocus = () => void fetchMessages();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [loggedIn, fetchMessages]);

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
  };

  const pickImages = async (picked: FileList | null) => {
    if (!picked) return;
    for (const file of Array.from(picked)) {
      if (!file.type.startsWith("image/")) continue;
      if (file.size > 800 * 1024) {
        showToast(Locale.Realtime.ImageTooLarge);
        continue;
      }
      const dataUrl = await readAsDataUrl(file);
      setImages((prev) => (prev.length >= 3 ? prev : [...prev, dataUrl]));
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

    setSending(true);
    try {
      const fileAttachments: Array<{
        name: string;
        mime: string;
        size: number;
        data: string;
      }> = [];

      for (const file of files) {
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
        body: JSON.stringify({ content, images, fileAttachments }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        showToast(data?.error ?? `HTTP ${res.status}`);
        return;
      }

      const data = await res.json().catch(() => null);
      if (data?.message) {
        setMessages((prev) =>
          [...prev, data.message].sort((a, b) => a.createdAt - b.createdAt),
        );
      }

      setText("");
      setImages([]);
      setFiles([]);
      stickToBottomRef.current = true;
    } catch (e) {
      showToast((e as Error).message);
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
    <div className={styles["realtime"]}>
      <div className={styles["realtime-header"]}>
        <div>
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
        {loading && (
          <div className={styles["realtime-loading"]}>
            <LoadingIcon />
          </div>
        )}

        {!loading && messages.length === 0 && (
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
                {!mine && (
                  <div className={styles["realtime-author"]}>
                    {message.author}
                  </div>
                )}

                <div
                  className={
                    mine
                      ? styles["realtime-bubble-mine"]
                      : styles["realtime-bubble"]
                  }
                >
                  {message.images?.length ? (
                    <div className={styles["realtime-images"]}>
                      {message.images.map((src, index) => (
                        <img key={index} src={src} alt="image" />
                      ))}
                    </div>
                  ) : null}

                  {message.content ? (
                    <Markdown content={message.content} />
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
                  <div className={styles["realtime-actions"]}>
                    <IconButton
                      icon={<CopyIcon />}
                      text={Locale.Realtime.Copy}
                      onClick={() => {
                        void copyToClipboard(message.content);
                        showToast(Locale.Realtime.Copied);
                      }}
                    />
                    <IconButton
                      icon={<EyeIcon />}
                      text={Locale.Realtime.Raw}
                      onClick={() => setRawMessage(message)}
                    />
                  </div>
                </div>

                <div className={styles["realtime-time"]}>
                  {formatTime(message.createdAt)}
                </div>
              </div>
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
