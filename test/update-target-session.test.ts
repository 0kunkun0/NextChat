import { useChatStore } from "../app/store/chat";
import {
  createSessionJsonCache,
  serializeWithSessionCache,
} from "../app/utils/serialize-sessions";

/**
 * updateTargetSession 必须换掉会话对象引用：
 * serializeWithSessionCache 按会话对象引用缓存 JSON，原地改会让当前会话
 * 一直命中旧快照 —— 新对话生成时内容既不落盘、缓存也不更新。
 */
describe("updateTargetSession 会话引用", () => {
  test("更新后会话对象引用变化，序列化结果反映最新内容", () => {
    const session = {
      id: "s1",
      topic: "t",
      messages: [{ id: "m1", role: "user", content: "hi", date: "" }],
      mask: {},
      stat: { tokenCount: 0, wordCount: 0, charCount: 0 },
      lastUpdate: 1,
      lastSummarizeIndex: 0,
      memoryPrompt: "",
    } as any;
    useChatStore.setState({
      sessions: [session],
      currentSessionIndex: 0,
    } as any);

    const cache = createSessionJsonCache();
    const first = serializeWithSessionCache(
      { sessions: useChatStore.getState().sessions },
      cache,
    );
    expect(JSON.parse(first!).sessions[0].messages).toHaveLength(1);

    useChatStore
      .getState()
      .updateTargetSession(session, (s) => {
        s.messages = s.messages.concat([
          { id: "m2", role: "assistant", content: "hello", date: "" },
        ]);
      });

    const updated = useChatStore.getState().sessions[0];
    expect(updated).not.toBe(session);

    const second = serializeWithSessionCache(
      { sessions: useChatStore.getState().sessions },
      cache,
    );
    expect(JSON.parse(second!).sessions[0].messages).toHaveLength(2);
    expect(JSON.parse(second!).sessions[0].messages[1].content).toBe("hello");
  });
});
