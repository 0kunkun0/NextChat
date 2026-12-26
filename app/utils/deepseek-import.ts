import { strFromU8, unzipSync } from "fflate";

import {
  createMessage,
  type ChatMessage,
  type ChatSession,
} from "../store/chat";
import { createEmptyMask } from "../store/mask";
import { estimateTokenLength } from "../utils/token";

/**
 * 从 DeepSeek 官网导出的会话压缩包（`deepseek_data-*.zip`）导入到本地会话。
 *
 * 导出结构（export_format_version = 3）：
 *   manifest.json              { export_format_version }
 *   chat_session_index.json    [{ id, inserted_at, updated_at, ... }]
 *   chat_sessions/{id}.json    { title, current_message_id, messages: [...] }
 *   chat_sessions/{id}_files/  图片等附件（这里只记录文件名，不导入二进制）
 *
 * 每个 message 是一条消息树节点，`current_message_id` 决定导入哪条分支
 * （缺失时取 id 最大的叶子）。fragment 类型：
 *   REQUEST / RESPONSE / THINK / TEMPLATE_RESPONSE / TOOL_SEARCH / TOOL_OPEN /
 *   TOOL_FIND / READ_LINK / TOOL_IMAGE_SEARCH / PARTIAL_FILE_READ / TIP / FILE
 *
 * 映射成 NextChat 的 `ChatSession`：
 *   - USER 消息 → role: "user"，多个 REQUEST 用换行连接，附件列成一行
 *   - ASSISTANT → role: "assistant"，THINK 用引用块、搜索/打开网页用链接行
 *   - 被撤回 / 未完成 / 模板回复 → 标记 isError（渲染成错误行，不进模型上下文）
 */

export const SUPPORTED_EXPORT_FORMAT_VERSION = 3;
/** 浏览器里一次性解压的内存上限 */
export const MAX_IMPORT_BYTES = 128 * 1024 * 1024;

const MANIFEST_ENTRY = "manifest.json";
const INDEX_ENTRY = "chat_session_index.json";

export type DeepseekFragment = { type: string } & Record<string, any>;

export interface DeepseekMessage {
  id: number;
  parent_id: number | null;
  role: "USER" | "ASSISTANT";
  status: string;
  inserted_at: string;
  fragments: DeepseekFragment[];
}

export interface DeepseekConversationFile {
  id: string;
  title: string | null;
  current_message_id?: number | null;
  inserted_at: string;
  messages: DeepseekMessage[];
}

export interface SkippedConversation {
  id: string;
  title: string | null;
  reason: string;
}

export interface ImportedConversation {
  /** 导出里的会话 id */
  exportId: string;
  title: string;
  session: ChatSession;
  /** 导出索引里是否置顶 */
  pinned: boolean;
  /** 导出索引里的更新时间（毫秒），用来排序 */
  updatedAt: number;
  /** 消息条数，选会话时给用户看的参考 */
  messageCount: number;
}

export interface DeepseekImportResult {
  imported: ImportedConversation[];
  skipped: SkippedConversation[];
}

/** 导入时的可选项 */
export interface DeepseekImportOptions {
  /** 是否把 THINK 片段写成引用块（默认 true） */
  includeThinking?: boolean;
  /** 是否把联网搜索 / 打开网页的记录写成链接行（默认 true） */
  includeWeb?: boolean;
  /** id 生成器（测试里可以固定） */
  createId?: () => string;
}

const defaultCreateId = () =>
  `dsi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * 读压缩包 / JSON 并解析出所有可导入的会话。
 *
 * 支持两种导出：
 *   1. **新版压缩包**（`deepseek_data-*.zip`，manifest v3）：manifest.json +
 *      chat_session_index.json + chat_sessions/{id}.json；
 *   2. **老版本导出**（导出的 `conversations.json` 数组，也可以直接选这个 JSON）：
 *      [{ id, title, inserted_at, updated_at, mapping: { ... } }]，
 *      mapping 是消息树，节点 message.fragments 里是 REQUEST / RESPONSE / THINK。
 */
export function parseDeepseekExport(
  bytes: Uint8Array,
  options: DeepseekImportOptions = {},
): DeepseekImportResult {
  if (bytes.length > MAX_IMPORT_BYTES) {
    throw new Error("too-large");
  }

  // 1) 纯 JSON：老版本导出解压后的 conversations.json（或单个会话对象）
  if (!isZip(bytes)) {
    const json = parseJsonBytes(bytes);
    if (json === undefined) throw new Error("unreadable-archive");
    return parseLegacyJson(json, options);
  }

  // 2) 压缩包：新版有 manifest，老版本可能只有 conversations.json
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error("unreadable-archive");
  }

  if (!files[MANIFEST_ENTRY]) {
    const legacyRaw = findEntry(files, "conversations.json");
    if (!legacyRaw) throw new Error("missing-manifest");
    const json = parseJsonBytes(legacyRaw);
    if (json === undefined) throw new Error("missing-manifest");
    return parseLegacyJson(json, options);
  }

  return parseV3Archive(files, options);
}

/** zip 的魔数：PK\x03\x04 */
function isZip(bytes: Uint8Array): boolean {
  return (
    bytes.length > 3 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

function parseJsonBytes(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(strFromU8(bytes));
  } catch {
    return undefined;
  }
}

/** 老版本压缩包里 conversations.json 可能在子目录 */
function findEntry(
  files: Record<string, Uint8Array>,
  name: string,
): Uint8Array | undefined {
  if (files[name]) return files[name];
  const key = Object.keys(files).find((item) => item.endsWith(`/${name}`));
  return key ? files[key] : undefined;
}

/** 新版导出（manifest v3） */
function parseV3Archive(
  files: Record<string, Uint8Array>,
  options: DeepseekImportOptions,
): DeepseekImportResult {
  // manifest.json：只认 v3
  const manifestRaw = files[MANIFEST_ENTRY];
  if (!manifestRaw) throw new Error("missing-manifest");
  let manifest: any;
  try {
    manifest = JSON.parse(strFromU8(manifestRaw));
  } catch {
    throw new Error("missing-manifest");
  }
  if (
    Number(manifest?.export_format_version) !== SUPPORTED_EXPORT_FORMAT_VERSION
  ) {
    throw new Error("unsupported-version");
  }

  // chat_session_index.json：决定导入顺序（最近更新的在前）
  const indexRaw = files[INDEX_ENTRY];
  if (!indexRaw) throw new Error("missing-index");
  let index: any[];
  try {
    const parsed = JSON.parse(strFromU8(indexRaw));
    index = Array.isArray(parsed) ? parsed : [];
  } catch {
    throw new Error("missing-index");
  }

  const imported: ImportedConversation[] = [];
  const skipped: SkippedConversation[] = [];
  const seen = new Set<string>();

  for (const row of index) {
    const id = typeof row?.id === "string" ? row.id : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const entryName = `chat_sessions/${id}.json`;
    const raw = files[entryName];
    if (!raw) {
      skipped.push({ id, title: null, reason: "missing conversation file" });
      continue;
    }

    let file: DeepseekConversationFile;
    try {
      file = JSON.parse(strFromU8(raw));
    } catch {
      skipped.push({ id, title: null, reason: "invalid conversation json" });
      continue;
    }

    try {
      const title = normalizeTitle(file.title) ?? "未命名会话";
      const session = toChatSession(file, title, options);
      imported.push({
        exportId: id,
        title,
        session,
        pinned: row?.pinned === true,
        // 索引里的 updated_at 是 RFC3339；解析失败就退回会话自身的更新时间
        updatedAt: parseTimeOr(row?.updated_at, session.lastUpdate),
        messageCount: session.messages.length,
      });
    } catch (e: any) {
      skipped.push({
        id,
        title: normalizeTitle(file?.title),
        reason: String(e?.message ?? e),
      });
    }
  }

  return finishImport(imported, skipped);
}

/**
 * 老版本导出的 `conversations.json`：
 * [{ id, title, inserted_at, updated_at, mapping: { root: {...}, "1": {...} } }]
 */
export function parseLegacyJson(
  data: unknown,
  options: DeepseekImportOptions = {},
): DeepseekImportResult {
  const list = toLegacyList(data);
  if (list.length === 0) throw new Error("no-conversations");

  const imported: ImportedConversation[] = [];
  const skipped: SkippedConversation[] = [];

  list.forEach((conversation, index) => {
    const exportId =
      typeof conversation?.id === "string"
        ? conversation.id
        : `legacy-${index + 1}`;

    try {
      const file = legacyToConversationFile(conversation, index);
      const title = normalizeTitle(conversation?.title) ?? "未命名会话";
      const session = toChatSession(file, title, options);

      imported.push({
        exportId,
        title,
        session,
        pinned: false,
        updatedAt: parseTimeOr(conversation?.updated_at, session.lastUpdate),
        messageCount: session.messages.length,
      });
    } catch (e: any) {
      skipped.push({
        id: exportId,
        title: normalizeTitle(conversation?.title),
        reason: String(e?.message ?? e),
      });
    }
  });

  return finishImport(imported, skipped);
}

function toLegacyList(data: unknown): DeepseekLegacyConversation[] {
  if (Array.isArray(data)) return data as DeepseekLegacyConversation[];
  if (data && typeof data === "object") {
    const record = data as any;
    if (Array.isArray(record.conversations)) {
      return record.conversations as DeepseekLegacyConversation[];
    }
    if (record.mapping) return [record as DeepseekLegacyConversation];
  }
  return [];
}

function finishImport(
  imported: ImportedConversation[],
  skipped: SkippedConversation[],
): DeepseekImportResult {
  // 置顶的排最前面，其余按更新时间倒序：导入弹窗里就是这个顺序
  imported.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  return { imported, skipped };
}

/** 老版本会话的原始结构（只列用到的字段） */
export interface DeepseekLegacyConversation {
  id?: string;
  title?: string | null;
  inserted_at?: string;
  updated_at?: string;
  mapping?: Record<
    string,
    {
      id?: string;
      parent?: string | null;
      children?: string[];
      message?: {
        files?: { id?: string; file_name?: string }[];
        model?: string;
        inserted_at?: string;
        fragments?: { type?: string; content?: string }[];
      } | null;
    }
  >;
}

/**
 * 老版本会话 → 内部统一的 `DeepseekConversationFile`。
 *
 * 消息树里同一层可能有多条分支（重新生成的回答）：取**最后一个子节点**，
 * 也就是站点上默认展示的最新那条。
 */
export function legacyToConversationFile(
  conversation: DeepseekLegacyConversation,
  index = 0,
): DeepseekConversationFile {
  const mapping = conversation?.mapping ?? {};
  const chain = legacyMessageChain(mapping);

  const messages: DeepseekMessage[] = [];
  chain.forEach((entry) => {
    const source = entry.message ?? {};
    const fragments: DeepseekFragment[] = Array.isArray(source.fragments)
      ? source.fragments.map((fragment: { type?: string }) => ({ ...fragment }))
      : [];

    // 老版本的附件挂在 message.files 上，转成 FILE 片段复用现有逻辑
    if (Array.isArray(source.files) && source.files.length > 0) {
      fragments.push({
        type: "FILE",
        files: source.files.map((file: { file_name?: string }) => ({
          file_name: String(file?.file_name ?? "file"),
        })),
      });
    }

    if (fragments.length === 0) return;

    const isUser = fragments.some((fragment) => fragment.type === "REQUEST");
    // 用「已入列的消息数」生成连续 id：老版导出里常有「无 fragments」的
    // 节点（系统消息 / 被撤回 / 工具占位）被跳过，此时不能拿 position 当下标，
    // 否则 parent_id 会指向一个根本没入列的消息，selectBranch 回溯时抛
    // 「missing parent」，整条会话导入失败（表现为导入后被截断/丢失）。
    const id = messages.length + 1;
    messages.push({
      id,
      parent_id:
        messages.length === 0 ? null : messages[messages.length - 1].id,
      role: isUser ? "USER" : "ASSISTANT",
      status: "FINISHED",
      inserted_at:
        source.inserted_at ??
        conversation?.inserted_at ??
        new Date().toISOString(),
      fragments,
    });
  });

  if (messages.length === 0) throw new Error("conversation has no messages");

  return {
    id: conversation?.id ?? `legacy-${index + 1}`,
    title: conversation?.title ?? null,
    current_message_id: messages[messages.length - 1].id,
    inserted_at: conversation?.inserted_at ?? "",
    messages,
  };
}

/** 从根节点沿「最深分支」往下走，得到一条线性的消息链 */
function legacyMessageChain(
  mapping: DeepseekLegacyConversation["mapping"],
): Array<{ key: string; message: any }> {
  const nodes = mapping ?? {};
  const entries = Object.entries(nodes);
  if (entries.length === 0) return [];

  // 根：parent 为 null / 没有 parent；找不到就用 id 为 root 的节点
  const rootEntry =
    entries.find(([, node]) => node?.parent === null) ??
    entries.find(([key, node]) => key === "root" || node?.id === "root") ??
    entries[0];

  // 预计算每个节点到最深叶子的「消息数」（含自己）。
  //
  // 老版导出是一棵「重新生成产生大量分支」的树：同一个提问可能有几十个
  // RESPONSE 子节点，其中大多数是死胡同（用户重新生成后没再继续），只有
  // 一条通往后面更长的对话。选分支必须挑「聊得最久」的那条，而不是
  // 「最后插入」的——后者会选到用户后来回头重新生成、但没再继续的孤立回复，
  // 把整条对话在中间截断（几十条变成十几条）。
  const depthCache = new Map<string, number>();
  const depthOf = (key: string, seen: Set<string>): number => {
    const cached = depthCache.get(key);
    if (cached !== undefined) return cached;
    if (seen.has(key)) return 0;
    seen.add(key);

    const nodeChildren = nodes[key]?.children;
    const children = (Array.isArray(nodeChildren) ? nodeChildren : []).filter(
      (child: string) => !!nodes[child],
    );

    let best = 0;
    for (const child of children) {
      const next = new Set(seen);
      best = Math.max(best, 1 + depthOf(child, next));
    }
    seen.delete(key);

    const depth = children.length === 0 ? 1 : best;
    depthCache.set(key, depth);
    return depth;
  };

  const chain: Array<{ key: string; message: any }> = [];
  const visited = new Set<string>();
  let cursor: [string, any] | undefined = rootEntry;

  while (cursor && !visited.has(cursor[0])) {
    visited.add(cursor[0]);
    if (chain.length > entries.length + 1) break;

    const [key, node] = cursor;
    if (node?.message) chain.push({ key, message: node.message });

    // 子节点：优先用 children 数组；再补上 parent 指向自己的节点
    // （导出的 children 有时没更新，靠 parent 兜底更稳）
    const currentKey: string = key;
    const declared: string[] = Array.isArray(node?.children)
      ? node.children.filter((child: string) => !!nodes[child])
      : [];
    const extra = entries
      .filter(([childKey, childNode]) => {
        if (declared.includes(childKey)) return false;
        const parent = childNode?.parent;
        // 老版导出的 parent 可能是数字（内部用数字 id），而 mapping 的键
        // 一定是字符串。用宽松比较，否则会因类型不一致漏掉子节点，
        // 消息链在中间提前截断（后面的消息静默丢失、不报错）。
        return (
          parent !== null &&
          parent !== undefined &&
          String(parent) === String(currentKey)
        );
      })
      .map(([childKey]) => childKey);
    const children: string[] = [...declared, ...extra];
    if (children.length === 0) break;

    // 多个子节点：挑「通往最深叶子」的那条（聊得最久），深度相同时
    // 再按插入时间取最新，避免选到死胡同回复把对话截断
    const nextKey =
      children.length === 1
        ? children[0]
        : [...children].sort((a, b) => {
            const da = depthOf(a, new Set());
            const db = depthOf(b, new Set());
            if (da !== db) return da - db;
            return (
              timeOf(nodes[a]?.message?.inserted_at) -
              timeOf(nodes[b]?.message?.inserted_at)
            );
          })[children.length - 1];
    cursor = [nextKey, nodes[nextKey]];
  }

  return chain;
}

/** 解析时间串；失败时返回兜底值 */
function parseTimeOr(value: unknown, fallback: number): number {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : fallback;
}

/** 把一条导出的会话转成 NextChat 的 ChatSession */
export function toChatSession(
  file: DeepseekConversationFile,
  title: string,
  options: DeepseekImportOptions = {},
): ChatSession {
  const createId = options.createId ?? defaultCreateId;
  const includeThinking = options.includeThinking !== false;
  const includeWeb = options.includeWeb !== false;

  const chain = selectBranch(file);
  const messages: ChatMessage[] = [];
  let turn = 0;

  for (let i = 0; i < chain.length; i++) {
    const user = chain[i];
    if (user.role !== "USER") continue;

    const next = chain[i + 1];
    const reply = next?.role === "ASSISTANT" ? next : undefined;
    if (reply) i++;

    // 整轮被内容过滤撤回了：按源工具的做法整轮跳过
    if (reply?.status === "CONTENT_FILTER") continue;

    turn += 1;
    const userText = describeUserMessage(user);
    const userTime = parseTime(user.inserted_at);
    messages.push(
      createMessage({
        id: createId(),
        role: "user",
        content: userText,
        date: formatDate(userTime),
      }),
    );

    if (!reply) {
      messages.push(
        createMessage({
          id: createId(),
          role: "assistant",
          content: "（导出里没有这条提问的回复）",
          date: formatDate(userTime),
          isError: true,
        }),
      );
      continue;
    }

    const replyTime = parseTime(reply.inserted_at) ?? userTime;
    const { content, excluded } = describeReply(reply, {
      includeThinking,
      includeWeb,
    });

    if (excluded || !content) {
      messages.push(
        createMessage({
          id: createId(),
          role: "assistant",
          content:
            content ||
            (excluded
              ? `（原始回复未包含在导出中：${excluded}）`
              : "（原始回复内容为空）"),
          date: formatDate(replyTime),
          // 标记错误：渲染成错误行，也不会进入后续请求的上下文
          isError: true,
        }),
      );
      continue;
    }

    messages.push(
      createMessage({
        id: createId(),
        role: "assistant",
        content,
        date: formatDate(replyTime),
        model: "deepseek-chat",
        // DeepSeek 导出里不带服务端 token 用量，用本地估算补一个 totalTokens，
        // 否则导入的对话在消息上不显示 token，累加出来的「用量」会异常低
        usage: { totalTokens: Math.round(estimateTokenLength(content)) },
      }),
    );
  }

  if (turn === 0) {
    throw new Error("conversation has no importable turn");
  }

  const lastTime =
    parseTime(chain[chain.length - 1]?.inserted_at) ??
    parseTime(file.inserted_at);

  return {
    id: createId(),
    topic: title,
    memoryPrompt: "",
    messages,
    stat: {
      tokenCount: Math.round(
        messages.reduce(
          (sum, m) => sum + estimateTokenLength(m.content as string),
          0,
        ),
      ),
      wordCount: 0,
      charCount: messages.reduce((sum, m) => sum + m.content.length, 0),
    },
    lastUpdate: lastTime,
    lastSummarizeIndex: 0,
    mask: createEmptyMask(),
  };
}

/**
 * 选中要导入的分支：从 `current_message_id` 一路回溯到根。
 * 该字段缺失/无效时退回 id 最大的叶子。
 */
export function selectBranch(
  file: DeepseekConversationFile,
): DeepseekMessage[] {
  const list = Array.isArray(file?.messages) ? file.messages : [];
  if (list.length === 0) throw new Error("conversation has no messages");

  const byId = new Map<number, DeepseekMessage>();
  let newest: DeepseekMessage | undefined;
  for (const message of list) {
    if (typeof message?.id !== "number") continue;
    byId.set(message.id, message);
    if (!newest || message.id > newest.id) newest = message;
  }
  if (!newest) throw new Error("conversation has no messages");

  const currentId = file.current_message_id;
  const selected =
    currentId === null || currentId === undefined
      ? undefined
      : byId.get(currentId);

  const chain: DeepseekMessage[] = [];
  let cursor: DeepseekMessage | undefined = selected ?? newest;
  while (cursor) {
    if (chain.length > byId.size) throw new Error("message parent cycle");
    chain.push(cursor);
    if (cursor.parent_id === null || cursor.parent_id === undefined) break;
    cursor = byId.get(cursor.parent_id);
    if (!cursor)
      throw new Error(`missing parent ${chain[chain.length - 1].id}`);
  }
  return chain.reverse();
}

/** 用户消息：REQUEST 文本 + 附件清单 */
function describeUserMessage(message: DeepseekMessage): string {
  const lines: string[] = [];
  const files: string[] = [];

  for (const fragment of message.fragments ?? []) {
    if (fragment?.type === "REQUEST" && typeof fragment.content === "string") {
      lines.push(fragment.content);
    } else if (fragment?.type === "FILE" && Array.isArray(fragment.files)) {
      for (const file of fragment.files) {
        const name = basename(String(file?.file_name ?? "file"));
        const size = Number(file?.file_size ?? 0);
        files.push(size > 0 ? `- ${name}（${formatSize(size)}）` : `- ${name}`);
      }
    }
  }

  const text = lines.join("\n").trim();
  if (files.length === 0) return text;

  const attach = `📎 附件：\n${files.join("\n")}`;
  return text.length > 0 ? `${text}\n\n${attach}` : attach;
}

/** 助手回复：按站点的呈现方式拼成 Markdown，并给出排除原因 */
function describeReply(
  message: DeepseekMessage,
  options: { includeThinking: boolean; includeWeb: boolean },
): { content: string; excluded?: string } {
  const blocks: string[] = [];
  let template: string | undefined;

  for (const fragment of message.fragments ?? []) {
    switch (fragment?.type) {
      case "THINK": {
        if (!options.includeThinking) break;
        const text = String(fragment.content ?? "").trim();
        if (text) blocks.push(quote(text));
        break;
      }
      case "RESPONSE": {
        const text = String(fragment.content ?? "");
        if (text.trim()) blocks.push(text.trim());
        break;
      }
      case "TEMPLATE_RESPONSE": {
        template ??= String(fragment.content ?? "");
        break;
      }
      case "TOOL_SEARCH": {
        if (!options.includeWeb || fragment.status === "WIP") break;
        const queries = (fragment.queries ?? []).filter(
          (q: any) => typeof q === "string" && q.trim(),
        );
        const results = Array.isArray(fragment.results) ? fragment.results : [];
        const lines: string[] = [];
        if (queries.length > 0) {
          lines.push(`> 🔍 联网搜索：${queries.join(" / ")}`);
        }
        for (const result of results.slice(0, 5)) {
          const url = String(result?.url ?? "");
          const title = String(result?.title ?? "").trim() || url;
          if (url) lines.push(`- [${title}](${url})`);
        }
        if (lines.length > 0) blocks.push(lines.join("\n"));
        break;
      }
      case "TOOL_OPEN": {
        if (!options.includeWeb || fragment.status === "WIP") break;
        const url = String(fragment.url ?? "");
        if (!url) break;
        const title = String(fragment.title ?? "").trim() || url;
        blocks.push(`> 🌐 打开网页：[${title}](${url})`);
        break;
      }
      case "READ_LINK": {
        if (!options.includeWeb) break;
        const lines: string[] = [];
        for (const result of fragment.results ?? []) {
          const url = String(result?.url ?? "");
          const title = String(result?.title ?? "").trim();
          if (url && title) lines.push(`- [${title}](${url})`);
          else if (url) lines.push(url);
          else if (title) lines.push(title);
        }
        if (lines.length > 0) blocks.push(lines.join("\n"));
        break;
      }
      // 老版导出的联网搜索片段（新版叫 TOOL_SEARCH，老版叫 SEARCH）：
      // 只把引用的网页列成链接行，避免搜索结果被静默丢掉
      case "SEARCH": {
        if (!options.includeWeb) break;
        const results = Array.isArray(fragment.results) ? fragment.results : [];
        const lines: string[] = [];
        for (const result of results.slice(0, 5)) {
          const url = String(result?.url ?? "");
          const title = String(result?.title ?? "").trim() || url;
          if (url) lines.push(`- [${title}](${url})`);
        }
        if (lines.length > 0) blocks.push(lines.join("\n"));
        break;
      }
      default:
        // TOOL_FIND / TOOL_IMAGE_SEARCH / PARTIAL_FILE_READ / TIP /
        // REQUEST / FILE / 未知类型：站点上也不显示，直接忽略
        break;
    }
  }

  if (template) {
    return { content: "", excluded: "服务端模板回复" };
  }
  if (message.status !== "FINISHED") {
    return { content: "", excluded: `原始回复状态 ${message.status}` };
  }
  return { content: blocks.join("\n\n") };
}

function quote(text: string) {
  return text
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

function normalizeTitle(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const collapsed = title.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.length > 100 ? `${collapsed.slice(0, 100)}…` : collapsed;
}

function parseTime(value: unknown): number {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : Date.now();
}

function formatDate(time: number): string {
  try {
    return new Date(time).toLocaleString();
  } catch {
    return String(time);
  }
}

function basename(name: string): string {
  const leaf = name.slice(
    Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1,
  );
  return leaf.trim() || "file";
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** 解析时间；失败给 0（排序用，不能是 NaN） */
function timeOf(value: unknown): number {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : 0;
}

/**
 * 导入「同一段对话的新导出」时，把和已有会话**尾部重叠**的部分去掉，
 * 只返回需要追加的新消息。
 *
 * 例：老导出有 10 条，新导出（含旧内容）有 14 条 → 返回后 4 条；
 * 完全不重叠（比如把旧 JSON 粘进新会话继续聊）→ 原样返回，
 * 于是新版内容就拼在老对话后面。
 */
export function stripOverlappingPrefix(
  existing: ChatMessage[],
  imported: ChatMessage[],
): ChatMessage[] {
  const key = (message: ChatMessage) =>
    `${message.role}\u0000${message.content}`;

  const max = Math.min(existing.length, imported.length);
  for (let size = max; size > 0; size -= 1) {
    let same = true;
    for (let i = 0; i < size; i += 1) {
      const left = existing[existing.length - size + i];
      const right = imported[i];
      if (key(left) !== key(right)) {
        same = false;
        break;
      }
    }
    if (same) return imported.slice(size);
  }

  return imported;
}
