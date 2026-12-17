import {
  clearDraft,
  listDraftSessionIds,
  readDraft,
  writeDraft,
} from "./draft";
import { decryptText, encryptText, type CryptoBundle } from "./crypto";
import { clearRememberedKey, setActiveBundle } from "./crypto-session";

/**
 * 输入框草稿的云同步 payload。
 *
 * 和知识库一样走 Upstash 同步里「stores」那条 extraStore 通道：上传时作为额外
 * store 塞进索引，下载时原样取回来。区别在于——知识库那套通道是**明文**的，
 * 而草稿是「还没发出去的内容」，比普通对话更敏感，所以这里在塞进 extraStore
 * 之前，用和消息正文同一把密钥（bundle.encKey）把整个 payload 加密，密文再
 * 包一层 JSON 信封，保证 store 通道的 JSON.parse 不会失败。
 *
 * 增量策略：草稿体量小（单条 ≤20KB）、且语义是「总是同步最新」，不做增量跳过
 * （每次全量传 / 拉）。加密后随机 IV 会让 hashString 每次都变，增量本就失效；
 * 而草稿是单 key 覆盖写，不会在云端累积孤儿数据。
 */

/** 在同步索引里用的 key（不会和 StoreKey 冲突） */
export const DRAFT_SYNC_KEY = "__draft__";

/** 草稿被云端覆盖后派发的事件：聊天组件监听它，即时回填当前会话输入框 */
export const DRAFT_RESTORED_EVENT = "nextchat:draft-restored";

export type DraftPayload = {
  version: 1;
  /** sessionId → 未发送的草稿文本 */
  drafts: Record<string, string>;
};

/** 加密信封：enc 标记 + 密文（base64） */
type DraftEnvelope = { enc: true; data: string };

export function normalizeDraftPayload(input: unknown): DraftPayload | null {
  let parsed: unknown = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const payload = parsed as Partial<DraftPayload>;
  if (payload.version !== 1) return null;
  if (!payload.drafts || typeof payload.drafts !== "object") return null;
  return {
    version: 1,
    drafts: payload.drafts as Record<string, string>,
  };
}

/** 导出本地所有草稿为同步用的 JSON 字符串（永远不带时间戳，保证哈希稳定） */
export function exportDraftJson(): string {
  const drafts: Record<string, string> = {};
  for (const id of listDraftSessionIds()) {
    const text = readDraft(id);
    if (text) drafts[id] = text;
  }
  const payload: DraftPayload = { version: 1, drafts };
  return JSON.stringify(payload);
}

/**
 * 上传前：把明文草稿 JSON 转成 extraStore 的值。
 * 开了加密 → 用 encKey 加密整个 payload，套 JSON 信封；没开 → 原样明文 JSON。
 */
export async function prepareDraftStore(
  bundle: CryptoBundle | null,
  json: string,
): Promise<string> {
  if (!bundle) return json;
  const data = await encryptText(bundle.encKey, json);
  const envelope: DraftEnvelope = { enc: true, data };
  return JSON.stringify(envelope);
}

/**
 * 下载后：把 extraStore 的值解成明文草稿 JSON 字符串。
 *
 * 注意 `upstash.download()` 读 store 时已经 `JSON.parse` 过一次，所以这里收到的
 * 通常是**对象**（明文 payload 或加密信封）；字符串分支是给压缩包恢复等路径兜底。
 * 返回 null 表示「拿不到可用草稿」（加密但没钥匙 / 结构不对），调用方跳过即可。
 */
export async function resolveDraftStore(
  bundle: CryptoBundle | null,
  input: unknown,
): Promise<string | null> {
  if (input === undefined || input === null) return null;

  let value: unknown = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;

  const envelope = value as Partial<DraftEnvelope>;
  if (envelope.enc === true && typeof envelope.data === "string") {
    if (!bundle) return null;
    try {
      return await decryptText(bundle.encKey, envelope.data);
    } catch (e) {
      // 和会话解密一致：密码不对就丢掉本机记住的钥匙，下次重新要密码
      clearRememberedKey();
      setActiveBundle(null);
      console.warn("[Draft] decrypt failed", e);
      return null;
    }
  }

  // 明文 payload 对象 → 重新序列化成字符串交给 import
  if (normalizeDraftPayload(value)) return JSON.stringify(value);
  return null;
}

/**
 * 用云端草稿覆盖本地（下载语义：先清空本地草稿，再写云端带来的）。
 * 返回写入的条数。
 */
export function applyRemoteDraft(input: unknown): number {
  const payload = normalizeDraftPayload(input);
  if (!payload) return 0;

  for (const id of listDraftSessionIds()) clearDraft(id);

  let count = 0;
  for (const [id, text] of Object.entries(payload.drafts)) {
    if (typeof text === "string" && text) {
      writeDraft(id, text);
      count += 1;
    }
  }
  return count;
}

/**
 * 处理下载结果里的草稿：解密 → 覆盖写回 localStorage → 从 remote 里剔除这个 key
 * （避免它混进 setLocalAppState / mergeAppState）。
 *
 * 解密失败不会往上抛：草稿和会话用的是同一把钥匙，会话能解密草稿就一定能解密；
 * 万一真失败（历史异常数据），静默跳过草稿、不阻塞会话落地。
 */
export async function applyRemoteDraftStore(
  remote: any,
  bundle: CryptoBundle | null,
): Promise<number> {
  const payload = remote?.[DRAFT_SYNC_KEY];
  delete remote[DRAFT_SYNC_KEY];
  if (payload === undefined) return 0;

  try {
    const json = await resolveDraftStore(bundle, payload);
    if (!json) return 0;
    const count = applyRemoteDraft(json);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(DRAFT_RESTORED_EVENT));
    }
    return count;
  } catch (e) {
    console.warn("[Draft] restore from cloud failed", e);
    return 0;
  }
}
