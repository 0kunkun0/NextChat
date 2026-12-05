import { ServiceProvider } from "../app/constant";
import { isModelNotavailableInServer } from "../app/utils/model";
import {
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_MODELS,
  isDeepSeekModel,
  isLegacyDeepSeekModel,
  normalizeDeepSeekModel,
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
