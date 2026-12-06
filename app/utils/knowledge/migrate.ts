import { isSectionOfDoc } from "./ids";

/**
 * 把「老格式」的勾选片段 id 升级成新的内容哈希 id。
 *
 * 背景：片段 id 以前是 `<docId>-<序号>`，现在是 `<docId>-<内容哈希>`。
 * 文档重新导入后（内容没变）切片顺序保持原样，只是 id 换了个写法，
 * 所以老 id `doc-3` 仍然能按「这份文档的第 3 节」精确对应到新 id。
 *
 * 这样用户升级后不用手动重选 —— 否则界面会显示「N 节已失效」。
 * 只有真的对不上（文档被删、内容改过导致切片数变化）的才会被丢掉。
 *
 * @param pinned 会话里勾选的片段 id
 * @param sections 当前知识库的全部片段（顺序 = 文档顺序 + 文档内顺序）
 */
export function migrateLegacySectionIds(
  pinned: string[],
  sections: Array<{ id: string; docId?: string }>,
): { ids: string[]; migrated: number; dropped: number } {
  const currentIds = new Set(sections.map((section) => section.id));

  // docId → 该文档当前按顺序排列的片段 id
  const byDoc = new Map<string, string[]>();
  for (const section of sections) {
    if (!section.docId) continue;
    const list = byDoc.get(section.docId) ?? [];
    list.push(section.id);
    byDoc.set(section.docId, list);
  }

  const result: string[] = [];
  const seen = new Set<string>();
  let migrated = 0;
  let dropped = 0;

  for (const id of pinned) {
    // 已经有效的（新旧格式都算）
    if (currentIds.has(id)) {
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
      continue;
    }

    // 老格式：`<docId>-<序号>`，按同一文档里的位置换成新 id
    const legacy = /^(.+)-(\d+)$/.exec(id);
    if (legacy) {
      const [, docId, indexText] = legacy;
      const list = byDoc.get(docId);
      const index = Number(indexText);
      const mapped = list?.[index];
      if (mapped && !seen.has(mapped)) {
        seen.add(mapped);
        result.push(mapped);
        migrated += 1;
        continue;
      }
    }

    dropped += 1;
  }

  return { ids: result, migrated, dropped };
}

/**
 * 判断一批勾选是不是「全是老格式 id」——用来决定要不要提示用户。
 * （新格式的 id 一般是 8 位十六进制后缀。）
 */
export function looksLikeLegacySelection(pinned: string[]): boolean {
  return pinned.some((id) => {
    const match = /^(.+)-(\d+)$/.exec(id);
    if (!match) return false;
    // 新格式也可能有 `-2` 这样的去重后缀，但主体是 8 位十六进制
    return !isSectionOfDoc(id, match[1]);
  });
}
