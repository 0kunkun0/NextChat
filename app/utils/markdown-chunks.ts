/**
 * 把长 Markdown 按行切成若干块，供懒渲染使用：
 * 只解析视口附近的块，避免单条超长回复一次性构造几万个 React 节点 / 高亮 span
 * 把低配设备的浏览器撑到 OOM。
 *
 * 切分原则：
 * - 不在围栏代码块（``` / ~~~）内部切开，避免破坏语法；
 * - 优先在空行处切，尽量不把段落 / 列表劈开；
 * - 单个超长代码块不会被强行劈开，独占一块（高亮长度另有上限兜底）。
 */
export function splitMarkdownChunks(
  content: string,
  maxChars: number,
): string[] {
  const limit = Math.max(500, maxChars);
  if (content.length <= limit) return [content];

  const lines = content.split("\n");
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  let fenceChar = "";
  let fenceLen = 0;

  const flush = () => {
    if (current.length > 0) chunks.push(current.join("\n"));
    current = [];
    currentLen = 0;
  };

  for (const line of lines) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceChar) {
      // 关闭围栏：同类字符、长度不少于开围栏
      if (new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`).test(line)) {
        fenceChar = "";
        fenceLen = 0;
      }
    } else if (fenceMatch) {
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      // 开围栏前先收尾上一块，避免把 ``` 挤到上一块末尾
      if (current.length > 0 && currentLen + line.length + 1 > limit) {
        flush();
      }
    }

    const adding = current.length > 0 ? line.length + 1 : line.length;
    if (current.length > 0 && !fenceChar && currentLen + adding > limit) {
      flush();
      // 空行本身不留在块尾，切块后 join 仍有换行分隔
      if (line.trim() === "") continue;
    }
    current.push(line);
    currentLen += adding;
  }
  flush();

  return chunks.length > 0 ? chunks : [content];
}
