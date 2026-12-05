import { useState } from "react";

import Locale from "../locales";

/**
 * 「已搜索到 N 个网页」折叠标签（挂在 assistant 消息上）。
 *
 * 点击展开搜索来源列表；链接一律新窗口打开 + noopener。
 */
export function WebSearchBadge(props: {
  sources: Array<{ title: string; url: string; siteName?: string }>;
}) {
  const [open, setOpen] = useState(false);
  const count = props.sources?.length ?? 0;
  if (count === 0) return null;

  return (
    <div className="web-search-badge">
      <button
        type="button"
        className="web-search-badge-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="web-search-badge-icon">🌐</span>
        <span>{Locale.Chat.WebSearch.Searched(count)}</span>
        <span className="web-search-badge-arrow">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div className="web-search-badge-list">
          {props.sources.map((source, index) => (
            <a
              key={`${source.url}-${index}`}
              className="web-search-badge-item"
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              title={source.url}
            >
              <span className="web-search-badge-index">[{index + 1}]</span>
              <span className="web-search-badge-title">
                {source.title || source.url}
              </span>
              {source.siteName && (
                <span className="web-search-badge-site">{source.siteName}</span>
              )}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
