# CHANGES — 本仓库（NextChat fork）的改动记录

> 这是从 [NextChat](https://github.com/ChatGPTNextWeb/ChatGPT-Next-Web) fork 出来、面向**私有部署 + 多账号 + DeepSeek** 的版本。
> 这份文档记录“相对上游做了什么、为什么这么做、以及踩过的坑”，方便换人或换模型接手。
>
> 更细的历史可以看 `git log`（共 3000+ 提交）。其中 **2026 年 10 月那批提交信息是 `1`、`2`、`foo` 之类的数字/占位**：
> 当时在 VS Code 网页版上把云同步的「同步」拆成了「上传 / 下载」两个按钮，手边没电脑，
> 只能改完 push、看 Railway 构建日志、再继续改，来不及写提交信息。

---

## 1. 这个 fork 做什么

面向「自己一台服务器 / Railway 部署，给家人朋友用」的场景：

- **账号体系**：登录后才有额度，额度按每日 token 计；未登录只能用访问密码试用；
- **DeepSeek 单模型**：只保留 `deepseek-flash`，默认不思考（省钱、快）；
- **云端同步**：聊天记录 / 配置 / 知识库同步到 Upstash，支持加密、增量、备份；
- **实时聊天**：内置一个不进 LLM 的聊天室（给同一部署的用户互相发消息）；
- **知识库**：本地 Markdown 切分 + 检索 + 手动选片段注入；
- **APK 自动更新分发**：另一个小项目（<1MB 的 APK）通过本部署做版本清单和下载。

---

## 2. 关键目录

```
app/
├─ api/
│  ├─ auth/              登录 / 登出 / me（返回账号级别）
│  ├─ realtime/          实时聊天（GET 列表、POST 发送、SSE、图片、附件、公告）
│  ├─ sync/              同步配置下发 / 校验 / 服务端 Upstash 地址
│  ├─ updates/           APK 版本清单 / 上传 / 下载（见 §9）
│  ├─ console/exec       管理控制台的命令执行接口
│  └─ deepseek/          LLM 代理（模型名归一、关闭思考、max_tokens 收敛）
├─ store/                zustand stores（chat / config / auth / sync / knowledge / realtime / layout）
├─ utils/
│  ├─ server/            服务端：users-db、quota、session、realtime、updates、console
│  ├─ knowledge/         知识库：chunker、store(IDB)、retrieval、ids、sync…
│  ├─ cloud/             Upstash / WebDAV 同步客户端（delta CDC）
│  └─ persist-storage    IndexedDB 持久化（对象级 + 会话级 JSON 缓存）
└─ components/           设置、侧边栏、聊天、实时聊天、知识库选择器等
tools/
├─ nextchat-console/     管理控制台 CLI（Python）
└─ nextchat-updater/     Android 自动更新（单文件 Kotlin + README）
test/                    Jest 测试（127 套 / 837 条）
```

---

## 3. 账号 / 额度 / 鉴权

- **登录**：`/api/auth/login`，HMAC-SHA256 签名 cookie `nextchat_session`，密钥 `AUTH_SECRET`（缺省回落到 `REMOTE_CTRL_TOKEN`）。
- **每日额度**：按 `db.tzOffsetMinutes`（默认 +08:00）划分自然日；匿名按 IP 计（`ANON_DAILY_TOKENS`，默认 1000），登录账号按 `dailyTokenLimit`。
- **额度校验**：代理转发前检查、响应里解析 usage 回写；前端提交后延迟刷新额度。
- **账号级别**（1/2/3）：
  | 级别 | 同步备份名 | 用谁的 Upstash |
  |---|---|---|
  | 1 | 可自定义 | 服务端的（`UPSTASH_URL`） |
  | 2 | **锁定为账号名** | 服务端的 |
  | 3 | 账号名 | **必须自己的库** |
- **服务端配置下发**：`/api/sync/upstash` **只认登录会话**（匿名即使有访问密码也 401），避免体验用户顺手拿到数据库令牌；2 级账号返回备份名 = 账号名。
- **管理控制台**：`/api/console/exec`，命令包括用户增删改、额度、时区、密码、登录历史、`publish update`（APK 发版）等；CLI 在 `tools/nextchat-console/`。

---

## 4. 云端同步

- **上传 / 下载 / 双向同步** 三个入口（10 月拆分的那次）。上传永不删云端会话，除非显式勾选“删除云端已不存在的会话”。
- **增量（delta CDC）**：每个会话按内容哈希判断，没变就跳过；索引记录 `h`；索引合并时保留“云端有、本地没有”的条目，避免上传吞数据。
- **加密**：可选，逐块加密（可增量）；密码丢失无法恢复。
- **备份**：本地备份列表（默认保留 5 份，可调），下载/同步前自动存一份；恢复是“交换”。
- **知识库同步**：作为额外 store（`__knowledge__`）一起传；**整库哈希相同就跳过**，任意文档改动会整包重传（未做按文档分片，已知限制）。
- **兼容**：老备份、旧版 `conversations.json` 等都能导入（见 §8）。

---

## 5. 知识库

- **导入**：Markdown/TXT，按标题切分为“节”；**导入时刻意不合并过短章节**（`minChars: 0`），否则第二个 `###` 会被并进第一个，选择片段时找不到。
- **片段 id**：`<docId>-<标题路径哈希>`（**只看标题路径**）。修改章节正文不会让勾选失效；标题改名才会换 id；重新导入时旧 id 会自动映射到新 id（`consumeSelectionRemap`）。
- **检索**：BM25 风格本地检索，按 token 预算注入；自动检索默认 `minChars: 200` 过滤碎节。
- **手动选片段**：全选不限条数（原 500 上限已去掉）；手动注入预算 **200k token**（单节上限同样 200k）。
- **注入位置**：设置里可切 `system`（默认，单独 system 消息）或 `user`（拼到本轮提问正文前）；长资料对 system 不敏感时用 user。
- **分组**：每篇文档一个分组标记（`DocMeta.group`），老数据 / 空值统一算 `default`（界面显示「默认」/「Default」）。分组管理是知识库弹窗里的**单独按钮**（`knowledge-group-manager.tsx`），弹窗里列出各分组名称与所含文档，可新建 / 改名 / 改所含文档 / 删除分组（组内文档退回默认，不删文档）；重新导入同名文档会保留分组。分组存在文档元信息里，切片不存 group（读取时从 DocMeta 派生），改分组不影响片段 id 与勾选。
- **按组引用**：会话设置里可勾选只在某些分组里检索（不勾 = 全部），`search()` 按 `chunk.group` 过滤；片段选择弹窗也有分组下拉。同步 payload 不写 group 归一化，保证老备份的哈希不变。
- **已勾选片段**：片段选择弹窗操作栏里是「只看已选（N）」小字按钮（和「清空选择」「全选筛选结果」一排），点击在下面的列表里筛选已勾选项，再点「显示全部」还原；失效勾选单独提供「清掉失效」按钮。统计行仍显示已选节数与 token 估算。
- **下载**：每篇文档可导出原始 Markdown（老文档用切片拼接兜底）。
- **删除文档**：会找出引用它的对话并清理失效引用（按 `docId` 判断，新数据直接带 `docId`）。

---

## 6. 对话体验 / DeepSeek

- **模型**：只保留 `deepseek-flash`（`deepseek-v4-pro` 太贵且默认思考，已移除）；旧模型名（`deepseek-chat`/`reasoner`/`v4-pro`）统一映射到 flash。
- **思考模式**：请求里显式 `thinking: { type: "disabled" }`（上游默认是开的），beta 前缀补全路径不带，避免未知参数。
- **最大输出**：Chat Completions 用 `max_tokens`（不是 Responses API 的 `max_output_tokens`），设置里填多少传多少，超过 393216 自动截断；不填则不传（非思考模式上游默认 8K）。
- **继续生成**：走 DeepSeek beta 前缀补全；**失败会自动降级**为普通续写（取已写内容末尾 4000 字作为提示，结果仍拼回原文）。续写时会把内容**同步回候选快照**（`variants[variantIndex]`），否则带候选的消息续写后再「重新生成」会用旧快照把续写内容顶掉（内容丢失）；`addMessageVariant` 也加了兜底——追加候选前先把当前正文写回当前候选。
- **`latest_reminder`（用户元信息）**：对话设置里可开启。开启后每条 user 消息前插一条 `{"role":"latest_reminder","content":"<date>,<weekday>,<location>,Web,<language>"}`（DeepSeek 特有角色，Chat Completions 支持）。格式：
  - 年/月/日在设置里填（月/日填 0 或非法日期自动回退到当天，本地时区）；**星期几由算法从日期算出**，不让人填，避免「2026-02-30,星期五」这种自相矛盾的内容；
  - 语言可选 `中文` / `English`（同时决定星期几的写法和结尾字段）；platform 固定 `Web`；location 用户填，可为空、可含逗号；
  - 在 `DeepSeekApi.chat()` 组装请求时注入（send / regenerate 都走这里），历史轮次也带上以提高上下文缓存命中；前缀补全（beta 接口）不注入，免得未知角色被拒；不写进 `session.messages`，不污染会话记录；
  - 实现见 `app/utils/latest-reminder.ts`，测试 `test/latest-reminder.test.ts`；
  - 设置里的年/月/日输入框在值为 0（= 用当天）时显示为空而不是 `0`（否则输年份会变成 `02026`），并去掉 number 输入框右侧上下箭头，避免挡住第四位数字。
- **多候选回复**、消息快速编辑、搜索聊天记录并跳转、消息删除、token 用量展示、自动标题开关、草稿持久化（localStorage，去抖）。对话设置里删除单条**预设对话**（context prompt）会先弹确认，防误删。气泡上的「小铅笔」编辑保存时会**同步候选快照**（`variants[variantIndex]`），否则带候选的消息编辑后再「重新生成」会被旧快照顶掉编辑内容。
- **流式渲染**：store 更新 ~100ms 合并，markdown 渲染也节流，避免低配机卡死。单条**超长 Markdown 分块懒解析**（低占用模式 6K 字符/块、普通 16K/块；不在围栏代码块内切开，按行数估算占位高度），滚进视口附近才解析；代码高亮也限制在前 12K 字符（按行尾截断，其余按纯文本拼接，内容不丢），避免单个大代码块生成上万个 span 撑爆低配机内存。
- **长文本输入 OOM 防护**：`autoGrowTextArea` 只取末尾 1000 字符测量行数并缓存（长文本中间输入时末尾不变、完全跳过 `innerText` 写入与重排）；发送预览气泡去抖 300ms + 限长 4000 字；气泡上的「小铅笔」编辑弹窗改为非受控 textarea（不再每次按键把整段文本写回 DOM，同时避开 iOS 15 WKWebView 私有 range 指针失效）。
- **滚动**：消息列表窗口化（默认 3×15 条，低内存模式 3×6）；向上翻历史有加载锁 + 滚动锚点。懒加载补页后会把锚点滚动**标记为程序性滚动**，否则补进来的内容很矮时（scrollTop 仍落在顶部阈值内）会连环补页、越滚越乱；加载锁在锚点恢复后无条件解锁，避免锚点元素没渲染出来时永久卡住。消息的 markdown **懒渲染**：只有「末尾一页」立即解析，更早的消息等滚进视口（IntersectionObserver，提前 800px 预渲染）才渲染——否则窗口里每条消息都同步 ReactMarkdown，向上补页、滚到最新既卡（白屏）又吃内存（低占用模式 + 大 markdown 列表会 OOM）。补页锚点恢复后还会用 `ResizeObserver` **持续钉住锚点**直到高度稳定或用户主动接管滚动，避免懒渲染的 markdown 异步撑高把视口推到随机位置。

---

## 7. 实时聊天（不进 LLM）

- 页面：`/realtime`；存储：Upstash Redis List（最多 200 条），图片单独 key，文件单独 key。
- **推送**：SSE（`/api/realtime/stream`），每 2 秒只做一次 **LLEN 探测**；条数变了才拉 50 条快照（2 秒缓存，多客户端共享）；10 分钟兜底全量一次。
- **轮询兜底**：`?probe=1&after=...` 只回 `{length, latestAt, hasNew}`（几十字节）；有变化才拉列表。页面切到后台时完全停止。
- **懒加载**：首屏 15 条、不带图片 base64；图片是 URL（`/api/realtime/image/<id>`），老消息的内联图片按批取回；向上滚再要 15 条并保持滚动位置。
- **未读红点**：侧边栏入口有；侧边栏收起时红点移到左上角“展开侧边栏”按钮上。
- **管理员公告**：未登录也能看到“最后一条 admin 消息”（`/api/realtime/announcement`），方便告诉新用户怎么要账号。
- **命令行**：`get realtime [条数]` / `send realtime <内容>`（需登录）。

> 这套设计是被 Upstash 免费额度逼出来的：早期每个在线页面每 2 秒拉 50 条，一天就能烧掉几百 MB 到 GB。

---

## 8. 导入 / 导出

- **DeepSeek 会话导入**：支持
  - 新版 zip（`manifest.json` + `chat_session_index.json` + `chat_sessions/*.json`）；
  - 老版 `conversations.json`（`mapping` 消息树 + `fragments`），支持直接选 JSON。老版是一棵「重新生成产生大量分支」的树，同一个提问常有几十个回复子节点，其中大多是死胡同（用户重新生成后没再继续）。把消息树展平成链时沿**「最深分支」**走（深度相同时取最新插入），而不是「最后插入」——后者会选到用户后来回头重新生成、但没再继续的孤立回复，把几十条的对话截断成十几条。另外：节点 id 可能是数字（`parent` 数字 / mapping 键字符串）已做宽松比较；「无 fragments」的占位节点（系统消息/被撤回/工具调用）会跳过，但 id 用「已入列消息数」连续生成，避免 `parent_id` 断裂导致整条会话导入失败；老版联网搜索片段类型是 `SEARCH`（新版叫 `TOOL_SEARCH`），已转成引用链接行；导出里不带服务端 token 用量，导入的 assistant 消息用本地 `estimateTokenLength` 估算补一个 `usage.totalTokens`，否则消息上不显示 token、叠加导入后累加出的用量异常低；
  - 同标题会话会**追加**到已有会话末尾（自动去掉重叠部分），实现“老版 + 新版拼起来”。
- **本地备份**：IndexedDB 快照，可恢复、可删除、可调保留数量。
- **远程备份导入**：同一个 Upstash 库里其它备份的会话。
- **数据导出/重置**：设置页危险操作里。

---

## 9. APK 自动更新分发（给另一个项目用）

- 服务端只做代理，**Upstash 的 URL/Token 永远不出服务器**。
- 接口：
  | 方法 | 路径 | 说明 |
  |---|---|---|
  | `GET` | `/api/updates/<app>` | 版本清单（`no-store`） |
  | `GET` | `/api/updates/<app>/<version>` | APK 二进制（ETag=sha256，长缓存） |
  | `POST` | `/api/updates/<app>` | 上传（`x-remote-token` 或管理员会话），≤8MB |
  | `DELETE` | `/api/updates/<app>?version=…[&mode=delete]` | 回滚 / 删除 |
- 发版：`python console.py --url …` → `publish update <app> <apk> --version 1.2.3 --notes "…"`。
- Android 端：`tools/nextchat-updater/NextChatUpdater.kt`（单文件：检查 → 下载 → 校验 sha256 → 安装），配置见同目录 README。

---

## 10. 界面 / 主题

- **侧边栏**：默认**展开**（窄屏默认收起）；左上角一个按钮在**页头内联**切换展开/收起（放在原来移动端返回键的位置，**所有设备统一**，不再用绝对定位的圆形浮钮），带**滑动动画**（常驻挂载 + margin 过渡）；手机点条目后自动收起（冒泡阶段 + 延迟，避免卸载导致点击不生效）。已删除移动端专属的「返回」按钮（和展开按钮功能重复、会一起出现在左上角）；「发现」下拉和它的触发按钮都带 `data-sidebar-keep-open`，窄屏点它不会把侧边栏收走。
- **iPad 台前调度兼容已移除**：原先给系统“红绿灯”留左上角偏移（自动检测 + 设置手动开关）已全部删除，页头与侧边栏在所有设备上统一位置。
- **主题**：`light` / `dark` / `auto`，右上角时钟跟着主题（亮色纯黑、暗色纯白）；`auto` 走 `prefers-color-scheme`。深色配色对齐 DeepSeek 官方 web 示例（`chat-demo`）的蓝灰中性色（neutral-bluish）：主背景 `#151517`、侧边栏/次背景 `#1b1b1c`、气泡/条目 `#2c2c2e`、hover `#353638`，不再用纯黑（纯黑发「死」、缺层次，侧边栏和主背景糊成一片）。
- **时钟**：右上角 `MM月DD日 星期D HH:MM`（跟随设备时间，可在设置关掉）。
- **字体**：设置里的字体同时作用于聊天气泡和实时聊天输入框。
- **其它开关**：输入框按钮显隐、预览气泡、token 用量、侧边栏面具入口、标题栏刷新按钮、低内存模式、调试日志等。
- **移动端**：iOS 15 兼容、聊天区滚动不带动整页、PWA 自动更新 + 网络优先 Service Worker。iOS 15 不支持 `overscroll-behavior`，改为 `@supports not (overscroll-behavior: none)` 下固定 `html/body`（文档不位移、聊天区保留原生弹性回弹），不再用 touchmove `preventDefault()` 硬拦边缘手势（那会连列表自己的回弹一起掐死，导致「滑到底继续往下滑不回弹」）。

---

## 11. 性能相关（做过的事）

- **持久化**：`persist-storage` 把序列化推迟到合并窗口结束；聊天 store 用**会话级 JSON 缓存**（只重新序列化变化的会话）；内容没变不写盘；页面隐藏时 flush。`updateTargetSession` 换掉会话对象引用，避免原地改让缓存命中旧快照（新对话内容不落盘）；对应地把 `chat.tsx` 里两个会调用它的 effect 依赖从 `session` / 整个 `chatStore` 改为 `session.id`，否则「effect → 新 session 引用 → effect」形成更新死循环（React #185）。
- **渲染**：消息窗口化、markdown 缓存/节流、流式更新合并、插件懒加载。
- **网络**：SSE 轻量探测（见 §7）、未读用 `probe`、用户库 3 秒读缓存、实时附件按需取。
- **低内存模式**：更小的渲染窗口、立即落盘（宁可多写也不要丢消息）；但**流式生成期间**改为 1.5s 合并落盘（结束/出错立刻 flush），且会话 JSON 缓存上限降到 2MB、`lastWritten` 不再常驻 MB 级字符串——否则每 100ms 全量序列化会在 200MB JS 堆预算的 iOS 15 上直接 OOM（表现为「新对话生成长对话就 OOM、老对话再长也不 OOM」）。
- **预设对话提示词编辑**：改为非受控 textarea + 150ms 去抖写回，`mask-store` 的 `updateMask` 合并成一次 `set`，避免每次按键全量序列化所有预设对话导致卡顿/OOM。

---

## 12. 环境变量

| 变量                                | 说明                                                           |
| ----------------------------------- | -------------------------------------------------------------- |
| `CODE`                              | 访问密码（可多条，逗号分隔）                                   |
| `ANON_DAILY_TOKENS`                 | 匿名每日 token（默认 1000）                                    |
| `UPSTASH_URL` / `UPSTASH_TOKEN`     | 服务端 Upstash（用户库、实时聊天、同步配置、APK 更新都存这里） |
| `UPSTASH_USERNAME`                  | 1 级账号默认备份名                                             |
| `AUTH_SECRET`                       | 会话签名密钥                                                   |
| `REMOTE_CTRL_TOKEN`                 | 远程/控制台令牌（发版、远程用户管理）                          |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_URL` | DeepSeek（默认官方 `https://api.deepseek.com`）                |
| `DEEPSEEK_THINKING` 等              | 目前不读取；思考模式在代码里默认关闭                           |
| `CUSTOM_MODELS`                     | 模型白名单，如 `-all,+deepseek-flash@DeepSeek`                 |
| `DEFAULT_MODEL`                     | 默认模型，如 `deepseek-flash`                                  |
| `VISION_MODELS`                     | 占位（`isVisionModel` 恒 true）                                |

部署：Railway `Dockerfile` / `BUILD_MODE=standalone`。

---

## 13. 开发 / 运维命令

```bash
# 开发
yarn dev

# 测试（注意 NODE_OPTIONS）
NODE_OPTIONS="--no-warnings --experimental-vm-modules" node node_modules/jest/bin/jest.js --ci --runInBand

# 类型 / lint / 格式化
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node node_modules/eslint/bin/eslint.js <files>
node node_modules/prettier/bin/prettier.cjs --write --end-of-line crlf <files>

# 构建（构建前写 build-hash，构建后删掉，它是 gitignore 产物）
node scripts/write-build-hash.mjs && BUILD_MODE=standalone node node_modules/next/dist/bin/next build
rm -f public/build-hash.json

# 管理控制台
python tools/nextchat-console/console.py --url https://<部署域名>
```

**踩坑**：

- `.next` 里残留类型文件会让 `tsc` 报 `TS6053 File not found` → 删掉 `.next` 再跑。
- 构建报 `EBUSY: resource busy or locked … edge-runtime-webpack.js` → 删 `.next` 重来。
- 改了 `.env.local` 必须重启 `yarn dev`（环境变量只在启动时读）。
- Service Worker 会缓存旧页面：改了代码没生效先点“刷新缓存”或强刷。

---

## 14. 已知限制 / 没做的事

- 知识库云同步是**整包**的（不是按文档增量）；嫌大可以后续拆成一文档一 key。
- 实时聊天消息上限 200 条，超过会被 LTRIM 截断；历史不做冷存储。
- 只保留 `deepseek-flash` 一个模型；要加别的模型需要改 `app/utils/deepseek-model.ts` 的白名单与映射。
- `max_tokens` 上限 393216 是 DeepSeek 的硬限制，再大没有意义。
- 未做多语言完整翻译（部分新增文案只有中/英）。
- 移动端 iOS 15 是兼容下限；更老的浏览器不保证。

---

## 15. 时间线（大致）

| 时间    | 内容                                                                                                                                               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-10 | 云同步拆成“上传 / 下载 / 双向同步”；Railway 上边改边验证（提交信息为数字/占位）                                                                    |
| 2026-11 | 账号体系、额度、级别、控制台、实时聊天、知识库、APK 更新分发、DeepSeek 兼容层                                                                      |
| 2026-12 | 大量性能与体验修复：会话级序列化缓存、SSE 流量优化、知识库稳定 id、侧边栏动画、iPad 布局、DeepSeek 思考关闭与 max_tokens、继续生成降级、设置页排序 |

---

## 16. 给下一个模型的提示

1. 先读本文件 §2、§3、§5、§7、§11，能避免重复踩坑；
2. 改服务端存储相关代码时注意：**Upstash 免费额度 10GB/月**，别再引入“定时全量读”；
3. 知识库片段 id 的稳定性很敏感（用户在几百节里手动勾选），改动 `ids.ts` / `importDoc` 前先看 `test/knowledge-section-ids.test.ts`；
4. 实时聊天的轮询/推送改动要看 `test/realtime.test.ts`，别把 LLEN 探测改回全量 LRANGE；
5. 改完跑一遍 §13 的测试 + `tsc` + `next build`，提交前 `prettier`（仓库用 CRLF）。
