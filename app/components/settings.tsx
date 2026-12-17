import { useState, useEffect, useMemo, useRef } from "react";

import styles from "./settings.module.scss";

import ResetIcon from "../icons/reload.svg";
import AddIcon from "../icons/add.svg";
import CloseIcon from "../icons/close.svg";
import CopyIcon from "../icons/copy.svg";
import ClearIcon from "../icons/clear.svg";
import LoadingIcon from "../icons/three-dots.svg";
import EditIcon from "../icons/edit.svg";
import FireIcon from "../icons/fire.svg";
import EyeIcon from "../icons/eye.svg";
import DownloadIcon from "../icons/download.svg";
import UploadIcon from "../icons/upload.svg";
import ConfigIcon from "../icons/config.svg";
import ConfirmIcon from "../icons/confirm.svg";

import ConnectionIcon from "../icons/connection.svg";
import CloudSuccessIcon from "../icons/cloud-success.svg";
import CloudFailIcon from "../icons/cloud-fail.svg";
import { trackSettingsPageGuideToCPaymentClick } from "../utils/auth-settings-events";
import {
  Input,
  List,
  ListItem,
  Modal,
  PasswordInput,
  Popover,
  Select,
  showConfirm,
  showPrompt,
  showToast,
} from "./ui-lib";
import { ModelConfigList } from "./model-config";

import { IconButton } from "./button";
import {
  SubmitKey,
  useChatStore,
  Theme,
  useUpdateStore,
  useAccessStore,
  useAppConfig,
} from "../store";

import Locale, {
  AllLangs,
  ALL_LANG_OPTIONS,
  changeLang,
  getLang,
} from "../locales";
import { copyToClipboard, downloadAs, semverCompare } from "../utils";
import {
  ACCESS_CODE_PREFIX,
  Anthropic,
  Azure,
  Baidu,
  Tencent,
  ByteDance,
  Alibaba,
  Moonshot,
  XAI,
  Google,
  GoogleSafetySettingsThreshold,
  OPENAI_BASE_URL,
  Path,
  RELEASE_URL,
  STORAGE_KEY,
  StoreKey,
  ServiceProvider,
  SlotID,
  UPDATE_URL,
  Stability,
  Iflytek,
  SAAS_CHAT_URL,
  ChatGLM,
  DeepSeek,
  SiliconFlow,
  AI302,
} from "../constant";
import { Prompt, SearchService, usePromptStore } from "../store/prompt";
import { ErrorBoundary } from "./error";
import { InputRange } from "./input-range";
import { useNavigate } from "react-router-dom";
import { Avatar, AvatarPicker } from "./emoji";
import { getClientConfig } from "../config/client";
import { useSyncStore } from "../store/sync";
import { useLowMemoryStore } from "../store/low-memory";
import { useDebugLogStore } from "../store/debug-log";
import { nanoid } from "nanoid";
import { useMaskStore } from "../store/mask";
import { ProviderType } from "../utils/cloud";
import { TTSConfigList } from "./tts-config";
import { RealtimeConfigList } from "./realtime-chat/realtime-config";
import { createUpstashClient, isAbortError } from "../utils/cloud/upstash";
import { getLocalAppState, setLocalAppState } from "../utils/sync";
import { saveBackup } from "../utils/backup";
import { DeepseekImportSection } from "./deepseek-import";
import { KnowledgeSettingsSection } from "./knowledge-settings";
import { RemoteBackupImportSection } from "./remote-backup-import";
import {
  KNOWLEDGE_SYNC_KEY,
  exportKnowledgeJson,
  hashKnowledge,
  importKnowledgeJson,
} from "../utils/knowledge/sync";
import {
  DRAFT_SYNC_KEY,
  applyRemoteDraftStore,
  exportDraftJson,
  prepareDraftStore,
} from "../utils/draft-sync";
import { useKnowledgeStore } from "../store/knowledge";
import { LocalBackupSection } from "./local-backup";
import { refreshServiceWorkerCache } from "../utils/sw-version";
import { AccountModal } from "./account";
import { ConsoleModal } from "./console";
import { useAuthStore } from "../store/auth";
import {
  archiveFileName,
  buildCloudArchive,
  parseCloudArchive,
} from "../utils/cloud/archive";
import { SyncConflictModal } from "./sync-conflict";
import {
  buildSyncedHashes,
  mergeByChoices,
  planSync,
  type ConflictChoice,
  type SyncConflict,
} from "../utils/sync-merge";
import { createKdfParams, isCryptoAvailable, keyedHash } from "../utils/crypto";
import {
  EncryptionLockedError,
  ensureBundle,
  makeChunkHooks,
  makeDecodeHook,
  makePrepareHook,
} from "../utils/crypto-flow";
import {
  clearRememberedKey,
  lockKey,
  saveRememberedKey,
  setActiveBundle,
} from "../utils/crypto-session";
import { askEncryptPassword } from "./password-modal";
import dynamic from "next/dynamic";

// 调试日志查看器：单独打成一个 chunk，点开才加载
const DebugLogModal = dynamic(
  () => import("./debug-log").then((mod) => mod.DebugLogModal),
  { ssr: false },
);

function EditPromptModal(props: { id: string; onClose: () => void }) {
  const promptStore = usePromptStore();
  const prompt = promptStore.get(props.id);

  return prompt ? (
    <div className="modal-mask">
      <Modal
        title={Locale.Settings.Prompt.EditModal.Title}
        onClose={props.onClose}
        actions={[
          <IconButton
            key=""
            onClick={props.onClose}
            text={Locale.UI.Confirm}
            bordered
          />,
        ]}
      >
        <div className={styles["edit-prompt-modal"]}>
          <input
            type="text"
            value={prompt.title}
            readOnly={!prompt.isUser}
            className={styles["edit-prompt-title"]}
            onInput={(e) =>
              promptStore.updatePrompt(
                props.id,
                (prompt) => (prompt.title = e.currentTarget.value),
              )
            }
          ></input>
          <Input
            value={prompt.content}
            readOnly={!prompt.isUser}
            className={styles["edit-prompt-content"]}
            rows={10}
            onInput={(e) =>
              promptStore.updatePrompt(
                props.id,
                (prompt) => (prompt.content = e.currentTarget.value),
              )
            }
          ></Input>
        </div>
      </Modal>
    </div>
  ) : null;
}

function UserPromptModal(props: { onClose?: () => void }) {
  const promptStore = usePromptStore();
  const userPrompts = promptStore.getUserPrompts();
  const builtinPrompts = SearchService.builtinPrompts;
  const allPrompts = userPrompts.concat(builtinPrompts);
  const [searchInput, setSearchInput] = useState("");
  const [searchPrompts, setSearchPrompts] = useState<Prompt[]>([]);
  const prompts = searchInput.length > 0 ? searchPrompts : allPrompts;

  const [editingPromptId, setEditingPromptId] = useState<string>();

  useEffect(() => {
    if (searchInput.length > 0) {
      const searchResult = SearchService.search(searchInput);
      setSearchPrompts(searchResult);
    } else {
      setSearchPrompts([]);
    }
  }, [searchInput]);

  return (
    <div className="modal-mask">
      <Modal
        title={Locale.Settings.Prompt.Modal.Title}
        onClose={() => props.onClose?.()}
        actions={[
          <IconButton
            key="add"
            onClick={() => {
              const promptId = promptStore.add({
                id: nanoid(),
                createdAt: Date.now(),
                title: "Empty Prompt",
                content: "Empty Prompt Content",
              });
              setEditingPromptId(promptId);
            }}
            icon={<AddIcon />}
            bordered
            text={Locale.Settings.Prompt.Modal.Add}
          />,
        ]}
      >
        <div className={styles["user-prompt-modal"]}>
          <input
            type="text"
            className={styles["user-prompt-search"]}
            placeholder={Locale.Settings.Prompt.Modal.Search}
            value={searchInput}
            onInput={(e) => setSearchInput(e.currentTarget.value)}
          ></input>

          <div className={styles["user-prompt-list"]}>
            {prompts.map((v, _) => (
              <div className={styles["user-prompt-item"]} key={v.id ?? v.title}>
                <div className={styles["user-prompt-header"]}>
                  <div className={styles["user-prompt-title"]}>{v.title}</div>
                  <div className={styles["user-prompt-content"] + " one-line"}>
                    {v.content}
                  </div>
                </div>

                <div className={styles["user-prompt-buttons"]}>
                  {v.isUser && (
                    <IconButton
                      icon={<ClearIcon />}
                      className={styles["user-prompt-button"]}
                      onClick={async () => {
                        // 快捷指令删了没法恢复（只能手动重建），先确认一下
                        const ok = await showConfirm(
                          Locale.Settings.Prompt.Modal.DeleteConfirm(v.title),
                        );
                        if (!ok) return;
                        promptStore.remove(v.id!);
                      }}
                    />
                  )}
                  {v.isUser ? (
                    <IconButton
                      icon={<EditIcon />}
                      className={styles["user-prompt-button"]}
                      onClick={() => setEditingPromptId(v.id)}
                    />
                  ) : (
                    <IconButton
                      icon={<EyeIcon />}
                      className={styles["user-prompt-button"]}
                      onClick={() => setEditingPromptId(v.id)}
                    />
                  )}
                  <IconButton
                    icon={<CopyIcon />}
                    className={styles["user-prompt-button"]}
                    onClick={() => copyToClipboard(v.content)}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </Modal>

      {editingPromptId !== undefined && (
        <EditPromptModal
          id={editingPromptId!}
          onClose={() => setEditingPromptId(undefined)}
        />
      )}
    </div>
  );
}

function DangerItems() {
  const chatStore = useChatStore();
  const appConfig = useAppConfig();

  return (
    <List>
      <ListItem
        title={Locale.Settings.Danger.Reset.Title}
        subTitle={Locale.Settings.Danger.Reset.SubTitle}
      >
        <IconButton
          aria={Locale.Settings.Danger.Reset.Title}
          text={Locale.Settings.Danger.Reset.Action}
          onClick={async () => {
            if (await showConfirm(Locale.Settings.Danger.Reset.Confirm)) {
              appConfig.reset();
            }
          }}
          type="danger"
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.Danger.Clear.Title}
        subTitle={Locale.Settings.Danger.Clear.SubTitle}
      >
        <IconButton
          aria={Locale.Settings.Danger.Clear.Title}
          text={Locale.Settings.Danger.Clear.Action}
          onClick={async () => {
            if (await showConfirm(Locale.Settings.Danger.Clear.Confirm)) {
              chatStore.clearAllData();
            }
          }}
          type="danger"
        />
      </ListItem>
    </List>
  );
}

function CheckButton() {
  const syncStore = useSyncStore();

  const couldCheck = useMemo(() => {
    return syncStore.cloudSync();
  }, [syncStore]);

  const [checkState, setCheckState] = useState<
    "none" | "checking" | "success" | "failed"
  >("none");

  async function check() {
    setCheckState("checking");
    const valid = await syncStore.check();
    setCheckState(valid ? "success" : "failed");
  }

  if (!couldCheck) return null;

  return (
    <IconButton
      text={Locale.Settings.Sync.Config.Modal.Check}
      bordered
      onClick={check}
      icon={
        checkState === "none" ? (
          <ConnectionIcon />
        ) : checkState === "checking" ? (
          <LoadingIcon />
        ) : checkState === "success" ? (
          <CloudSuccessIcon />
        ) : checkState === "failed" ? (
          <CloudFailIcon />
        ) : (
          <ConnectionIcon />
        )
      }
    ></IconButton>
  );
}

function SyncConfigModal(props: { onClose?: () => void }) {
  const syncStore = useSyncStore();
  const accessStore = useAccessStore();
  const auth = useAuthStore();
  const [loadingDefaults, setLoadingDefaults] = useState(false);

  /**
   * 账号级别对同步的限制（数字越小越高）：
   *   1 级 = 备份名自定义
   *   2 级 = 备份名锁定为账号名（输入框置灰）
   *   3 级 = 不能用服务端 Upstash（地址 / 令牌必须自己填）
   * 服务端在每次同步前还会再校验一次（/api/sync/verify）。
   */
  const level = auth.level;
  const mustUseOwnDb = level === 3;
  /**
   * 2 级账号的备份名锁定为账号名。
   *
   * 单独拿出来当「锁定」标志：即使 store 里被改过/服务端默认值写进来，
   * 输入框也只会显示账号名，而且 onChange 会被忽略。
   */
  const backupNameLocked = level === 2 && !!auth.username;
  const lockedBackupName = auth.username ?? "";

  // 级别 2：把已有配置里的备份名改回账号名
  useEffect(() => {
    if (level !== 2 || !auth.username) return;
    if (syncStore.upstash.username !== auth.username) {
      syncStore.update(
        (config) => (config.upstash.username = auth.username as string),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, auth.username]);

  /**
   * 从服务端 .env 取 Upstash 默认配置。
   * 必须带上访问密码：服务端只对通过校验的请求返回令牌，
   * 这样 F12 / 前端 bundle 里都看不到 Upstash Token。
   */
  const fetchUpstashDefaults = async () => {
    setLoadingDefaults(true);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (accessStore.enabledAccessControl() && accessStore.accessCode) {
        headers.Authorization = `Bearer ${ACCESS_CODE_PREFIX}${accessStore.accessCode}`;
      }

      const res = await fetch("/api/sync/upstash", { method: "POST", headers });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || data?.error) {
        console.error("[Upstash] failed to fetch defaults", res.status, data);
        showToast(
          data?.msg || Locale.Settings.Sync.Config.UpStash.Default.Failed,
        );
        return;
      }

      syncStore.update((config) => {
        config.provider = ProviderType.UpStash;
        config.upstash.endpoint = String(data.endpoint ?? "").replace(
          /\/+$/,
          "",
        );
        /**
         * 备份名：
         *   - 2 级账号固定为账号名，不能被服务端默认备份名覆盖；
         *   - 其它情况用服务端给的默认值（有的话）。
         */
        if (level === 2 && auth.username) {
          config.upstash.username = auth.username;
        } else if (data.username) {
          config.upstash.username = String(data.username);
        }
        config.upstash.apiKey = String(data.apiKey ?? "");
      });
      showToast(Locale.Settings.Sync.Config.UpStash.Default.Success);
    } catch (e) {
      console.error("[Upstash] failed to fetch defaults", e);
      showToast(Locale.Settings.Sync.Config.UpStash.Default.Failed);
    } finally {
      setLoadingDefaults(false);
    }
  };

  return (
    <div className="modal-mask">
      <Modal
        title={Locale.Settings.Sync.Config.Modal.Title}
        onClose={() => props.onClose?.()}
        actions={[
          <CheckButton key="check" />,
          <IconButton
            key="confirm"
            onClick={props.onClose}
            icon={<ConfirmIcon />}
            bordered
            text={Locale.UI.Confirm}
          />,
        ]}
      >
        <List>
          <ListItem
            title={Locale.Settings.Sync.Config.SyncType.Title}
            subTitle={Locale.Settings.Sync.Config.SyncType.SubTitle}
          >
            <select
              value={syncStore.provider}
              onChange={(e) => {
                syncStore.update(
                  (config) =>
                    (config.provider = e.target.value as ProviderType),
                );
              }}
            >
              {Object.entries(ProviderType).map(([k, v]) => (
                <option value={v} key={k}>
                  {k}
                </option>
              ))}
            </select>
          </ListItem>

          <ListItem
            title={Locale.Settings.Sync.Config.Proxy.Title}
            subTitle={Locale.Settings.Sync.Config.Proxy.SubTitle}
          >
            <input
              type="checkbox"
              checked={syncStore.useProxy}
              onChange={(e) => {
                syncStore.update(
                  (config) => (config.useProxy = e.currentTarget.checked),
                );
              }}
            ></input>
          </ListItem>
          {syncStore.useProxy ? (
            <ListItem
              title={Locale.Settings.Sync.Config.ProxyUrl.Title}
              subTitle={Locale.Settings.Sync.Config.ProxyUrl.SubTitle}
            >
              <input
                type="text"
                value={syncStore.proxyUrl}
                onChange={(e) => {
                  syncStore.update(
                    (config) => (config.proxyUrl = e.currentTarget.value),
                  );
                }}
              ></input>
            </ListItem>
          ) : null}
        </List>

        {syncStore.provider === ProviderType.WebDAV && (
          <>
            <List>
              <ListItem title={Locale.Settings.Sync.Config.WebDav.Endpoint}>
                <input
                  type="text"
                  value={syncStore.webdav.endpoint}
                  onChange={(e) => {
                    syncStore.update(
                      (config) =>
                        (config.webdav.endpoint = e.currentTarget.value),
                    );
                  }}
                ></input>
              </ListItem>

              <ListItem title={Locale.Settings.Sync.Config.WebDav.UserName}>
                <input
                  type="text"
                  value={syncStore.webdav.username}
                  onChange={(e) => {
                    syncStore.update(
                      (config) =>
                        (config.webdav.username = e.currentTarget.value),
                    );
                  }}
                ></input>
              </ListItem>
              <ListItem title={Locale.Settings.Sync.Config.WebDav.Password}>
                <PasswordInput
                  value={syncStore.webdav.password}
                  onChange={(e) => {
                    syncStore.update(
                      (config) =>
                        (config.webdav.password = e.currentTarget.value),
                    );
                  }}
                ></PasswordInput>
              </ListItem>
            </List>
          </>
        )}

        {syncStore.provider === ProviderType.UpStash && (
          <List>
            <ListItem
              title={Locale.Settings.Sync.Config.UpStash.Default.Title}
              subTitle={
                auth.username
                  ? Locale.Settings.Sync.Config.UpStash.Default.SubTitle
                  : Locale.Settings.Sync.Config.UpStash.Default.LoginRequired
              }
            >
              <IconButton
                icon={<DownloadIcon />}
                text={
                  loadingDefaults
                    ? Locale.Settings.Sync.Config.UpStash.Default.Loading
                    : Locale.Settings.Sync.Config.UpStash.Default.Button
                }
                bordered
                // 只有登录账号才能取服务端配置（访问密码只能拿来试用模型）
                disabled={!auth.username || loadingDefaults || mustUseOwnDb}
                onClick={fetchUpstashDefaults}
              />
            </ListItem>

            {/* 账号级别：决定备份名能不能改、能不能用服务端数据库 */}
            {level !== null && (
              <ListItem
                title={Locale.Settings.Sync.Level.Title(level)}
                subTitle={
                  mustUseOwnDb
                    ? Locale.Settings.Sync.Level.OwnDb
                    : level === 2
                    ? Locale.Settings.Sync.Level.Locked(auth.username ?? "")
                    : undefined
                }
              >
                <span />
              </ListItem>
            )}

            {/* 备份名称：级别 2 锁定为账号名（置灰） */}
            <ListItem
              title={Locale.Settings.Sync.Config.UpStash.UserName}
              subTitle={
                level === 2
                  ? Locale.Settings.Sync.Level.Locked(auth.username ?? "")
                  : undefined
              }
            >
              <input
                type="text"
                value={
                  backupNameLocked
                    ? lockedBackupName
                    : syncStore.upstash.username
                }
                placeholder={STORAGE_KEY}
                disabled={backupNameLocked}
                onChange={(e) => {
                  // 2 级账号不允许改备份名（即使 dom 被绕过也不写入）
                  if (backupNameLocked) return;
                  syncStore.update(
                    (config) =>
                      (config.upstash.username = e.currentTarget.value),
                  );
                }}
              ></input>
            </ListItem>

            <ListItem title={Locale.Settings.Sync.Config.UpStash.Endpoint}>
              <input
                type="text"
                value={syncStore.upstash.endpoint}
                onChange={(e) => {
                  syncStore.update(
                    (config) =>
                      (config.upstash.endpoint = e.currentTarget.value),
                  );
                }}
              ></input>
            </ListItem>

            <ListItem title={Locale.Settings.Sync.Config.UpStash.Password}>
              <PasswordInput
                value={syncStore.upstash.apiKey}
                onChange={(e) => {
                  syncStore.update(
                    (config) => (config.upstash.apiKey = e.currentTarget.value),
                  );
                }}
              ></PasswordInput>
            </ListItem>
            <ListItem
              title={Locale.Settings.Sync.Config.Compression.Title}
              subTitle={Locale.Settings.Sync.Config.Compression.SubTitle}
            >
              <input
                type="checkbox"
                checked={syncStore.useCompression}
                onChange={(e) => {
                  syncStore.update(
                    (config) =>
                      (config.useCompression = e.currentTarget.checked),
                  );
                }}
              ></input>
            </ListItem>
            <ListItem
              title={Locale.Settings.Sync.Config.ChunkSize.Title(
                syncStore.upstash.chunkSizeKB ?? 256,
              )}
              subTitle={Locale.Settings.Sync.Config.ChunkSize.SubTitle}
            >
              <input
                type="range"
                min={16}
                max={1024}
                step={16}
                value={syncStore.upstash.chunkSizeKB ?? 256}
                onChange={(e) => {
                  const value = Number(e.currentTarget.value) || 1024;
                  syncStore.update(
                    (config) => (config.upstash.chunkSizeKB = value),
                  );
                }}
              ></input>
            </ListItem>

            <ListItem
              title={Locale.Settings.Sync.Config.DeltaSync.Title}
              subTitle={Locale.Settings.Sync.Config.DeltaSync.SubTitle}
            >
              <input
                type="checkbox"
                aria-label={Locale.Settings.Sync.Config.DeltaSync.Title}
                checked={syncStore.upstash.deltaSync !== false}
                onChange={(e) =>
                  syncStore.update(
                    (config) =>
                      (config.upstash.deltaSync = e.currentTarget.checked),
                  )
                }
              ></input>
            </ListItem>
          </List>
        )}
      </Modal>
    </div>
  );
}

function SyncItems() {
  const syncStore = useSyncStore();
  const chatStore = useChatStore();
  const promptStore = usePromptStore();
  const maskStore = useMaskStore();
  const couldSync = useMemo(() => {
    return syncStore.cloudSync();
  }, [syncStore]);

  const [showSyncConfigModal, setShowSyncConfigModal] = useState(false);
  // 同步进度（上传 / 下载共用），在按钮上显示 x/y，不用一直干等
  const [syncProgress, setSyncProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  // 正在进行的同步任务：点错了可以立刻取消
  const [syncJob, setSyncJob] = useState<{
    type: "upload" | "download" | "sync";
    controller: AbortController;
  } | null>(null);

  /** 备份列表被别处改动时需要刷新，用来触发 LocalBackupSection 重读 */
  const [backupRefreshKey, setBackupRefreshKey] = useState(0);
  const refreshBackups = () => setBackupRefreshKey((n) => n + 1);
  /** 本地备份改成弹窗显示 */
  const [showBackupModal, setShowBackupModal] = useState(false);
  /**
   * 「删除云端已不存在的会话」：默认关闭，勾选后只对**下一次**上传生效，
   * 上传完自动取消勾选，避免误删。
   */
  const [deleteMissingOnUpload, setDeleteMissingOnUpload] = useState(false);

  /** 同步时检测到的冲突，非空时弹出选择框 */
  const [syncConflictState, setSyncConflictState] = useState<{
    conflicts: SyncConflict[];
    resolve: (choices: Record<string, ConflictChoice> | null) => void;
  } | null>(null);

  const progressLabel = (label: string) =>
    syncProgress
      ? syncProgress.total > 0
        ? `${label} ${syncProgress.done}/${syncProgress.total}`
        : label
      : null;

  // 进度是两种任务共用的状态：只有当前任务类型才显示在对应按钮上，
  // 否则下载的时候上传按钮也会跟着跳
  const uploadText =
    syncJob?.type === "upload"
      ? progressLabel(Locale.Settings.Sync.Uploading) ??
        Locale.Settings.Sync.Uploading
      : Locale.Settings.Sync.Upload;

  const downloadText =
    syncJob?.type === "download"
      ? progressLabel(Locale.Settings.Sync.Downloading) ??
        Locale.Settings.Sync.Downloading
      : Locale.Settings.Sync.Download;

  const syncText =
    syncJob?.type === "sync"
      ? progressLabel(Locale.Settings.Sync.Syncing) ??
        Locale.Settings.Sync.Syncing
      : Locale.Settings.Sync.Sync;

  // 云端数据的状态文案：分别显示上次上传 / 下载的时间
  const syncStateText = (() => {
    const formatTime = (time: number) =>
      time ? new Date(time).toLocaleString() : Locale.Settings.Sync.Never;

    if (!syncStore.lastUploadTime && !syncStore.lastDownloadTime) {
      // 兼容原版「同步」按钮留下的记录
      return syncStore.lastProvider
        ? `${new Date(syncStore.lastSyncTime).toLocaleString()} [${
            syncStore.lastProvider
          }]`
        : Locale.Settings.Sync.NotSyncYet;
    }

    return Locale.Settings.Sync.LastUploadDownload(
      formatTime(syncStore.lastUploadTime),
      formatTime(syncStore.lastDownloadTime),
    );
  })();

  const stateOverview = useMemo(() => {
    const sessions = chatStore.sessions;
    const messageCount = sessions.reduce((p, c) => p + c.messages.length, 0);

    return {
      chat: sessions.length,
      message: messageCount,
      prompt: Object.keys(promptStore.prompts).length,
      mask: Object.keys(maskStore.masks).length,
    };
  }, [chatStore.sessions, maskStore.masks, promptStore.prompts]);

  /** 统一的加密相关错误提示 */
  const showCryptoError = (e: any) => {
    if (!(e instanceof EncryptionLockedError)) return false;
    showToast(
      e.message === "wrong-password"
        ? Locale.Settings.Sync.Encryption.WrongPassword
        : e.message === "unsupported"
        ? Locale.Settings.Sync.Encryption.Unsupported
        : Locale.Settings.Sync.Encryption.Locked,
    );
    return true;
  };

  /**
   * 上传 / 下载的共同实现。
   * forceFull = true 时忽略哈希比对，把全部数据重新传一遍（用于修复云端或本地脏数据）。
   */
  const runUpload = async (
    forceFull = false,
    opts: { dropEncryption?: boolean } = {},
  ) => {
    const controller = new AbortController();
    setSyncJob({ type: "upload", controller });
    try {
      const client = createUpstashClient(syncStore, {
        signal: controller.signal,
      });
      const local = getLocalAppState();
      setSyncProgress(null);
      showToast(Locale.Settings.Sync.Uploading);

      // 开了加密就必须先有密钥，否则会把明文传上去
      const bundle = syncStore.encryption.enabled
        ? await ensureBundle(client)
        : null;
      if (syncStore.encryption.enabled && !bundle) {
        throw new EncryptionLockedError("locked");
      }
      if (bundle) syncStore.setEncryption({ enabled: true, unlocked: true });

      // 先让「上传中」这一帧渲染出来，再去做 JSON 序列化 / 分片这类重活
      await new Promise((resolve) => setTimeout(resolve, 0));

      // 知识库一起传（按 store 走增量：没变就不重传）
      const knowledgeJson = await exportKnowledgeJson().catch((e) => {
        console.warn("[Knowledge] export for sync failed", e);
        return undefined;
      });

      // 输入框草稿一起传：复用内容加密（开了加密就整包加密，否则明文）
      const draftStore = await prepareDraftStore(bundle, exportDraftJson());

      const stats = await client.upload(
        local,
        (done, total) => setSyncProgress({ done, total }),
        {
          forceFull,
          prepare: bundle ? makePrepareHook(bundle) : undefined,
          // 逐块加密（delta 布局用）：加密也能按会话增量
          ...(bundle ? makeChunkHooks(bundle) : {}),
          extraIndex: bundle
            ? { enc: bundle.params }
            : opts.dropEncryption
            ? { enc: undefined }
            : undefined,
          // 勾选了「删除云端已不存在的会话」才传，且只对这一次生效
          deleteMissing: deleteMissingOnUpload,
          extraStores: {
            ...(knowledgeJson ? { [KNOWLEDGE_SYNC_KEY]: knowledgeJson } : {}),
            [DRAFT_SYNC_KEY]: draftStore,
          },
        },
      );
      if (deleteMissingOnUpload) setDeleteMissingOnUpload(false);
      syncStore.markUploadTime();
      // 上传成功后云端 == 本地，记为下次同步的基线
      syncStore.markSynced(
        buildSyncedHashes(local?.[StoreKey.Chat]?.sessions ?? []),
      );
      if (stats.total === 0 && stats.deleted === 0) {
        showToast(Locale.Settings.Sync.NothingChanged);
      } else if (stats.deleted > 0) {
        showToast(Locale.Settings.Sync.UploadSuccessDeleted(stats.deleted));
      } else if (stats.skipped > 0) {
        showToast(Locale.Settings.Sync.UploadSuccessSkipped(stats.skipped));
      } else {
        showToast(Locale.Settings.Sync.UploadSuccess);
      }
    } catch (e) {
      if (isAbortError(e)) {
        showToast(Locale.Settings.Sync.Canceled);
      } else if (!showCryptoError(e)) {
        showToast(Locale.Settings.Sync.UploadFailed);
        console.error("[Upload]", e);
      }
    } finally {
      setSyncProgress(null);
      setSyncJob(null);
    }
  };

  /**
   * 把下载结果里的知识库 payload 写进 IndexedDB，并从 state 里剔除这个 key。
   *
   * 知识库不是 AppState 的一部分（它在独立的 IndexedDB 库里），
   * 所以不能交给 setLocalAppState；这个 key 也不该参与 mergeAppState。
   */
  const applyRemoteKnowledge = async (remote: any) => {
    // ⚠️ 下载回来的 store 是**已经解析好的对象**（upstash.download 里 parse 过），
    // 早期实现只接受字符串，导致「云端有知识库、下载后本地还是空的」。
    const payload = remote?.[KNOWLEDGE_SYNC_KEY];
    if (!payload) {
      // 云端索引里没有这条记录：说明这份备份上传时还没带知识库，
      // 用当前版本重新上传一次就会有了
      console.info("[Knowledge] no knowledge base in this backup");
      return;
    }
    try {
      const { docs, chunks } = await importKnowledgeJson(payload);
      // 先不建索引：等第一次检索（或打开片段选择器）时再算
      await useKnowledgeStore.getState().refresh({ rebuildIndex: false });
      console.info("[Knowledge] restored from cloud", { docs, chunks });
    } catch (e) {
      console.warn("[Knowledge] restore from cloud failed", e);
    } finally {
      delete remote[KNOWLEDGE_SYNC_KEY];
    }
  };

  const runDownload = async (forceFull = false) => {
    const controller = new AbortController();
    setSyncJob({ type: "download", controller });
    try {
      setSyncProgress(null);
      showToast(Locale.Settings.Sync.Downloading);
      const client = createUpstashClient(syncStore, {
        signal: controller.signal,
      });

      const startedAt = Date.now();
      const endedAt: Record<string, number> = {};
      const mark = (key: string) => {
        endedAt[key] = Date.now() - startedAt;
      };

      const local = getLocalAppState();
      // 下载会用云端整体覆盖本地：先自动存一份当前内容，
      // 手滑点错了还能在「本地备份」里换回来
      await saveBackup(local, "auto", syncStore.backupLimit).catch((e) =>
        console.warn("[Backup] auto backup before download failed", e),
      );
      refreshBackups();
      mark("backup");

      // 云端可能是加密的：先确认密钥（必要时弹窗要密码）
      const bundle = await ensureBundle(client);
      if (bundle) syncStore.setEncryption({ enabled: true, unlocked: true });
      mark("bundle");

      /**
       * 知识库的本地哈希：和云端索引里的 h 一致就让 download 跳过它。
       *
       * 知识库有 1~2MB（gzip 后 ~600KB），以前每次下载都会重传一遍，
       * 还要写 1.6MB 到 IndexedDB、重建 BM25 索引 —— 十几秒里很可能有它一份。
       */
      const knowledgeHash = await hashKnowledge().catch((e) => {
        console.warn("[Knowledge] hash failed, will download it", e);
        return undefined;
      });
      mark("knowledgeHash");

      // 把本地状态传进去：和远端哈希一致的项目直接跳过，不再下载
      const remote = await client.download(
        local,
        (done, total) => setSyncProgress({ done, total }),
        {
          forceFull,
          decode: bundle ? makeDecodeHook(bundle) : undefined,
          hashSession: bundle
            ? (json: string) => keyedHash(bundle.macKey, json)
            : undefined,
          // 逐块解密 / 哈希（加密的 delta 会话）
          ...(bundle ? makeChunkHooks(bundle) : {}),
          extraStoreHashes: knowledgeHash
            ? { [KNOWLEDGE_SYNC_KEY]: knowledgeHash }
            : undefined,
        },
      );
      if (!remote) {
        showToast(Locale.Settings.Sync.NoRemoteData);
        return;
      }
      mark("transfer");

      // 知识库单独落到 IndexedDB（它不是 AppState 的一部分）
      const skippedKnowledge = remote[KNOWLEDGE_SYNC_KEY] === undefined;
      await applyRemoteKnowledge(remote);
      mark("knowledgeImport");

      // 输入框草稿单独落到 localStorage（下载语义：云端覆盖本地草稿）
      await applyRemoteDraftStore(remote, bundle);

      // 只有完整下载成功才会覆盖本地数据
      setLocalAppState(remote);
      mark("apply");
      syncStore.markDownloadTime();
      // 覆盖后本地 == 云端，把这份状态记为下次同步的基线
      syncStore.markSynced(
        buildSyncedHashes((remote as any)?.[StoreKey.Chat]?.sessions ?? []),
      );
      console.info("[Sync] download timing", {
        ...endedAt,
        total: Date.now() - startedAt,
        skippedKnowledge,
        forceFull,
      });
      showToast(Locale.Settings.Sync.DownloadSuccess);
    } catch (e) {
      if (isAbortError(e)) {
        showToast(Locale.Settings.Sync.Canceled);
      } else if (!showCryptoError(e)) {
        showToast(Locale.Settings.Sync.DownloadFailed);
        console.error("[Download]", e);
      }
    } finally {
      setSyncJob(null);
    }
  };

  /**
   * 双向同步：本地和云端合并，冲突（两边都改过）时让用户挑。
   * 流程：备份当前内容 → 拉取云端 → 规划 → （必要时）选冲突 → 合并 → 上传合并结果。
   */
  const runSync = async () => {
    const controller = new AbortController();
    setSyncJob({ type: "sync", controller });

    try {
      setSyncProgress(null);
      showToast(Locale.Settings.Sync.Syncing);
      const client = createUpstashClient(syncStore, {
        signal: controller.signal,
      });

      const local = getLocalAppState();
      // 同步会改动本地数据：先存一份，出问题可以在「本地备份」里换回来
      await saveBackup(local, "auto", syncStore.backupLimit).catch((e) =>
        console.warn("[Backup] auto backup before sync failed", e),
      );
      refreshBackups();

      // 云端加密时，先解锁再下载；否则下面比对的就是密文
      const bundle = await ensureBundle(client);
      if (bundle) syncStore.setEncryption({ enabled: true, unlocked: true });

      const remote = await client.download(
        local,
        (done, total) => setSyncProgress({ done, total }),
        {
          decode: bundle ? makeDecodeHook(bundle) : undefined,
          hashSession: bundle
            ? (json: string) => keyedHash(bundle.macKey, json)
            : undefined,
          ...(bundle ? makeChunkHooks(bundle) : {}),
        },
      );
      if (!remote) {
        showToast(Locale.Settings.Sync.NoRemoteData);
        return;
      }

      // 同步：知识库同样先落地（它不参与 mergeAppState 的会话/面具合并）
      await applyRemoteKnowledge(remote);

      // 草稿本地优先：同步不落地云端草稿，保留本地草稿，最后随上传推回云端
      delete remote[DRAFT_SYNC_KEY];

      const plan = planSync(local, remote, syncStore.lastSyncedHashes ?? {});

      let choices: Record<string, ConflictChoice> | null = {};
      if (plan.conflicts.length > 0) {
        // 等用户在弹窗里选完再继续（关掉弹窗 = 取消整个同步）
        choices = await new Promise<Record<string, ConflictChoice> | null>(
          (resolve) => {
            setSyncConflictState({
              conflicts: plan.conflicts,
              resolve: (result) => {
                setSyncConflictState(null);
                resolve(result);
              },
            });
          },
        );

        if (!choices) {
          showToast(Locale.Settings.Sync.Canceled);
          return;
        }
      }

      const { state, syncedHashes } = mergeByChoices(
        local,
        remote,
        plan,
        choices,
      );
      setLocalAppState(state);

      // 合并结果推回云端（增量：没变的部分会被跳过）
      await client.upload(
        state,
        (done, total) => setSyncProgress({ done, total }),
        {
          prepare: bundle ? makePrepareHook(bundle) : undefined,
          ...(bundle ? makeChunkHooks(bundle) : {}),
          extraIndex: bundle ? { enc: bundle.params } : undefined,
          // 草稿本地优先：把本地草稿作为 extraStore 推上去，覆盖云端草稿
          extraStores: {
            [DRAFT_SYNC_KEY]: await prepareDraftStore(bundle, exportDraftJson()),
          },
        },
      );
      syncStore.markSynced(syncedHashes);
      syncStore.markUploadTime();
      syncStore.markDownloadTime();

      showToast(
        Locale.Settings.Sync.SyncDone(
          plan.remoteOnly.length + plan.remoteChanged.length,
          plan.localChanged.length + plan.localOnly.length,
          plan.conflicts.length,
        ),
      );
    } catch (e) {
      if (isAbortError(e)) {
        showToast(Locale.Settings.Sync.Canceled);
      } else if (!showCryptoError(e)) {
        showToast(Locale.Settings.Sync.SyncFailed);
        console.error("[Sync]", e);
      }
    } finally {
      setSyncConflictState(null);
      setSyncProgress(null);
      setSyncJob(null);
    }
  };

  /** 开启加密：设置密码 → 生成 salt/迭代 → 全量重传（把明文改写成密文） */
  const enableEncryption = async () => {
    if (!isCryptoAvailable()) {
      showToast(Locale.Settings.Sync.Encryption.Unsupported);
      return;
    }

    const input = await askEncryptPassword({
      title: Locale.Settings.Sync.Encryption.SetTitle,
      tip: Locale.Settings.Sync.Encryption.SetTip,
      submitText: Locale.Settings.Sync.Encryption.Enable,
      withConfirm: true,
      showRemember: true,
    });
    if (!input) return;

    try {
      const { params, bundle, material } = await createKdfParams(
        input.password,
      );
      setActiveBundle(bundle);
      if (input.remember) {
        // createKdfParams 已经顺便给出可直接保存的材料，不需要再跑一遍 PBKDF2
        saveRememberedKey({ material, params });
      }
      syncStore.setEncryption({ enabled: true, unlocked: true });
      // 不自动上传：多台设备都开启加密时，每台都会把自己的（可能过时的）
      // 内容传一遍，最后上传的那台覆盖前面的。交给用户在“数据正确”的
      // 那台设备上手点「全量上传」。
      showToast(Locale.Settings.Sync.Encryption.Enabled);
    } catch (e) {
      console.error("[Encryption] enable failed", e);
      showToast(Locale.Settings.Sync.Encryption.Failed);
    }
  };

  /** 关闭加密：只改本地状态，同样由用户手动全量上传一次 */
  const disableEncryption = async () => {
    if (!(await showConfirm(Locale.Settings.Sync.Encryption.DisableConfirm))) {
      return;
    }

    syncStore.setEncryption({ enabled: false, unlocked: false });
    lockKey();
    clearRememberedKey();
    showToast(Locale.Settings.Sync.Encryption.Disabled);
  };

  /** 清空当前用户名下的云端备份（成功返回 true，调用方随后会全量上传） */
  const runClearRemote = async () => {
    const controller = new AbortController();
    setSyncJob({ type: "upload", controller });
    try {
      // 立刻给个反馈：清空涉及多次请求，不给提示会以为没反应
      showToast(Locale.Settings.Sync.ForceFull.Clearing);
      const client = createUpstashClient(syncStore, {
        signal: controller.signal,
      });
      const removed = await client.clearRemote();
      showToast(Locale.Settings.Sync.ForceFull.ClearDone(removed));
      return true;
    } catch (e) {
      if (isAbortError(e)) {
        showToast(Locale.Settings.Sync.Canceled);
      } else {
        showToast(Locale.Settings.Sync.ForceFull.ClearFailed);
        console.error("[Clear]", e);
      }
      return false;
    } finally {
      setSyncJob(null);
    }
  };

  /** 优化本地存储：清掉所有候选回复，只留选中的那份 */
  const archiveInputRef = useRef<HTMLInputElement>(null);

  const runShrinkVariants = async () => {
    if (!(await showConfirm(Locale.Settings.Sync.ShrinkVariants.Confirm)))
      return;
    const report = chatStore.shrinkVariants();
    showToast(
      report.messages === 0
        ? Locale.Settings.Sync.ShrinkVariants.Nothing
        : Locale.Settings.Sync.ShrinkVariants.Done(
            report.messages,
            report.removed,
            Math.round(report.bytesSaved / 1024),
          ),
    );
  };

  /** 清理云端孤儿块（换密码、删会话之后留下的块） */
  const runCleanupOrphans = async () => {
    if (!(await showConfirm(Locale.Settings.Sync.Orphans.Confirm))) return;

    const controller = new AbortController();
    setSyncJob({ type: "upload", controller });
    try {
      showToast(Locale.Settings.Sync.Orphans.Running);
      const client = createUpstashClient(syncStore, {
        signal: controller.signal,
      });
      const result = await client.cleanupOrphanChunks();
      showToast(
        result.deleted === 0
          ? Locale.Settings.Sync.Orphans.Nothing(result.scanned)
          : Locale.Settings.Sync.Orphans.Done(
              result.deleted,
              result.scanned,
              result.referenced,
            ),
      );
    } catch (e) {
      if (isAbortError(e)) {
        showToast(Locale.Settings.Sync.Canceled);
      } else {
        console.error("[Orphans]", e);
        showToast(Locale.Settings.Sync.Orphans.Failed);
      }
    } finally {
      setSyncJob(null);
    }
  };

  /** 下载云端压缩包（换数据库 / 留档用） */
  const runExportArchive = async () => {
    const controller = new AbortController();
    setSyncJob({ type: "download", controller });
    try {
      setSyncProgress(null);
      showToast(Locale.Settings.Sync.Archive.Exporting);
      const client = createUpstashClient(syncStore, {
        signal: controller.signal,
      });
      const bundle = await ensureBundle(client);
      const remote = await client.download(
        {},
        (done, total) => setSyncProgress({ done, total }),
        {
          forceFull: true,
          decode: bundle ? makeDecodeHook(bundle) : undefined,
          hashSession: bundle
            ? (json: string) => keyedHash(bundle.macKey, json)
            : undefined,
          ...(bundle ? makeChunkHooks(bundle) : {}),
        },
      );
      if (!remote) {
        showToast(Locale.Settings.Sync.NoRemoteData);
        return;
      }

      // 知识库不是 AppState 的一部分：云端有就用云端的，没有就导出本地的
      let knowledge: any = remote[KNOWLEDGE_SYNC_KEY];
      if (knowledge === undefined) {
        try {
          knowledge = JSON.parse(await exportKnowledgeJson());
        } catch (e) {
          console.warn("[Archive] knowledge export failed", e);
        }
      }

      // 输入框草稿同理：云端有就用云端的（可能仍是加密信封），没有就导出本地的
      let draft: any = remote[DRAFT_SYNC_KEY];
      if (draft === undefined) {
        draft = JSON.parse(exportDraftJson());
      }

      const state = { ...remote };
      delete state[KNOWLEDGE_SYNC_KEY];
      delete state[DRAFT_SYNC_KEY];

      const json = buildCloudArchive({
        state,
        knowledge,
        draft,
        backupName: syncStore.upstash.username,
      });
      await downloadAs(json, archiveFileName());
      showToast(Locale.Settings.Sync.Archive.ExportDone);
    } catch (e) {
      if (isAbortError(e)) {
        showToast(Locale.Settings.Sync.Canceled);
      } else if (!showCryptoError(e)) {
        console.error("[Archive] export failed", e);
        showToast(Locale.Settings.Sync.Archive.ExportFailed);
      }
    } finally {
      setSyncJob(null);
      setSyncProgress(null);
    }
  };

  /** 用压缩包全量修复云端（换数据库之后用） */
  const runRestoreArchive = async (file: File) => {
    let archive: ReturnType<typeof parseCloudArchive>;
    try {
      archive = parseCloudArchive(await file.text());
    } catch {
      showToast(Locale.Settings.Sync.Archive.InvalidFile);
      return;
    }

    if (!(await showConfirm(Locale.Settings.Sync.Archive.RestoreConfirm)))
      return;

    const controller = new AbortController();
    setSyncJob({ type: "upload", controller });
    let stage: "prepare" | "upload" | "knowledge" = "prepare";
    try {
      setSyncProgress(null);
      showToast(Locale.Settings.Sync.Archive.Restoring);
      const client = createUpstashClient(syncStore, {
        signal: controller.signal,
      });
      const bundle = await ensureBundle(client);

      stage = "upload";
      const knowledgeJson =
        archive.knowledge === undefined
          ? undefined
          : typeof archive.knowledge === "string"
          ? archive.knowledge
          : JSON.stringify(archive.knowledge);

      // 草稿：压缩包里可能是明文 payload，也可能是密文信封，分别处理
      const draftRaw =
        archive.draft === undefined
          ? undefined
          : typeof archive.draft === "string"
          ? archive.draft
          : JSON.stringify(archive.draft);
      const draftIsEnvelope =
        archive.draft &&
        typeof archive.draft === "object" &&
        (archive.draft as any).enc === true;
      const draftStore =
        draftRaw === undefined
          ? undefined
          : draftIsEnvelope
          ? draftRaw
          : await prepareDraftStore(bundle, draftRaw);

      await client.upload(
        archive.state,
        (done, total) => setSyncProgress({ done, total }),
        {
          // 全量 + 删除云端多余条目：压缩包就是唯一真相
          forceFull: true,
          deleteMissing: true,
          prepare: bundle ? makePrepareHook(bundle) : undefined,
          extraIndex: bundle ? { enc: bundle.params } : undefined,
          ...(bundle ? makeChunkHooks(bundle) : {}),
          extraStores: {
            ...(knowledgeJson ? { [KNOWLEDGE_SYNC_KEY]: knowledgeJson } : {}),
            ...(draftStore ? { [DRAFT_SYNC_KEY]: draftStore } : {}),
          },
        },
      );

      // 云端恢复了：顺手把知识库也写回本地，本地/云端保持一致
      stage = "knowledge";
      if (archive.knowledge !== undefined) {
        await applyRemoteKnowledge({
          [KNOWLEDGE_SYNC_KEY]: archive.knowledge,
        } as any).catch((e) =>
          console.warn("[Archive] local knowledge restore failed", e),
        );
      }

      // 草稿同样写回本地，本地/云端保持一致
      if (archive.draft !== undefined) {
        await applyRemoteDraftStore(
          { [DRAFT_SYNC_KEY]: archive.draft } as any,
          bundle,
        );
      }

      syncStore.markUploadTime();
      syncStore.markDownloadTime();
      syncStore.markSynced(
        buildSyncedHashes((archive.state as any)?.["chat"]?.sessions ?? []),
      );
      showToast(Locale.Settings.Sync.Archive.RestoreDone);
    } catch (e) {
      if (isAbortError(e)) {
        showToast(Locale.Settings.Sync.Canceled);
      } else if (!showCryptoError(e)) {
        console.error("[Archive] restore failed", stage, e);
        showToast(Locale.Settings.Sync.Archive.RestoreFailed);
      }
    } finally {
      setSyncJob(null);
      setSyncProgress(null);
    }
  };

  return (
    <>
      <List>
        <ListItem
          title={Locale.Settings.Sync.CloudState}
          subTitle={syncStateText}
        >
          <div style={{ display: "flex" }}>
            <IconButton
              aria={Locale.Settings.Sync.CloudState + Locale.UI.Config}
              icon={<ConfigIcon />}
              text={Locale.UI.Config}
              onClick={() => {
                setShowSyncConfigModal(true);
              }}
            />
            {couldSync && (
              <>
                <IconButton
                  icon={<UploadIcon />}
                  text={uploadText}
                  disabled={syncJob !== null}
                  onClick={() => void runUpload()}
                />
                <IconButton
                  icon={<DownloadIcon />}
                  text={downloadText}
                  disabled={syncJob !== null}
                  onClick={() => void runDownload()}
                />
                <IconButton
                  icon={<ConfirmIcon />}
                  text={syncText}
                  disabled={syncJob !== null}
                  onClick={() => void runSync()}
                />
                {syncJob && (
                  <IconButton
                    icon={<CloseIcon />}
                    text={Locale.Settings.Sync.Cancel}
                    onClick={() => syncJob.controller.abort()}
                  />
                )}
              </>
            )}
          </div>
        </ListItem>

        {couldSync && (
          <ListItem
            title={Locale.Settings.Sync.Encryption.Title}
            subTitle={
              syncStore.encryption.enabled
                ? syncStore.encryption.unlocked
                  ? Locale.Settings.Sync.Encryption.StatusOn
                  : Locale.Settings.Sync.Encryption.StatusLocked
                : Locale.Settings.Sync.Encryption.StatusOff
            }
          >
            <div style={{ display: "flex" }}>
              <IconButton
                text={
                  syncStore.encryption.enabled
                    ? Locale.Settings.Sync.Encryption.Disable
                    : Locale.Settings.Sync.Encryption.Enable
                }
                disabled={syncJob !== null}
                onClick={() =>
                  void (syncStore.encryption.enabled
                    ? disableEncryption()
                    : enableEncryption())
                }
              />
              {syncStore.encryption.enabled &&
                syncStore.encryption.unlocked && (
                  <IconButton
                    text={Locale.Settings.Sync.Encryption.Lock}
                    onClick={() => {
                      lockKey();
                      syncStore.setEncryption({ unlocked: false });
                      showToast(Locale.Settings.Sync.Encryption.LockedToast);
                    }}
                  />
                )}
            </div>
          </ListItem>
        )}

        {couldSync && (
          <ListItem
            title={Locale.Settings.Sync.DeleteMissing.Title}
            subTitle={Locale.Settings.Sync.DeleteMissing.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.Sync.DeleteMissing.Title}
              checked={deleteMissingOnUpload}
              onChange={(e) =>
                setDeleteMissingOnUpload(e.currentTarget.checked)
              }
            ></input>
          </ListItem>
        )}

        {couldSync && (
          <ListItem
            title={Locale.Settings.Sync.ForceFull.Title}
            subTitle={Locale.Settings.Sync.ForceFull.SubTitle}
          >
            <div style={{ display: "flex" }}>
              <IconButton
                icon={<UploadIcon />}
                text={Locale.Settings.Sync.ForceFull.Upload}
                disabled={syncJob !== null}
                onClick={() => void runUpload(true)}
              />
              <IconButton
                icon={<DownloadIcon />}
                text={Locale.Settings.Sync.ForceFull.Download}
                disabled={syncJob !== null}
                onClick={() => void runDownload(true)}
              />
              <IconButton
                icon={<ResetIcon />}
                text={Locale.Settings.Sync.ForceFull.Repair}
                disabled={syncJob !== null}
                onClick={async () => {
                  const ok = await showConfirm(
                    Locale.Settings.Sync.ForceFull.RepairConfirm,
                  );
                  if (!ok) return;
                  const report = chatStore.repairLocalSessions();
                  showToast(
                    Locale.Settings.Sync.ForceFull.RepairDone(
                      report.duplicateVariants,
                      report.duplicateIds,
                    ),
                  );
                  // 不自动上传：让用户先确认本地数据，再手动点「全量上传」
                }}
              />
              <IconButton
                icon={<ClearIcon />}
                text={Locale.Settings.Sync.ForceFull.Clear}
                disabled={syncJob !== null}
                onClick={async () => {
                  // 1. 输入访问密码
                  const code = await showPrompt(
                    Locale.Settings.Sync.ForceFull.ClearPrompt,
                    "",
                    1,
                  );
                  if (code === null) return;

                  // 2. 交给服务端校验（只认访问密码，本地比较没有意义）
                  const headers: Record<string, string> = {
                    "Content-Type": "application/json",
                  };
                  headers.Authorization = `Bearer ${ACCESS_CODE_PREFIX}${code.trim()}`;
                  let verified = false;
                  try {
                    const res = await fetch("/api/sync/upstash", {
                      method: "POST",
                      headers,
                    });
                    verified = res.ok;
                  } catch (e) {
                    console.error("[Clear] verify failed", e);
                  }
                  if (!verified) {
                    showToast(Locale.Settings.Sync.ForceFull.ClearWrongCode);
                    return;
                  }

                  // 3. 二次确认后清空（不自动上传，先在控制台确认清干净了）
                  if (
                    !(await showConfirm(
                      Locale.Settings.Sync.ForceFull.ClearConfirm,
                    ))
                  ) {
                    return;
                  }
                  await runClearRemote();
                }}
              />
            </div>
          </ListItem>
        )}

        <ListItem
          title={Locale.Settings.Sync.Archive.Title}
          subTitle={Locale.Settings.Sync.Archive.SubTitle}
        >
          <div style={{ display: "flex" }}>
            <IconButton
              icon={<DownloadIcon />}
              text={Locale.Settings.Sync.Archive.Export}
              disabled={syncJob !== null}
              onClick={() => void runExportArchive()}
            />
            <IconButton
              icon={<UploadIcon />}
              text={Locale.Settings.Sync.Archive.Restore}
              disabled={syncJob !== null}
              onClick={() => archiveInputRef.current?.click()}
            />
            <input
              ref={archiveInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void runRestoreArchive(file);
              }}
            />
          </div>
        </ListItem>

        <ListItem
          title={Locale.Settings.Sync.Orphans.Title}
          subTitle={Locale.Settings.Sync.Orphans.SubTitle}
        >
          <IconButton
            icon={<ClearIcon />}
            text={Locale.Settings.Sync.Orphans.Title}
            disabled={syncJob !== null}
            onClick={() => void runCleanupOrphans()}
          />
        </ListItem>

        <ListItem
          title={Locale.Settings.Sync.ShrinkVariants.Title}
          subTitle={Locale.Settings.Sync.ShrinkVariants.SubTitle}
        >
          <IconButton
            icon={<ClearIcon />}
            text={Locale.Settings.Sync.ShrinkVariants.Title}
            disabled={syncJob !== null}
            onClick={() => void runShrinkVariants()}
          />
        </ListItem>

        <ListItem
          title={Locale.Settings.Sync.LocalState}
          subTitle={Locale.Settings.Sync.Overview(stateOverview)}
        >
          <div style={{ display: "flex" }}>
            <IconButton
              aria={Locale.Settings.Sync.LocalState + Locale.UI.Export}
              icon={<UploadIcon />}
              text={Locale.UI.Export}
              onClick={() => {
                syncStore.export();
              }}
            />
            <IconButton
              aria={Locale.Settings.Sync.LocalState + Locale.UI.Import}
              icon={<DownloadIcon />}
              text={Locale.UI.Import}
              onClick={() => {
                syncStore.import();
              }}
            />
          </div>
        </ListItem>
      </List>

      {/*
        本地备份改成弹窗入口：不再把一长串备份直接挂在设置页底部。
        下载 / 同步覆盖本地数据前会自动存一份；恢复做成「交换」。
      */}
      <List>
        <ListItem
          title={Locale.Settings.Sync.Backup.Title(syncStore.backupLimit, 0)}
          subTitle={Locale.Settings.Sync.Backup.SubTitle}
        >
          <div style={{ display: "flex" }}>
            <IconButton
              text={Locale.Settings.Sync.Backup.Open}
              disabled={syncJob !== null}
              onClick={() => setShowBackupModal(true)}
            />
            <IconButton
              icon={<AddIcon />}
              text={Locale.Settings.Sync.Backup.Create}
              disabled={syncJob !== null}
              onClick={async () => {
                try {
                  const record = await saveBackup(
                    getLocalAppState(),
                    "manual",
                    syncStore.backupLimit,
                  );
                  showToast(
                    record
                      ? Locale.Settings.Sync.Backup.CreateDone(record.sessions)
                      : Locale.Settings.Sync.Backup.Failed,
                  );
                } catch (e: any) {
                  showToast(
                    Locale.Settings.Sync.Backup.FailedWithReason(
                      e?.message ?? String(e),
                    ),
                  );
                }
                refreshBackups();
              }}
            />
          </div>
        </ListItem>
      </List>

      {/* 从 DeepSeek 官网导出的 zip 导入会话（纯本地解析，追加不覆盖） */}
      <DeepseekImportSection />

      {/* 从同一个 Upstash 库里的其它备份导入会话（加密备份会验证密码） */}
      <RemoteBackupImportSection />

      {showBackupModal && (
        <div className="modal-mask">
          <Modal
            title={Locale.Settings.Sync.Backup.ModalTitle}
            onClose={() => setShowBackupModal(false)}
            actions={[
              <IconButton
                key="close"
                text={Locale.UI.Close}
                onClick={() => setShowBackupModal(false)}
              />,
            ]}
          >
            <LocalBackupSection refreshKey={backupRefreshKey} />
          </Modal>
        </div>
      )}

      {showSyncConfigModal && (
        <SyncConfigModal onClose={() => setShowSyncConfigModal(false)} />
      )}

      {syncConflictState && (
        <SyncConflictModal
          conflicts={syncConflictState.conflicts}
          onResolve={(choices) => syncConflictState.resolve(choices)}
          onCancel={() => syncConflictState.resolve(null)}
        />
      )}
    </>
  );
}

export function Settings() {
  const navigate = useNavigate();
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  /** 知识库入口在最顶上，弹窗状态放在页面级 */
  const [showKnowledgeModal, setShowKnowledgeModal] = useState(false);
  const config = useAppConfig();
  const updateConfig = config.update;
  const lowMemoryEnabled = useLowMemoryStore((state) => state.enabled);
  const setLowMemory = useLowMemoryStore((state) => state.setEnabled);
  const debugLogEnabled = useDebugLogStore((state) => state.enabled);
  const setDebugLogEnabled = useDebugLogStore((state) => state.setEnabled);
  const debugLogIncludeContent = useDebugLogStore(
    (state) => state.includeContent,
  );
  const [showDebugLog, setShowDebugLog] = useState(false);

  // 观察用的堆占用（只有 Chrome 系浏览器提供 performance.memory）
  const [heapMb, setHeapMb] = useState<number | null>(null);
  useEffect(() => {
    const memory = (performance as any)?.memory;
    if (!memory) return;

    const update = () =>
      setHeapMb(Math.round(memory.usedJSHeapSize / 1024 / 1024));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, []);

  const updateStore = useUpdateStore();
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const currentVersion = updateStore.formatVersion(updateStore.version);
  const remoteId = updateStore.formatVersion(updateStore.remoteVersion);
  const hasNewVersion = semverCompare(currentVersion, remoteId) === -1;
  const updateUrl = getClientConfig()?.isApp ? RELEASE_URL : UPDATE_URL;

  function checkUpdate(force = false) {
    setCheckingUpdate(true);
    updateStore.getLatestVersion(force).then(() => {
      setCheckingUpdate(false);
    });

    console.log("[Update] local version ", updateStore.version);
    console.log("[Update] remote version ", updateStore.remoteVersion);
  }

  const accessStore = useAccessStore();
  const shouldHideBalanceQuery = useMemo(() => {
    const isOpenAiUrl = accessStore.openaiUrl.includes(OPENAI_BASE_URL);

    return (
      accessStore.hideBalanceQuery ||
      isOpenAiUrl ||
      accessStore.provider === ServiceProvider.Azure
    );
  }, [
    accessStore.hideBalanceQuery,
    accessStore.openaiUrl,
    accessStore.provider,
  ]);

  const usage = {
    used: updateStore.used,
    subscription: updateStore.subscription,
  };
  const [loadingUsage, setLoadingUsage] = useState(false);
  function checkUsage(force = false) {
    if (shouldHideBalanceQuery) {
      return;
    }

    setLoadingUsage(true);
    updateStore.updateUsage(force).finally(() => {
      setLoadingUsage(false);
    });
  }

  const enabledAccessControl = useMemo(
    () => accessStore.enabledAccessControl(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const promptStore = usePromptStore();
  const builtinCount = SearchService.count.builtin;
  const customCount = promptStore.getUserPrompts().length ?? 0;
  const [shouldShowPromptModal, setShowPromptModal] = useState(false);

  const showUsage = accessStore.isAuthorized();
  useEffect(() => {
    // checks per minutes
    checkUpdate();
    showUsage && checkUsage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const keydownEvent = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        navigate(Path.Home);
      }
    };
    if (clientConfig?.isApp) {
      // Force to set custom endpoint to true if it's app
      accessStore.update((state) => {
        state.useCustomConfig = true;
      });
    }
    document.addEventListener("keydown", keydownEvent);
    return () => {
      document.removeEventListener("keydown", keydownEvent);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clientConfig = useMemo(() => getClientConfig(), []);
  const showAccessCode = enabledAccessControl && !clientConfig?.isApp;

  const auth = useAuthStore();
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [showConsole, setShowConsole] = useState(false);

  // 打开设置页时刷新一次配额（不阻塞渲染）
  useEffect(() => {
    void useAuthStore.getState().refresh();
  }, []);

  const accountSubtitle = auth.username
    ? Locale.Settings.Account.SubTitle(auth.username, auth.used, auth.limit)
    : Locale.Settings.Account.SubTitle("", auth.used, auth.limit);

  const accessCodeComponent = showAccessCode && (
    <ListItem
      title={Locale.Settings.Access.AccessCode.Title}
      subTitle={Locale.Settings.Access.AccessCode.SubTitle}
    >
      <PasswordInput
        value={accessStore.accessCode}
        type="text"
        placeholder={Locale.Settings.Access.AccessCode.Placeholder}
        onChange={(e) => {
          accessStore.update(
            (access) => (access.accessCode = e.currentTarget.value),
          );
        }}
      />
    </ListItem>
  );

  const saasStartComponent = (
    <ListItem
      className={styles["subtitle-button"]}
      title={
        Locale.Settings.Access.SaasStart.Title +
        `${Locale.Settings.Access.SaasStart.Label}`
      }
      subTitle={Locale.Settings.Access.SaasStart.SubTitle}
    >
      <IconButton
        aria={
          Locale.Settings.Access.SaasStart.Title +
          Locale.Settings.Access.SaasStart.ChatNow
        }
        icon={<FireIcon />}
        type={"primary"}
        text={Locale.Settings.Access.SaasStart.ChatNow}
        onClick={() => {
          trackSettingsPageGuideToCPaymentClick();
          window.location.href = SAAS_CHAT_URL;
        }}
      />
    </ListItem>
  );

  const useCustomConfigComponent = // Conditionally render the following ListItem based on clientConfig.isApp
    !clientConfig?.isApp && ( // only show if isApp is false
      <ListItem
        title={Locale.Settings.Access.CustomEndpoint.Title}
        subTitle={Locale.Settings.Access.CustomEndpoint.SubTitle}
      >
        <input
          aria-label={Locale.Settings.Access.CustomEndpoint.Title}
          type="checkbox"
          checked={accessStore.useCustomConfig}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.useCustomConfig = e.currentTarget.checked),
            )
          }
        ></input>
      </ListItem>
    );

  const openAIConfigComponent = accessStore.provider ===
    ServiceProvider.OpenAI && (
    <>
      <ListItem
        title={Locale.Settings.Access.OpenAI.Endpoint.Title}
        subTitle={Locale.Settings.Access.OpenAI.Endpoint.SubTitle}
      >
        <input
          aria-label={Locale.Settings.Access.OpenAI.Endpoint.Title}
          type="text"
          value={accessStore.openaiUrl}
          placeholder={OPENAI_BASE_URL}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.openaiUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.OpenAI.ApiKey.Title}
        subTitle={Locale.Settings.Access.OpenAI.ApiKey.SubTitle}
      >
        <PasswordInput
          aria={Locale.Settings.ShowPassword}
          aria-label={Locale.Settings.Access.OpenAI.ApiKey.Title}
          value={accessStore.openaiApiKey}
          type="text"
          placeholder={Locale.Settings.Access.OpenAI.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.openaiApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const azureConfigComponent = accessStore.provider ===
    ServiceProvider.Azure && (
    <>
      <ListItem
        title={Locale.Settings.Access.Azure.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.Azure.Endpoint.SubTitle + Azure.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.Azure.Endpoint.Title}
          type="text"
          value={accessStore.azureUrl}
          placeholder={Azure.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.azureUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Azure.ApiKey.Title}
        subTitle={Locale.Settings.Access.Azure.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Azure.ApiKey.Title}
          value={accessStore.azureApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Azure.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.azureApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Azure.ApiVerion.Title}
        subTitle={Locale.Settings.Access.Azure.ApiVerion.SubTitle}
      >
        <input
          aria-label={Locale.Settings.Access.Azure.ApiVerion.Title}
          type="text"
          value={accessStore.azureApiVersion}
          placeholder="2023-08-01-preview"
          onChange={(e) =>
            accessStore.update(
              (access) => (access.azureApiVersion = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
    </>
  );

  const googleConfigComponent = accessStore.provider ===
    ServiceProvider.Google && (
    <>
      <ListItem
        title={Locale.Settings.Access.Google.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.Google.Endpoint.SubTitle +
          Google.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.Google.Endpoint.Title}
          type="text"
          value={accessStore.googleUrl}
          placeholder={Google.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.googleUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Google.ApiKey.Title}
        subTitle={Locale.Settings.Access.Google.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Google.ApiKey.Title}
          value={accessStore.googleApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Google.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.googleApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Google.ApiVersion.Title}
        subTitle={Locale.Settings.Access.Google.ApiVersion.SubTitle}
      >
        <input
          aria-label={Locale.Settings.Access.Google.ApiVersion.Title}
          type="text"
          value={accessStore.googleApiVersion}
          placeholder="2023-08-01-preview"
          onChange={(e) =>
            accessStore.update(
              (access) => (access.googleApiVersion = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Google.GoogleSafetySettings.Title}
        subTitle={Locale.Settings.Access.Google.GoogleSafetySettings.SubTitle}
      >
        <Select
          aria-label={Locale.Settings.Access.Google.GoogleSafetySettings.Title}
          value={accessStore.googleSafetySettings}
          onChange={(e) => {
            accessStore.update(
              (access) =>
                (access.googleSafetySettings = e.target
                  .value as GoogleSafetySettingsThreshold),
            );
          }}
        >
          {Object.entries(GoogleSafetySettingsThreshold).map(([k, v]) => (
            <option value={v} key={k}>
              {k}
            </option>
          ))}
        </Select>
      </ListItem>
    </>
  );

  const anthropicConfigComponent = accessStore.provider ===
    ServiceProvider.Anthropic && (
    <>
      <ListItem
        title={Locale.Settings.Access.Anthropic.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.Anthropic.Endpoint.SubTitle +
          Anthropic.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.Anthropic.Endpoint.Title}
          type="text"
          value={accessStore.anthropicUrl}
          placeholder={Anthropic.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.anthropicUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Anthropic.ApiKey.Title}
        subTitle={Locale.Settings.Access.Anthropic.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Anthropic.ApiKey.Title}
          value={accessStore.anthropicApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Anthropic.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.anthropicApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Anthropic.ApiVerion.Title}
        subTitle={Locale.Settings.Access.Anthropic.ApiVerion.SubTitle}
      >
        <input
          aria-label={Locale.Settings.Access.Anthropic.ApiVerion.Title}
          type="text"
          value={accessStore.anthropicApiVersion}
          placeholder={Anthropic.Vision}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.anthropicApiVersion = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
    </>
  );

  const baiduConfigComponent = accessStore.provider ===
    ServiceProvider.Baidu && (
    <>
      <ListItem
        title={Locale.Settings.Access.Baidu.Endpoint.Title}
        subTitle={Locale.Settings.Access.Baidu.Endpoint.SubTitle}
      >
        <input
          aria-label={Locale.Settings.Access.Baidu.Endpoint.Title}
          type="text"
          value={accessStore.baiduUrl}
          placeholder={Baidu.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.baiduUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Baidu.ApiKey.Title}
        subTitle={Locale.Settings.Access.Baidu.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Baidu.ApiKey.Title}
          value={accessStore.baiduApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Baidu.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.baiduApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Baidu.SecretKey.Title}
        subTitle={Locale.Settings.Access.Baidu.SecretKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Baidu.SecretKey.Title}
          value={accessStore.baiduSecretKey}
          type="text"
          placeholder={Locale.Settings.Access.Baidu.SecretKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.baiduSecretKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const tencentConfigComponent = accessStore.provider ===
    ServiceProvider.Tencent && (
    <>
      <ListItem
        title={Locale.Settings.Access.Tencent.Endpoint.Title}
        subTitle={Locale.Settings.Access.Tencent.Endpoint.SubTitle}
      >
        <input
          aria-label={Locale.Settings.Access.Tencent.Endpoint.Title}
          type="text"
          value={accessStore.tencentUrl}
          placeholder={Tencent.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.tencentUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Tencent.ApiKey.Title}
        subTitle={Locale.Settings.Access.Tencent.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Tencent.ApiKey.Title}
          value={accessStore.tencentSecretId}
          type="text"
          placeholder={Locale.Settings.Access.Tencent.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.tencentSecretId = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Tencent.SecretKey.Title}
        subTitle={Locale.Settings.Access.Tencent.SecretKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Tencent.SecretKey.Title}
          value={accessStore.tencentSecretKey}
          type="text"
          placeholder={Locale.Settings.Access.Tencent.SecretKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.tencentSecretKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const byteDanceConfigComponent = accessStore.provider ===
    ServiceProvider.ByteDance && (
    <>
      <ListItem
        title={Locale.Settings.Access.ByteDance.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.ByteDance.Endpoint.SubTitle +
          ByteDance.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.ByteDance.Endpoint.Title}
          type="text"
          value={accessStore.bytedanceUrl}
          placeholder={ByteDance.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.bytedanceUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.ByteDance.ApiKey.Title}
        subTitle={Locale.Settings.Access.ByteDance.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.ByteDance.ApiKey.Title}
          value={accessStore.bytedanceApiKey}
          type="text"
          placeholder={Locale.Settings.Access.ByteDance.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.bytedanceApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const alibabaConfigComponent = accessStore.provider ===
    ServiceProvider.Alibaba && (
    <>
      <ListItem
        title={Locale.Settings.Access.Alibaba.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.Alibaba.Endpoint.SubTitle +
          Alibaba.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.Alibaba.Endpoint.Title}
          type="text"
          value={accessStore.alibabaUrl}
          placeholder={Alibaba.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.alibabaUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Alibaba.ApiKey.Title}
        subTitle={Locale.Settings.Access.Alibaba.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Alibaba.ApiKey.Title}
          value={accessStore.alibabaApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Alibaba.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.alibabaApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const moonshotConfigComponent = accessStore.provider ===
    ServiceProvider.Moonshot && (
    <>
      <ListItem
        title={Locale.Settings.Access.Moonshot.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.Moonshot.Endpoint.SubTitle +
          Moonshot.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.Moonshot.Endpoint.Title}
          type="text"
          value={accessStore.moonshotUrl}
          placeholder={Moonshot.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.moonshotUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Moonshot.ApiKey.Title}
        subTitle={Locale.Settings.Access.Moonshot.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Moonshot.ApiKey.Title}
          value={accessStore.moonshotApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Moonshot.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.moonshotApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const deepseekConfigComponent = accessStore.provider ===
    ServiceProvider.DeepSeek && (
    <>
      <ListItem
        title={Locale.Settings.Access.DeepSeek.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.DeepSeek.Endpoint.SubTitle +
          DeepSeek.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.DeepSeek.Endpoint.Title}
          type="text"
          value={accessStore.deepseekUrl}
          placeholder={DeepSeek.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.deepseekUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.DeepSeek.ApiKey.Title}
        subTitle={Locale.Settings.Access.DeepSeek.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.DeepSeek.ApiKey.Title}
          value={accessStore.deepseekApiKey}
          type="text"
          placeholder={Locale.Settings.Access.DeepSeek.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.deepseekApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.DeepSeek.Direct.Title}
        subTitle={Locale.Settings.Access.DeepSeek.Direct.SubTitle}
      >
        <input
          type="checkbox"
          aria-label={Locale.Settings.Access.DeepSeek.Direct.Title}
          checked={!!(accessStore as any).deepseekDirect}
          onChange={(e) => {
            accessStore.update(
              (access) =>
                ((access as any).deepseekDirect = e.currentTarget.checked),
            );
          }}
        ></input>
      </ListItem>
    </>
  );

  const XAIConfigComponent = accessStore.provider === ServiceProvider.XAI && (
    <>
      <ListItem
        title={Locale.Settings.Access.XAI.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.XAI.Endpoint.SubTitle + XAI.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.XAI.Endpoint.Title}
          type="text"
          value={accessStore.xaiUrl}
          placeholder={XAI.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.xaiUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.XAI.ApiKey.Title}
        subTitle={Locale.Settings.Access.XAI.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.XAI.ApiKey.Title}
          value={accessStore.xaiApiKey}
          type="text"
          placeholder={Locale.Settings.Access.XAI.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.xaiApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const chatglmConfigComponent = accessStore.provider ===
    ServiceProvider.ChatGLM && (
    <>
      <ListItem
        title={Locale.Settings.Access.ChatGLM.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.ChatGLM.Endpoint.SubTitle +
          ChatGLM.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.ChatGLM.Endpoint.Title}
          type="text"
          value={accessStore.chatglmUrl}
          placeholder={ChatGLM.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.chatglmUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.ChatGLM.ApiKey.Title}
        subTitle={Locale.Settings.Access.ChatGLM.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.ChatGLM.ApiKey.Title}
          value={accessStore.chatglmApiKey}
          type="text"
          placeholder={Locale.Settings.Access.ChatGLM.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.chatglmApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );
  const siliconflowConfigComponent = accessStore.provider ===
    ServiceProvider.SiliconFlow && (
    <>
      <ListItem
        title={Locale.Settings.Access.SiliconFlow.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.SiliconFlow.Endpoint.SubTitle +
          SiliconFlow.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.SiliconFlow.Endpoint.Title}
          type="text"
          value={accessStore.siliconflowUrl}
          placeholder={SiliconFlow.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.siliconflowUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.SiliconFlow.ApiKey.Title}
        subTitle={Locale.Settings.Access.SiliconFlow.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.SiliconFlow.ApiKey.Title}
          value={accessStore.siliconflowApiKey}
          type="text"
          placeholder={Locale.Settings.Access.SiliconFlow.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.siliconflowApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const stabilityConfigComponent = accessStore.provider ===
    ServiceProvider.Stability && (
    <>
      <ListItem
        title={Locale.Settings.Access.Stability.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.Stability.Endpoint.SubTitle +
          Stability.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.Stability.Endpoint.Title}
          type="text"
          value={accessStore.stabilityUrl}
          placeholder={Stability.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.stabilityUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Stability.ApiKey.Title}
        subTitle={Locale.Settings.Access.Stability.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Stability.ApiKey.Title}
          value={accessStore.stabilityApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Stability.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.stabilityApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );
  const lflytekConfigComponent = accessStore.provider ===
    ServiceProvider.Iflytek && (
    <>
      <ListItem
        title={Locale.Settings.Access.Iflytek.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.Iflytek.Endpoint.SubTitle +
          Iflytek.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.Iflytek.Endpoint.Title}
          type="text"
          value={accessStore.iflytekUrl}
          placeholder={Iflytek.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.iflytekUrl = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.Iflytek.ApiKey.Title}
        subTitle={Locale.Settings.Access.Iflytek.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Iflytek.ApiKey.Title}
          value={accessStore.iflytekApiKey}
          type="text"
          placeholder={Locale.Settings.Access.Iflytek.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.iflytekApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>

      <ListItem
        title={Locale.Settings.Access.Iflytek.ApiSecret.Title}
        subTitle={Locale.Settings.Access.Iflytek.ApiSecret.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.Iflytek.ApiSecret.Title}
          value={accessStore.iflytekApiSecret}
          type="text"
          placeholder={Locale.Settings.Access.Iflytek.ApiSecret.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.iflytekApiSecret = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  const ai302ConfigComponent = accessStore.provider ===
    ServiceProvider["302.AI"] && (
    <>
      <ListItem
        title={Locale.Settings.Access.AI302.Endpoint.Title}
        subTitle={
          Locale.Settings.Access.AI302.Endpoint.SubTitle + AI302.ExampleEndpoint
        }
      >
        <input
          aria-label={Locale.Settings.Access.AI302.Endpoint.Title}
          type="text"
          value={accessStore.ai302Url}
          placeholder={AI302.ExampleEndpoint}
          onChange={(e) =>
            accessStore.update(
              (access) => (access.ai302Url = e.currentTarget.value),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.Access.AI302.ApiKey.Title}
        subTitle={Locale.Settings.Access.AI302.ApiKey.SubTitle}
      >
        <PasswordInput
          aria-label={Locale.Settings.Access.AI302.ApiKey.Title}
          value={accessStore.ai302ApiKey}
          type="text"
          placeholder={Locale.Settings.Access.AI302.ApiKey.Placeholder}
          onChange={(e) => {
            accessStore.update(
              (access) => (access.ai302ApiKey = e.currentTarget.value),
            );
          }}
        />
      </ListItem>
    </>
  );

  return (
    <ErrorBoundary>
      <div className="window-header" data-tauri-drag-region>
        <div className="window-header-title">
          <div className="window-header-main-title">
            {Locale.Settings.Title}
          </div>
          <div className="window-header-sub-title">
            {Locale.Settings.SubTitle}
          </div>
        </div>
        <div className="window-actions">
          <div className="window-action-button"></div>
          <div className="window-action-button"></div>
          <div className="window-action-button">
            <IconButton
              aria={Locale.UI.Close}
              icon={<CloseIcon />}
              onClick={() => navigate(Path.Home)}
              bordered
            />
          </div>
        </div>
      </div>
      <div className={styles["settings"]}>
        <List>
          <ListItem title={Locale.Settings.Avatar}>
            <Popover
              onClose={() => setShowEmojiPicker(false)}
              content={
                <AvatarPicker
                  onEmojiClick={(avatar: string) => {
                    updateConfig((config) => (config.avatar = avatar));
                    setShowEmojiPicker(false);
                  }}
                />
              }
              open={showEmojiPicker}
            >
              <div
                aria-label={Locale.Settings.Avatar}
                tabIndex={0}
                className={styles.avatar}
                onClick={() => {
                  setShowEmojiPicker(!showEmojiPicker);
                }}
              >
                <Avatar avatar={config.avatar} />
              </div>
            </Popover>
          </ListItem>

          {/* 账号设置：头像下面、访问密码上面 */}
          <ListItem
            title={Locale.Settings.Account.Title}
            subTitle={accountSubtitle}
          >
            <IconButton
              text={
                auth.username
                  ? Locale.Settings.Account.Logout
                  : Locale.Settings.Account.Login
              }
              onClick={() => setShowAccountModal(true)}
            />
          </ListItem>

          {accessCodeComponent}

          <ListItem title={Locale.Settings.Theme}>
            <Select
              aria-label={Locale.Settings.Theme}
              value={config.theme}
              onChange={(e) => {
                updateConfig(
                  (config) => (config.theme = e.target.value as any as Theme),
                );
              }}
            >
              {Object.values(Theme).map((v) => (
                <option value={v} key={v}>
                  {v}
                </option>
              ))}
            </Select>
          </ListItem>
        </List>

        <List>
          <ListItem
            title={Locale.Settings.Knowledge.Title}
            subTitle={Locale.Settings.Knowledge.SubTitle}
          >
            <IconButton
              text={Locale.Settings.Knowledge.Open}
              onClick={() => setShowKnowledgeModal(true)}
            />
          </ListItem>
        </List>

        <SyncItems />

        <List>
          <ModelConfigList
            modelConfig={config.modelConfig}
            updateConfig={(updater) => {
              const modelConfig = { ...config.modelConfig };
              updater(modelConfig);
              config.update((config) => (config.modelConfig = modelConfig));
            }}
          />
        </List>

        {/* 通用设置：不能放进上面那些卡片里（List 不能嵌套 List） */}
        <List>
          {/*<ListItem
            title={Locale.Settings.Update.Version(currentVersion ?? "unknown")}
            subTitle={
              checkingUpdate
                ? Locale.Settings.Update.IsChecking
                : hasNewVersion
                ? Locale.Settings.Update.FoundUpdate(remoteId ?? "ERROR")
                : Locale.Settings.Update.IsLatest
            }
          >
            {checkingUpdate ? (
              <LoadingIcon />
            ) : hasNewVersion ? (
              clientConfig?.isApp ? (
                <IconButton
                  icon={<ResetIcon></ResetIcon>}
                  text={Locale.Settings.Update.GoToUpdate}
                  onClick={() => clientUpdate()}
                />
              ) : (
                <Link href={updateUrl} target="_blank" className="link">
                  {Locale.Settings.Update.GoToUpdate}
                </Link>
              )
            ) : (
              <IconButton
                icon={<ResetIcon></ResetIcon>}
                text={Locale.Settings.Update.CheckUpdate}
                onClick={() => checkUpdate(true)}
              />
            )}
          </ListItem>*/}

          <ListItem
            title={Locale.Settings.AutoUpdateSW.Title}
            subTitle={Locale.Settings.AutoUpdateSW.SubTitle}
          >
            <div style={{ display: "flex", alignItems: "center" }}>
              <input
                type="checkbox"
                aria-label={Locale.Settings.AutoUpdateSW.Title}
                checked={config.autoUpdateSW !== false}
                onChange={(e) =>
                  config.update(
                    (config) => (config.autoUpdateSW = e.currentTarget.checked),
                  )
                }
              ></input>
              <IconButton
                icon={<ResetIcon />}
                text={Locale.Settings.AutoUpdateSW.RefreshNow}
                onClick={() => void refreshServiceWorkerCache()}
              />
            </div>
          </ListItem>

          <ListItem
            title={Locale.Settings.LowMemory.Title}
            subTitle={Locale.Settings.LowMemory.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.LowMemory.Title}
              checked={lowMemoryEnabled}
              onChange={(e) => setLowMemory(e.currentTarget.checked)}
            ></input>
          </ListItem>

          {heapMb !== null && (
            <ListItem
              title={Locale.Settings.LowMemory.HeapUsage}
              subTitle={Locale.Settings.LowMemory.HeapUsageSubTitle}
            >
              <span>{heapMb} MB</span>
            </ListItem>
          )}

          <ListItem
            title={Locale.Settings.DebugLog.Toggle.Title}
            subTitle={Locale.Settings.DebugLog.Toggle.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.DebugLog.Toggle.Title}
              checked={debugLogEnabled}
              onChange={(e) => setDebugLogEnabled(e.currentTarget.checked)}
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.DebugLog.IncludeContent.Title}
            subTitle={Locale.Settings.DebugLog.IncludeContent.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.DebugLog.IncludeContent.Title}
              checked={debugLogIncludeContent}
              onChange={(e) => {
                useDebugLogStore
                  .getState()
                  .setIncludeContent(e.currentTarget.checked);
              }}
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.DebugLog.Title}
            subTitle={Locale.Settings.DebugLog.View}
          >
            <IconButton
              text={Locale.Settings.DebugLog.View}
              onClick={() => setShowDebugLog(true)}
            />
          </ListItem>

          {/* 管理控制台：命令在服务端执行，命令行工具用的是同一个接口 */}
          <ListItem
            title={Locale.Settings.Console.Title}
            subTitle={Locale.Settings.Console.SubTitle}
          >
            <IconButton
              text={Locale.Settings.Console.Open}
              onClick={() => setShowConsole(true)}
            />
          </ListItem>

          <ListItem title={Locale.Settings.SendKey}>
            <Select
              aria-label={Locale.Settings.SendKey}
              value={config.submitKey}
              onChange={(e) => {
                updateConfig(
                  (config) =>
                    (config.submitKey = e.target.value as any as SubmitKey),
                );
              }}
            >
              {Object.values(SubmitKey).map((v) => (
                <option value={v} key={v}>
                  {v}
                </option>
              ))}
            </Select>
          </ListItem>

          <ListItem title={Locale.Settings.Lang.Name}>
            <Select
              aria-label={Locale.Settings.Lang.Name}
              value={getLang()}
              onChange={(e) => {
                changeLang(e.target.value as any);
              }}
            >
              {AllLangs.map((lang) => (
                <option value={lang} key={lang}>
                  {ALL_LANG_OPTIONS[lang]}
                </option>
              ))}
            </Select>
          </ListItem>

          <ListItem
            title={Locale.Settings.FontSize.Title}
            subTitle={Locale.Settings.FontSize.SubTitle}
          >
            <InputRange
              aria={Locale.Settings.FontSize.Title}
              title={`${config.fontSize ?? 17}px`}
              value={config.fontSize}
              min="12"
              max="40"
              step="1"
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.fontSize = Number.parseInt(e.currentTarget.value)),
                )
              }
            ></InputRange>
          </ListItem>

          <ListItem
            title={Locale.Settings.FontFamily.Title}
            subTitle={Locale.Settings.FontFamily.SubTitle}
          >
            <input
              aria-label={Locale.Settings.FontFamily.Title}
              type="text"
              value={config.fontFamily}
              placeholder={Locale.Settings.FontFamily.Placeholder}
              onChange={(e) =>
                updateConfig(
                  (config) => (config.fontFamily = e.currentTarget.value),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.AutoGenerateTitle.Title}
            subTitle={Locale.Settings.AutoGenerateTitle.SubTitle}
          >
            <input
              aria-label={Locale.Settings.AutoGenerateTitle.Title}
              type="checkbox"
              checked={config.enableAutoGenerateTitle}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.enableAutoGenerateTitle = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          {/* 输入框「+」菜单里各按钮的显示开关（默认都显示） */}
          <ListItem
            title={Locale.Settings.InputActions.Title}
            subTitle={Locale.Settings.InputActions.SubTitle}
          >
            <span />
          </ListItem>

          <ListItem
            title={Locale.Settings.InputActions.UploadImageAction.Title}
            subTitle={Locale.Settings.InputActions.UploadImageAction.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.InputActions.UploadImageAction.Title}
              checked={config.showUploadImageAction}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showUploadImageAction = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.InputActions.ThemeAction.Title}
            subTitle={Locale.Settings.InputActions.ThemeAction.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.InputActions.ThemeAction.Title}
              checked={config.showThemeAction}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showThemeAction = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.InputActions.PromptAction.Title}
            subTitle={Locale.Settings.InputActions.PromptAction.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.InputActions.PromptAction.Title}
              checked={config.showPromptAction}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showPromptAction = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.InputActions.MaskAction.Title}
            subTitle={Locale.Settings.InputActions.MaskAction.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.InputActions.MaskAction.Title}
              checked={config.showMaskAction}
              onChange={(e) =>
                updateConfig(
                  (config) => (config.showMaskAction = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.InputActions.ModelAction.Title}
            subTitle={Locale.Settings.InputActions.ModelAction.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.InputActions.ModelAction.Title}
              checked={config.showModelAction}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showModelAction = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.InputActions.ShortcutKeyAction.Title}
            subTitle={Locale.Settings.InputActions.ShortcutKeyAction.SubTitle}
          >
            <input
              type="checkbox"
              aria-label={Locale.Settings.InputActions.ShortcutKeyAction.Title}
              checked={config.showShortcutKeyAction}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showShortcutKeyAction = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.SendPreviewBubble.Title}
            subTitle={Locale.Settings.SendPreviewBubble.SubTitle}
          >
            <input
              aria-label={Locale.Settings.SendPreviewBubble.Title}
              type="checkbox"
              checked={config.sendPreviewBubble}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.sendPreviewBubble = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.ShowTokenUsage.Title}
            subTitle={Locale.Settings.ShowTokenUsage.SubTitle}
          >
            <input
              aria-label={Locale.Settings.ShowTokenUsage.Title}
              type="checkbox"
              checked={config.showTokenUsage !== false}
              onChange={(e) =>
                updateConfig(
                  (config) => (config.showTokenUsage = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.SidebarMask.Title}
            subTitle={Locale.Settings.SidebarMask.SubTitle}
          >
            <input
              aria-label={Locale.Settings.SidebarMask.Title}
              type="checkbox"
              checked={config.showSidebarMask !== false}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showSidebarMask = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          {/* iPad 台前调度：系统会在窗口左上角画红绿灯按钮，挡住展开侧边栏 */}
          <ListItem
            title={Locale.Settings.IpadWindowed.Title}
            subTitle={Locale.Settings.IpadWindowed.SubTitle}
          >
            <input
              aria-label={Locale.Settings.IpadWindowed.Title}
              type="checkbox"
              checked={!!config.ipadWindowedUi}
              onChange={(e) =>
                updateConfig(
                  (config) => (config.ipadWindowedUi = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.TopClock.Title}
            subTitle={Locale.Settings.TopClock.SubTitle}
          >
            <input
              aria-label={Locale.Settings.TopClock.Title}
              type="checkbox"
              checked={config.showTopClock !== false}
              onChange={(e) =>
                updateConfig(
                  (config) => (config.showTopClock = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.ChatHeader.ShowSubTitle.Title}
            subTitle={Locale.Settings.ChatHeader.ShowSubTitle.SubTitle}
          >
            <input
              aria-label={Locale.Settings.ChatHeader.ShowSubTitle.Title}
              type="checkbox"
              checked={config.showChatSubTitle !== false}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showChatSubTitle = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.ChatHeader.ShowRefreshTitle.Title}
            subTitle={Locale.Settings.ChatHeader.ShowRefreshTitle.SubTitle}
          >
            <input
              aria-label={Locale.Settings.ChatHeader.ShowRefreshTitle.Title}
              type="checkbox"
              checked={config.showRefreshTitleButton !== false}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.showRefreshTitleButton = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Mask.Config.Artifacts.Title}
            subTitle={Locale.Mask.Config.Artifacts.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.Artifacts.Title}
              type="checkbox"
              checked={config.enableArtifacts}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.enableArtifacts = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>
          <ListItem
            title={Locale.Mask.Config.CodeFold.Title}
            subTitle={Locale.Mask.Config.CodeFold.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.CodeFold.Title}
              type="checkbox"
              checked={config.enableCodeFold}
              data-testid="enable-code-fold-checkbox"
              onChange={(e) =>
                updateConfig(
                  (config) => (config.enableCodeFold = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>
        </List>

        <List>
          <ListItem
            title={Locale.Settings.Mask.Splash.Title}
            subTitle={Locale.Settings.Mask.Splash.SubTitle}
          >
            <input
              aria-label={Locale.Settings.Mask.Splash.Title}
              type="checkbox"
              checked={!config.dontShowMaskSplashScreen}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.dontShowMaskSplashScreen =
                      !e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.Mask.Builtin.Title}
            subTitle={Locale.Settings.Mask.Builtin.SubTitle}
          >
            <input
              aria-label={Locale.Settings.Mask.Builtin.Title}
              type="checkbox"
              checked={config.hideBuiltinMasks}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.hideBuiltinMasks = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>
        </List>

        <List>
          <ListItem
            title={Locale.Settings.Prompt.Disable.Title}
            subTitle={Locale.Settings.Prompt.Disable.SubTitle}
          >
            <input
              aria-label={Locale.Settings.Prompt.Disable.Title}
              type="checkbox"
              checked={config.disablePromptHint}
              onChange={(e) =>
                updateConfig(
                  (config) =>
                    (config.disablePromptHint = e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.Prompt.List}
            subTitle={Locale.Settings.Prompt.ListCount(
              builtinCount,
              customCount,
            )}
          >
            <IconButton
              aria={Locale.Settings.Prompt.List + Locale.Settings.Prompt.Edit}
              icon={<EditIcon />}
              text={Locale.Settings.Prompt.Edit}
              onClick={() => setShowPromptModal(true)}
            />
          </ListItem>
        </List>

        <List id={SlotID.CustomModel}>
          {/*saasStartComponent*/}

          {!accessStore.hideUserApiKey && (
            <>
              {useCustomConfigComponent}

              {accessStore.useCustomConfig && (
                <>
                  <ListItem
                    title={Locale.Settings.Access.Provider.Title}
                    subTitle={Locale.Settings.Access.Provider.SubTitle}
                  >
                    <Select
                      aria-label={Locale.Settings.Access.Provider.Title}
                      value={accessStore.provider}
                      onChange={(e) => {
                        accessStore.update(
                          (access) =>
                            (access.provider = e.target
                              .value as ServiceProvider),
                        );
                      }}
                    >
                      {Object.entries(ServiceProvider).map(([k, v]) => (
                        <option value={v} key={k}>
                          {k}
                        </option>
                      ))}
                    </Select>
                  </ListItem>

                  {openAIConfigComponent}
                  {azureConfigComponent}
                  {googleConfigComponent}
                  {anthropicConfigComponent}
                  {baiduConfigComponent}
                  {byteDanceConfigComponent}
                  {alibabaConfigComponent}
                  {tencentConfigComponent}
                  {moonshotConfigComponent}
                  {deepseekConfigComponent}
                  {stabilityConfigComponent}
                  {lflytekConfigComponent}
                  {XAIConfigComponent}
                  {chatglmConfigComponent}
                  {siliconflowConfigComponent}
                  {ai302ConfigComponent}
                </>
              )}
            </>
          )}

          {!shouldHideBalanceQuery && !clientConfig?.isApp ? (
            <ListItem
              title={Locale.Settings.Usage.Title}
              subTitle={
                showUsage
                  ? loadingUsage
                    ? Locale.Settings.Usage.IsChecking
                    : Locale.Settings.Usage.SubTitle(
                        usage?.used ?? "[?]",
                        usage?.subscription ?? "[?]",
                      )
                  : Locale.Settings.Usage.NoAccess
              }
            >
              {!showUsage || loadingUsage ? (
                <div />
              ) : (
                <IconButton
                  icon={<ResetIcon></ResetIcon>}
                  text={Locale.Settings.Usage.Check}
                  onClick={() => checkUsage(true)}
                />
              )}
            </ListItem>
          ) : null}

          <ListItem
            title={Locale.Settings.Access.CustomModel.Title}
            subTitle={Locale.Settings.Access.CustomModel.SubTitle}
            vertical={true}
          >
            <input
              aria-label={Locale.Settings.Access.CustomModel.Title}
              style={{ width: "100%", maxWidth: "unset", textAlign: "left" }}
              type="text"
              value={config.customModels}
              placeholder="model1,model2,model3"
              onChange={(e) =>
                config.update(
                  (config) => (config.customModels = e.currentTarget.value),
                )
              }
            ></input>
          </ListItem>
        </List>

        {shouldShowPromptModal && (
          <UserPromptModal onClose={() => setShowPromptModal(false)} />
        )}
        {/* 调试日志查看器按需加载：不打开就不下载这部分代码 */}
        {showDebugLog && (
          <DebugLogModal onClose={() => setShowDebugLog(false)} />
        )}
        <List>
          <RealtimeConfigList
            realtimeConfig={config.realtimeConfig}
            updateConfig={(updater) => {
              const realtimeConfig = { ...config.realtimeConfig };
              updater(realtimeConfig);
              config.update(
                (config) => (config.realtimeConfig = realtimeConfig),
              );
            }}
          />
        </List>
        <List>
          <TTSConfigList
            ttsConfig={config.ttsConfig}
            updateConfig={(updater) => {
              const ttsConfig = { ...config.ttsConfig };
              updater(ttsConfig);
              config.update((config) => (config.ttsConfig = ttsConfig));
            }}
          />
        </List>

        <DangerItems />

        {showKnowledgeModal && (
          <div className="modal-mask">
            <Modal
              title={Locale.Settings.Knowledge.ModalTitle}
              onClose={() => setShowKnowledgeModal(false)}
              actions={[
                <IconButton
                  key="close"
                  text={Locale.UI.Close}
                  onClick={() => setShowKnowledgeModal(false)}
                />,
              ]}
            >
              <KnowledgeSettingsSection />
            </Modal>
          </div>
        )}

        {showAccountModal && (
          <AccountModal onClose={() => setShowAccountModal(false)} />
        )}

        {showConsole && <ConsoleModal onClose={() => setShowConsole(false)} />}
      </div>
    </ErrorBoundary>
  );
}
