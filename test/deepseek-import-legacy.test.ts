import { strToU8 } from "fflate";

import {
  parseDeepseekExport,
  stripOverlappingPrefix,
} from "../app/utils/deepseek-import";

/**
 * 老版本 DeepSeek 导出的 conversations.json：
 *   [{ id, title, inserted_at, updated_at, mapping: { root, "1", "2", ... } }]
 *
 * mapping 是消息树（重新生成会产生多个 children），节点 message.fragments
 * 里是 REQUEST / RESPONSE / THINK，附件挂在 message.files 上。
 */

function makeConversation(overrides: Record<string, any> = {}) {
  return {
    id: "conv-1",
    title: "Windows端VS Code配置Clang编译器",
    inserted_at: "2025-10-15T18:16:20.443+08:00",
    updated_at: "2025-10-15T19:00:13.763+08:00",
    mapping: {
      root: { id: "root", parent: null, children: ["1"], message: null },
      "1": {
        id: "1",
        parent: "root",
        children: ["2"],
        message: {
          files: [],
          model: "deepseek-chat",
          inserted_at: "2025-10-15T18:16:20.95+08:00",
          fragments: [
            {
              type: "REQUEST",
              content: "Windows端VS Code配置Clang为默认编译器",
            },
          ],
        },
      },
      "2": {
        id: "2",
        parent: "1",
        children: [],
        message: {
          files: [],
          model: "deepseek-chat",
          inserted_at: "2025-10-15T18:16:20.961+08:00",
          fragments: [{ type: "RESPONSE", content: "## 1. 安装 Clang" }],
        },
      },
    },
    ...overrides,
  };
}

function bytesOf(value: unknown): Uint8Array {
  return strToU8(JSON.stringify(value));
}

describe("老版本 conversations.json 导入", () => {
  test("数组格式：解析出一问一答", () => {
    const result = parseDeepseekExport(bytesOf([makeConversation()]));

    expect(result.skipped).toHaveLength(0);
    expect(result.imported).toHaveLength(1);

    const [item] = result.imported;
    expect(item.title).toBe("Windows端VS Code配置Clang编译器");
    expect(item.session.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(item.session.messages[0].content).toContain("Clang");
    expect(item.session.messages[1].content).toContain("安装 Clang");
    // 时间取 updated_at
    expect(item.updatedAt).toBe(Date.parse("2025-10-15T19:00:13.763+08:00"));
  });

  test("{ conversations: [...] } 包装也认", () => {
    const result = parseDeepseekExport(
      bytesOf({ conversations: [makeConversation()] }),
    );
    expect(result.imported).toHaveLength(1);
  });

  test("单个会话对象（没有外层数组）也认", () => {
    const result = parseDeepseekExport(bytesOf(makeConversation()));
    expect(result.imported).toHaveLength(1);
  });

  test("重新生成的分支：深度相同时取最新插入", () => {
    const conversation = makeConversation({
      mapping: {
        root: { id: "root", parent: null, children: ["1"], message: null },
        "1": {
          id: "1",
          parent: "root",
          children: ["2"],
          message: {
            inserted_at: "2025-10-15T18:16:20.95+08:00",
            fragments: [{ type: "REQUEST", content: "问题" }],
          },
        },
        "2": {
          id: "2",
          parent: "1",
          children: [],
          message: {
            inserted_at: "2025-10-15T18:16:20.96+08:00",
            fragments: [{ type: "RESPONSE", content: "旧回答" }],
          },
        },
        "3": {
          id: "3",
          parent: "1",
          children: [],
          message: {
            inserted_at: "2025-10-15T18:20:00.00+08:00",
            fragments: [{ type: "RESPONSE", content: "新回答（重新生成）" }],
          },
        },
      },
    });

    const result = parseDeepseekExport(bytesOf([conversation]));
    const reply = result.imported[0].session.messages[1].content;
    expect(reply).toContain("新回答");
    expect(reply).not.toContain("旧回答");
  });

  test("多分支：选通往最长对话的分支，而不是最后插入的死胡同", () => {
    const conversation = makeConversation({
      mapping: {
        root: { id: "root", parent: null, children: ["1"], message: null },
        "1": {
          id: "1",
          parent: "root",
          children: ["2"],
          message: {
            inserted_at: "2025-10-15T18:16:20.95+08:00",
            fragments: [{ type: "REQUEST", content: "问题" }],
          },
        },
        // 长链回复：更早，但后面用户继续追问
        "2": {
          id: "2",
          parent: "1",
          children: ["4"],
          message: {
            inserted_at: "2025-10-15T18:16:20.96+08:00",
            fragments: [{ type: "RESPONSE", content: "长链回复" }],
          },
        },
        // 死胡同回复：最后插入（用户后来回头重新生成），但没再继续
        "3": {
          id: "3",
          parent: "1",
          children: [],
          message: {
            inserted_at: "2025-10-15T20:00:00.00+08:00",
            fragments: [{ type: "RESPONSE", content: "死胡同回复" }],
          },
        },
        "4": {
          id: "4",
          parent: "2",
          children: ["5"],
          message: {
            inserted_at: "2025-10-15T18:20:00.00+08:00",
            fragments: [{ type: "REQUEST", content: "追问" }],
          },
        },
        "5": {
          id: "5",
          parent: "4",
          children: [],
          message: {
            inserted_at: "2025-10-15T18:20:01.00+08:00",
            fragments: [{ type: "RESPONSE", content: "追问的回复" }],
          },
        },
      },
    });

    const result = parseDeepseekExport(bytesOf([conversation]));
    const msgs = result.imported[0].session.messages;
    expect(msgs.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(msgs[1].content).toContain("长链回复");
    expect(msgs[1].content).not.toContain("死胡同回复");
    expect(msgs[3].content).toContain("追问的回复");
  });

  test("附件挂在 message.files 上：变成附件清单", () => {
    const conversation = makeConversation({
      mapping: {
        root: { id: "root", parent: null, children: ["1"], message: null },
        "1": {
          id: "1",
          parent: "root",
          children: ["2"],
          message: {
            files: [{ id: "file-1", file_name: "屏幕截图.png" }],
            inserted_at: "2025-10-15T18:19:35.729+08:00",
            fragments: [{ type: "REQUEST", content: "报错(如图)" }],
          },
        },
        "2": {
          id: "2",
          parent: "1",
          children: [],
          message: {
            inserted_at: "2025-10-15T18:19:35.741+08:00",
            fragments: [{ type: "RESPONSE", content: "看一下配置" }],
          },
        },
      },
    });

    const result = parseDeepseekExport(bytesOf([conversation]));
    const user = result.imported[0].session.messages[0].content;
    expect(user).toContain("报错(如图)");
    expect(user).toContain("屏幕截图.png");
  });

  test("THINK 片段按引用块保留", () => {
    const result = parseDeepseekExport(
      bytesOf([
        makeConversation({
          mapping: {
            root: { id: "root", parent: null, children: ["1"], message: null },
            "1": {
              id: "1",
              parent: "root",
              children: ["2"],
              message: {
                inserted_at: "2025-10-15T18:16:20.95+08:00",
                fragments: [{ type: "REQUEST", content: "问题" }],
              },
            },
            "2": {
              id: "2",
              parent: "1",
              children: [],
              message: {
                inserted_at: "2025-10-15T18:16:20.96+08:00",
                fragments: [
                  { type: "THINK", content: "先想一下" },
                  { type: "RESPONSE", content: "答案" },
                ],
              },
            },
          },
        }),
      ]),
    );

    const reply = result.imported[0].session.messages[1].content;
    expect(reply).toContain("> 先想一下");
    expect(reply).toContain("答案");
  });

  test("空数组 / 无法识别的 JSON 抛错", () => {
    expect(() => parseDeepseekExport(bytesOf([]))).toThrow("no-conversations");
    expect(() => parseDeepseekExport(bytesOf({ foo: 1 }))).toThrow(
      "no-conversations",
    );
    expect(() => parseDeepseekExport(strToU8("not json"))).toThrow(
      "unreadable-archive",
    );
  });

  test("没有可导入消息的会话进 skipped", () => {
    const result = parseDeepseekExport(
      bytesOf([
        {
          id: "empty",
          title: "空会话",
          inserted_at: "2025-10-15T18:16:20.443+08:00",
          mapping: {
            root: { id: "root", parent: null, children: ["1"], message: null },
            "1": {
              id: "1",
              parent: "root",
              children: [],
              message: { inserted_at: "2025-10-15T18:16:20.95+08:00" },
            },
          },
        },
      ]),
    );

    expect(result.imported).toHaveLength(0);
    expect(result.skipped[0].id).toBe("empty");
  });

  test("链中间有「无 fragments」的节点：跳过但不截断、不失败", () => {
    const conversation = makeConversation({
      mapping: {
        root: { id: "root", parent: null, children: ["1"], message: null },
        "1": {
          id: "1",
          parent: "root",
          children: ["2"],
          message: {
            inserted_at: "2025-10-15T18:16:20.95+08:00",
            fragments: [{ type: "REQUEST", content: "第一问" }],
          },
        },
        "2": {
          id: "2",
          parent: "1",
          children: ["3"],
          message: {
            inserted_at: "2025-10-15T18:16:20.96+08:00",
            fragments: [{ type: "RESPONSE", content: "第一答" }],
          },
        },
        // 无 fragments 的占位节点（系统消息 / 被撤回 / 工具调用）
        "3": {
          id: "3",
          parent: "2",
          children: ["4"],
          message: { inserted_at: "2025-10-15T18:16:20.97+08:00" },
        },
        "4": {
          id: "4",
          parent: "3",
          children: ["5"],
          message: {
            inserted_at: "2025-10-15T18:16:21.00+08:00",
            fragments: [{ type: "REQUEST", content: "第二问" }],
          },
        },
        "5": {
          id: "5",
          parent: "4",
          children: [],
          message: {
            inserted_at: "2025-10-15T18:16:21.01+08:00",
            fragments: [{ type: "RESPONSE", content: "第二答" }],
          },
        },
      },
    });

    const result = parseDeepseekExport(bytesOf([conversation]));
    expect(result.skipped).toHaveLength(0);
    expect(result.imported).toHaveLength(1);
    const msgs = result.imported[0].session.messages;
    expect(msgs.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(msgs[3].content).toContain("第二答");
  });

  test("parent 是数字（不是字符串）：也能沿链走完，不截断", () => {
    const conversation = {
      id: "conv-num",
      title: "数字 parent",
      inserted_at: "2025-10-15T18:16:20.443+08:00",
      updated_at: "2025-10-15T19:00:13.763+08:00",
      mapping: {
        "1": {
          id: 1,
          parent: null,
          message: {
            inserted_at: "2025-10-15T18:16:20.95+08:00",
            fragments: [{ type: "REQUEST", content: "问题" }],
          },
        },
        "2": {
          id: 2,
          parent: 1,
          message: {
            inserted_at: "2025-10-15T18:16:20.96+08:00",
            fragments: [{ type: "RESPONSE", content: "回答" }],
          },
        },
      },
    };

    const result = parseDeepseekExport(bytesOf([conversation]));
    expect(result.skipped).toHaveLength(0);
    expect(result.imported).toHaveLength(1);
    expect(
      result.imported[0].session.messages.map((m) => m.role),
    ).toEqual(["user", "assistant"]);
    expect(result.imported[0].session.messages[1].content).toContain("回答");
  });

  test("SEARCH 片段（老版联网搜索）转成链接行", () => {
    const conversation = makeConversation({
      mapping: {
        root: { id: "root", parent: null, children: ["1"], message: null },
        "1": {
          id: "1",
          parent: "root",
          children: ["2"],
          message: {
            inserted_at: "2025-10-15T18:16:20.95+08:00",
            fragments: [{ type: "REQUEST", content: "查一下" }],
          },
        },
        "2": {
          id: "2",
          parent: "1",
          children: [],
          message: {
            inserted_at: "2025-10-15T18:16:20.96+08:00",
            fragments: [
              {
                type: "SEARCH",
                results: [
                  { url: "https://example.com/a", title: "结果A" },
                  { url: "https://example.com/b", title: "结果B" },
                ],
              },
              { type: "RESPONSE", content: "答案" },
            ],
          },
        },
      },
    });

    const result = parseDeepseekExport(bytesOf([conversation]));
    const reply = result.imported[0].session.messages[1].content;
    expect(reply).toContain("答案");
    expect(reply).toContain("[结果A](https://example.com/a)");
    expect(reply).toContain("[结果B](https://example.com/b)");
  });
});

describe("stripOverlappingPrefix（新导出拼到老对话后面）", () => {
  const msg = (role: "user" | "assistant", content: string) =>
    ({ id: content, role, content, date: "" }) as any;

  test("新导出包含旧内容：只追加新增部分", () => {
    const existing = [msg("user", "a"), msg("assistant", "b")];
    const imported = [
      msg("user", "a"),
      msg("assistant", "b"),
      msg("user", "c"),
      msg("assistant", "d"),
    ];

    expect(
      stripOverlappingPrefix(existing, imported).map((item) => item.content),
    ).toEqual(["c", "d"]);
  });

  test("完全不重叠（把旧 JSON 粘进新会话）：全部追加", () => {
    const existing = [msg("user", "a"), msg("assistant", "b")];
    const imported = [msg("user", "旧对话的 JSON"), msg("assistant", "好")];

    expect(
      stripOverlappingPrefix(existing, imported).map((item) => item.content),
    ).toEqual(["旧对话的 JSON", "好"]);
  });

  test("重复导入同一个导出：没有新内容", () => {
    const existing = [msg("user", "a"), msg("assistant", "b")];
    expect(stripOverlappingPrefix(existing, existing)).toEqual([]);
  });

  test("空会话 / 空导出边界", () => {
    expect(stripOverlappingPrefix([], [msg("user", "a")])).toHaveLength(1);
    expect(stripOverlappingPrefix([msg("user", "a")], [])).toEqual([]);
  });
});
