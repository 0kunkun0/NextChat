import { LLMModel } from "../client/api";
import { dedupeModels, mergeModelLists } from "../utils/model-list";
import { DalleQuality, DalleStyle, ModelSize } from "../typing";
import { getClientConfig } from "../config/client";
import {
  DEFAULT_INPUT_TEMPLATE,
  DEFAULT_MODELS,
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_TTS_ENGINE,
  DEFAULT_TTS_ENGINES,
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_MODELS,
  DEFAULT_TTS_VOICE,
  DEFAULT_TTS_VOICES,
  StoreKey,
  ServiceProvider,
} from "../constant";
import { createPersistStore } from "../utils/store";
import {
  isLegacyDeepSeekModel,
  normalizeDeepSeekModel,
} from "../utils/deepseek-model";
import {
  DEFAULT_LATEST_REMINDER,
  LatestReminderConfig,
} from "../utils/latest-reminder";
import type { Voice } from "rt-client";

export type ModelType = (typeof DEFAULT_MODELS)[number]["name"];
export type TTSModelType = (typeof DEFAULT_TTS_MODELS)[number];
export type TTSVoiceType = (typeof DEFAULT_TTS_VOICES)[number];
export type TTSEngineType = (typeof DEFAULT_TTS_ENGINES)[number];

export enum SubmitKey {
  Enter = "Enter",
  CtrlEnter = "Ctrl + Enter",
  ShiftEnter = "Shift + Enter",
  AltEnter = "Alt + Enter",
  MetaEnter = "Meta + Enter",
}

export enum Theme {
  Auto = "auto",
  Dark = "dark",
  Light = "light",
}

const config = getClientConfig();

/**
 * 「无边框 / 全屏」这个开关直接影响首屏布局。
 *
 * 配置本身存在 IndexedDB 里，读取是异步的：刷新页面时先按默认值渲染
 * （非全屏），等水合完成才切到全屏，于是会闪一下。
 * 这里额外在 localStorage 里存一份，创建 store 时同步读出来，
 * 首帧就是正确的布局。
 */
const TIGHT_BORDER_KEY = "tight-border-mode";

function readTightBorderSync(): boolean | undefined {
  try {
    if (typeof window === "undefined") return undefined;
    const raw = window.localStorage.getItem(TIGHT_BORDER_KEY);
    if (raw === null) return undefined;
    return raw === "1";
  } catch {
    return undefined;
  }
}

function writeTightBorderSync(value: boolean) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(TIGHT_BORDER_KEY, value ? "1" : "0");
  } catch {
    // 隐私模式写不进去也无所谓，只是省不了那一下闪烁
  }
}

export const DEFAULT_CONFIG = {
  lastUpdate: Date.now(), // timestamp, to merge state

  submitKey: SubmitKey.CtrlEnter,
  avatar: "1f603",
  fontSize: 14,
  fontFamily: "",
  theme: Theme.Auto as Theme,
  // 首帧就用 localStorage 里的值，避免刷新时“先非全屏、再跳成全屏”
  tightBorder: readTightBorderSync() ?? !!config?.isApp,
  sendPreviewBubble: true,
  enableAutoGenerateTitle: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,

  enableArtifacts: true, // show artifacts config

  enableCodeFold: true, // code fold config
  /** 在气泡下方的时间旁边显示服务端返回的 token 消耗 */
  showTokenUsage: true,

  /**
   * 输入框上方「网页搜索」开关（默认关闭）。开启后每次提问先调 DeepSeek
   * 搜索接口，把结果作为 system 消息喂给模型。
   */
  webSearchEnabled: false,

  /**
   * 输入框「+」菜单里各动作是否显示（默认都不显示）。
   * 手机上按钮太多时可以关掉一部分。
   */
  showUploadImageAction: false,
  showThemeAction: false,
  showPromptAction: false,
  showMaskAction: false,
  showModelAction: false,
  showShortcutKeyAction: false,

  /** 页面右上角的小时钟（YY月DD日 星期D HH:MM），跟随设备时间 */
  showTopClock: true,

  /** 侧边栏顶部的「面具」入口（默认显示；用的人少可以关掉） */
  showSidebarMask: true,

  /**
   * iPad 台前调度 / 分屏：系统在窗口左上角画「红绿灯」按钮，会挡住展开侧边栏。
   * 打开后页头左侧留出空位、按钮右移（自动识别失败时可以手动打开）。
   */
  ipadWindowedUi: false,

  /**
   * 知识库资料注入到哪里：
   *   - "system"：单独一条 system 消息（默认，不会污染用户气泡）
   *   - "user"：拼到本轮用户消息正文最前面（有些模型对 system 里的长资料不敏感）
   */
  knowledgeInjectMode: "system" as "system" | "user",

  disablePromptHint: false,

  dontShowMaskSplashScreen: true, // dont show splash screen when create chat
  hideBuiltinMasks: false, // dont add builtin masks

  /** 每次加载页面时比对服务器构建标识，不一致就清 SW 缓存并刷新 */
  autoUpdateSW: true,

  // 界面元素开关
  showChatSubTitle: true, // 顶部「共 x 条消息」
  showRefreshTitleButton: true, // 顶部「刷新标题」按钮

  customModels: "",
  models: DEFAULT_MODELS as any as LLMModel[],

  modelConfig: {
    model: "deepseek-flash" as ModelType,
    providerName: "DeepSeek" as ServiceProvider,
    temperature: 0.9,
    top_p: 1,
    max_tokens: 8192,
    presence_penalty: 0,
    frequency_penalty: 0,
    sendMemory: true,
    historyMessageCount: 10000,
    compressMessageLengthThreshold: 800000,
    compressModel: "",
    compressProviderName: "",
    enableInjectSystemPrompts: false,
    template: config?.template ?? DEFAULT_INPUT_TEMPLATE,
    /**
     * DeepSeek 的 latest_reminder：每轮 user 消息前插一条元信息消息，
     * 内容形如 `2026-11-09,星期一,新加坡,Web,中文`。默认关闭。
     */
    latestReminder: {
      ...DEFAULT_LATEST_REMINDER,
    } as LatestReminderConfig,
    size: "1024x1024" as ModelSize,
    quality: "standard" as DalleQuality,
    style: "vivid" as DalleStyle,
  },

  ttsConfig: {
    enable: false,
    autoplay: false,
    engine: DEFAULT_TTS_ENGINE,
    model: DEFAULT_TTS_MODEL,
    voice: DEFAULT_TTS_VOICE,
    speed: 1.0,
  },

  realtimeConfig: {
    enable: false,
    provider: "OpenAI" as ServiceProvider,
    model: "gpt-4o-realtime-preview-2024-10-01",
    apiKey: "",
    azure: {
      endpoint: "",
      deployment: "",
    },
    temperature: 0.9,
    voice: "alloy" as Voice,
  },
};

export type ChatConfig = typeof DEFAULT_CONFIG;

export type ModelConfig = ChatConfig["modelConfig"];
export type TTSConfig = ChatConfig["ttsConfig"];
export type RealtimeConfig = ChatConfig["realtimeConfig"];

export function limitNumber(
  x: number,
  min: number,
  max: number,
  defaultValue: number,
) {
  if (isNaN(x)) {
    return defaultValue;
  }

  return Math.min(max, Math.max(min, x));
}

export const TTSConfigValidator = {
  engine(x: string) {
    return x as TTSEngineType;
  },
  model(x: string) {
    return x as TTSModelType;
  },
  voice(x: string) {
    return x as TTSVoiceType;
  },
  speed(x: number) {
    return limitNumber(x, 0.25, 4.0, 1.0);
  },
};

export const ModalConfigValidator = {
  model(x: string) {
    return x as ModelType;
  },
  max_tokens(x: number) {
    return limitNumber(x, 0, 512000, 1024);
  },
  presence_penalty(x: number) {
    return limitNumber(x, -2, 2, 0);
  },
  frequency_penalty(x: number) {
    return limitNumber(x, -2, 2, 0);
  },
  temperature(x: number) {
    return limitNumber(x, 0, 2, 1);
  },
  top_p(x: number) {
    return limitNumber(x, 0, 1, 1);
  },
};

export const useAppConfig = createPersistStore(
  { ...DEFAULT_CONFIG },
  (set, get) => ({
    reset() {
      set(() => ({ ...DEFAULT_CONFIG }));
    },

    mergeModels(newModels: LLMModel[]) {
      if (!newModels || newModels.length === 0) {
        return;
      }

      const oldModels = get().models;
      const modelMap: Record<string, LLMModel> = {};

      for (const model of oldModels) {
        model.available = false;
        modelMap[`${model.name}@${model?.provider?.id}`] = model;
      }

      for (const model of newModels) {
        model.available = true;
        modelMap[`${model.name}@${model?.provider?.id}`] = model;
      }

      set(() => ({
        models: Object.values(modelMap),
      }));
    },

    allModels() {},
  }),
  {
    name: StoreKey.Config,
    version: 4.6,

    merge(persistedState, currentState) {
      const state = persistedState as ChatConfig | undefined;
      if (!state) return { ...currentState };

      /**
       * 以前这里是 `v.provider === pModel.provider`（对象引用比较）：
       * 持久化里的 provider 是 JSON.parse 出来的新对象，引用永远不相等，
       * 于是每次启动都把整份模型列表再追加一遍 —— 239 × 168 次 = 40152 条、5.7MB。
       * 现在按 provider.id + name 合并，merge 变成幂等的（加载多少次都不会变长）。
       */
      return {
        ...currentState,
        ...state,
        models: mergeModelLists(currentState.models, state.models),
      };
    },

    migrate(persistedState, version) {
      const state = persistedState as ChatConfig;

      if (version < 3.4) {
        state.modelConfig.sendMemory = true;
        state.modelConfig.historyMessageCount = 4;
        state.modelConfig.compressMessageLengthThreshold = 1000;
        state.modelConfig.frequency_penalty = 0;
        state.modelConfig.top_p = 1;
        state.modelConfig.template = DEFAULT_INPUT_TEMPLATE;
        state.dontShowMaskSplashScreen = false;
        state.hideBuiltinMasks = false;
      }

      if (version < 3.5) {
        state.customModels = "claude,claude-100k";
      }

      if (version < 3.6) {
        state.modelConfig.enableInjectSystemPrompts = true;
      }

      if (version < 3.7) {
        state.enableAutoGenerateTitle = true;
      }

      if (version < 3.8) {
        state.lastUpdate = Date.now();
      }

      if (version < 3.9) {
        state.modelConfig.template =
          state.modelConfig.template !== DEFAULT_INPUT_TEMPLATE
            ? state.modelConfig.template
            : config?.template ?? DEFAULT_INPUT_TEMPLATE;
      }

      if (version < 4.1) {
        state.modelConfig.compressModel =
          DEFAULT_CONFIG.modelConfig.compressModel;
        state.modelConfig.compressProviderName =
          DEFAULT_CONFIG.modelConfig.compressProviderName;
      }

      /**
       * 4.2：修掉「每次启动把模型列表追加一遍」留下的历史数据。
       *
       * 受影响的数据会是默认模型列表的整数倍（实测 239 × 168 = 40152 条、
       * 5.7MB，全部同步到云端 —— 下载慢的元凶）。这里按 provider.id + name
       * 去重，通常从几 MB 降到几十 KB。
       */
      if (version < 4.2 && Array.isArray(state.models)) {
        const before = state.models.length;
        state.models = dedupeModels(state.models);
        if (before !== state.models.length) {
          console.info(
            "[Config] dedupe models:",
            before,
            "->",
            state.models.length,
          );
        }
      }

      /**
       * 4.4：DeepSeek 现在只用 `deepseek-flash`（Pro 默认开思考且太贵）。
       *
       * 老配置里存的是 `deepseek-chat` / `deepseek-reasoner`，直接发出去会
       * 400 invalid_request_error。这里把默认模型和模型列表里的旧名字换掉
       * （请求层还有一层兜底映射，见 utils/deepseek-model）。
       */
      if (version < 4.4) {
        const remap = (name?: string) =>
          name && isLegacyDeepSeekModel(name)
            ? normalizeDeepSeekModel(name)
            : name;

        if (state.modelConfig) {
          state.modelConfig.model = remap(state.modelConfig.model) as any;
        }

        if (Array.isArray(state.models)) {
          state.models = state.models.map((item: any) =>
            item && isLegacyDeepSeekModel(item.name)
              ? { ...item, name: normalizeDeepSeekModel(item.name) }
              : item,
          );
        }
      }

      /**
       * 4.6：新增 DeepSeek `latest_reminder` 设置（默认关闭）。
       *
       * 老配置的 modelConfig 里没有这个字段，补一份默认值即可；
       * 已经手工设过的（理论上不可能，但保底）原样保留。
       */
      if (version < 4.6) {
        if (state.modelConfig) {
          state.modelConfig.latestReminder = {
            ...DEFAULT_LATEST_REMINDER,
            ...(state.modelConfig.latestReminder ?? {}),
          };
        }
      }

      /**
       * 4.5：把 Pro 从模型列表里剔掉。
       *
       * 之前的 4.4 只是把老名字映射了一下，但那时 Pro 还算“受支持”，
       * 会留在用户持久化的 models 列表里（选中就开思考模式、还贵）。
       * 现在只保留 Flash：非 Flash 的 DeepSeek 条目直接删掉。
       */
      if (version < 4.5) {
        const isDeepSeekProvider = (item: any) =>
          item?.provider?.providerName === ServiceProvider.DeepSeek ||
          item?.provider?.id === "deepseek";

        if (state.modelConfig) {
          state.modelConfig.model = normalizeDeepSeekModel(
            state.modelConfig.model,
          ) as any;
        }

        if (Array.isArray(state.models)) {
          state.models = state.models.filter(
            (item: any) =>
              !isDeepSeekProvider(item) ||
              normalizeDeepSeekModel(item.name) === item.name,
          );
        }
      }

      return state as any;
    },
  },
);

// 把「无边框」开关同步镜像到 localStorage：
// 下次刷新时首帧就能读到正确的值（IndexedDB 是异步的，来不及）
let lastTightBorder: boolean | undefined;
useAppConfig.subscribe((state) => {
  if (state.tightBorder === lastTightBorder) return;
  lastTightBorder = state.tightBorder;
  writeTightBorderSync(!!state.tightBorder);
});
// 初始值也写一次，保证 localStorage 里始终有一份
writeTightBorderSync(!!useAppConfig.getState().tightBorder);
