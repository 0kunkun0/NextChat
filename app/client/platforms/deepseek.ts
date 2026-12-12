"use client";
// azure and openai, using same models. so using same LLMApi.
import { preProcessImageContent } from "@/app/utils/chat";
import {
  normalizeDeepSeekModel,
  resolveDeepSeekMaxTokens,
} from "@/app/utils/deepseek-model";
import { normalizeTokenUsage } from "@/app/utils/token-usage";
import {
  buildLatestReminderContent,
  injectLatestReminder,
} from "@/app/utils/latest-reminder";
import { ApiPath, DEEPSEEK_BASE_URL, DeepSeek } from "@/app/constant";
import {
  useAccessStore,
  useAppConfig,
  useChatStore,
  ChatMessageTool,
  usePluginStore,
} from "@/app/store";
import { streamWithThink } from "@/app/utils/chat";
import {
  ChatOptions,
  getHeaders,
  LLMApi,
  LLMModel,
  SpeechOptions,
} from "../api";
import { getClientConfig } from "@/app/config/client";
import {
  getMessageTextContent,
  getMessageTextContentWithoutThinking,
  getTimeoutMSByModel,
} from "@/app/utils";
import { RequestPayload } from "./openai";
import { fetch } from "@/app/utils/stream";

export class DeepSeekApi implements LLMApi {
  private disableListModels = true;

  /** 支持前缀补全（继续生成）：beta 接口 + 最后一条 assistant 带 prefix */
  public supportsPrefixCompletion = true;

  path(path: string): string {
    const accessStore = useAccessStore.getState();

    let baseUrl = "";

    // 直连模式：只要用户勾了「直连 DeepSeek」，就用浏览器直接请求官方接口。
    // DeepSeek 的接口带 CORS 响应头，密钥也只留在本机，不经过本项目服务器。
    if (accessStore.useCustomConfig || (accessStore as any).deepseekDirect) {
      baseUrl = accessStore.deepseekUrl;
    }

    if (baseUrl.length === 0) {
      const isApp = !!getClientConfig()?.isApp;
      const apiPath = ApiPath.DeepSeek;
      baseUrl = isApp ? DEEPSEEK_BASE_URL : apiPath;
    }

    if (baseUrl.endsWith("/")) {
      baseUrl = baseUrl.slice(0, baseUrl.length - 1);
    }
    if (!baseUrl.startsWith("http") && !baseUrl.startsWith(ApiPath.DeepSeek)) {
      baseUrl = "https://" + baseUrl;
    }

    console.log("[Proxy Endpoint] ", baseUrl, path);

    return [baseUrl, path].join("/");
  }

  extractMessage(res: any) {
    return res.choices?.at(0)?.message?.content ?? "";
  }

  speech(options: SpeechOptions): Promise<ArrayBuffer> {
    throw new Error("Method not implemented.");
  }

  async chat(options: ChatOptions) {
    // 前缀补全：最后一条 assistant 是“已经写了一半”的内容，模型接着往下写
    const isPrefix = !!options.prefix;

    const messages: ChatOptions["messages"] = [];
    const lastMessageIndex = options.messages.length - 1;
    for (let i = 0; i < options.messages.length; i++) {
      const v = options.messages[i];
      const isPrefixMessage = isPrefix && i === lastMessageIndex;
      if (v.role === "assistant") {
        // 前缀内容是用户已经看到的那半截，必须原样送回去，不能过滤思考行
        const content = isPrefixMessage
          ? getMessageTextContent(v)
          : getMessageTextContentWithoutThinking(v);
        messages.push({ role: v.role, content });
      } else {
        const content = await preProcessImageContent(v.content);
        messages.push({ role: v.role, content });
      }
    }

    // 检测并修复消息顺序，确保除system外的第一个消息是user
    const filteredMessages: ChatOptions["messages"] = [];
    let hasFoundFirstUser = false;

    for (const msg of messages) {
      if (msg.role === "system") {
        // Keep all system messages
        filteredMessages.push(msg);
      } else if (msg.role === "user") {
        // User message directly added
        filteredMessages.push(msg);
        hasFoundFirstUser = true;
      } else if (hasFoundFirstUser) {
        // After finding the first user message, all subsequent non-system messages are retained.
        filteredMessages.push(msg);
      }
      // If hasFoundFirstUser is false and it is not a system message, it will be skipped.
    }

    // 前缀补全：最后一条 assistant 打上 prefix 标记，模型只续写后面的部分
    if (isPrefix && filteredMessages.length > 0) {
      (filteredMessages[filteredMessages.length - 1] as any).prefix = true;
    }

    const modelConfig = {
      ...useAppConfig.getState().modelConfig,
      ...useChatStore.getState().currentSession().mask.modelConfig,
      ...{
        model: options.config.model,
        providerName: options.config.providerName,
      },
    };

    /**
     * DeepSeek 的 latest_reminder：每条 user 消息前紧贴一条元信息消息
     * （日期 / 星期 / 地区 / 平台 / 语言）。
     *
     * - 用「会话级配置覆盖全局配置」后的 modelConfig，保证对话设置里改的值立即生效；
     * - send 和 regenerate 都走这里，所以「发送 / 重发」都会带上；
     * - 前缀补全走 beta 接口，为避免未知角色被拒，这条路径不注入。
     */
    const reminderContent = isPrefix
      ? null
      : buildLatestReminderContent(modelConfig.latestReminder);
    const outgoingMessages = injectLatestReminder(
      filteredMessages,
      reminderContent,
    );

    const shouldStreamEarly = !!options.config.stream;

    const requestPayload: RequestPayload = {
      messages: outgoingMessages,
      stream: options.config.stream,
      /**
       * 让服务端在结束块里带上 usage（DeepSeek 的 stream_options.include_usage）。
       * 只能在 stream: true 时传，否则 API 直接 400。
       */
      ...(shouldStreamEarly ? { stream_options: { include_usage: true } } : {}),
      // 老配置里的 deepseek-chat / deepseek-reasoner 要映射成上游支持的名字，否则直接 400
      model: normalizeDeepSeekModel(modelConfig.model),
      temperature: modelConfig.temperature,
      presence_penalty: modelConfig.presence_penalty,
      frequency_penalty: modelConfig.frequency_penalty,
      top_p: modelConfig.top_p,
    };

    /**
     * 最大输出长度。
     *
     * DeepSeek 的 Chat Completions 用 `max_tokens`（不是 Responses API 的
     * `max_output_tokens`），范围 1 ~ 384K；不传时非思考模式默认只有 8K ——
     * 这就是「生成超长列表被截断」的原因。
     * 这里把设置里的「最大 Token 数」带上（超过 393216 自动截断）。
     */
    const maxTokens = resolveDeepSeekMaxTokens(modelConfig.max_tokens);
    if (maxTokens) {
      requestPayload.max_tokens = maxTokens;
    }

    /**
     * 显式关闭思考模式。
     *
     * DeepSeek 官方文档：思考模式**默认开启**（effort 默认 high），
     * 参数是 `thinking: {"type": "enabled" | "disabled"}`。
     * 不传的话 deepseek-flash 也会先输出一大段思维链，又慢又贵。
     *
     * 前缀补全走 beta 接口，为避免未知参数报错就不带了。
     */
    if (!isPrefix) {
      requestPayload.thinking = { type: "disabled" };
    }

    console.log("[Request] openai payload: ", requestPayload);

    const shouldStream = !!options.config.stream;
    const controller = new AbortController();
    options.onController?.(controller);

    try {
      // 前缀补全是 beta 功能，要走 https://api.deepseek.com/beta/chat/completions
      const chatPath = this.path(
        isPrefix ? `beta/${DeepSeek.ChatPath}` : DeepSeek.ChatPath,
      );
      const chatPayload = {
        method: "POST",
        body: JSON.stringify(requestPayload),
        signal: controller.signal,
        headers: getHeaders(),
      };

      // make a fetch request
      const requestTimeoutId = setTimeout(
        () => controller.abort(),
        getTimeoutMSByModel(options.config.model),
      );

      if (shouldStream) {
        const [tools, funcs] = usePluginStore
          .getState()
          .getAsTools(
            useChatStore.getState().currentSession().mask?.plugin || [],
          );
        return streamWithThink(
          chatPath,
          requestPayload,
          getHeaders(),
          tools as any,
          funcs,
          controller,
          // parseSSE
          (text: string, runTools: ChatMessageTool[]) => {
            // console.log("parseSSE", text, runTools);
            const json = JSON.parse(text);

            // 结束块里带 usage（include_usage=true 时）
            if (json.usage) {
              const usage = normalizeTokenUsage(json.usage);
              if (usage) options.onUsage?.(usage);
            }

            const choices = json.choices as Array<{
              delta: {
                content: string | null;
                tool_calls: ChatMessageTool[];
                reasoning_content: string | null;
              };
            }>;
            const tool_calls = choices[0]?.delta?.tool_calls;
            if (tool_calls?.length > 0) {
              const index = tool_calls[0]?.index;
              const id = tool_calls[0]?.id;
              const args = tool_calls[0]?.function?.arguments;
              if (id) {
                runTools.push({
                  id,
                  type: tool_calls[0]?.type,
                  function: {
                    name: tool_calls[0]?.function?.name as string,
                    arguments: args,
                  },
                });
              } else {
                // 增量参数：必须确认那个 index 的 tool 已经存在，
                // 否则 `runTools[index]["function"]` 会是 undefined → TypeError
                const target = runTools[index as number];
                if (target?.function) {
                  target.function.arguments =
                    (target.function.arguments ?? "") + (args ?? "");
                } else {
                  console.warn(
                    "[Request] tool_calls delta without a matching tool, ignored:",
                    index,
                    args,
                  );
                }
              }
            }
            const reasoning = choices[0]?.delta?.reasoning_content;
            const content = choices[0]?.delta?.content;

            // Skip if both content and reasoning_content are empty or null
            if (
              (!reasoning || reasoning.length === 0) &&
              (!content || content.length === 0)
            ) {
              return {
                isThinking: false,
                content: "",
              };
            }

            if (reasoning && reasoning.length > 0) {
              return {
                isThinking: true,
                content: reasoning,
              };
            } else if (content && content.length > 0) {
              return {
                isThinking: false,
                content: content,
              };
            }

            return {
              isThinking: false,
              content: "",
            };
          },
          // processToolMessage, include tool_calls message and tool call results
          (
            requestPayload: RequestPayload,
            toolCallMessage: any,
            toolCallResult: any[],
          ) => {
            // @ts-ignore
            requestPayload?.messages?.splice(
              // @ts-ignore
              requestPayload?.messages?.length,
              0,
              toolCallMessage,
              ...toolCallResult,
            );
          },
          options,
        );
      } else {
        const res = await fetch(chatPath, chatPayload);
        clearTimeout(requestTimeoutId);

        const resJson = await res.json();
        const usage = normalizeTokenUsage(resJson?.usage);
        if (usage) options.onUsage?.(usage);
        const message = this.extractMessage(resJson);
        options.onFinish(message, res);
      }
    } catch (e) {
      console.log("[Request] failed to make a chat request", e);
      options.onError?.(e as Error);
    }
  }
  async usage() {
    return {
      used: 0,
      total: 0,
    };
  }

  async models(): Promise<LLMModel[]> {
    return [];
  }
}
