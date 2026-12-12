import { jest } from "@jest/globals";

/**
 * 知识库片段 id 的稳定性。
 *
 * 用户的反馈：「勾选过一段时间会多出来几个没选过的、又少几个选过的」。
 * 根因是 id 用了 `<docId>-<序号>`：重新导入 / 内容微调后切片数量变化，
 * 序号整体平移，勾选的 id 就指向了别的章节。
 *
 * 现在 id = `<docId>-<标题+正文的哈希>`，同一节内容不变 → id 不变。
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
const { isSectionOfDoc, makeSectionId, sectionHash } = await import(
  "../app/utils/knowledge/ids"
);
const { findAffectedSessions, sectionBelongsToDoc } = await import(
  "../app/utils/knowledge/affected"
);
const { migrateLegacySectionIds } = await import(
  "../app/utils/knowledge/migrate"
);
const { consumeSelectionRemap } = await import("../app/utils/knowledge/store");

describe("isSectionOfDoc（新旧 id 格式）", () => {
  const DOC = "ikun-README-md-ab12cd34";

  test("老格式：纯序号", () => {
    expect(isSectionOfDoc(`${DOC}-0`, DOC)).toBe(true);
    expect(isSectionOfDoc(`${DOC}-123`, DOC)).toBe(true);
  });

  test("新格式：8 位十六进制，可带去重后缀", () => {
    expect(isSectionOfDoc(`${DOC}-1a2b3c4d`, DOC)).toBe(true);
    expect(isSectionOfDoc(`${DOC}-1a2b3c4d-2`, DOC)).toBe(true);
  });

  test("别的文档 / 非法后缀不匹配", () => {
    expect(sectionBelongsToDoc(`${DOC}-0`, "other-doc")).toBe(false);
    expect(sectionBelongsToDoc(`${DOC}-x`, DOC)).toBe(false);
    expect(sectionBelongsToDoc("", DOC)).toBe(false);
    // 前缀相同但时间戳式的 docId 不能误判
    expect(sectionBelongsToDoc("ikun-README-md-ffffffff-1", DOC)).toBe(false);
  });
});

describe("makeSectionId / sectionHash", () => {
  test("同一内容 id 稳定", () => {
    const a = makeSectionId("doc-1", "标题 > 小节", "正文");
    const b = makeSectionId("doc-1", "标题 > 小节", "正文");
    expect(a).toBe(b);
  });

  test("内容变化 → id 不变（重新导入 = 更新，勾选要保留）", () => {
    const base = makeSectionId("doc-1", "标题", "正文");
    expect(makeSectionId("doc-1", "标题", "正文改了很多内容")).toBe(base);
  });

  test("标题变化 → id 变化（已经是另一节了）", () => {
    const base = makeSectionId("doc-1", "标题", "正文");
    expect(makeSectionId("doc-1", "标题改", "正文")).not.toBe(base);
  });

  test("哈希是 8 位十六进制", () => {
    expect(sectionHash("a", "b")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("importDoc：重新导入后旧片段的 id 不变", () => {
  const docV1 = `# 手册

## 安装

安装步骤说明。

## 配置

配置项说明。

## 常见问题

常见问题说明。`;
  const docV2 = `# 手册

## 新增章节

这是新加的一节。

## 安装

安装步骤说明。

## 配置

配置项说明。

## 常见问题

常见问题说明。`;

  test("插入新章节后，原有章节的 id 保持不变", async () => {
    memory.clear();

    await importDoc("manual.md", docV1, { minChars: 0 });
    const before = await loadAllChunks();
    const beforeByText = new Map(
      before.map((chunk) => [chunk.text.trim(), chunk.id]),
    );
    expect(before.length).toBeGreaterThan(0);

    await importDoc("manual.md", docV2, { minChars: 0 });
    const after = await loadAllChunks();
    const afterByText = new Map(
      after.map((chunk) => [chunk.text.trim(), chunk.id]),
    );

    // 三节原有章节：内容没变 → id 必须不变（以前序号平移会全部换掉）
    for (const heading of ["安装", "配置", "常见问题"]) {
      const beforeChunk = before.find((chunk) => chunk.heading === heading);
      const afterChunk = after.find((chunk) => chunk.heading === heading);
      expect(beforeChunk).toBeDefined();
      expect(afterChunk).toBeDefined();
      expect(afterChunk!.id).toBe(beforeChunk!.id);
    }

    // 新章节确实多出来了
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.some((chunk) => chunk.heading === "新增章节")).toBe(true);
  });

  test("删除中间一节，其余章节的 id 不变", async () => {
    memory.clear();

    await importDoc("manual.md", docV2, { minChars: 0 });
    const before = await loadAllChunks();
    const beforeByText = new Map(
      before.map((chunk) => [chunk.text.trim(), chunk.id]),
    );

    const docV3 = docV2.replace("## 配置\n\n配置项说明。\n\n", "");
    await importDoc("manual.md", docV3, { minChars: 0 });
    const after = await loadAllChunks();
    const afterByText = new Map(
      after.map((chunk) => [chunk.text.trim(), chunk.id]),
    );

    for (const [text, id] of afterByText) {
      if (!beforeByText.has(text)) continue;
      expect(afterByText.get(text)).toBe(beforeByText.get(text));
    }
  });
});

describe("findAffectedSessions：优先用 sections.docId", () => {
  test("新数据带 docId，即使 id 不是老格式也能找到", () => {
    const sessions = [
      {
        id: "s1",
        topic: "t",
        messages: [
          {
            retrieval: {
              tokens: 1,
              sections: [
                {
                  id: "anything-new-format",
                  docId: "doc-abc",
                  headingPath: "h",
                  docName: "x.md",
                  chars: 1,
                },
              ],
            },
          },
        ],
        knowledge: { sectionIds: ["doc-abc-1a2b3c4d"] },
      },
    ];

    const affected = findAffectedSessions(sessions as any, ["doc-abc"]);
    expect(affected).toHaveLength(1);
    expect(affected[0].messages).toBe(1);
  });
});

describe("migrateLegacySectionIds（升级老格式勾选）", () => {
  const sections = [
    { id: "docA-1a2b3c4d", docId: "docA" },
    { id: "docA-5e6f7a8b", docId: "docA" },
    { id: "docA-9c0d1e2f", docId: "docA" },
    { id: "docB-aaaabbbb", docId: "docB" },
  ];

  test("老 id 按「同一文档的第 N 节」映射到新 id", () => {
    const result = migrateLegacySectionIds(
      ["docA-0", "docA-2", "docB-0"],
      sections,
    );

    expect(result.ids).toEqual([
      "docA-1a2b3c4d",
      "docA-9c0d1e2f",
      "docB-aaaabbbb",
    ]);
    expect(result.migrated).toBe(3);
    expect(result.dropped).toBe(0);
  });

  test("新 id 原样保留，不重复", () => {
    const result = migrateLegacySectionIds(
      ["docA-1a2b3c4d", "docA-1a2b3c4d", "docB-aaaabbbb"],
      sections,
    );

    expect(result.ids).toEqual(["docA-1a2b3c4d", "docB-aaaabbbb"]);
    expect(result.migrated).toBe(0);
    expect(result.dropped).toBe(0);
  });

  test("对不上的（文档被删 / 越界）丢掉并计数", () => {
    const result = migrateLegacySectionIds(
      ["docC-0", "docA-9", "docA-1a2b3c4d"],
      sections,
    );

    expect(result.ids).toEqual(["docA-1a2b3c4d"]);
    expect(result.migrated).toBe(0);
    expect(result.dropped).toBe(2);
  });

  test("老 id 映射到已经被选中的新 id 时不重复追加", () => {
    const result = migrateLegacySectionIds(
      ["docA-0", "docA-1a2b3c4d"],
      sections,
    );

    expect(result.ids).toEqual(["docA-1a2b3c4d"]);
    expect(result.migrated).toBe(1);
  });

  test("空勾选 / 空知识库不炸", () => {
    expect(migrateLegacySectionIds([], sections)).toEqual({
      ids: [],
      migrated: 0,
      dropped: 0,
    });
    expect(migrateLegacySectionIds(["docA-0"], [])).toEqual({
      ids: [],
      migrated: 0,
      dropped: 1,
    });
  });
});

describe("重新导入时旧勾选自动映射（consumeSelectionRemap）", () => {
  test("老内容哈希 id → 新标题哈希 id，勾选不丢", async () => {
    memory.clear();

    const name = "guide.md";
    const content = "# 手册\n\n## 安装\n\n安装步骤。\n";
    // 先放一份「老格式」记录：id 用的是内容哈希
    const docId = "guide-md-abcdef12";
    const oldId = `${docId}-oldcontent`;
    memory.set("knowledge:docs", {
      docs: [
        {
          id: docId,
          name,
          hash: "old",
          chars: 10,
          chunks: 1,
          importedAt: 1,
        },
      ],
    });
    memory.set(`knowledge:doc:${docId}`, {
      doc: {
        id: docId,
        name,
        hash: "old",
        chars: 10,
        chunks: 1,
        importedAt: 1,
      },
      chunks: [
        {
          id: oldId,
          docId,
          docName: name,
          headingPath: "手册 > 安装",
          heading: "安装",
          level: 2,
          text: "安装步骤。",
          chars: 5,
          codeChars: 0,
          codeBlocks: 0,
          estTokens: 3,
          startLine: 2,
          endLine: 4,
        },
      ],
      text: content,
    });

    await importDoc(name, content);
    const remap = consumeSelectionRemap();

    expect(remap[oldId]).toBeDefined();
    expect(remap[oldId]).not.toBe(oldId);
    expect(remap[oldId].startsWith(docId)).toBe(true);
  });

  test("映射取一次就清空", async () => {
    const remap = consumeSelectionRemap();
    expect(Object.keys(remap)).toHaveLength(0);
  });
});
