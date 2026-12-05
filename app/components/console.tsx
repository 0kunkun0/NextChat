import { useEffect, useRef, useState } from "react";

import Locale from "../locales";
import { IconButton } from "./button";
import { Modal, showToast } from "./ui-lib";
import { useMobileScreen } from "../utils";
import { CONSOLE_HELP } from "../utils/console-help";
import {
  isClearHistoryCommand,
  isSensitiveCommand,
  redactCommand,
} from "../utils/console-history";

import CloseIcon from "../icons/close.svg";
import DeleteIcon from "../icons/delete.svg";
import ConfirmIcon from "../icons/confirm.svg";
import ReloadIcon from "../icons/reload.svg";

/**
 * 管理控制台（网页版命令提示符）。
 *
 * 命令的实际执行在服务端 `/api/console/exec`，和命令行工具共用同一份实现；
 * 这里只负责输入、输出、历史记录和 `?` 帮助。
 */

const TOKEN_KEY = "nextchat-console-token";

type Line = { text: string; kind?: "input" | "output" | "error" };

function loadToken(): string {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveToken(token: string) {
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // 隐私模式忽略
  }
}

function download(filename: string, content: string) {
  try {
    const blob = new Blob([content], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    showToast("下载失败：" + (e as Error).message);
  }
}

export function ConsoleModal(props: { onClose: () => void }) {
  const isMobile = useMobileScreen();
  const [lines, setLines] = useState<Line[]>([
    { text: Locale.Settings.Console.Welcome, kind: "output" },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState(loadToken);
  const [prompt, setPrompt] = useState(() => (loadToken() ? "admin" : "guest"));
  const [showHelp, setShowHelp] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  const outputRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 输出区始终滚到底部
  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  useEffect(() => {
    if (!isMobile) inputRef.current?.focus();
  }, [isMobile]);

  const append = (next: Line[]) =>
    setLines((prev) => [...prev, ...next].slice(-500));

  const exec = async (raw: string) => {
    const line = raw.trim();
    if (!line) return;

    // 回显：带密码的命令脱敏
    append([{ text: `${prompt}> ${redactCommand(line)}`, kind: "input" }]);

    /**
     * 历史记录：带密码的命令**不写入**，避免按 ↑ 就把密码翻出来。
     * 想清空全部历史可以用 `history clear` 或标题栏的按钮。
     */
    if (!isSensitiveCommand(line)) {
      setHistory((prev) => [...prev.filter((item) => item !== line), line]);
    }
    setHistoryIndex(-1);

    // 清空历史（本地操作，不用发请求）
    if (isClearHistoryCommand(line)) {
      setHistory([]);
      setHistoryIndex(-1);
      append([{ text: Locale.Settings.Console.HistoryCleared }]);
      return;
    }

    if (line === "exit" || line === "quit") {
      props.onClose();
      return;
    }
    if (line === "clear" || line === "cls") {
      setLines([]);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/console/exec", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ line }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok) {
        append([{ text: `请求失败（HTTP ${res.status}）`, kind: "error" }]);
        return;
      }

      if (data?.clear) {
        setLines([]);
        return;
      }

      const output: Line[] = (data?.lines ?? []).map((text: string) => ({
        text,
        kind: "output" as const,
      }));

      if (data?.token) {
        setToken(data.token);
        saveToken(data.token);
      }
      if (data?.user !== undefined) {
        setPrompt(data.user || "guest");
      }
      if (data?.user === "" && data?.role === undefined) {
        setToken("");
        saveToken("");
        setPrompt("guest");
      }
      if (data?.download?.filename) {
        download(data.download.filename, data.download.content ?? "");
        output.push({
          text: `已下载 ${data.download.filename}`,
          kind: "output",
        });
      }

      append(output);
    } catch (e) {
      append([{ text: `网络错误：${(e as Error).message}`, kind: "error" }]);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const value = input;
      setInput("");
      void exec(value);
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length === 0) return;
      const next =
        historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      setInput(history[next]);
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIndex < 0) return;
      const next = historyIndex + 1;
      if (next >= history.length) {
        setHistoryIndex(-1);
        setInput("");
        return;
      }
      setHistoryIndex(next);
      setInput(history[next]);
    }
  };

  return (
    <div className="modal-mask">
      <div className="console-modal">
        <div className="console-header">
          <div className="console-title">
            {Locale.Settings.Console.Title}
            <button
              className="console-help-button"
              aria-label={Locale.Settings.Console.Help}
              title={Locale.Settings.Console.Help}
              onClick={() => setShowHelp(true)}
            >
              ?
            </button>
          </div>
          <div className="console-actions">
            <IconButton
              icon={<DeleteIcon />}
              text={Locale.Settings.Console.ClearHistory}
              onClick={() => {
                setHistory([]);
                setHistoryIndex(-1);
                append([{ text: Locale.Settings.Console.HistoryCleared }]);
              }}
            />
            <IconButton
              icon={<ReloadIcon />}
              text={Locale.Settings.Console.Reconnect}
              onClick={() => {
                setToken("");
                saveToken("");
                setPrompt("guest");
                append([{ text: Locale.Settings.Console.ResetDone }]);
              }}
            />
            <IconButton
              icon={<CloseIcon />}
              text={Locale.UI.Close}
              onClick={props.onClose}
            />
          </div>
        </div>

        <div className="console-output" ref={outputRef}>
          {lines.map((line, index) => (
            <div
              key={index}
              className={
                line.kind === "input"
                  ? "console-line console-line-input"
                  : line.kind === "error"
                  ? "console-line console-line-error"
                  : "console-line"
              }
            >
              {line.text}
            </div>
          ))}
        </div>

        <div className="console-input-row">
          <span className="console-prompt">{prompt}&gt;</span>
          <input
            ref={inputRef}
            className="console-input"
            value={input}
            placeholder={Locale.Settings.Console.Placeholder}
            disabled={busy}
            onChange={(e) => setInput(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <IconButton
            icon={<ConfirmIcon />}
            aria={Locale.Settings.Console.Run}
            text=""
            onClick={() => {
              const value = input;
              setInput("");
              void exec(value);
            }}
          />
        </div>
      </div>

      {showHelp && (
        <div className="modal-mask">
          <Modal
            title={Locale.Settings.Console.Help}
            onClose={() => setShowHelp(false)}
            actions={[
              <IconButton
                key="close"
                icon={<CloseIcon />}
                text={Locale.UI.Close}
                onClick={() => setShowHelp(false)}
              />,
            ]}
          >
            <div className="console-help">
              {CONSOLE_HELP.map((item) => (
                <div key={item.usage} className="console-help-row">
                  <code>
                    {item.admin ? "* " : ""}
                    {item.usage}
                  </code>
                  <span>{item.description}</span>
                </div>
              ))}
              <div className="console-help-tip">
                {Locale.Settings.Console.HelpTip}
              </div>
            </div>
          </Modal>
        </div>
      )}
    </div>
  );
}
