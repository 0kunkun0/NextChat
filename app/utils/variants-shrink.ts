import type { ChatMessage, ChatSession } from "../store/chat";
import { getMessageVariantIndex } from "../store/chat";

/**
 * 优化本地存储：把每条消息的「候选回复」清掉，只保留当前选中的那一份。
 *
 * 候选回复（variants）是完整的消息快照，每条都带着正文（可能还带图片 base64），
 * 一次对话切过十几个候选就会让 localStorage / IndexedDB 涨好几倍。
 * 消息本体的 content 始终与 variants[当前下标] 同步（见 switchMessageVariant），
 * 所以直接删掉 variants/variantIndex 不会改变显示内容。
 */

export type ShrinkReport = {
  /** 被清理的消息条数 */
  messages: number;
  /** 一共删掉了多少个候选副本 */
  removed: number;
  /** 估算释放的字符数（按 JSON 长度） */
  bytesSaved: number;
};

function shrinkMessage(message: ChatMessage): {
  message: ChatMessage;
  removed: number;
  bytesSaved: number;
} {
  const variants = message.variants;
  if (!variants || variants.length <= 1) {
    return { message, removed: 0, bytesSaved: 0 };
  }

  const index = getMessageVariantIndex(message);
  const kept = variants[index];
  const next: ChatMessage = { ...message };

  // 以选中的那份为准（正常情况下两者已经一致，这里再兜一次底）
  if (kept) {
    next.content = kept.content;
    next.model = kept.model;
    next.date = kept.date ?? message.date;
    next.audio_url = kept.audio_url;
    next.tools = kept.tools;
    next.isError = kept.isError;
  }
  delete next.variants;
  delete next.variantIndex;

  const before = JSON.stringify(variants).length;
  const after = JSON.stringify(kept ?? message.content).length;

  return {
    message: next,
    removed: variants.length - 1,
    bytesSaved: Math.max(0, before - after),
  };
}

/**
 * 遍历所有会话（含 mask.context）清理候选回复。
 * @returns 新的会话数组 + 统计
 */
export function shrinkSessionVariants(sessions: ChatSession[]): {
  sessions: ChatSession[];
  report: ShrinkReport;
} {
  const report: ShrinkReport = { messages: 0, removed: 0, bytesSaved: 0 };

  const next = sessions.map((session) => {
    let changed = false;

    const messages = (session.messages ?? []).map((message) => {
      const result = shrinkMessage(message);
      if (result.removed === 0) return message;
      changed = true;
      report.messages += 1;
      report.removed += result.removed;
      report.bytesSaved += result.bytesSaved;
      return result.message;
    });

    const context = session.mask?.context;
    const nextContext = context
      ? context.map((message) => {
          const result = shrinkMessage(message);
          if (result.removed === 0) return message;
          changed = true;
          report.messages += 1;
          report.removed += result.removed;
          report.bytesSaved += result.bytesSaved;
          return result.message;
        })
      : context;

    if (!changed) return session;
    return {
      ...session,
      messages,
      mask: context ? { ...session.mask, context: nextContext } : session.mask,
    };
  });

  return { sessions: next, report };
}
