import { ApiPath, STORAGE_KEY, StoreKey } from "../constant";
import { createPersistStore } from "../utils/store";
import { clampBackupLimit } from "../utils/backup";
import {
  AppState,
  getLocalAppState,
  GetStoreState,
  mergeAppState,
  setLocalAppState,
} from "../utils/sync";
import { downloadAs, readFromFile } from "../utils";
import { showToast } from "../components/ui-lib";
import Locale from "../locales";
import { createSyncClient, ProviderType } from "../utils/cloud";
import { useAuthStore } from "./auth";

export interface WebDavConfig {
  server: string;
  username: string;
  password: string;
}

export type SyncStore = GetStoreState<typeof useSyncStore>;

const DEFAULT_SYNC_STATE = {
  provider: ProviderType.UpStash,
  /**
   * 是否经 /api/upstash 代理转发。
   * 默认关闭 = 浏览器直连 Upstash：少一次转发，连接复用也更好；
   * 万一 Upstash 不允许跨域，客户端会自动回退到代理（见 upstash.ts）。
   */
  useProxy: false,
  proxyUrl: ApiPath.Cors as string,

  /**
   * 是否把内容 gzip 压缩后再上传。
   * 原生 CompressionStream 可用时走原生（快），否则用 fflate（纯 JS，
   * iOS 15 等老设备也能解压），所以默认开启：文本类备份通常能小 3~5 倍。
   */
  useCompression: true,

  webdav: {
    endpoint: "",
    username: "",
    password: "",
  },

  upstash: {
    endpoint: "",
    username: STORAGE_KEY,
    apiKey: "",
    /**
     * 单个分片的大小（KB）。Upstash 现在的限制是单次请求 10MB、单条记录 100MB，
     * 所以可调范围是 16KB ~ 10240KB，默认 1024KB（稳一点）。
     * 调小 → 单个请求更小、失败重试代价更低，但请求数变多；
     * 调大 → 请求数少（弱网下总耗时更短），但单个请求失败要重传更多。
     * 只在「上传」时生效：下载始终按索引里记录的 -n 分片数读取。
     */
    // 实际生效值会被封顶到 256KB（见 upstash 的 AUTO_SPLIT_BYTES），这里对齐显示
    chunkSizeKB: 256,
    /**
     * 按会话增量同步（内容定义分块）：只传/只下改动过的块。
     *
     * 默认开启。关掉会退回「整条会话一个 key」的老布局（排查问题时用）。
     * 注意：开启加密时自动退回老布局（整条加密后切块会失去增量意义）。
     */
    deltaSync: true,
  },

  lastSyncTime: 0,
  lastProvider: "",
  // 上传 / 下载分别记录时间（原版只有一个「同步」按钮，靠 lastSyncTime 记录）
  lastUploadTime: 0,
  lastDownloadTime: 0,

  /** 本地最多保留多少份备份（2 ~ 32，超出删最早的） */
  backupLimit: 5,
  /**
   * 上次同步成功时每个会话的哈希（sessionId -> hash）。
   * 只存本机，用来判断「这一轮到底是本地改过还是云端改过」。
   * 没有它就没法区分“两边都改”和“只有一边改”。
   */
  lastSyncedHashes: {} as Record<string, string>,

  /**
   * 云端内容加密（AES-256-GCM）。
   * 只记录开关和展示用的状态，**密钥永远不进 store**（不落盘）。
   */
  encryption: {
    enabled: false,
    /** 本设备是否已解锁（仅用于界面展示，真值在 crypto-session 里） */
    unlocked: false,
  },
};

export const useSyncStore = createPersistStore(
  DEFAULT_SYNC_STATE,
  (set, get) => ({
    cloudSync() {
      const config = get()[get().provider];
      return Object.values(config).every((c) => c.toString().length > 0);
    },

    markSyncTime() {
      set({ lastSyncTime: Date.now(), lastProvider: get().provider });
    },

    markUploadTime() {
      set({ lastUploadTime: Date.now() });
    },

    markDownloadTime() {
      set({ lastDownloadTime: Date.now() });
    },

    /** 记录同步基线：上传 / 下载 / 同步成功后都要刷新一遍 */
    markSynced(hashes: Record<string, string>) {
      set({ lastSyncedHashes: hashes ?? {} });
    },

    setBackupLimit(limit: number) {
      set({ backupLimit: clampBackupLimit(limit) });
    },

    setEncryption(patch: Partial<{ enabled: boolean; unlocked: boolean }>) {
      set({ encryption: { ...get().encryption, ...patch } });
    },

    export() {
      const state = getLocalAppState();
      // toLocaleString() 里带 "/" 和 ":"，在 Windows 上是非法文件名字符，
      // 统一替换掉，避免浏览器把文件名改写甚至下载失败
      const datePart = new Date()
        .toLocaleString()
        .replace(/[/\\:*?"<>|]/g, "_");

      const fileName = `Backup-${datePart}.json`;
      downloadAs(JSON.stringify(state), fileName);
    },

    async import() {
      const rawContent = await readFromFile();

      try {
        // 备份常常是手工用编辑器改过的，可能带 UTF-8 BOM（Windows 记事本默认），
        // JSON.parse 会直接报错，这里先去掉
        const remoteState = JSON.parse(
          rawContent.replace(/^\uFEFF/, ""),
        ) as AppState;
        const localState = getLocalAppState();
        // 导入备份：同 id 的消息以备份为准，否则备份里的修改会被本地旧内容吃掉
        mergeAppState(localState, remoteState, true);
        setLocalAppState(localState);
        // 持久化是异步写 IndexedDB 的，立刻 reload 有可能把刚导入的数据丢掉
        // （低配设备上尤其明显），这里先给写入留一点时间
        setTimeout(() => location.reload(), 500);
      } catch (e) {
        console.error("[Import]", e);
        showToast(Locale.Settings.Sync.ImportFailed);
      }
    },

    getClient() {
      const provider = get().provider;
      const client = createSyncClient(provider, get());
      return client;
    },

    /**
     * 每次同步之前问服务端：当前账号级别允许这样做吗？
     *
     * 级别规则在服务端判定（`/api/sync/verify`）：
     *   1 级 = 备份名随便填
     *   2 级 = 备份名锁定为账号名（这里会把输入框的值改回去）
     *   3 级 = 必须用自己的 Upstash，且不能和服务端地址相同
     *
     * 网络异常时放行（服务端那边仍然会拦），避免离线时完全不能用。
     */
    /** 把当前同步配置上传到账号（只有 1 级账号会被服务端接受） */
    async saveServerSyncConfig(): Promise<void> {
      const { endpoint, apiKey, username } = get().upstash;
      if (!endpoint && !apiKey && !username) return;

      try {
        await fetch("/api/sync/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpoint,
            token: apiKey,
            backupName: username,
          }),
        });
      } catch (e) {
        console.warn("[Sync] failed to save server config", e);
      }
    },

    async verifyAccess(): Promise<boolean> {
      const provider = get().provider;
      if (provider !== ProviderType.UpStash) return true;

      try {
        const res = await fetch("/api/sync/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpoint: get().upstash.endpoint,
            backupName: get().upstash.username,
          }),
        });
        const data = await res.json().catch(() => null);

        if (!res.ok || data?.ok === false) {
          showToast(data?.message ?? Locale.Settings.Sync.Level.NotAllowed);
          return false;
        }

        /**
         * 1 级账号：把当前 Upstash 配置（地址 / 令牌 / 备份名）顺手存到服务端，
         * 下次换设备登录时自动带出来。
         */
        if (useAuthStore.getState().level === 1) {
          void this.saveServerSyncConfig();
        }

        // 级别 2：服务端会把备份名改回账号名
        const forced = data?.backupName;
        if (
          typeof forced === "string" &&
          forced &&
          forced !== get().upstash.username
        ) {
          set({ upstash: { ...get().upstash, username: forced } });
        }
        return true;
      } catch (e) {
        console.warn("[Sync] verify failed, continue", e);
        return true;
      }
    },

    async sync() {
      if (!(await this.verifyAccess())) return;

      const localState = getLocalAppState();
      const provider = get().provider;
      const config = get()[provider];
      const client = this.getClient();

      try {
        const remoteState = await client.get(config.username);
        if (!remoteState || remoteState === "") {
          await client.set(config.username, JSON.stringify(localState));
          console.log(
            "[Sync] Remote state is empty, using local state instead.",
          );
          return;
        } else {
          // 这里原来又 get 了一次，白白多拉一遍全量数据
          const parsedRemoteState = JSON.parse(remoteState) as AppState;
          mergeAppState(localState, parsedRemoteState);
          setLocalAppState(localState);
        }
      } catch (e) {
        console.log("[Sync] failed to get remote state", e);
        throw e;
      }

      await client.set(config.username, JSON.stringify(localState));

      this.markSyncTime();
    },

    async check() {
      const client = this.getClient();
      return await client.check();
    },
  }),
  {
    name: StoreKey.Sync,
    version: 1.4,

    migrate(persistedState, version) {
      const newState = persistedState as typeof DEFAULT_SYNC_STATE;

      if (version < 1.1) {
        newState.upstash.username = STORAGE_KEY;
      }

      if (version < 1.2) {
        if (
          (persistedState as typeof DEFAULT_SYNC_STATE).proxyUrl ===
          "/api/cors/"
        ) {
          newState.proxyUrl = "";
        }
      }

      // 1.3：压缩现在有纯 JS 兜底（fflate），老设备也能解压，默认开启；
      // 不想用的可以在同步配置里关掉
      if (version < 1.3) {
        newState.useCompression = true;
      }

      // 1.4：改为直连 Upstash（少一次转发）；直连被跨域拦住时会自动回退到代理
      if (version < 1.4) {
        newState.useProxy = false;
      }

      return newState as any;
    },
  },
);
