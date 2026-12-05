import {
  buildWebSearchPrompt,
  normalizeSearchResults,
  toSourceSummary,
  webSearchFailureMessage,
} from "../app/utils/web-search";

describe("normalizeSearchResults", () => {
  test("只保留有 url 的条目，并映射字段", () => {
    const results = normalizeSearchResults({
      results: [
        {
          title: "DeepSeek 发布新模型",
          url: "https://example.com/a",
          snippet: "短摘要",
          summary: "长摘要",
          site_name: "Example",
          date: "2026-01-02T03:04:05Z",
          rerank_score: 2.1,
        },
        { title: "没有链接的脏数据" },
        { url: "" },
      ],
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toEqual({
      title: "DeepSeek 发布新模型",
      url: "https://example.com/a",
      snippet: "短摘要",
      summary: "长摘要",
      siteName: "Example",
      date: "2026-01-02T03:04:05Z",
      score: 2.1,
    });
  });

  test("没有 summary 时退回 snippet", () => {
    const [result] = normalizeSearchResults({
      results: [{ url: "https://a.b", snippet: "只有短摘要" }],
    });
    expect(result.summary).toBe("只有短摘要");
    // 标题缺失时用 url 兜底
    expect(result.title).toBe("https://a.b");
  });

  test("限制条数 + 超长字段被截断", () => {
    const results = normalizeSearchResults(
      {
        results: Array.from({ length: 20 }, (_, i) => ({
          url: `https://a.b/${i}`,
          title: "x".repeat(500),
          summary: "y".repeat(5000),
        })),
      },
      3,
    );
    expect(results).toHaveLength(3);
    expect(results[0].title.length).toBeLessThanOrEqual(200);
    expect(results[0].summary.length).toBeLessThanOrEqual(2000);
  });

  test("脏输入返回空数组", () => {
    expect(normalizeSearchResults(null)).toEqual([]);
    expect(normalizeSearchResults({})).toEqual([]);
    expect(normalizeSearchResults({ results: "nope" })).toEqual([]);
  });
});

describe("buildWebSearchPrompt", () => {
  const sources = normalizeSearchResults({
    results: [
      {
        title: "结果一",
        url: "https://a.b/1",
        summary: "内容一",
        site_name: "站点一",
      },
      { title: "结果二", url: "https://a.b/2", summary: "内容二" },
    ],
  });

  test("包含问题、编号、链接和约束", () => {
    const prompt = buildWebSearchPrompt("DeepSeek 支持联网搜索吗", sources);
    expect(prompt).toContain("DeepSeek 支持联网搜索吗");
    expect(prompt).toContain("[1] 结果一");
    expect(prompt).toContain("https://a.b/1");
    expect(prompt).toContain("[2] 结果二");
    expect(prompt).toContain("站点一");
    // 防幻觉的约束必须在提示词里
    expect(prompt).toContain("不要编造");
    expect(prompt).toContain("标注编号");
  });

  test("没有结果时返回空串（调用方就不注入 system 消息）", () => {
    expect(buildWebSearchPrompt("q", [])).toBe("");
  });
});

describe("webSearchFailureMessage", () => {
  test("未配置 key 时给明确提示", () => {
    expect(webSearchFailureMessage("search-not-configured")).toContain(
      "未配置",
    );
    expect(webSearchFailureMessage(new Error("401 unauthorized"))).toContain(
      "未配置",
    );
  });

  test("其它错误保留原因", () => {
    expect(webSearchFailureMessage("upstream-500")).toContain("upstream-500");
  });
});

describe("toSourceSummary（消息上的来源标签只存精简字段）", () => {
  test("只保留 title / url / siteName，丢掉长摘要", () => {
    const summary = toSourceSummary([
      {
        title: "标题一",
        url: "https://a.b/1",
        snippet: "短摘要",
        summary: "很长的摘要".repeat(100),
        siteName: "站点一",
        date: "2026-01-01",
        score: 2,
      },
      { title: "", url: "https://a.b/2", snippet: "", summary: "" },
    ]);

    expect(summary).toEqual([
      { title: "标题一", url: "https://a.b/1", siteName: "站点一" },
      { title: "", url: "https://a.b/2" },
    ]);
    // 不能把长摘要带进会话
    expect(JSON.stringify(summary)).not.toContain("很长的摘要");
  });
});
