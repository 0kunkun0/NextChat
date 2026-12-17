import { StoreKey } from "../../constant";

/**
 * 云端数据压缩包（导出一份可以换数据库的完整快照）。
 *
 * 用途：
 *   1. 把云端全部数据抓成一个文件留档 / 搬到另一台机器；
 *   2. 换了 Upstash 库之后，用这个文件「全量修复云端」，不用一台台设备重传。
 *
 * 注意：
 *   - 内容是**明文**（下载前已经用钥匙解密过），所以别随便发人；
 *   - 不包含 API Key 之类的 access-control 也可以选择带（现在带，方便整机迁移）。
 */

export type CloudArchive = {
  app: "nextchat";
  version: number;
  exportedAt: number;
  /** 来自哪个备份前缀（仅供人看） */
  backupName: string;
  /** 本地 AppState 结构（key 是 StoreKey） */
  state: Record<string, any>;
  /** 知识库（如果云端有） */
  knowledge?: any;
  /** 输入框草稿（如果云端有；可能是明文 payload 或加密信封） */
  draft?: any;
};

export const ARCHIVE_APP = "nextchat";
export const ARCHIVE_VERSION = 1;

/** 生成压缩包内容（紧凑 JSON，避免文件过大） */
export function buildCloudArchive(options: {
  state: Record<string, any>;
  knowledge?: any;
  draft?: any;
  backupName?: string;
}): string {
  const archive: CloudArchive = {
    app: ARCHIVE_APP,
    version: ARCHIVE_VERSION,
    exportedAt: Date.now(),
    backupName: options.backupName ?? "",
    state: options.state ?? {},
  };
  if (options.knowledge !== undefined && options.knowledge !== null) {
    archive.knowledge = options.knowledge;
  }
  if (options.draft !== undefined && options.draft !== null) {
    archive.draft = options.draft;
  }
  return JSON.stringify(archive);
}

/**
 * 解析压缩包。
 * @throws 格式不对时抛 `INVALID_ARCHIVE`
 */
export function parseCloudArchive(text: string): CloudArchive {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("INVALID_ARCHIVE");
  }

  if (!parsed || parsed.app !== ARCHIVE_APP) throw new Error("INVALID_ARCHIVE");
  if (!parsed.state || typeof parsed.state !== "object") {
    throw new Error("INVALID_ARCHIVE");
  }

  // 至少要有一个认识的 store，否则多半是把别的 JSON 当压缩包了
  const known = [
    StoreKey.Chat,
    StoreKey.Config,
    StoreKey.Mask,
    StoreKey.Prompt,
    StoreKey.Access,
  ];
  const hasKnown = known.some((key) => parsed.state[key] !== undefined);
  if (!hasKnown) throw new Error("INVALID_ARCHIVE");

  return {
    app: ARCHIVE_APP,
    version: Number(parsed.version) || ARCHIVE_VERSION,
    exportedAt: Number(parsed.exportedAt) || 0,
    backupName: typeof parsed.backupName === "string" ? parsed.backupName : "",
    state: parsed.state,
    knowledge: parsed.knowledge,
    draft: parsed.draft,
  };
}

/** 文件名：nextchat-cloud-2026-01-01-1234.json */
export function archiveFileName(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `nextchat-cloud-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}
