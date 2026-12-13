import { createStore, del, get, set } from "idb-keyval";

import { chunkMarkdown, type ChunkStats } from "./chunker";
import { DEFAULT_KNOWLEDGE_GROUP, normalizeKnowledgeGroup } from "./groups";
import { makeSectionId } from "./ids";
import type { KnowledgeChunk } from "./retrieval";

/**
 * 知识库的本地存储（IndexedDB，不参与云同步）。
 *
 * 结构：
 *   - `knowledge:docs`        → { docs: DocMeta[] }
 *   - `knowledge:doc:<id>`    → { doc: DocMeta, chunks: KnowledgeChunk[] }
 *
 * 一个文档一条记录（最大的文档约 46 万字符），读出来就是完整的检索单元。
 */

const DB_NAME = "nextchat-knowledge";
const STORE_NAME = "knowledge";
const DOCS_KEY = "knowledge:docs";
const docKey = (id: string) => `knowledge:doc:${id}`;

/**
 * 懒创建 IDB store。
 *
 * 不在模块顶层调用 createStore：那会让任何 import 这个模块的环境
 * （单测、SSR）在还没有 indexedDB 的时候直接抛错。
 */
let storeCache: ReturnType<typeof createStore> | null = null;
function db() {
  if (!storeCache) storeCache = createStore(DB_NAME, STORE_NAME);
  return storeCache;
}

export type DocMeta = {
  id: string;
  name: string;
  /** 内容哈希，用于去重（同一个文件重复导入只更新） */
  hash: string;
  chars: number;
  chunks: number;
  importedAt: number;
  /** 分组标记；老数据没有这个字段，读取时统一当作 default */
  group?: string;
};

type DocRecord = {
  doc: DocMeta;
  chunks: KnowledgeChunk[];
  /**
   * 原始 Markdown（导入时保存一份）。
   *
   * 以前只存切片，想导出只能把切片拼起来（切片之间的空行会丢）。
   * 老数据没有这个字段，`getDocContent` 会退回「拼切片」。
   */
  text?: string;
};

/** 简单稳定的字符串哈希（用于文件去重） */
export function hashText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = (h1 ^ code) * 0x01000193;
    h2 = (h2 + code * (i + 1)) >>> 0;
  }
  return `${(h1 >>> 0).toString(16)}${h2.toString(16)}`;
}

function makeDocId(name: string, hash: string) {
  const base = name.replace(/[^\w.-]+/g, "-").slice(0, 40);
  return `${base || "doc"}-${hash.slice(0, 8)}`;
}

/** 列出所有已导入的文档 */
export async function listDocs(): Promise<DocMeta[]> {
  const record = (await get<{ docs: DocMeta[] }>(DOCS_KEY, db())) ?? {
    docs: [],
  };
  return record.docs ?? [];
}

/**
 * 取回文档的原始内容（用于「下载知识库文件」）。
 *
 * 新导入的文档直接返回保存的原文；老数据没有原文时，把切片按行号拼起来 ——
 * 内容完整，只是切片之间可能少一两个空行。
 */
export async function getDocContent(id: string): Promise<string | null> {
  const record = await get<DocRecord>(docKey(id), db());
  if (!record) return null;

  if (typeof record.text === "string" && record.text.length > 0) {
    return record.text;
  }

  const chunks = [...(record.chunks ?? [])].sort(
    (a, b) => a.startLine - b.startLine,
  );
  if (chunks.length === 0) return null;

  return chunks.map((chunk) => chunk.text).join("\n\n");
}

/** 读取所有分块（检索前调用） */
export async function loadAllChunks(): Promise<KnowledgeChunk[]> {
  const docs = await listDocs();
  const groupOf = new Map(
    docs.map((doc) => [doc.id, normalizeKnowledgeGroup(doc.group)]),
  );
  const all: KnowledgeChunk[] = [];
  for (const doc of docs) {
    const record = await get<DocRecord>(docKey(doc.id), db());
    if (!record?.chunks) continue;
    for (const chunk of record.chunks) {
      // 分组从 DocMeta 派生：存切片时不写 group，改分组不用重切文档
      all.push({
        ...chunk,
        group: groupOf.get(doc.id) ?? DEFAULT_KNOWLEDGE_GROUP,
      });
    }
  }
  return all;
}

/** 重新导入文档时累积的「旧片段 id → 新片段 id」映射，等 UI 取走并应用 */
const pendingSelectionRemap: Record<string, string> = {};

/**
 * 取走并清空「旧 id → 新 id」映射。
 *
 * 调用方（知识库设置页）拿到后把它应用到各会话的勾选片段上，
 * 这样重新导入 = 更新，已选章节不会因为 id 变化被清掉。
 */
export function consumeSelectionRemap(): Record<string, string> {
  const copy = { ...pendingSelectionRemap };
  for (const key of Object.keys(pendingSelectionRemap)) {
    delete pendingSelectionRemap[key];
  }
  return copy;
}

/** 导入一个 Markdown 文档；同名同内容会覆盖 */
export async function importDoc(
  name: string,
  content: string,
  options: { level?: number; minChars?: number; maxChars?: number } = {},
): Promise<{ doc: DocMeta; stats: ChunkStats }> {
  const hash = hashText(content);
  /**
   * 同名文档重新导入时沿用原来的 docId。
   *
   * 以前 id 里带内容哈希，重新导入一次（哪怕只改一个字）就会得到全新的 docId，
   * 于是所有片段 id 都变了：会话里勾选的片段、历史消息上的引用集体失效
   * （界面上表现为「选了 96 节却只注入 81 节」）。
   * 现在按文件名复用 id，重新导入只是替换内容。
   */
  const existing = (await listDocs()).find((doc) => doc.name === name);
  const id = existing?.id ?? makeDocId(name, hash);

  // 旧记录（重新导入前）的分块，用来把旧勾选 id 映射到新 id
  const previous = existing
    ? await get<DocRecord>(docKey(existing.id), db())
    : null;

  /**
   * 切分时**不要把过短的章节并进相邻章节**（minChars: 0）。
   *
   * 以前用默认的 minChars=200：一个 50 多字的「### 小节」会被合并到下一个
   * 同级标题里，于是选择片段时第二个标题凭空消失、搜它的内容也会显示在
   * 第一个标题下面。
   *
   * 自动检索仍然会在查询时按 minChars 过滤（见 chat.ts 的 retrieve 参数），
   * 所以这里保留每个标题并不会让检索结果变差，反而能手动精确勾选。
   */
  const { sections, stats } = chunkMarkdown(content, {
    minChars: 0,
    ...options,
  });
  /**
   * 片段 id 用「标题路径哈希」：改内容不影响 id，插入 / 删除章节也不影响
   * 其它章节（老数据的 `<docId>-<序号>` 仍然兼容）。
   */
  const seenIds = new Map<string, number>();
  const chunks: KnowledgeChunk[] = sections.map((section) => {
    const base = makeSectionId(id, section.headingPath, section.text);
    const count = seenIds.get(base) ?? 0;
    seenIds.set(base, count + 1);

    return {
      ...section,
      id: count === 0 ? base : `${base}-${count + 1}`,
      docId: id,
      docName: name,
    };
  });

  /**
   * 重新导入时把旧片段的 id 映射到新 id（按标题路径匹配）。
   *
   * 用户语义上「重新导入 = 更新」：内容改过的章节应当保持勾选，
   * 不应该因为 id 换了就被当成失效片段清掉。
   */
  if (previous?.chunks?.length) {
    const used = new Set<string>();
    for (const oldChunk of previous.chunks) {
      const matched = chunks.find(
        (chunk) =>
          !used.has(chunk.id) && chunk.headingPath === oldChunk.headingPath,
      );
      if (!matched) continue;
      used.add(matched.id);
      if (matched.id !== oldChunk.id) {
        pendingSelectionRemap[oldChunk.id] = matched.id;
      }
    }
  }

  const doc: DocMeta = {
    id,
    name,
    hash,
    chars: stats.chars,
    chunks: chunks.length,
    importedAt: Date.now(),
    /**
     * 重新导入（同名覆盖）时保留原来的分组；否则用户给文档打好的分组
     * 会因为「更新一下文件」被清空、掉回默认组。
     */
    group: normalizeKnowledgeGroup(existing?.group),
  };

  await set(
    docKey(id),
    { doc, chunks, text: content } satisfies DocRecord,
    db(),
  );

  const docs = await listDocs();
  const next = docs.filter((item) => item.id !== id);
  next.push(doc);
  next.sort((a, b) => a.importedAt - b.importedAt);
  await set(DOCS_KEY, { docs: next }, db());

  return { doc, stats };
}

/** 删除一个文档 */
export async function removeDoc(id: string): Promise<void> {
  await del(docKey(id), db());
  const docs = await listDocs();
  await set(DOCS_KEY, { docs: docs.filter((item) => item.id !== id) }, db());
}

/**
 * 给一批文档设置分组（管理界面可多选后批量改）。
 * 只改 `knowledge:docs` 里的元信息，不碰切片 —— 分组不参与切片 id，
 * 所以已勾选的片段不会因为改分组而失效。
 */
export async function setDocsGroup(
  ids: string[],
  group: string | null | undefined,
): Promise<number> {
  return applyDocGroups([{ ids, group }]);
}

/**
 * 一次事务里应用多组分组变更（改组名时会同时「移除的退回默认 + 选中的进新组」）。
 * 一次写盘，调用方只需重建一次索引。
 */
export async function applyDocGroups(
  changes: Array<{ ids: string[]; group: string | null | undefined }>,
): Promise<number> {
  const target = new Map<string, string>();
  for (const change of changes) {
    const g = normalizeKnowledgeGroup(change.group);
    for (const id of change.ids) target.set(id, g);
  }
  if (target.size === 0) return 0;

  const docs = await listDocs();
  let changed = 0;
  const next = docs.map((doc) => {
    const g = target.get(doc.id);
    if (g === undefined || normalizeKnowledgeGroup(doc.group) === g) return doc;
    changed += 1;
    return { ...doc, group: g };
  });

  if (changed === 0) return 0;
  await set(DOCS_KEY, { docs: next }, db());
  return changed;
}

/** 清空整个知识库 */
export async function clearKnowledge(): Promise<void> {
  const docs = await listDocs();
  for (const doc of docs) {
    await del(docKey(doc.id), db());
  }
  await set(DOCS_KEY, { docs: [] }, db());
}

/**
 * 用云同步的 payload 覆盖整个知识库（不做重新切分，保持节与云端一致）。
 * @param payload 文档元信息 + 分块
 */
export async function replaceAllFromSync(payload: {
  docs: DocMeta[];
  chunks: KnowledgeChunk[];
}): Promise<void> {
  await clearKnowledge();

  const byDoc = new Map<string, KnowledgeChunk[]>();
  for (const chunk of payload.chunks) {
    const list = byDoc.get(chunk.docId) ?? [];
    list.push(chunk);
    byDoc.set(chunk.docId, list);
  }

  for (const doc of payload.docs) {
    await set(
      docKey(doc.id),
      { doc, chunks: byDoc.get(doc.id) ?? [] } satisfies DocRecord,
      db(),
    );
  }

  await set(DOCS_KEY, { docs: payload.docs }, db());
}
