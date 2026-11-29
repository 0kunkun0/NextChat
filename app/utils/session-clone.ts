import { nanoid } from "nanoid";

import type { ChatMessage, ChatSession } from "../store/chat";

/**
 * 复制整个会话（用于「一条会话要多条线复用」）。
 *
 * 规则：
 *   - 会话 id、**每条消息的 id** 都换新：消息 id 用于流式回调、知识库引用、
 *     候选回复切换，重复 id 会导致两条会话互相干扰；
 *   - 正文 / 附件 / 候选回复 / 引用片段 / 知识库选择全部深拷贝，
 *     之后改副本不会影响原会话；
 *   - 复制时如果原会话还在生成，副本里把 streaming 关掉，避免出现「死在生成中」的气泡；
 *   - 标题加后缀，方便区分。空标题保持为空（列表里会显示「新的聊天」）。
 */

/** 复制时的标题后缀 */
export const DUPLICATE_TOPIC_SUFFIX = " (副本)";

/** 深拷贝一条消息，并换新 id */
function cloneMessage(message: ChatMessage, newId: () => string): ChatMessage {
  const copy: ChatMessage = JSON.parse(JSON.stringify(message));
  copy.id = newId();
  // 副本不继承「正在生成 / 正在预览」这种瞬时状态
  delete copy.streaming;
  delete (copy as any).preview;
  return copy;
}

/**
 * @param session 原会话
 * @param options.idFactory 生成新 id（测试时可注入）
 * @param options.suffix 标题后缀
 */
export function cloneSessionAsCopy(
  session: ChatSession,
  options: {
    idFactory?: () => string;
    suffix?: string;
    /** 复制后的 lastUpdate（默认 now） */
    now?: number;
  } = {},
): ChatSession {
  const newId = options.idFactory ?? (() => nanoid());
  const suffix = options.suffix ?? DUPLICATE_TOPIC_SUFFIX;

  const copy: ChatSession = JSON.parse(JSON.stringify(session));
  copy.id = newId();
  copy.lastUpdate = options.now ?? Date.now();

  copy.messages = (session.messages ?? []).map((message) =>
    cloneMessage(message, newId),
  );

  // 上下文消息（mask.context）也换 id：它们同样会出现在消息列表里
  if (copy.mask?.context?.length) {
    copy.mask = {
      ...copy.mask,
      context: (session.mask.context ?? []).map((message) =>
        cloneMessage(message, newId),
      ),
    };
  }

  if (copy.topic) {
    copy.topic = `${copy.topic}${suffix}`;
  }

  return copy;
}
