/**
 * 知识库片段 id 的规则（稳定 id）。
 *
 * 以前是 `<docId>-<序号>`：文档重新导入 / 内容微调后切片数量变化，
 * 序号整体平移，会话里勾选的 id 就会指向**别的章节** —— 表现为
 * 「过一段时间勾选里多出来几个没选过的、又少了几个选过的」。
 *
 * 现在改成 `<docId>-<标题路径哈希>`：**只看标题路径**，不看正文。
 *   - 章节内容改了（补一段说明、改几个字）→ id 不变，勾选保留；
 *   - 章节标题改名 / 标题被删掉 → id 变化（这是对的，那一节已经不是原来那节）；
 *   - 在文档中间插入 / 删除章节 → 其它章节 id 不受影响。
 * 同一文档里出现相同标题路径时，由调用方加 `-2`、`-3` 区分。
 *
 * 老数据仍然是 `<docId>-<序号>` 或早期的 `<docId>-<内容哈希>`，两种都要能识别，
 * 重新导入时由 store 负责把旧勾选映射到新 id（见 consumeSelectionRemap）。
 */

/** 32 位 FNV-1a，输出 8 位小写十六进制 */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * 一节的稳定指纹：**只用标题路径**。
 *
 * 第二个参数保留（老调用方 / 测试仍在传正文），但已不参与哈希 ——
 * 内容是“同一节的更新”，改内容不该让勾选失效。
 */
export function sectionHash(headingPath: string, _text?: string): string {
  return fnv1a(headingPath);
}

/** 生成稳定 id（同一文档里重复的节由调用方加后缀） */
export function makeSectionId(
  docId: string,
  headingPath: string,
  _text?: string,
): string {
  return `${docId}-${sectionHash(headingPath)}`;
}

/**
 * 这个片段 id 是否属于某个文档。
 *
 * 兼容两种格式：
 *   - 老：`<docId>-<序号>`（纯数字）
 *   - 新：`<docId>-<8 位十六进制>`（可能有 `-2` 去重后缀）
 *
 * 文档名本身可能带 `-`（`ikun-README-md-ab12cd34`），所以只按「前缀 + 合法后缀」判断。
 */
export function isSectionOfDoc(sectionId: string, docId: string): boolean {
  if (!sectionId || !docId) return false;
  const prefix = `${docId}-`;
  if (!sectionId.startsWith(prefix)) return false;

  const rest = sectionId.slice(prefix.length);
  return /^\d+$/.test(rest) || /^[0-9a-f]{8}(-\d+)?$/.test(rest);
}
