/**
 * @jest-environment node
 */
/**
 * 应用自动更新（APK）的纯逻辑：
 * 版本比较、清单生成、meta 容错。
 */
import {
  buildManifest,
  compareVersions,
  emptyMeta,
  normalizeAppId,
  normalizeMeta,
  normalizeVersion,
  sha256Hex,
} from "../app/utils/server/updates";

describe("compareVersions", () => {
  test("按段比较数字", () => {
    expect(compareVersions("1.2.3", "1.2.2")).toBeGreaterThan(0);
    expect(compareVersions("1.2.2", "1.2.10")).toBeLessThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("2.0.0", "1.9.9")).toBeGreaterThan(0);
  });

  test("段数不同：短的更旧", () => {
    expect(compareVersions("1.2", "1.2.0")).toBeLessThan(0);
    expect(compareVersions("1.2.0", "1.2")).toBeGreaterThan(0);
  });

  test("预发布标签：数字比字符串新", () => {
    expect(compareVersions("1.2.3", "1.2.3-beta")).toBeGreaterThan(0);
    expect(compareVersions("1.2.3-beta", "1.2.3")).toBeLessThan(0);
    expect(compareVersions("1.2.3-beta.2", "1.2.3-beta.1")).toBeGreaterThan(0);
  });

  test("日期式版本也能比较", () => {
    expect(compareVersions("2026.12.05", "2026.11.30")).toBeGreaterThan(0);
  });
});

describe("normalizeAppId / normalizeVersion", () => {
  test("app 只保留小写字母数字下划线横线", () => {
    expect(normalizeAppId("Calculator Pro!")).toBe("calculatorpro");
    expect(normalizeAppId("  my_app-1  ")).toBe("my_app-1");
    expect(normalizeAppId("../../etc")).toBe("etc");
    expect(normalizeAppId("")).toBe("");
  });

  test("版本号过滤危险字符并限长", () => {
    expect(normalizeVersion(" 1.2.3 ")).toBe("1.2.3");
    expect(normalizeVersion("1.2.3/../../x")).toBe("1.2.3....x");
    expect(normalizeVersion("x".repeat(80)).length).toBe(40);
    expect(normalizeVersion("")).toBe("");
  });
});

describe("normalizeMeta", () => {
  const release = (version: string, sha = "a".repeat(64)) => ({
    version,
    size: 100,
    sha256: sha,
    notes: "n",
    publishedAt: 1,
  });

  test("丢弃 sha256 非法的条目", () => {
    const meta = normalizeMeta(
      { history: [release("1.0.0"), { version: "2.0.0", sha256: "bad" }] },
      "app",
    );
    expect(meta.history.map((item) => item.version)).toEqual(["1.0.0"]);
  });

  test("没有 latest 时从 history 里挑最大版本", () => {
    const meta = normalizeMeta(
      { history: [release("1.0.0"), release("2.1.0"), release("2.0.0")] },
      "app",
    );
    expect(meta.latest?.version).toBe("2.1.0");
  });

  test("history 最多保留 5 个", () => {
    const meta = normalizeMeta(
      {
        history: Array.from({ length: 9 }, (_, i) => release(`1.0.${i}`)),
      },
      "app",
    );
    expect(meta.history).toHaveLength(5);
  });

  test("脏数据返回空 meta", () => {
    expect(normalizeMeta(null, "app")).toEqual(emptyMeta("app"));
    expect(normalizeMeta("oops", "app")).toEqual(emptyMeta("app"));
    expect(normalizeMeta({}, "app").latest).toBeNull();
  });
});

describe("buildManifest / sha256Hex", () => {
  test("拼出 path 和绝对 url", () => {
    const meta = normalizeMeta(
      {
        latest: {
          version: "1.2.3",
          size: 10,
          sha256: "b".repeat(64),
          notes: "hello",
          publishedAt: 1,
        },
      },
      "calculator",
    );

    const manifest = buildManifest(meta, "https://app.example.com/")!;
    expect(manifest.path).toBe("/api/updates/calculator/1.2.3");
    expect(manifest.url).toBe(
      "https://app.example.com/api/updates/calculator/1.2.3",
    );
    expect(manifest.version).toBe("1.2.3");
    expect(manifest.notes).toBe("hello");
  });

  test("没有版本时返回 null", () => {
    expect(buildManifest(emptyMeta("app"), "https://x")).toBeNull();
  });

  test("sha256 十六进制", () => {
    const digest = sha256Hex(new Uint8Array([1, 2, 3]));
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    // 同样的内容结果稳定
    expect(sha256Hex(new Uint8Array([1, 2, 3]))).toBe(digest);
  });
});
