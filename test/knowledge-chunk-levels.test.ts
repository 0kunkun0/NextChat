import { chunkMarkdown } from "../app/utils/knowledge/chunker";

/**
 * 「选二级标题却连带覆盖下面第一个三级标题」的回归。
 *
 * 以前 mergeTiny 只要发现某节太短就并进**下一节**，不管下一节是不是更深的标题：
 * 一个只有标题 + 一句话的 H2 会把后面的 H3 整段吞进来，
 * 于是片段选择器里勾选 H2 实际带上了第一个 H3 的内容。
 *
 * 现在只允许同级合并，跨级一律保持独立。
 */
const doc = [
  "# 文档",
  "",
  "## 一、安装",
  "",
  "简短说明。",
  "",
  "### 1.1 依赖",
  "",
  "需要 Node 18 以上，另外还要准备 npm 或 pnpm，版本不要太旧。".repeat(6),
  "",
  "### 1.2 启动",
  "",
  "运行 yarn dev 即可。".repeat(10),
  "",
  "## 二、配置",
  "",
  "配置说明放在这里。".repeat(10),
].join("\n");

describe("chunker：小节的跨级合并", () => {
  test("很短的 H2 不会吞掉下面的 H3", () => {
    const { sections } = chunkMarkdown(doc, { level: 3 });

    const install = sections.find((s) => s.heading === "一、安装");
    const dependency = sections.find((s) => s.heading === "1.1 依赖");
    expect(install).toBeTruthy();
    expect(dependency).toBeTruthy();

    // H2 的正文里不能出现 H3 的标题
    expect(install!.text).not.toContain("1.1 依赖");
    expect(install!.text).not.toContain("Node 18");
    // H3 自己的内容要完整
    expect(dependency!.text).toContain("Node 18");
  });

  test("同级的短小节仍然会合并（保持原有优化）", () => {
    const md = [
      "## 第一章",
      "",
      "只有一句话。",
      "",
      "## 第二章",
      "",
      "这里有比较长的正文内容。".repeat(30),
    ].join("\n");

    const { sections } = chunkMarkdown(md, { level: 2, minChars: 200 });
    // 两个同级 H2 合并成一节（短的那节被并进下一节）
    expect(sections).toHaveLength(1);
    expect(sections[0].text).toContain("第一章");
    expect(sections[0].text).toContain("第二章");
  });

  test("末尾的短小节并进上一个同级", () => {
    const md = [
      "## 长章节",
      "",
      "正文内容比较长。".repeat(30),
      "",
      "## 短章节",
      "",
      "简短。",
    ].join("\n");

    const { sections } = chunkMarkdown(md, { level: 2, minChars: 200 });
    expect(sections).toHaveLength(1);
    expect(sections[0].text).toContain("长章节");
    expect(sections[0].text).toContain("短章节");
  });

  test("邻居都不是同级时保持独立（不会死循环）", () => {
    const md = [
      "## 甲",
      "",
      "短。",
      "",
      "### 子节",
      "",
      "内容。".repeat(80),
      "",
      "## 乙",
      "",
      "内容。".repeat(80),
    ].join("\n");

    const { sections } = chunkMarkdown(md, { level: 3, minChars: 200 });
    const jia = sections.find((s) => s.heading === "甲");
    expect(jia).toBeTruthy();
    expect(jia!.text).not.toContain("子节");
    expect(sections.length).toBeGreaterThanOrEqual(3);
  });
});
