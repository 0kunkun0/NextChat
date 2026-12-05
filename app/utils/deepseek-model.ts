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

/** 上游当前支持的模型 */
export const DEEPSEEK_MODELS = ["deepseek-flash", "deepseek-v4-pro"];

/** 默认模型（轻量、便宜的那个） */
export const DEEPSEEK_DEFAULT_MODEL = "deepseek-flash";

/** 推理/重型模型 */
export const DEEPSEEK_PRO_MODEL = "deepseek-v4-pro";

const LEGACY_REASONER = [
  "deepseek-reasoner",
  "deepseek-r1",
  "deepseek-r1-0528",
  "deepseek-r1-lite",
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
 * - `deepseek-reasoner` / `deepseek-r1*` → `deepseek-v4-pro`
 * - 其它 `deepseek-*`（chat / coder / v3 …）→ `deepseek-flash`
 * - 非 DeepSeek 的模型名原样返回（不能误伤别的 provider）
 */
export function normalizeDeepSeekModel(model?: string | null): string {
  const name = (model ?? "").trim();
  if (!name) return DEEPSEEK_DEFAULT_MODEL;
  if (DEEPSEEK_MODELS.includes(name.toLowerCase())) {
    return name.toLowerCase();
  }
  if (!isDeepSeekModel(name)) return name;

  const lower = name.toLowerCase();
  if (LEGACY_REASONER.some((legacy) => lower.startsWith(legacy))) {
    return DEEPSEEK_PRO_MODEL;
  }
  return DEEPSEEK_DEFAULT_MODEL;
}
