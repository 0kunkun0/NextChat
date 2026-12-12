/**
 * 知识库分组（tag）的纯逻辑。
 *
 * 一个文档只属于一个分组（字符串标记）。没有分组 / 老数据一律视为 `default`，
 * 界面上按语言显示成「默认」或「Default」。
 *
 * 这里不碰 IndexedDB，方便单测。
 */

export const DEFAULT_KNOWLEDGE_GROUP = "default";

/** 分组名去掉首尾空白；空值归到默认分组 */
export function normalizeKnowledgeGroup(group?: string | null): string {
  const trimmed = (group ?? "").trim();
  return trimmed || DEFAULT_KNOWLEDGE_GROUP;
}

/**
 * 从文档列表里汇总所有分组名，默认分组排在最前面，其余按名称排序。
 * 老文档没有 group 字段时也算在默认分组里。
 */
export function listKnowledgeGroups(
  docs: Array<{ id: string; group?: string }>,
): string[] {
  const groups = new Set<string>();
  for (const doc of docs) groups.add(normalizeKnowledgeGroup(doc.group));
  return [...groups].sort((a, b) => {
    if (a === DEFAULT_KNOWLEDGE_GROUP) return -1;
    if (b === DEFAULT_KNOWLEDGE_GROUP) return 1;
    return a.localeCompare(b);
  });
}

/**
 * 判断一个文档是否属于选中的分组。
 * `selected` 为空表示「不按分组过滤」（全部）。
 */
export function docInGroups(
  doc: { group?: string },
  selected: string[] | undefined,
): boolean {
  if (!selected || selected.length === 0) return true;
  const wanted = new Set(selected.map(normalizeKnowledgeGroup));
  return wanted.has(normalizeKnowledgeGroup(doc.group));
}

/** 会话里保存分组选择前先归一化、去重，避免存进一堆空字符串 */
export function normalizeGroupSelection(groups?: string[]): string[] {
  if (!Array.isArray(groups)) return [];
  return [...new Set(groups.map(normalizeKnowledgeGroup))];
}
