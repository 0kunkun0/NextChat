import ReactMarkdown from "react-markdown";
import "katex/dist/katex.min.css";
import RemarkMath from "remark-math";
import RemarkBreaks from "remark-breaks";
import RehypeKatex from "rehype-katex";
import RemarkGfm from "remark-gfm";
import {
  useRef,
  useState,
  useReducer,
  RefObject,
  useEffect,
  useMemo,
} from "react";
import { copyToClipboard } from "../utils";
import { getMarkdownInput, remarkFixLiteralStrong } from "../utils/markdown";
import { splitMarkdownChunks } from "../utils/markdown-chunks";
import { useThrottleMarkdownRender } from "../utils/use-throttle-markdown";
import {
  canHighlight,
  escapeHtml,
  highlightCode,
  isLanguageLoaded,
  loadLanguage,
  normalizeLanguage,
} from "../utils/highlight-lazy";
import Locale from "../locales";
import LoadingIcon from "../icons/three-dots.svg";
import ReloadButtonIcon from "../icons/reload.svg";
import React from "react";
import { useDebouncedCallback } from "use-debounce";
import { showImageModal, FullScreen } from "./ui-lib";
import {
  ArtifactsShareButton,
  HTMLPreview,
  HTMLPreviewHandler,
} from "./artifacts";
import { useChatStore } from "../store";
import { IconButton } from "./button";

import { useAppConfig } from "../store/config";
import { useLowMemoryStore } from "../store/low-memory";
import clsx from "clsx";

/**
 * mermaid 按需加载。
 *
 * 它体积很大（压缩后仍有几百 KB），而且只有消息里出现 mermaid 代码块时**
 * 才用得上。静态 import 会让它进入首屏 chunk，构建时也要多编译/压缩一遍。
 */
let mermaidPromise: Promise<any> | null = null;
function loadMermaid(): Promise<any> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => mod.default);
  }
  return mermaidPromise;
}

export function Mermaid(props: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    if (props.code && ref.current) {
      const node = ref.current;
      loadMermaid()
        .then((mermaid) =>
          mermaid.run({
            nodes: [node],
            suppressErrors: true,
          }),
        )
        .catch((e) => {
          setHasError(true);
          console.error("[Mermaid] ", e?.message ?? e);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.code]);

  function viewSvgInNewWindow() {
    const svg = ref.current?.querySelector("svg");
    if (!svg) return;
    const text = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([text], { type: "image/svg+xml" });
    showImageModal(URL.createObjectURL(blob));
  }

  if (hasError) {
    return null;
  }

  return (
    <div
      className={clsx("no-dark", "mermaid")}
      style={{
        cursor: "pointer",
        overflow: "auto",
      }}
      ref={ref}
      onClick={() => viewSvgInNewWindow()}
    >
      {props.code}
    </div>
  );
}

export function PreCode(props: { children: any }) {
  const ref = useRef<HTMLPreElement>(null);
  const previewRef = useRef<HTMLPreviewHandler>(null);
  const [mermaidCode, setMermaidCode] = useState("");
  /** mermaid 默认显示图表，可切回源码（参考 DeepSeek demo 的交互） */
  const [showMermaidDiagram, setShowMermaidDiagram] = useState(true);
  const [htmlCode, setHtmlCode] = useState("");
  const chatStore = useChatStore();
  const session = chatStore.currentSession();

  const renderArtifacts = useDebouncedCallback(() => {
    if (!ref.current) return;
    const mermaidDom = ref.current.querySelector("code.language-mermaid");
    if (mermaidDom) {
      setMermaidCode((mermaidDom as HTMLElement).textContent ?? "");
    }
    const htmlDom = ref.current.querySelector("code.language-html");
    const refText = ref.current.querySelector("code")?.textContent;
    if (htmlDom) {
      setHtmlCode((htmlDom as HTMLElement).textContent ?? "");
    } else if (
      refText?.startsWith("<!DOCTYPE") ||
      refText?.startsWith("<svg") ||
      refText?.startsWith("<?xml")
    ) {
      setHtmlCode(refText);
    }
  }, 600);

  const config = useAppConfig();
  const enableArtifacts =
    session.mask?.enableArtifacts !== false && config.enableArtifacts;

  //Wrap the paragraph for plain-text
  useEffect(() => {
    if (ref.current) {
      const codeElements = ref.current.querySelectorAll(
        "code",
      ) as NodeListOf<HTMLElement>;
      const wrapLanguages = [
        "",
        "md",
        "markdown",
        "text",
        "txt",
        "plaintext",
        "tex",
        "latex",
      ];
      codeElements.forEach((codeElement) => {
        let languageClass = codeElement.className.match(/language-(\w+)/);
        let name = languageClass ? languageClass[1] : "";
        if (wrapLanguages.includes(name)) {
          codeElement.style.whiteSpace = "pre-wrap";
        }
      });
      setTimeout(renderArtifacts, 1);
    }
  }, []);

  return (
    <>
      <pre ref={ref}>
        <span
          className="copy-code-button"
          onClick={() => {
            if (ref.current) {
              copyToClipboard(
                ref.current.querySelector("code")?.textContent ?? "",
              );
            }
          }}
        ></span>
        {props.children}
      </pre>
      {mermaidCode.length > 0 && (
        <Mermaid code={mermaidCode} key={mermaidCode} />
      )}
      {htmlCode.length > 0 && enableArtifacts && (
        <FullScreen className="no-dark html" right={70}>
          <ArtifactsShareButton
            style={{ position: "absolute", right: 20, top: 10 }}
            getCode={() => htmlCode}
          />
          <IconButton
            style={{ position: "absolute", right: 120, top: 10 }}
            bordered
            icon={<ReloadButtonIcon />}
            shadow
            onClick={() => previewRef.current?.reload()}
          />
          <HTMLPreview
            ref={previewRef}
            code={htmlCode}
            autoHeight={!document.fullscreenElement}
            height={!document.fullscreenElement ? 600 : window.innerHeight}
          />
        </FullScreen>
      )}
    </>
  );
}

/** 把 react-markdown 传来的 children 还原成代码原文 */
function textOfChildren(children: any): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(textOfChildren).join("");
  if (children && typeof children === "object" && "props" in children) {
    return textOfChildren(children.props?.children);
  }
  return children == null ? "" : String(children);
}

function CustomCode(props: {
  children: any;
  className?: string;
  inline?: boolean;
}) {
  const chatStore = useChatStore();
  const session = chatStore.currentSession();
  const config = useAppConfig();
  const enableCodeFold =
    session.mask?.enableCodeFold !== false && config.enableCodeFold;

  /**
   * 代码高亮按语言动态加载：
   * 未加载时先显示纯文本（不闪烁空白），加载完强制重渲染一次。
   * 低占用模式直接跳过高亮，省下大量 span 和内存。
   */
  const lowMemory = useLowMemoryStore((state) => state.enabled);
  const raw = textOfChildren(props.children);
  const lang = useMemo(
    () =>
      normalizeLanguage(
        /language-([^\s]+)/.exec(props.className ?? "")?.[1] ?? "",
      ),
    [props.className],
  );
  const [version, bumpVersion] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (lowMemory || !canHighlight(lang) || isLanguageLoaded(lang)) return;
    let alive = true;
    loadLanguage(lang).then((ok) => {
      if (alive && ok) bumpVersion();
    });
    return () => {
      alive = false;
    };
  }, [lang, lowMemory]);

  const html = useMemo(() => {
    if (lowMemory) return escapeHtml(raw);
    /**
     * 超长代码块只高亮前一段（按行尾截断，保证 hljs 的 span 闭合），
     * 后面按纯文本拼接。内容一字不少，但避免了单个几万行的代码块生成
     * 上万个 <span> 把低配浏览器撑到 OOM。
     */
    const highlightLimit = 12000;
    if (raw.length <= highlightLimit) return highlightCode(raw, lang);
    const cut = raw.indexOf("\n", highlightLimit);
    const headEnd = cut > 0 ? cut : highlightLimit;
    return (
      highlightCode(raw.slice(0, headEnd), lang) +
      escapeHtml(raw.slice(headEnd))
    );
    // version 变化代表语言包刚加载完，需要重新高亮
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, lang, lowMemory, version]);

  const ref = useRef<HTMLPreElement>(null);
  const [collapsed, setCollapsed] = useState(true);
  const [showToggle, setShowToggle] = useState(false);

  useEffect(() => {
    if (ref.current) {
      const codeHeight = ref.current.scrollHeight;
      setShowToggle(codeHeight > 400);
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [raw, html]);

  const toggleCollapsed = () => {
    setCollapsed((collapsed) => !collapsed);
  };
  const renderShowMoreButton = () => {
    if (showToggle && enableCodeFold && collapsed) {
      return (
        <div
          className={clsx("show-hide-button", {
            collapsed,
            expanded: !collapsed,
          })}
        >
          <button onClick={toggleCollapsed}>{Locale.NewChat.More}</button>
        </div>
      );
    }
    return null;
  };

  // 行内代码不做高亮，也不折叠
  if (props.inline) {
    return <code className={clsx(props.className)}>{props.children}</code>;
  }

  return (
    <>
      <code
        className={clsx(props?.className, "hljs")}
        ref={ref}
        style={{
          maxHeight: enableCodeFold && collapsed ? "400px" : "none",
          overflowY: "hidden",
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />

      {renderShowMoreButton()}
    </>
  );
}

/**
 * 段落：`dir="auto"` 让 RTL 文本也能正确排版。
 *
 * ⚠️ 这些组件必须是**模块级常量**。
 *
 * 以前写成内联箭头函数（`components={{ p: (p) => <p {...p} /> }}`），
 * 每次渲染都是新的函数引用 → React 认为「组件类型变了」→ 整棵子树卸载重挂。
 * 流式输出时每个 token 都重挂一次，于是：
 *   - 表格 / 代码块的横向滚动位置被重置（看起来“拖不动”）；
 *   - 正在进行的拖拽、文本选中被打断。
 */
const MarkdownParagraph = (props: any) => <p {...props} dir="auto" />;

/**
 * 表格外包一层可横向滚动的容器：移动端不再把表格压成屏幕宽度，
 * 而是像 GitHub 那样左右滑动查看。
 */
const MarkdownTable = ({ node, ...tableProps }: any) => (
  <div className="markdown-table-wrapper">
    <table {...tableProps} />
  </div>
);

/** 链接：音频 / 视频直接内嵌播放，站内锚点同窗口跳转 */
const MarkdownAnchor = (props: any) => {
  const href = props.href || "";
  if (/\.(aac|mp3|opus|wav)$/.test(href)) {
    return (
      <figure>
        <audio controls src={href}></audio>
      </figure>
    );
  }
  if (/\.(3gp|3g2|webm|ogv|mpeg|mp4|avi)$/.test(href)) {
    return (
      <video controls width="99.9%">
        <source src={href} />
      </video>
    );
  }
  const isInternal = /^\/#/i.test(href);
  const target = isInternal ? "_self" : props.target ?? "_blank";
  return <a {...props} target={target} />;
};

/** 稳定引用：react-markdown 每次渲染都拿它做类型比对，不能每次新建 */
const markdownComponents = {
  pre: PreCode,
  code: CustomCode,
  p: MarkdownParagraph,
  table: MarkdownTable,
  a: MarkdownAnchor,
};

/** 真正解析一段 Markdown（短文本 / 单个分块） */
function RichMarkdown(props: { content: string }) {
  const escapedContent = useMemo(() => {
    return getMarkdownInput(props.content);
  }, [props.content]);

  return (
    <ReactMarkdown
      remarkPlugins={[
        RemarkMath,
        // singleTilde: false —— 让 ~xxx~ 保持原样，只有 ~~xxx~~ 才是删除线
        [RemarkGfm, { singleTilde: false }],
        RemarkBreaks,
        // 中文里 `**（xxx）**` 这类写法 CommonMark 不认，补救成粗体
        remarkFixLiteralStrong,
      ]}
      // 代码高亮改成在 CustomCode 里按语言动态加载（见 utils/highlight-lazy），
      // 不再用 rehype-highlight：它会把 highlight.js 全部语言打进首屏包
      rehypePlugins={[RehypeKatex]}
      components={markdownComponents}
    >
      {escapedContent}
    </ReactMarkdown>
  );
}

/**
 * 单个长文本分块：滚进视口附近才解析，其余时间只保留一个按行数估算的占位高度。
 * 占位高度能避免整条消息塌成一条线、把滚动锚点算错。
 */
const LazyMarkdownChunk = React.memo(function LazyMarkdownChunk(props: {
  content: string;
  lineCount: number;
  immediate?: boolean;
  streaming?: boolean;
  parentRef?: RefObject<HTMLDivElement>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(!!props.immediate || !!props.streaming);

  useEffect(() => {
    if (show || typeof IntersectionObserver === "undefined") return;
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShow(true);
          observer.disconnect();
        }
      },
      { root: props.parentRef?.current ?? null, rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [show, props.parentRef]);

  return (
    <div
      ref={ref}
      className="markdown-chunk"
      style={
        show
          ? undefined
          : {
              minHeight: `${Math.min(
                600,
                Math.max(24, props.lineCount * 21),
              )}px`,
            }
      }
    >
      {show ? <RichMarkdown content={props.content} /> : null}
    </div>
  );
});

function _MarkDownContent(props: {
  content: string;
  streaming?: boolean;
  parentRef?: RefObject<HTMLDivElement>;
}) {
  /**
   * 流式时按「上次渲染耗时」节流：每个 token 都整段重新解析会把低端机主线程堵死，
   * 表现就是“越写越卡”。`streaming` 变 false 后立刻用完整内容渲染，不会丢内容。
   * 低占用模式把间隔拉得更长（约 1s 一次），进一步压低内存波动。
   */
  const lowMemory = useLowMemoryStore((state) => state.enabled);
  const throttled = useThrottleMarkdownRender(
    props.content,
    props.streaming === true,
    lowMemory ? { maxWait: 1200, rate: 4 } : undefined,
  );

  /**
   * 单条超长回复分块懒解析：
   * 即使开了窗口化 + 低占用模式，一条几万字 / 几十个代码块的回复仍会在
   * 一次 ReactMarkdown 里生成数万个 AST / DOM 节点而把浏览器撑到 OOM。
   * 分块后同一时刻只解析视口附近的 1~2 块，内容完整不截断。
   */
  const chunkLimit = lowMemory ? 6000 : 16000;
  const chunks = useMemo(
    () => splitMarkdownChunks(throttled, chunkLimit),
    [throttled, chunkLimit],
  );

  if (chunks.length <= 1) {
    return <RichMarkdown content={throttled} />;
  }

  return (
    <>
      {chunks.map((chunk, index) => (
        <LazyMarkdownChunk
          key={index}
          content={chunk}
          lineCount={chunk.split("\n").length}
          immediate={index === 0}
          streaming={props.streaming}
          parentRef={props.parentRef}
        />
      ))}
    </>
  );
}

export const MarkdownContent = React.memo(_MarkDownContent);

export function Markdown(
  props: {
    content: string;
    loading?: boolean;
    /** 正在流式输出：内容会持续变化，按渲染耗时节流 */
    streaming?: boolean;
    fontSize?: number;
    fontFamily?: string;
    parentRef?: RefObject<HTMLDivElement>;
    defaultShow?: boolean;
  } & React.DOMAttributes<HTMLDivElement>,
) {
  const mdRef = useRef<HTMLDivElement>(null);
  /**
   * 懒渲染：defaultShow=false 的消息先不解析 markdown，等它滚进视口再渲染。
   *
   * 否则消息窗口里每一条消息都同步 ReactMarkdown（长文档 / 大代码块尤其贵），
   * 向上补页、滚到最新时既卡（白屏）又吃内存（部分设备 OOM）。
   * 流式中的消息和 loading 占位必须立即渲染，不能懒。
   */
  const [show, setShow] = useState(
    props.defaultShow !== false || !!props.streaming || !!props.loading,
  );
  /**
   * defaultShow 从 false 变 true（窗口移动把消息挪进「末尾一页」）时也要立即
   * 渲染：组件复用时 show 还停在 false，只靠 useState 会等滚动才补渲染。
   */
  const effectiveShow =
    show || props.defaultShow !== false || !!props.streaming || !!props.loading;

  useEffect(() => {
    if (effectiveShow || typeof IntersectionObserver === "undefined") return;
    const el = mdRef.current;
    if (!el) return;

    const root = props.parentRef?.current ?? null;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShow(true);
          observer.disconnect();
        }
      },
      // 提前一屏预渲染：等真正滚到可视区才渲染，会在眼前突然撑高、跳一下
      { root, rootMargin: "800px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [effectiveShow, props.parentRef]);

  return (
    <div
      className="markdown-body"
      style={{
        fontSize: `${props.fontSize ?? 14}px`,
        fontFamily: props.fontFamily || "inherit",
        // 没渲染时给一个最小高度占位，避免整条消息塌成一条线、滚动锚点算错
        minHeight: effectiveShow ? undefined : "1.5em",
      }}
      ref={mdRef}
      onContextMenu={props.onContextMenu}
      dir="auto"
    >
      {props.loading ? (
        <LoadingIcon />
      ) : effectiveShow ? (
        <MarkdownContent
          content={props.content}
          streaming={props.streaming}
          parentRef={props.parentRef}
        />
      ) : null}
    </div>
  );
}
