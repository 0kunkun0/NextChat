import { ServiceProvider } from "../app/constant";
import { isModelNotavailableInServer } from "../app/utils/model";
import {
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_MODELS,
  isDeepSeekModel,
  isLegacyDeepSeekModel,
  normalizeDeepSeekModel,
  withThinkingDisabled,
  DEEPSEEK_MAX_OUTPUT_TOKENS,
  resolveDeepSeekMaxTokens,
} from "../app/utils/deepseek-model";

describe("DeepSeek 模型名兼容", () => {
  test("上游只保留 Flash（Pro 太贵、默认思考）", () => {
    expect(DEEPSEEK_MODELS).toEqual(["deepseek-flash"]);
    expect(normalizeDeepSeekModel(DEEPSEEK_DEFAULT_MODEL)).toBe(
      "deepseek-flash",
    );
  });

  test("老名字一律收敛到 flash（含思考类模型）", () => {
    // 客户反馈的报错就是发 deepseek-chat 引起的
    expect(normalizeDeepSeekModel("deepseek-chat")).toBe(
      DEEPSEEK_DEFAULT_MODEL,
    );
    expect(normalizeDeepSeekModel("deepseek-coder")).toBe(
      DEEPSEEK_DEFAULT_MODEL,
    );
    expect(normalizeDeepSeekModel("deepseek-v3")).toBe(DEEPSEEK_DEFAULT_MODEL);

    // 思考类模型也降级成 Flash，不再启用思考模式
    expect(normalizeDeepSeekModel("deepseek-reasoner")).toBe(
      DEEPSEEK_DEFAULT_MODEL,
    );
    expect(normalizeDeepSeekModel("deepseek-r1")).toBe(DEEPSEEK_DEFAULT_MODEL);
    expect(normalizeDeepSeekModel("deepseek-v4-pro")).toBe(
      DEEPSEEK_DEFAULT_MODEL,
    );
  });

  test("大小写/空格容错", () => {
    expect(normalizeDeepSeekModel("  DeepSeek-Flash ")).toBe("deepseek-flash");
    expect(normalizeDeepSeekModel("DeepSeek-Chat")).toBe(
      DEEPSEEK_DEFAULT_MODEL,
    );
  });

  test("别的 provider 的模型名不能被动", () => {
    expect(normalizeDeepSeekModel("gpt-4o")).toBe("gpt-4o");
    expect(normalizeDeepSeekModel("claude-3-5-sonnet")).toBe(
      "claude-3-5-sonnet",
    );
    expect(isDeepSeekModel("gpt-4o")).toBe(false);
    expect(isLegacyDeepSeekModel("gpt-4o")).toBe(false);
  });

  test("空值回落到默认模型", () => {
    expect(normalizeDeepSeekModel("")).toBe(DEEPSEEK_DEFAULT_MODEL);
    expect(normalizeDeepSeekModel(undefined)).toBe(DEEPSEEK_DEFAULT_MODEL);
    expect(normalizeDeepSeekModel(null)).toBe(DEEPSEEK_DEFAULT_MODEL);
  });
});

describe("CUSTOM_MODELS / DEFAULT_MODEL 兼容旧名字", () => {
  test("白名单里写 deepseek-chat，也允许 deepseek-flash", () => {
    // 管理员环境变量还没改的情况：-all,+deepseek-chat@DeepSeek
    expect(
      isModelNotavailableInServer(
        "-all,+deepseek-chat@DeepSeek",
        "deepseek-flash",
        ServiceProvider.DeepSeek,
      ),
    ).toBe(false);

    // 新名字本身也要放行
    expect(
      isModelNotavailableInServer(
        "-all,+deepseek-flash@DeepSeek",
        "deepseek-flash",
        ServiceProvider.DeepSeek,
      ),
    ).toBe(false);
  });

  test("白名单里写 deepseek-v4-pro：也归一到 flash 放行", () => {
    expect(
      isModelNotavailableInServer(
        "-all,+deepseek-v4-pro@DeepSeek",
        "deepseek-flash",
        ServiceProvider.DeepSeek,
      ),
    ).toBe(false);
  });

  test("未列出的模型依然拒绝", () => {
    expect(
      isModelNotavailableInServer(
        "-all,+deepseek-flash@DeepSeek",
        "gpt-4o",
        "OpenAI",
      ),
    ).toBe(true);
  });
});

describe("withThinkingDisabled（思考模式默认关闭）", () => {
  test("没传 thinking 时补上 disabled", () => {
    const { body, changed } = withThinkingDisabled({
      model: "deepseek-flash",
      messages: [],
    });
    expect(changed).toBe(true);
    expect((body as any).thinking).toEqual({ type: "disabled" });
    // 不修改入参
    expect((body as any).thinking).toBeDefined();
  });

  test("调用方自己要开思考就尊重它", () => {
    const { body, changed } = withThinkingDisabled({
      model: "deepseek-flash",
      thinking: { type: "enabled" },
    });
    expect(changed).toBe(false);
    expect((body as any).thinking).toEqual({ type: "enabled" });
  });

  test("空对象 / 非对象不炸", () => {
    expect(withThinkingDisabled({} as any).changed).toBe(true);
    expect(withThinkingDisabled(null as any).changed).toBe(false);
  });
});

describe("resolveDeepSeekMaxTokens（最大输出限制）", () => {
  test("正常值原样返回", () => {
    expect(resolveDeepSeekMaxTokens(65536)).toBe(65536);
    expect(resolveDeepSeekMaxTokens("8192")).toBe(8192);
  });

  test("超过 393216 自动截断（DeepSeek 上限）", () => {
    expect(resolveDeepSeekMaxTokens(512000)).toBe(DEEPSEEK_MAX_OUTPUT_TOKENS);
    expect(DEEPSEEK_MAX_OUTPUT_TOKENS).toBe(393_216);
  });

  test("0 / 负数 / 非数字 → 不传（用服务端默认值）", () => {
    expect(resolveDeepSeekMaxTokens(0)).toBeUndefined();
    expect(resolveDeepSeekMaxTokens(-1)).toBeUndefined();
    expect(resolveDeepSeekMaxTokens("abc")).toBeUndefined();
    expect(resolveDeepSeekMaxTokens(undefined)).toBeUndefined();
  });

  test("小数向下取整", () => {
    expect(resolveDeepSeekMaxTokens(2048.9)).toBe(2048);
  });
});
