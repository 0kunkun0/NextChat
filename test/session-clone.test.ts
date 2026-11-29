import {
  DUPLICATE_TOPIC_SUFFIX,
  cloneSessionAsCopy,
} from "../app/utils/session-clone";
import type { ChatSession } from "../app/store/chat";

/**
 * 「复制整个会话」：一条会话要多条线复用时用。
 *
 * 关键点：
 *   - 会话 id 和**每条消息 id** 都换新（流式回调 / 知识库引用 / 候选回复切换都靠 id）；
 *   - 深拷贝：改副本不影响原会话；
 *   - 原会话正在生成时，副本不能继承 streaming，否则气泡会「死在生成中」。
 */
function makeSession(): ChatSession {
  return {
    id: "s1",
    topic: "网络模块调试",
    lastUpdate: 1000,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "setTimeout 怎么设置",
        date: "2026/1/1 00:00:00",
      },
      {
        id: "m2",
        role: "assistant",
        content: "用 setTimeout(fn, ms)",
        date: "2026/1/1 00:00:01",
        streaming: true,
        isComplete: false,
        candidates: ["答案 A", "答案 B"],
      },
    ],
    mask: {
      context: [
        {
          id: "c1",
          role: "system",
          content: "你是助手",
          date: "2026/1/1 00:00:00",
        },
      ],
    },
    knowledge: { enabled: true, sectionIds: ["k1", "k2"] },
    stat: { tokenCount: 12, wordCount: 3, charCount: 20 },
  } as any;
}

describe("cloneSessionAsCopy", () => {
  test("生成新的会话 id 与消息 id（不与原会话冲突）", () => {
    let seq = 0;
    const copy = cloneSessionAsCopy(makeSession(), {
      idFactory: () => `new-${seq++}`,
    });

    expect(copy.id).toBe("new-0");
    expect(copy.messages.map((m) => m.id)).toEqual(["new-1", "new-2"]);
    expect(copy.mask.context.map((m) => m.id)).toEqual(["new-3"]);

    const originalIds = new Set(["s1", "m1", "m2", "c1"]);
    copy.messages.forEach((m) => expect(originalIds.has(m.id)).toBe(false));
  });

  test("深拷贝：改副本不影响原会话", () => {
    const session = makeSession();
    const copy = cloneSessionAsCopy(session);

    copy.messages[0].content = "改掉";
    (copy.messages[1] as any).candidates.push("答案 C");
    copy.knowledge!.sectionIds!.push("k3");

    expect(session.messages[0].content).toBe("setTimeout 怎么设置");
    expect((session.messages[1] as any).candidates).toEqual([
      "答案 A",
      "答案 B",
    ]);
    expect(session.knowledge!.sectionIds).toEqual(["k1", "k2"]);
  });

  test("副本不继承 streaming（避免死在生成中）", () => {
    const copy = cloneSessionAsCopy(makeSession());
    expect(copy.messages[1].streaming).toBeUndefined();
    // 原会话的 streaming 标记不动
    expect(makeSession().messages[1].streaming).toBe(true);
  });

  test("标题加后缀，空标题保持为空", () => {
    expect(cloneSessionAsCopy(makeSession()).topic).toBe(
      `网络模块调试${DUPLICATE_TOPIC_SUFFIX}`,
    );

    const empty = makeSession();
    empty.topic = "";
    expect(cloneSessionAsCopy(empty).topic).toBe("");
  });

  test("消息数、上下文、知识库选择都保留", () => {
    const copy = cloneSessionAsCopy(makeSession(), { now: 2000 });
    expect(copy.messages).toHaveLength(2);
    expect(copy.messages[0].content).toBe("setTimeout 怎么设置");
    expect(copy.mask.context).toHaveLength(1);
    expect(copy.knowledge).toEqual({
      enabled: true,
      sectionIds: ["k1", "k2"],
    });
    expect(copy.lastUpdate).toBe(2000);
  });
});
