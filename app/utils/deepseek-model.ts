/**
 * DeepSeek 模型名兼容层。
 *
 * 上游网关（deepseek-flash / deepseek-v4-pro 那套）只认这两个名字，
 * 老配置里存的 `deepseek-chat` / `deepseek-coder` / `deepseek-reasoner`
 * 会被直接拒绝：
 *
 *   {"error":{"message":"The supported API model names are deepseek-flash,
 *   deepseek-v4-pro, but you ...","type":"invalid_request_error"}}
 *
 * 所以发请求前统一做一次映射：界面/配置里继续可以写老名字，
 * 真正发给上游的一定是受支持的名字。
 */

/**
 * 上游当前支持的模型。
 *
 * 只保留 Flash（V4.1）：Pro（v4-pro）默认会开思考模式，又贵又慢，
 * 这个部署不需要 —— 模型列表里也就别再出现它。
 */
export const DEEPSEEK_MODELS = ["deepseek-flash"];

/** 默认（也是唯一）模型 */
export const DEEPSEEK_DEFAULT_MODEL = "deepseek-flash";

/**
 * 历史上会开思考模式的模型名。
 *
 * 现在一律映射到 Flash（默认不思考）：Pro 太贵，部署上不启用。
 */
const LEGACY_THINKING = [
  "deepseek-reasoner",
  "deepseek-r1",
  "deepseek-r1-0528",
  "deepseek-r1-lite",
  "deepseek-v4-pro",
];

/** 是不是 DeepSeek 的模型名（不管新旧） */
export function isDeepSeekModel(model?: string | null): boolean {
  return /^deepseek[-_]/i.test((model ?? "").trim());
}

/** 是不是上游已经不认的老名字 */
export function isLegacyDeepSeekModel(model?: string | null): boolean {
  const name = (model ?? "").trim().toLowerCase();
  if (!isDeepSeekModel(name)) return false;
  return !DEEPSEEK_MODELS.includes(name);
}

/**
 * 把（可能过时的）模型名映射成上游支持的名字。
 *
 * 统一映射到 `deepseek-flash`：
 *   - 思考类模型（`deepseek-reasoner` / `deepseek-r1*` / `deepseek-v4-pro`）
 *     一律降级 —— Pro 默认开思考，太烧钱，部署上不启用；
 *   - 其它 `deepseek-*`（chat / coder / v3 …）同样是 Flash；
 *   - 非 DeepSeek 的模型名原样返回（不能误伤别的 provider）。
 */
export function normalizeDeepSeekModel(model?: string | null): string {
  const name = (model ?? "").trim();
  if (!name) return DEEPSEEK_DEFAULT_MODEL;
  if (!isDeepSeekModel(name)) return name;

  // 不管新旧，DeepSeek 的模型都收敛到 Flash（不思考）
  return DEEPSEEK_DEFAULT_MODEL;
}

/**
 * 确保请求体里关掉了思考模式（DeepSeek 默认开启，effort=high）。
 *
 * - 调用方自己传了 `thinking` 就尊重它（想开就自己开）；
 * - 没传就补一个 `{"type":"disabled"}`。
 *
 * 返回新的 body（不修改入参），第二个值表示有没有改过。
 */
export function withThinkingDisabled<T extends Record<string, any>>(
  body: T,
): { body: T; changed: boolean } {
  if (!body || typeof body !== "object" || body.thinking !== undefined) {
    return { body, changed: false };
  }
  return { body: { ...body, thinking: { type: "disabled" } }, changed: true };
}

/**
 * DeepSeek Chat Completions 允许的最大输出 token 数。
 *
 * 官方文档：`max_tokens` 取值范围 1 ~ 384K（393216）。
 * 不传时非思考模式默认 8K、思考模式默认 64K —— 想输出超长内容必须显式传，
 * 但传超过 393216 会被直接拒绝，所以这里统一收敛。
 */
export const DEEPSEEK_MAX_OUTPUT_TOKENS = 393_216;

/**
 * 把设置里的「最大 Token 数」收敛成可以发给 DeepSeek 的 `max_tokens`。
 *
 * - 0 / 负数 / 非数字 → undefined（不传，用服务端默认值）；
 * - 超过上限 → 截到 393216。
 */
export function resolveDeepSeekMaxTokens(value: unknown): number | undefined {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.min(Math.floor(parsed), DEEPSEEK_MAX_OUTPUT_TOKENS);
}
