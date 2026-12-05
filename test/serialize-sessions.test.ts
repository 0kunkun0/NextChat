import {
  createSessionJsonCache,
  SESSION_CACHE_MAX_CHARS,
  serializeWithSessionCache,
} from "../app/utils/serialize-sessions";

/**
 * 聊天 store 的序列化优化：只重新序列化「变了的那条会话」。
 *
 * 关键是**输出必须和 JSON.stringify 完全一致**（存储格式不变、不用迁移），
 * 只是在内部按会话对象引用缓存 JSON。
 */

function makeStore(sessions: any[], extra: Record<string, any> = {}) {
  return {
    sessions,
    currentSessionIndex: 0,
    lastUpdateTime: 1,
    ...extra,
  };
}

function session(id: string, messages: string[]) {
  return {
    id,
    topic: id,
    messages: messages.map((content, index) => ({
      id: `${id}-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      content,
      date: "",
    })),
  };
}

describe("serializeWithSessionCache", () => {
  test("输出和 JSON.stringify 等价（格式不变）", () => {
    const cache = createSessionJsonCache();
    const value = makeStore(
      [session("a", ["hi", "hello"]), session("b", ["x"])],
      { extra: { nested: [1, 2, 3] } },
    );

    const text = serializeWithSessionCache(value, cache);
    expect(text).not.toBeNull();
    expect(JSON.parse(text as string)).toEqual(value);
  });

  test("只有变化的会话会重新序列化", () => {
    const cache = createSessionJsonCache();
    const first = session("a", ["hi", "hello"]);
    const second = session("b", ["x"]);

    serializeWithSessionCache(makeStore([first, second]), cache);

    const firstJson = cache.entries.get(first);
    const secondJson = cache.entries.get(second);
    expect(firstJson).toBeDefined();
    expect(secondJson).toBeDefined();

    // 换掉第一条会话（模拟改消息），第二条引用不变 → 复用缓存
    const changed = session("a", ["hi", "hello", "又一条"]);
    serializeWithSessionCache(makeStore([changed, second]), cache);

    expect(cache.entries.get(changed)).toBeDefined();
    expect(cache.entries.get(second)).toBe(secondJson);
    expect(cache.entries.get(changed)).not.toBe(firstJson);
  });

  test("消息内容里带占位符样式的字符串也不会被替换坏", () => {
    const cache = createSessionJsonCache();
    const tricky = session("tricky", ['"__nextchat_session__abc_0__"']);
    const text = serializeWithSessionCache(makeStore([tricky]), cache);

    expect(JSON.parse(text as string)).toEqual(makeStore([tricky]));
  });

  test("缓存超过上限会清空，结果依然正确", () => {
    const cache = createSessionJsonCache();
    cache.chars = SESSION_CACHE_MAX_CHARS + 1;

    const value = makeStore([session("a", ["hi"])]);
    const text = serializeWithSessionCache(value, cache);

    expect(JSON.parse(text as string)).toEqual(value);
    expect(cache.chars).toBeLessThan(SESSION_CACHE_MAX_CHARS);
  });

  test("不是聊天 store（没有 sessions 数组）返回 null，调用方退回普通 stringify", () => {
    const cache = createSessionJsonCache();
    expect(serializeWithSessionCache({ foo: 1 }, cache)).toBeNull();
    expect(serializeWithSessionCache(null, cache)).toBeNull();
    expect(serializeWithSessionCache({ sessions: [null] }, cache)).toBeNull();
  });

  test("空会话列表也能正常序列化", () => {
    const cache = createSessionJsonCache();
    const text = serializeWithSessionCache(makeStore([]), cache);
    expect(JSON.parse(text as string)).toEqual(makeStore([]));
  });
});
