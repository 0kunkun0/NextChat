import { splitMarkdownChunks } from "../app/utils/markdown-chunks";

describe("splitMarkdownChunks", () => {
  test("短文本原样返回一块", () => {
    expect(splitMarkdownChunks("hello\nworld", 1000)).toEqual([
      "hello\nworld",
    ]);
    expect(splitMarkdownChunks("", 1000)).toEqual([""]);
  });

  test("长文本按上限分块，拼接后不丢内容", () => {
    const lines = Array.from({ length: 120 }, (_, i) => `第 ${i} 行内容`);
    const content = lines.join("\n");
    const chunks = splitMarkdownChunks(content, 500);

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((c) => c.length <= 500)).toBe(true);
    expect(chunks.join("\n")).toBe(content);
  });

  test("不在围栏代码块内部切开", () => {
    const code = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const content = `开头\n\n\`\`\`js\n${code}\n\`\`\`\n\n结尾`;
    const chunks = splitMarkdownChunks(content, 500);

    const inFence = chunks.map((c) => (c.match(/```/g) ?? []).length);
    // 每个围栏标记都成对落在同一块里，没有孤立的开/闭围栏
    expect(inFence.every((n) => n % 2 === 0)).toBe(true);
    expect(chunks.join("\n")).toBe(content);
  });

  test("波浪号围栏同样受保护", () => {
    const code = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const content = `~~~python\n${code}\n~~~`;
    const chunks = splitMarkdownChunks(content, 500);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toBe(content);
  });
});
