import { create } from "zustand";

import {
  clearKnowledge,
  getDocContent,
  importDoc,
  listDocs,
  loadAllChunks,
  removeDoc,
  type DocMeta,
} from "../utils/knowledge/store";
import {
  buildIndex,
  formatInjection,
  PINNED_BUDGET_TOKENS,
  pinnedHits,
  search,
  type KnowledgeChunk,
  type KnowledgeIndex,
  type SearchHit,
} from "../utils/knowledge/retrieval";
import { tokenizeQuery } from "../utils/knowledge/tokenize";
import { applyDocGroups as persistDocGroups } from "../utils/knowledge/store";
import { showToast } from "../components/ui-lib";
import { downloadAs } from "../utils";
import Locale from "../locales";

/**
 * 知识库状态。
 *
 * 数据本身存在 IndexedDB（见 utils/knowledge/store），这里只放内存里的
 * 文档列表和检索索引；索引在文档变化后重建一次并缓存。
 */

type KnowledgeState = {
  docs: DocMeta[];
  loading: boolean;
  importing: boolean;
  /** 索引缓存 */
  index: KnowledgeIndex | null;
  /** 索引对应的文档签名，文档变动时失效 */
  indexSignature: string;
  /**
   * 刷新文档列表（必要时重建检索索引）。
   * @param options.rebuildIndex false 时只更新文档列表，索引留到第一次检索再建
   */
  refresh: (options?: { rebuildIndex?: boolean }) => Promise<void>;
  importFiles: (files: File[]) => Promise<{ imported: number; chunks: number }>;
  /** 给一批文档设置分组，返回实际改动数 */
  setGroup: (
    ids: string[],
    group: string | null | undefined,
  ) => Promise<number>;
  /** 一次应用多组分组变更（改组名时避免重建两次索引） */
  applyGroups: (
    changes: Array<{ ids: string[]; group: string | null | undefined }>,
  ) => Promise<number>;
  remove: (id: string) => Promise<void>;
  clear: () => Promise<void>;
  /** 下载某份文档的原始 Markdown */
  downloadDoc: (id: string, name: string) => Promise<void>;
  /** 检索并返回注入文本与命中详情 */
  retrieve: (
    query: string,
    options?: SearchOptions,
  ) => Promise<KnowledgeResult>;
  /** 只注入手动勾选的片段（不做检索） */
  retrievePinned: (
    sectionIds: string[],
    options?: SearchOptions,
  ) => Promise<KnowledgeResult>;
  /** 列出所有片段，供「选择知识库片段」弹窗使用 */
  listSections: () => Promise<KnowledgeChunk[]>;
};

export type SearchOptions = {
  budgetTokens?: number;
  candidates?: number;
  minChars?: number;
  /** 单节最多占多少 token（默认 40k；手动勾选时会放到和预算一样大） */
  maxSectionTokens?: number;
  /** 只在这些分组里检索（空 = 全部） */
  groups?: string[];
};

export type KnowledgeDebug = {
  /** 知识库里有多少文档 / 多少节 */
  docs: number;
  chunks: number;
  /** 查询被切成了哪些 token（排查“为什么没命中”） */
  queryTokens: string[];
  /** 为空的原因 */
  reason?: "empty-query" | "no-docs" | "no-match";
  /** 是否靠“去掉最小字数限制”的兜底才命中 */
  usedFallback?: boolean;
  /** 本次用的是手动勾选的片段还是自动检索 */
  mode?: "pinned" | "search";
  /** 手动勾选的片段里有几个已经不在库里（文档被删/换过） */
  missingPinned?: number;
  /** 手动勾选时：一共选了多少节 */
  requested?: number;
  /** 手动勾选时：实际注入了多少节（受预算限制） */
  injected?: number;
  /** 手动勾选时：因为预算不够被丢掉的节数 */
  dropped?: number;
};

export type KnowledgeResult = {
  hits: SearchHit[];
  text: string;
  tokens: number;
  empty: boolean;
  debug: KnowledgeDebug;
};

const signatureOf = (docs: DocMeta[]) =>
  docs.map((doc) => `${doc.id}:${doc.hash}`).join("|");

let cachedChunks: KnowledgeChunk[] = [];

export const useKnowledgeStore = create<KnowledgeState>((set, get) => ({
  docs: [],
  loading: false,
  importing: false,
  index: null,
  indexSignature: "",

  async refresh(options = {}) {
    const rebuildIndex = options.rebuildIndex !== false;
    set({ loading: true });
    try {
      const docs = await listDocs();
      set({ docs });

      if (!rebuildIndex) {
        /**
         * 只更新列表：把索引标记为失效，等真正检索时再建。
         *
         * 下载流程以前会立刻 loadAllChunks（1.6MB）+ buildIndex（~170ms），
         * 用户只是想拿回聊天记录，没必要在主线程上先算一遍 BM25。
         */
        cachedChunks = [];
        set({ index: null, indexSignature: "" });
        return;
      }

      const signature = signatureOf(docs);
      if (signature !== get().indexSignature) {
        cachedChunks = docs.length > 0 ? await loadAllChunks() : [];
        set({
          index: buildIndex(cachedChunks),
          indexSignature: signature,
        });
      }
    } catch (e) {
      console.error("[Knowledge] refresh failed", e);
    } finally {
      set({ loading: false });
    }
  },

  async importFiles(files) {
    if (files.length === 0) return { imported: 0, chunks: 0 };
    set({ importing: true });
    let imported = 0;
    let chunks = 0;
    try {
      for (const file of files) {
        try {
          const content = await file.text();
          const { doc } = await importDoc(file.name, content);
          imported += 1;
          chunks += doc.chunks;
        } catch (e: any) {
          console.error("[Knowledge] import failed", file.name, e);
          showToast(
            Locale.Settings.Knowledge.ImportFailed(
              file.name,
              String(e?.message ?? e),
            ),
          );
        }
      }
      // 文档变了，索引必须重建
      set({ indexSignature: "" });
      await get().refresh();
      return { imported, chunks };
    } finally {
      set({ importing: false });
    }
  },

  async setGroup(ids, group) {
    return get().applyGroups([{ ids, group }]);
  },

  async applyGroups(changes) {
    const changed = await persistDocGroups(changes);
    if (changed > 0) {
      /**
       * 签名只看 id:hash，改分组不会变签名；但缓存的 chunk 上带着派生出来的
       * group，必须强制重建索引，否则检索还会按旧分组过滤。
       */
      cachedChunks = [];
      set({ indexSignature: "" });
      await get().refresh();
    }
    return changed;
  },

  async remove(id) {
    await removeDoc(id);
    set({ indexSignature: "" });
    await get().refresh();
  },

  async downloadDoc(id, name) {
    const content = await getDocContent(id);
    if (!content) {
      showToast(Locale.Settings.Knowledge.DownloadFailed);
      return;
    }

    // 文件名保留原样；没有扩展名就补 .md
    const filename = /\.[a-z0-9]+$/i.test(name) ? name : `${name}.md`;
    try {
      await downloadAs(content, filename);
    } catch (e) {
      console.warn("[Knowledge] download failed", e);
      showToast(Locale.Settings.Knowledge.DownloadFailed);
    }
  },

  async clear() {
    await clearKnowledge();
    cachedChunks = [];
    set({ index: null, indexSignature: "", docs: [] });
  },

  async retrieve(query, options = {}) {
    const tokens = tokenizeQuery(query);
    const emptyResult = (
      reason: KnowledgeDebug["reason"],
    ): KnowledgeResult => ({
      hits: [],
      text: "",
      tokens: 0,
      empty: true,
      debug: {
        docs: get().docs.length,
        chunks: get().index?.chunks.length ?? 0,
        queryTokens: tokens,
        reason,
      },
    });

    if (!query.trim()) return emptyResult("empty-query");

    if (get().indexSignature === "" || get().index === null) {
      await get().refresh();
    }
    const index = get().index;
    if (!index || index.chunks.length === 0) return emptyResult("no-docs");

    // 严格检索：丢弃小于 minChars 的节（只有标题没有正文的碎片）
    const strict = search(index, query, options);

    /**
     * 兜底：严格检索为空时，去掉 minChars 再来一次。
     *
     * 很多问答型文档的答案是几十个字的短节（比如 FAQ 的一问一答），
     * 按 200 字门槛会被直接过滤掉——用户看到的就是“没有检索到”。
     * 有内容就先用上，别让门槛把结果吞了。
     */
    const loose =
      strict.length === 0
        ? search(index, query, { ...options, minChars: 0, candidates: 8 })
        : [];

    const injected = strict.length > 0 ? strict : loose;
    const result: KnowledgeResult = {
      hits: injected,
      text: formatInjection(injected),
      tokens: injected.reduce((sum, hit) => sum + hit.estTokens, 0),
      empty: injected.length === 0,
      debug: {
        docs: get().docs.length,
        chunks: index.chunks.length,
        queryTokens: tokens,
        reason: injected.length > 0 ? undefined : "no-match",
        usedFallback: strict.length === 0 && loose.length > 0,
        mode: "search",
      },
    };

    if (result.empty) {
      console.warn("[Knowledge] no hit", {
        query,
        tokens: tokens.slice(0, 20),
        docs: result.debug.docs,
        chunks: result.debug.chunks,
      });
    } else if (result.debug.usedFallback) {
      console.info("[Knowledge] matched only after dropping minChars", {
        query,
        hits: injected.length,
      });
    }

    return result;
  },

  async retrievePinned(sectionIds, options = {}) {
    const budget = options.budgetTokens ?? PINNED_BUDGET_TOKENS;
    const tokens: string[] = [];
    const empty = (reason: KnowledgeDebug["reason"]): KnowledgeResult => ({
      hits: [],
      text: "",
      tokens: 0,
      empty: true,
      debug: {
        docs: get().docs.length,
        chunks: get().index?.chunks.length ?? 0,
        queryTokens: tokens,
        reason,
        mode: "pinned",
      },
    });

    if (sectionIds.length === 0) return empty("empty-query");

    if (get().indexSignature === "" || get().index === null) {
      await get().refresh();
    }
    const index = get().index;
    if (!index || index.chunks.length === 0) return empty("no-docs");

    const byId = new Map(index.chunks.map((chunk) => [chunk.id, chunk]));
    const picked = sectionIds
      .map((id) => byId.get(id))
      .filter((chunk): chunk is KnowledgeChunk => !!chunk);

    // 文档被删/重新导入后，旧 id 会失效——把缺口报出来，方便界面提示
    const missingPinned = sectionIds.length - picked.length;

    const chunksInOrder = picked.slice();
    const hits = pinnedHits(chunksInOrder, {
      ...options,
      budgetTokens: budget,
      /**
       * 单节上限也跟着预算走：默认 40k 会把一个特别长的章节悄悄截断，
       * 手动勾选时既然预算已经放大，就别再按 40k 切了。
       */
      maxSectionTokens: options.maxSectionTokens ?? budget,
    });

    // 预算还是不够时，把「选了多少 / 实际注入多少」都报出去
    const dropped = picked.length - hits.length;

    return {
      hits,
      text: formatInjection(hits),
      tokens: hits.reduce((sum, hit) => sum + hit.estTokens, 0),
      empty: hits.length === 0,
      debug: {
        docs: get().docs.length,
        chunks: index.chunks.length,
        queryTokens: tokens,
        reason: hits.length === 0 ? "no-match" : undefined,
        mode: "pinned",
        missingPinned,
        requested: sectionIds.length,
        injected: hits.length,
        dropped,
      },
    };
  },

  async listSections() {
    if (get().indexSignature === "" || get().index === null) {
      await get().refresh();
    }
    return get().index?.chunks ?? [];
  },
}));

/** 供测试 / 调试：直接拿当前索引里的分块数 */
export function getIndexedChunkCount() {
  return cachedChunks.length;
}
