import { jest } from "@jest/globals";

import {
  DEFAULT_KNOWLEDGE_GROUP,
  docInGroups,
  listKnowledgeGroups,
  normalizeGroupSelection,
  normalizeKnowledgeGroup,
} from "../app/utils/knowledge/groups";
import {
  buildIndex,
  search,
  type KnowledgeChunk,
} from "../app/utils/knowledge/retrieval";

describe("知识库分组：纯逻辑", () => {
  test("老数据 / 空分组名归到 default", () => {
    expect(normalizeKnowledgeGroup(undefined)).toBe(DEFAULT_KNOWLEDGE_GROUP);
    expect(normalizeKnowledgeGroup("")).toBe(DEFAULT_KNOWLEDGE_GROUP);
    expect(normalizeKnowledgeGroup("   ")).toBe(DEFAULT_KNOWLEDGE_GROUP);
    expect(normalizeKnowledgeGroup("  产品  ")).toBe("产品");
  });

  test("汇总分组：default 排最前，其余按名称排", () => {
    expect(
      listKnowledgeGroups([
        { id: "a", group: "论文" },
        { id: "b", group: "代码" },
        { id: "c" }, // 老文档
        { id: "d", group: "" },
      ]),
    ).toEqual([DEFAULT_KNOWLEDGE_GROUP, "代码", "论文"]);
  });

  test("docInGroups：未选分组 = 全部；选中后只认归一化后的组名", () => {
    expect(docInGroups({ group: "代码" }, undefined)).toBe(true);
    expect(docInGroups({ group: "代码" }, [])).toBe(true);
    expect(docInGroups({ group: "代码" }, ["代码"])).toBe(true);
    expect(docInGroups({ group: "代码" }, ["论文"])).toBe(false);
    expect(docInGroups({}, [DEFAULT_KNOWLEDGE_GROUP])).toBe(true);
    expect(docInGroups({}, ["论文"])).toBe(false);
  });

  test("normalizeGroupSelection：去重、去空", () => {
    expect(
      normalizeGroupSelection([" 论文 ", "论文", "", undefined as any]),
    ).toEqual(["论文", DEFAULT_KNOWLEDGE_GROUP]);
  });
});

/** 造一批可检索的片段，分别属于 default / 代码 两组 */
function makeChunks(): KnowledgeChunk[] {
  const mk = (
    id: string,
    docName: string,
    group: string,
    text: string,
  ): KnowledgeChunk => ({
    id,
    docId: id,
    docName,
    group,
    heading: "配置",
    headingPath: docName + " > 配置",
    level: 1,
    text,
    chars: text.length,
    codeChars: 0,
    codeBlocks: 0,
    estTokens: Math.ceil(text.length / 2.2),
    startLine: 1,
    endLine: 3,
  });
  return [
    mk(
      "d1",
      "default-doc.md",
      DEFAULT_KNOWLEDGE_GROUP,
      "超时参数 timeout 设置为 3000 毫秒即可",
    ),
    mk(
      "d2",
      "code-doc.md",
      "代码",
      "超时参数 timeout 在代码里设置为 5000 毫秒",
    ),
  ];
}

describe("知识库分组：检索过滤", () => {
  const index = buildIndex(makeChunks());

  test("不选分组时两组都能命中", () => {
    const hits = search(index, "超时参数", { minChars: 0 });
    expect(hits.map((h) => h.chunk.docName)).toEqual(
      expect.arrayContaining(["default-doc.md", "code-doc.md"]),
    );
  });

  test("选了「代码」组后只返回该组片段", () => {
    const hits = search(index, "超时参数", {
      minChars: 0,
      groups: ["代码"],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0].chunk.group).toBe("代码");
  });

  test("选 default 组时老文档（无 group 字段）也能命中", () => {
    // 只把默认组的文档模拟成老数据（没有 group 字段），另一篇仍属「代码」组
    const legacy = makeChunks().map((c) =>
      c.docName === "default-doc.md" ? { ...c, group: undefined } : c,
    );
    const legacyIndex = buildIndex(legacy);
    const hits = search(legacyIndex, "超时参数", {
      minChars: 0,
      groups: [DEFAULT_KNOWLEDGE_GROUP],
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.chunk.docName === "default-doc.md")).toBe(true);
  });

  test("选不存在的分组时没有命中", () => {
    const hits = search(index, "超时参数", {
      minChars: 0,
      groups: ["不存在的组"],
    });
    expect(hits).toEqual([]);
  });
});

describe("知识库分组：持久化批量设置", () => {
  const memory = new Map<string, any>();

  beforeAll(async () => {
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
  });

  test("setDocsGroup 只改指定文档，且重导入后保留分组", async () => {
    memory.clear();
    const { importDoc, listDocs, setDocsGroup } = await import(
      "../app/utils/knowledge/store"
    );

    await importDoc("a.md", "# A\n\naaaa");
    await importDoc("b.md", "# B\n\nbbbb");

    const [docA] = await listDocs();
    const changed = await setDocsGroup([docA.id], "论文");
    expect(changed).toBe(1);

    const docs = await listDocs();
    expect(normalizeKnowledgeGroup(docs[0].group)).toBe("论文");
    expect(normalizeKnowledgeGroup(docs[1].group)).toBe(
      DEFAULT_KNOWLEDGE_GROUP,
    );

    // 同名重新导入 = 更新，分组不能被清掉
    await importDoc("a.md", "# A\n\nchanged content");
    const after = await listDocs();
    expect(
      normalizeKnowledgeGroup(after.find((d) => d.name === "a.md")?.group),
    ).toBe("论文");
  });

  test("applyDocGroups 一次应用多组变更（改组名场景）", async () => {
    const { applyDocGroups, listDocs } = await import(
      "../app/utils/knowledge/store"
    );
    const docs = await listDocs();
    const [a, b] = docs;

    // a 从「论文」改名到「代码」，b 从默认进「代码」
    const changed = await applyDocGroups([
      { ids: [a.id], group: "代码" },
      { ids: [b.id], group: "代码" },
    ]);
    expect(changed).toBe(2);
    const after = await listDocs();
    expect(
      after.every((d) => normalizeKnowledgeGroup(d.group) === "代码"),
    ).toBe(true);
  });

  test("loadAllChunks 从 DocMeta 派生 group", async () => {
    const { loadAllChunks } = await import("../app/utils/knowledge/store");
    const chunks = await loadAllChunks();
    expect(chunks.length).toBeGreaterThan(0);
    expect(
      chunks.every((c) => typeof c.group === "string" && c.group.length > 0),
    ).toBe(true);
  });
});
