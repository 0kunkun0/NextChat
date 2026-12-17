/**
 * 输入框草稿（按会话存 localStorage）。
 *
 * 场景：老设备上敲了一半，切到别的标签页 / 别的应用，回来时标签页已经被系统
 * 回收重载 —— 输入内容全没了。这里把未发送的内容按会话存起来，重载后恢复。
 *
 * 注意：
 *   - 只存「没发出去的草稿」，发送成功就清掉；
 *   - 用 localStorage 而不是 IndexedDB：同步、快、页面被杀之前也能写进去；
 *   - 有长度上限，避免粘贴超大文本把 quota 撑爆。
 */

const PREFIX = "nextchat-draft:";
/** 单条草稿最多存这么多字符（更长的会被截断） */
export const MAX_DRAFT_CHARS = 20000;
/** 写入去抖：敲字过程中不要每个按键都写一次 */
export const DRAFT_WRITE_DELAY = 300;

function storage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function draftKey(sessionId: string): string {
  return `${PREFIX}${sessionId}`;
}

/** 读草稿（没有 / 读不到都返回空串） */
export function readDraft(sessionId: string | undefined): string {
  const store = storage();
  if (!store || !sessionId) return "";
  try {
    const value = store.getItem(draftKey(sessionId));
    if (!value) return "";
    return value.slice(0, MAX_DRAFT_CHARS);
  } catch {
    return "";
  }
}

/** 立刻写草稿 */
export function writeDraft(sessionId: string | undefined, text: string): void {
  const store = storage();
  if (!store || !sessionId) return;
  try {
    if (!text) {
      store.removeItem(draftKey(sessionId));
      return;
    }
    store.setItem(draftKey(sessionId), text.slice(0, MAX_DRAFT_CHARS));
  } catch (e) {
    // 隐私模式 / 配额满：不影响输入
  }
}

/** 清掉草稿（发送成功后调用） */
export function clearDraft(sessionId: string | undefined): void {
  const store = storage();
  if (!store || !sessionId) return;
  try {
    store.removeItem(draftKey(sessionId));
  } catch {
    // ignore
  }
}

/**
 * 枚举本地所有草稿对应的 sessionId（不含内容，只用于遍历）。
 * 供云同步导出 / 覆盖时使用；遍历 localStorage 前缀，顺序不保证。
 */
export function listDraftSessionIds(): string[] {
  const store = storage();
  if (!store) return [];
  const ids: string[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key && key.startsWith(PREFIX)) ids.push(key.slice(PREFIX.length));
    }
  } catch {
    // 隐私模式 / 读取受限：返回已收集到的部分
  }
  return ids;
}

/**
 * 去抖写入器：连续输入时只在停顿后写一次；返回的函数可以立即 flush。
 */
export function createDraftWriter(
  getSessionId: () => string | undefined,
  delayMs = DRAFT_WRITE_DELAY,
): { update: (text: string) => void; flush: () => void; dispose: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: { sessionId?: string; text: string } | null = null;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = () => {
    clear();
    if (!latest) return;
    const { sessionId, text } = latest;
    latest = null;
    writeDraft(sessionId, text);
  };

  return {
    update(text: string) {
      latest = { sessionId: getSessionId(), text };
      if (timer !== null) return;
      timer = setTimeout(flush, delayMs);
    },
    flush,
    dispose() {
      clear();
      latest = null;
    },
  };
}
