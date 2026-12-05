import { jest } from "@jest/globals";

/**
 * 知识库「下载文件」依赖 getDocContent：
 *   - 新数据直接读导入时保存的原文；
 *   - 老数据没有原文时，把切片按行号拼起来。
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

const { getDocContent } = await import("../app/utils/knowledge/store");

const docKey = (id: string) => `knowledge:doc:${id}`;

function chunk(startLine: number, text: string) {
  return {
    id: `c-${startLine}`,
    docId: "doc-1",
    docName: "a.md",
    headingPath: "h",
    level: 1,
    heading: "h",
    text,
    chars: text.length,
    codeChars: 0,
    codeBlocks: 0,
    estTokens: 1,
    startLine,
    endLine: startLine,
  } as any;
}

describe("getDocContent", () => {
  beforeEach(() => {
    memory.clear();
  });

  test("优先返回导入时保存的原始 Markdown", async () => {
    const original = "# 标题\n\n正文第一段\n\n正文第二段\n";
    memory.set(docKey("doc-1"), {
      doc: { id: "doc-1", name: "a.md" },
      chunks: [chunk(0, "# 标题\n")],
      text: original,
    });

    await expect(getDocContent("doc-1")).resolves.toBe(original);
  });

  test("老数据没有原文时，按行号拼接切片（顺序不能乱）", async () => {
    memory.set(docKey("doc-2"), {
      doc: { id: "doc-2", name: "b.md" },
      chunks: [chunk(10, "第二段"), chunk(0, "# 标题"), chunk(5, "中间")],
    });

    await expect(getDocContent("doc-2")).resolves.toBe(
      "# 标题\n\n中间\n\n第二段",
    );
  });

  test("文档不存在 / 没有切片时返回 null", async () => {
    await expect(getDocContent("nope")).resolves.toBeNull();

    memory.set(docKey("doc-3"), {
      doc: { id: "doc-3", name: "c.md" },
      chunks: [],
    });
    await expect(getDocContent("doc-3")).resolves.toBeNull();
  });
});
