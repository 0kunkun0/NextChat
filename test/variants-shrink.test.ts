import { shrinkSessionVariants } from "../app/utils/variants-shrink";
import type { ChatSession } from "../app/store/chat";

/**
 * 「压缩本地存储」：只保留当前选中的候选回复。
 *
 * 候选回复都是完整消息快照（正文可能含 base64 图片），切过多次就会让
 * localStorage / IndexedDB 成倍膨胀；消息本体本来就与选中的候选同步，
 * 所以删掉 variants 不改变显示内容。
 */

function makeSession(): ChatSession {
  return {
    id: "s1",
    topic: "候选测试",
    lastUpdate: 1,
    messages: [
      {
        id: "m1",
        role: "assistant",
        content: "第二版答案",
        date: "2026/1/1 00:00:02",
        variantIndex: 1,
        variants: [
          { content: "第一版答案", date: "2026/1/1 00:00:01" },
          { content: "第二版答案", date: "2026/1/1 00:00:02" },
          { content: "第三版答案", date: "2026/1/1 00:00:03" },
        ],
      },
      {
        id: "m2",
        role: "user",
        content: "普通消息",
        date: "2026/1/1 00:00:00",
      },
    ],
    mask: {
      context: [
        {
          id: "c1",
          role: "assistant",
          content: "上下文选中的那份",
          date: "2026/1/1 00:00:00",
          variantIndex: 0,
          variants: [
            { content: "上下文选中的那份", date: "2026/1/1 00:00:00" },
            { content: "上下文另一份", date: "2026/1/1 00:00:00" },
          ],
        },
      ],
    },
  } as any;
}

describe("shrinkSessionVariants", () => {
  test("只保留当前选中的候选，显示内容不变", () => {
    const session = makeSession();
    const { sessions, report } = shrinkSessionVariants([session]);

    const message = sessions[0].messages[0];
    expect(message.content).toBe("第二版答案");
    expect(message.variants).toBeUndefined();
    expect(message.variantIndex).toBeUndefined();
    // m1 去掉 2 个候选、context 去掉 1 个
    expect(report.messages).toBe(2);
    expect(report.removed).toBe(3);
    expect(report.bytesSaved).toBeGreaterThan(0);
  });

  test("没有候选的消息/会话不动（保持同一引用）", () => {
    const session = makeSession();
    const { sessions } = shrinkSessionVariants([session]);
    expect(sessions[0].messages[1]).toBe(session.messages[1]);
  });

  test("context 里的候选也会被清理", () => {
    const { sessions } = shrinkSessionVariants([makeSession()]);
    const context = sessions[0].mask?.context?.[0];
    expect(context?.content).toBe("上下文选中的那份");
    expect(context?.variants).toBeUndefined();
  });

  test("原对象不被修改（纯函数）", () => {
    const session = makeSession();
    shrinkSessionVariants([session]);
    expect(session.messages[0].variants).toHaveLength(3);
  });

  test("候选被手动编辑过时以选中的那份为准写回正文", () => {
    const session = makeSession();
    // 正文与选中的候选不一致（历史脏数据）
    session.messages[0].content = "脏正文";
    const { sessions } = shrinkSessionVariants([session]);
    expect(sessions[0].messages[0].content).toBe("第二版答案");
  });

  test("空列表安全", () => {
    const { sessions, report } = shrinkSessionVariants([]);
    expect(sessions).toEqual([]);
    expect(report).toEqual({ messages: 0, removed: 0, bytesSaved: 0 });
  });
});
