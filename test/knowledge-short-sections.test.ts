import { jest } from "@jest/globals";

/**
 * 短小节不能被并进相邻标题。
 *
 * 用户反馈：第一个 ### 只有 50 多字，第二个三级标题在选择片段时找不到，
 * 搜第二个标题的内容也显示在第一个标题下面 —— 根因是导入时用了默认
 * minChars=200 的「合并过短章节」逻辑。
 */

const memory = new Map<string, any>();

jest.unstable_mockModule("idb-keyval", () => ({
  createStore: () => ({}),
  get: async (key: string) => memory.get(key),
  set: async (key: string, value: any) => {
    memory.set(key, value);
  },
  del: async (key: string) => {
    memory.delete(key);
  },
  clear: async () => {
    memory.clear();
  },
}));

const { importDoc, loadAllChunks } = await import(
  "../app/utils/knowledge/store"
);

const doc = `# 手册

## 模块

### 短小节

很短的一段说明。

### 另一个小节

这是第二个三级标题下面的内容，用来确认它没有被合并到前一个标题里。
`;

describe("importDoc：短小节保持独立", () => {
  test("两个 ### 各自成为独立片段（导入时不再合并）", async () => {
    memory.clear();
    await importDoc("short.md", doc);

    const chunks = await loadAllChunks();
    const headings = chunks.map((chunk) => chunk.heading);
    expect(headings).toContain("短小节");
    expect(headings).toContain("另一个小节");

    const second = chunks.find((chunk) => chunk.heading === "另一个小节");
    expect(second?.text).toContain("第二个三级标题");
    // 第二个小节不能变成「短小节」的一部分
    const first = chunks.find((chunk) => chunk.heading === "短小节");
    expect(first?.text).not.toContain("第二个三级标题");
  });

  test("显式传 minChars 时仍然尊重调用方（保留旧行为）", async () => {
    memory.clear();
    await importDoc("short.md", doc, { minChars: 200 });

    const chunks = await loadAllChunks();
    // 合并后「另一个小节」这个标题就不该单独存在了
    expect(chunks.some((chunk) => chunk.heading === "另一个小节")).toBe(false);
  });
});
