/**
 * 网页搜索（DeepSeek `/v1/tools/search`）。
 *
 * 这里只做数据整形和提示词拼接，纯函数，便于单测；真正的 HTTP 请求在
 * `app/api/search/route.ts`（服务端持有 API Key）。
 */

export type WebSearchSource = {
  title: string;
  url: string;
  /** 100~200 字的短摘要 */
  snippet: string;
  /** 600~800 字的长摘要，给模型读 */
  summary: string;
  siteName?: string;
  /** RFC3339 时间 */
  date?: string;
  /** 0~3，≥1.5 算优质 */
  score?: number;
};

export type WebSearchResponse = {
  query: string;
  results: WebSearchSource[];
};

/** 把接口返回的结果收敛成我们要的字段（丢脏数据、限长） */
export function normalizeSearchResults(
  raw: unknown,
  limit = 8,
): WebSearchSource[] {
  const list = Array.isArray((raw as any)?.results)
    ? ((raw as any).results as any[])
    : [];

  const sources: WebSearchSource[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const url = String(item.url ?? "").trim();
    if (!url) continue;

    sources.push({
      title: String(item.title ?? url)
        .trim()
        .slice(0, 200),
      url: url.slice(0, 2000),
      snippet: String(item.snippet ?? "")
        .trim()
        .slice(0, 500),
      summary: String(item.summary ?? item.snippet ?? "")
        .trim()
        .slice(0, 2000),
      siteName:
        typeof item.site_name === "string"
          ? item.site_name.slice(0, 100)
          : undefined,
      date: typeof item.date === "string" ? item.date : undefined,
      score:
        typeof item.rerank_score === "number" ? item.rerank_score : undefined,
    });

    if (sources.length >= limit) break;
  }
  return sources;
}

/**
 * 拼成一条 system 消息。
 *
 * 给模型的要求：只能用这些资料回答、引用处标 [编号]、资料不足就直说，
 * 不要编造 —— 否则开了联网搜索反而更容易一本正经地胡说。
 */
export function buildWebSearchPrompt(
  query: string,
  sources: WebSearchSource[],
): string {
  if (sources.length === 0) return "";

  const lines = sources.map((source, index) => {
    const meta = [
      source.siteName ? `站点：${source.siteName}` : "",
      source.date ? `时间：${source.date}` : "",
    ]
      .filter(Boolean)
      .join("，");
    return [
      `[${index + 1}] ${source.title}`,
      source.url,
      meta ? `（${meta}）` : "",
      source.summary || source.snippet,
    ]
      .filter(Boolean)
      .join("\n");
  });

  return [
    `以下是针对用户问题「${query}」的联网搜索结果，按可信度排序：`,
    "",
    ...lines,
    "",
    "要求：",
    "1. 优先使用上面的资料回答，并在引用处标注编号，例如 [1]、[2]；",
    "2. 资料不足或相互矛盾时直接说明，不要编造；",
    "3. 不要在回答里输出这些资料的原始链接列表，正文里标注编号即可。",
  ].join("\n");
}

/** 只保留展示用的字段（标题 / 链接 / 站点），避免长摘要进会话 */
export function toSourceSummary(
  sources: WebSearchSource[],
): Array<{ title: string; url: string; siteName?: string }> {
  return sources.map((source) => ({
    title: source.title,
    url: source.url,
    ...(source.siteName ? { siteName: source.siteName } : {}),
  }));
}

/** 搜索失败时给用户看的提示（不打断发送） */
export function webSearchFailureMessage(error: unknown): string {
  const message = (error as Error)?.message ?? String(error ?? "");
  if (/not.?configured|missing.?key|401|403/i.test(message)) {
    return "联网搜索不可用（服务端未配置 DeepSeek API Key）";
  }
  return `联网搜索失败：${message || "未知错误"}`;
}
