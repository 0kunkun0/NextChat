import type { LLMModel } from "../client/api";

/**
 * 模型列表的合并与去重。
 *
 * 背景：`config.merge()` 以前用 `v.provider === pModel.provider` 判断「是不是同
 * 一个模型」，而 provider 是对象 —— 持久化里那份是 JSON.parse 出来的新对象，
 * 引用永远不相等。结果每次启动都把整份模型列表再追加一遍：
 * 239 个模型 × 168 次加载 = 40152 条、5.7MB，全被同步到云端。
 *
 * 这里改成「按 provider.id + name 比较」的纯字符串键。
 */

type ModelLike = {
  name?: string;
  provider?: { id?: string; providerName?: string };
  [key: string]: any;
};

/** 模型的稳定标识：`providerId@name` */
export function modelKey(model: ModelLike | null | undefined): string {
  const name = typeof model?.name === "string" ? model.name : "";
  const provider =
    model?.provider?.id ?? model?.provider?.providerName ?? "unknown";
  return `${provider}@${name}`;
}

/** 丢掉没有名字的脏数据 */
function isValidModel(model: unknown): model is LLMModel {
  return (
    !!model &&
    typeof model === "object" &&
    typeof (model as ModelLike).name === "string" &&
    (model as ModelLike).name !== ""
  );
}

/**
 * 去重（保留**最后一条**，这样用户对 available 的修改不会丢）。
 * @param models 任意模型数组（可能含脏数据）
 */
export function dedupeModels(models: unknown): LLMModel[] {
  if (!Array.isArray(models)) return [];

  // 先按 key 收敛到 Map（后面的覆盖前面的），再按首次出现顺序输出
  const map = new Map<string, LLMModel>();
  const order: string[] = [];

  for (const raw of models) {
    if (!isValidModel(raw)) continue;
    const key = modelKey(raw);
    if (!map.has(key)) order.push(key);
    map.set(key, raw);
  }

  return order.map((key) => map.get(key)!);
}

/**
 * 合并「内置默认模型」与「持久化的模型」。
 *
 * - 默认列表负责提供顺序与新增模型；
 * - 持久化的同 key 模型覆盖默认项（保留用户的 available 等修改）；
 * - 持久化里多出来的（用户发现的新模型）追加在后面；
 * - 结果一定是去重的：**多次调用不会变长**。
 */
export function mergeModelLists(
  defaults: LLMModel[],
  persisted: unknown,
): LLMModel[] {
  const base = dedupeModels(defaults);
  const overrides = new Map<string, LLMModel>();

  for (const model of dedupeModels(persisted)) {
    overrides.set(modelKey(model), model);
  }

  const seen = new Set<string>();
  const merged: LLMModel[] = [];

  for (const model of base) {
    const key = modelKey(model);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(overrides.get(key) ?? model);
  }

  // 持久化里多出来的模型：保持它们原有的先后顺序
  for (const model of overrides.values()) {
    const key = modelKey(model);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(model);
  }

  return merged;
}
