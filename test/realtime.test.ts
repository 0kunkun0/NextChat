import {
  buildRealtimeMessage,
  mergeRealtimeMessages,
  parseCleanupMinutes,
  parseRealtimeMessage,
  partitionByAge,
  stripInlineImages,
  takeMessagesBefore,
  trimMessages,
  MAX_CONTENT_CHARS,
} from "../app/utils/server/realtime";

/** 实时聊天的纯逻辑：消息构造 / 解析 / 合并 / 截断 */
describe("buildRealtimeMessage", () => {
  test("正常文本消息", () => {
    const result = buildRealtimeMessage({ author: "alice", content: "  hi  " });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.message.author).toBe("alice");
    expect(result.message.content).toBe("hi");
    expect(result.message.id).toBeTruthy();
    expect(result.message.createdAt).toBeGreaterThan(0);
  });

  test("空消息被拒绝", () => {
    expect(buildRealtimeMessage({ author: "a", content: "   " }).ok).toBe(
      false,
    );
  });

  test("超长文本被拒绝", () => {
    const result = buildRealtimeMessage({
      author: "a",
      content: "x".repeat(MAX_CONTENT_CHARS + 1),
    });
    expect(result.ok).toBe(false);
  });

  test("只接受 data:image 开头且体积受控的图片", () => {
    const ok = buildRealtimeMessage({
      author: "a",
      content: "",
      images: ["data:image/png;base64,AAA"],
    });
    expect(ok.ok).toBe(true);

    const bad = buildRealtimeMessage({
      author: "a",
      content: "",
      images: ["https://evil.example/x.png"],
    });
    expect(bad.ok).toBe(false);
  });

  test("附件超过 3 个被拒绝", () => {
    const result = buildRealtimeMessage({
      author: "a",
      content: "x",
      images: Array.from({ length: 4 }, () => "data:image/png;base64,AAA"),
    });
    expect(result.ok).toBe(false);
  });
});

describe("parseRealtimeMessage", () => {
  test("能还原消息，脏数据返回 null", () => {
    const message = {
      id: "m1",
      author: "bob",
      content: "hello",
      createdAt: 1000,
      files: [{ id: "f1", name: "a.txt", mime: "text/plain", size: 3 }],
    };
    const parsed = parseRealtimeMessage(JSON.stringify(message));
    expect(parsed).toEqual(message);

    expect(parseRealtimeMessage("not json")).toBeNull();
    expect(parseRealtimeMessage(JSON.stringify({ id: "m1" }))).toBeNull();
  });
});

describe("mergeRealtimeMessages / trimMessages", () => {
  test("按 id 去重并按时间排序", () => {
    const a = { id: "1", author: "a", content: "a", createdAt: 2 };
    const b = { id: "2", author: "b", content: "b", createdAt: 1 };
    const merged = mergeRealtimeMessages([a], [b, a]);
    expect(merged.map((m) => m.id)).toEqual(["2", "1"]);
  });

  test("trime 只保留最近 N 条", () => {
    const messages = Array.from({ length: 5 }, (_, i) => ({
      id: String(i),
      author: "a",
      content: "",
      createdAt: i,
    }));
    expect(trimMessages(messages, 3).map((m) => m.id)).toEqual(["2", "3", "4"]);
  });
});

describe("实时聊天清理", () => {
  test("parseCleanupMinutes 只接受 1 ~ 999999", () => {
    expect(parseCleanupMinutes("30")).toBe(30);
    expect(parseCleanupMinutes(999999)).toBe(999999);
    expect(parseCleanupMinutes("1")).toBe(1);

    expect(parseCleanupMinutes("0")).toBeNull();
    expect(parseCleanupMinutes("1000000")).toBeNull();
    expect(parseCleanupMinutes("abc")).toBeNull();
    expect(parseCleanupMinutes("1.5")).toBeNull();
    expect(parseCleanupMinutes(undefined)).toBeNull();
  });

  test("partitionByAge 按分钟切分", () => {
    const now = 10 * 60 * 1000 + 1000;
    const messages = [
      { id: "old", author: "a", content: "", createdAt: now - 11 * 60 * 1000 },
      { id: "edge", author: "a", content: "", createdAt: now - 10 * 60 * 1000 },
      { id: "new", author: "a", content: "", createdAt: now - 1000 },
    ];

    const { keep, remove } = partitionByAge(messages, 10, now);
    expect(remove.map((m) => m.id)).toEqual(["old"]);
    expect(keep.map((m) => m.id)).toEqual(["edge", "new"]);
  });
});

describe("stripInlineImages / takeMessagesBefore（首屏轻量加载）", () => {
  const message = (id: string, createdAt: number, images: string[] = []) =>
    ({
      id,
      author: "alice",
      content: id,
      images,
      createdAt,
    }) as any;

  test("老消息的内联 base64 图片被剥掉，只留数量", () => {
    const withInline = stripInlineImages(
      message("a", 1, [
        "data:image/png;base64,AAA",
        "data:image/png;base64,BBB",
      ]),
    );
    expect(withInline.images).toEqual([]);
    expect(withInline.hiddenImages).toBe(2);

    // 新消息的 URL 要保留（浏览器自己懒加载）
    const withUrl = stripInlineImages(
      message("b", 2, ["/api/realtime/image/xxx"]),
    );
    expect(withUrl.images).toEqual(["/api/realtime/image/xxx"]);
    expect(withUrl.hiddenImages).toBeUndefined();
  });

  test("混合情况：URL 保留，base64 计数", () => {
    const result = stripInlineImages(
      message("c", 3, ["/api/realtime/image/x", "data:image/png;base64,AAA"]),
    );
    expect(result.images).toEqual(["/api/realtime/image/x"]);
    expect(result.hiddenImages).toBe(1);
  });

  test("没有图片时原样返回（不复制对象）", () => {
    const original = message("d", 4);
    expect(stripInlineImages(original)).toBe(original);
  });

  test("takeMessagesBefore：首屏取最新 N 条，分页取更早的", () => {
    const list = [1, 2, 3, 4, 5, 6].map((n) => message(`m${n}`, n));

    expect(takeMessagesBefore(list, null, 3).map((m) => m.id)).toEqual([
      "m4",
      "m5",
      "m6",
    ]);

    // before=4：只要比 4 早的，取最近 3 条
    expect(takeMessagesBefore(list, 4, 3).map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);

    // 不够时给多少算多少
    expect(takeMessagesBefore(list, 2, 3).map((m) => m.id)).toEqual(["m1"]);
    // 空列表
    expect(takeMessagesBefore([], null, 15)).toEqual([]);
  });
});
