import {
  ARCHIVE_APP,
  archiveFileName,
  buildCloudArchive,
  parseCloudArchive,
} from "../app/utils/cloud/archive";

/**
 * 云端压缩包：换数据库之后用它全量修复云端。
 * 这里只测格式（构建 / 解析 / 校验），真正的上传由 upstash 集成测试覆盖。
 */
const state = {
  chat: { sessions: [{ id: "s1", topic: "t" }], currentSessionIndex: 0 },
  "access-control": { openaiApiKey: "sk-x" },
  "app-config": { theme: "auto" },
  "mask-store": { masks: {} },
  "prompt-store": { prompts: {} },
};

describe("buildCloudArchive / parseCloudArchive", () => {
  test("往返一致", () => {
    const json = buildCloudArchive({
      state,
      knowledge: { docs: [], chunks: [] },
      backupName: "libmylib",
    });

    const archive = parseCloudArchive(json);
    expect(archive.app).toBe(ARCHIVE_APP);
    expect(archive.backupName).toBe("libmylib");
    expect(archive.state.chat.sessions).toHaveLength(1);
    expect(archive.knowledge).toEqual({ docs: [], chunks: [] });
    expect(archive.exportedAt).toBeGreaterThan(0);
  });

  test("没有知识库时不写 knowledge 字段", () => {
    const archive = parseCloudArchive(
      buildCloudArchive({ state, backupName: "x" }),
    );
    expect(archive.knowledge).toBeUndefined();
  });

  test("不是压缩包 → INVALID_ARCHIVE", () => {
    expect(() => parseCloudArchive("not json")).toThrow("INVALID_ARCHIVE");
    expect(() => parseCloudArchive(JSON.stringify({ hello: 1 }))).toThrow(
      "INVALID_ARCHIVE",
    );
    expect(() =>
      parseCloudArchive(JSON.stringify({ app: "other", state: {} })),
    ).toThrow("INVALID_ARCHIVE");
    // 没有任何认识的 store：多半是拿错了文件
    expect(() =>
      parseCloudArchive(
        JSON.stringify({ app: ARCHIVE_APP, version: 1, state: { foo: 1 } }),
      ),
    ).toThrow("INVALID_ARCHIVE");
  });

  test("文件名带日期时间", () => {
    const name = archiveFileName(new Date(2026, 0, 2, 3, 4, 5));
    expect(name).toBe("nextchat-cloud-2026-01-02-0304.json");
  });
});
