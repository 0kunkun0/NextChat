import {
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_MODELS,
  DEEPSEEK_PRO_MODEL,
  isDeepSeekModel,
  isLegacyDeepSeekModel,
  normalizeDeepSeekModel,
} from "../app/utils/deepseek-model";

describe("DeepSeek 模型名兼容", () => {
  test("上游支持的名字原样保留", () => {
    for (const name of DEEPSEEK_MODELS) {
      expect(normalizeDeepSeekModel(name)).toBe(name);
      expect(isLegacyDeepSeekModel(name)).toBe(false);
    }
  });

  test("老名字映射到受支持的名字", () => {
    // 客户反馈的报错就是发 deepseek-chat 引起的
    expect(normalizeDeepSeekModel("deepseek-chat")).toBe(
      DEEPSEEK_DEFAULT_MODEL,
    );
    expect(normalizeDeepSeekModel("deepseek-coder")).toBe(
      DEEPSEEK_DEFAULT_MODEL,
    );
    expect(normalizeDeepSeekModel("deepseek-v3")).toBe(DEEPSEEK_DEFAULT_MODEL);

    // 推理模型 → pro
    expect(normalizeDeepSeekModel("deepseek-reasoner")).toBe(
      DEEPSEEK_PRO_MODEL,
    );
    expect(normalizeDeepSeekModel("deepseek-r1")).toBe(DEEPSEEK_PRO_MODEL);
    expect(normalizeDeepSeekModel("deepseek-r1-0528")).toBe(DEEPSEEK_PRO_MODEL);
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
