import {
  dedupeModels,
  mergeModelLists,
  modelKey,
} from "../app/utils/model-list";
import type { LLMModel } from "../app/client/api";

/**
 * 真实事故：`config.merge()` 用 `provider === provider` 比较（对象引用），
 * 持久化里的 provider 是 JSON.parse 出来的新对象，永远不相等 →
 * 每次启动把整份模型列表再追加一遍：239 × 168 = 40152 条、5.7MB。
 *
 * 这里锁住三件事：
 *   1. 去重能收敛这种整数倍膨胀；
 *   2. merge 是幂等的（加载多少次都不变长）；
 *   3. 用户的 available 修改不会因为去重丢掉。
 */

function model(name: string, providerId = "openai"): LLMModel {
  return {
    name,
    available: true,
    sorted: 1,
    provider: {
      id: providerId,
      providerName: providerId,
      providerType: providerId,
      sorted: 1,
    },
  };
}

function makeDefaults(count = 239): LLMModel[] {
  return Array.from({ length: count }, (_, i) => model(`model-${i}`));
}

describe("modelKey", () => {
  test("同 provider 下同名模型才是同一个", () => {
    expect(modelKey(model("gpt-4", "openai"))).toBe("openai@gpt-4");
    expect(modelKey(model("gpt-4", "azure"))).not.toBe(
      modelKey(model("gpt-4", "openai")),
    );
  });

  test("没有 id 时退回 providerName，没有名字也能算 key", () => {
    expect(
      modelKey({ name: "x", provider: { providerName: "OpenAI" } } as any),
    ).toBe("OpenAI@x");
    expect(modelKey(null)).toBe("unknown@");
  });
});

describe("dedupeModels", () => {
  test("239 × 168 的膨胀数据能收敛回 239 条", () => {
    const defaults = makeDefaults();
    const bloated: LLMModel[] = [];
    for (let round = 0; round < 168; round += 1) {
      bloated.push(...defaults.map((m) => JSON.parse(JSON.stringify(m))));
    }
    expect(bloated).toHaveLength(239 * 168);

    const deduped = dedupeModels(bloated);
    expect(deduped).toHaveLength(239);
    expect(deduped[0].name).toBe("model-0");
  });

  test("保留最后一条（用户后来的修改生效）", () => {
    const first = model("gpt-4");
    const last = { ...model("gpt-4"), available: false };
    const deduped = dedupeModels([first, last]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].available).toBe(false);
  });

  test("顺序按首次出现的位置", () => {
    const deduped = dedupeModels([
      model("c"),
      model("a"),
      model("c"),
      model("b"),
    ]);
    expect(deduped.map((m) => m.name)).toEqual(["c", "a", "b"]);
  });

  test("脏数据被丢掉", () => {
    const deduped = dedupeModels([
      null,
      undefined,
      { available: true },
      { name: "" },
      model("ok"),
    ] as any);
    expect(deduped.map((m) => m.name)).toEqual(["ok"]);
  });

  test("非数组输入返回空数组", () => {
    expect(dedupeModels(undefined)).toEqual([]);
    expect(dedupeModels("nope" as any)).toEqual([]);
  });

  test("4 万条也很快（不能是 O(n²)）", () => {
    const bloated: LLMModel[] = [];
    for (let round = 0; round < 168; round += 1) {
      bloated.push(...makeDefaults());
    }

    const startedAt = Date.now();
    const deduped = dedupeModels(bloated);
    const ms = Date.now() - startedAt;

    expect(deduped).toHaveLength(239);
    expect(ms).toBeLessThan(500);
  });
});

describe("mergeModelLists", () => {
  test("幂等：连跑 200 次也不会变长", () => {
    const defaults = makeDefaults();
    let persisted: LLMModel[] = [];

    for (let i = 0; i < 200; i += 1) {
      persisted = mergeModelLists(defaults, persisted);
    }

    expect(persisted).toHaveLength(239);
  });

  test("持久化里的同 key 模型覆盖默认项（available 开关要保住）", () => {
    const defaults = makeDefaults(3);
    const persisted = [
      { ...JSON.parse(JSON.stringify(model("model-1"))), available: false },
    ];

    const merged = mergeModelLists(defaults, persisted);
    expect(merged).toHaveLength(3);
    expect(merged[1].name).toBe("model-1");
    expect(merged[1].available).toBe(false);
    // 其它模型不受影响
    expect(merged[0].available).toBe(true);
  });

  test("持久化里多出来的模型按原顺序追加", () => {
    const defaults = makeDefaults(2);
    const persisted = [model("extra-a"), model("extra-b")];

    const merged = mergeModelLists(defaults, persisted);
    expect(merged.map((m) => m.name)).toEqual([
      "model-0",
      "model-1",
      "extra-a",
      "extra-b",
    ]);
  });

  test("持久化里重复的模型只保留一条", () => {
    const merged = mergeModelLists(
      [],
      [model("dup"), model("dup"), model("dup")],
    );
    expect(merged).toHaveLength(1);
  });

  test("持久化状态缺失/脏数据时退回默认列表", () => {
    const defaults = makeDefaults(3);
    expect(mergeModelLists(defaults, undefined).map((m) => m.name)).toEqual([
      "model-0",
      "model-1",
      "model-2",
    ]);
    expect(mergeModelLists(defaults, {} as any)).toHaveLength(3);
  });
});
