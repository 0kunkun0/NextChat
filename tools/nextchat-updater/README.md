# NextChat 托管的应用自动更新（APK）

客户端只访问你的 **NextChat 域名**：Upstash 的 URL / Token 全部留在服务端，APK 通过 NextChat 代理下载。

## 目录

```
app/utils/server/updates.ts                  # 存储 + 版本比较 + 清单（服务端）
app/api/updates/[app]/route.ts               # GET 清单 / POST 上传 / DELETE 回滚
app/api/updates/[app]/[version]/route.ts     # GET 下载 APK
tools/nextchat-console/console.py            # publish update 命令（上传）
tools/nextchat-updater/NextChatUpdater.kt    # Android 端单文件（检查 / 下载 / 校验 / 安装）
```

## 存储结构（Upstash）

```
nextchat-update:<app>:meta           → { latest, history: [...], updatedAt }
nextchat-update:<app>:file:<version> → APK 的 base64
```

- 每个应用保留最近 **5 个版本**（更早的连文件一起删）；
- 单个 APK 上限 **8MB**（base64 后会更大一点，Upstash 单请求 10MB 够用）。

## 接口

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/updates/<app>` | 无 | 清单，`Cache-Control: no-store` |
| `GET` | `/api/updates/<app>/<version>` | 无 | APK 二进制，`ETag`=sha256，长缓存 |
| `POST` | `/api/updates/<app>` | `x-remote-token` 或管理员会话 | 上传新版本 |
| `DELETE` | `/api/updates/<app>?version=X` | 同上 | 回滚到 X（`&mode=delete` 彻底删除） |

`GET /api/updates/<app>` 返回：

```json
{
  "app": "calculator",
  "version": "1.2.3",
  "size": 812345,
  "sha256": "9f2c…",
  "notes": "修复扫码崩溃",
  "force": false,
  "minVersion": "1.0.0",
  "path": "/api/updates/calculator/1.2.3",
  "url": "https://your-app.up.railway.app/api/updates/calculator/1.2.3",
  "publishedAt": 1764900000000
}
```

## 发版（管理员控制台）

```bash
python console.py --url https://your-app.up.railway.app
```

```
guest> login admin 你的密码
admin> publish update calculator ./CalculatorPro-1.2.3.apk --version 1.2.3 --notes "修复扫码崩溃"
```

- 不填 `--version` 会用时间戳（`20261205-1430`），每次上传都是新版本；
- 需要 `REMOTE_CTRL_TOKEN`（环境变量，或第一次会让你输入并记住）；
- 输出里会打印下载地址和 sha256。

回滚 / 删除（curl 示例，也可以自己写成脚本）：

```bash
# 回滚到 1.2.2
curl -X DELETE -H "x-remote-token: $REMOTE_CTRL_TOKEN" \
  "https://your-app.up.railway.app/api/updates/calculator?version=1.2.2"

# 彻底删掉 1.2.1
curl -X DELETE -H "x-remote-token: $REMOTE_CTRL_TOKEN" \
  "https://your-app.up.railway.app/api/updates/calculator?version=1.2.1&mode=delete"
```

## Android 端

把 `NextChatUpdater.kt` 放进项目（改一下 `package`），然后：

```kotlin
lifecycleScope.launch {
    val info = NextChatUpdater.check(
        baseUrl = "https://your-app.up.railway.app",
        app = "calculator",
        currentVersion = BuildConfig.VERSION_NAME,
    ) ?: return@launch   // 已是最新

    if (info.force) { /* 强制更新：不给“稍后” */ }

    val apk = NextChatUpdater.download(info, cacheDir) { done, total ->
        // 更新进度条
    }
    NextChatUpdater.install(this@MainActivity, apk)
}
```

或一步到位：`NextChatUpdater.checkAndInstall(this, baseUrl, "calculator", BuildConfig.VERSION_NAME)`。

### 需要的配置

`AndroidManifest.xml`：

```xml
<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />

<provider
    android:name="androidx.core.content.FileProvider"
    android:authorities="${applicationId}.fileprovider"
    android:exported="false"
    android:grantUriPermissions="true">
    <meta-data
        android:name="android.support.FILE_PROVIDER_PATHS"
        android:resource="@xml/file_paths" />
</provider>
```

`res/xml/file_paths.xml`：

```xml
<paths>
    <cache-path name="updates" path="updates/" />
</paths>
```

Android 8+ 还要引导用户打开「安装未知应用」权限（`Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES`）。

## 为什么客户端拿不到 Upstash

- 清单和 APK 都由 NextChat 的 route handler 读 Upstash 后转发；
- 上传接口只认 `REMOTE_CTRL_TOKEN`（或 admin 会话），不认访问密码；
- 客户端代码里只有 NextChat 域名，没有任何 Upstash 地址/令牌。

## 注意

1. **清单不能缓存**：接口已设 `no-store`，Kotlin 端也带了 `Cache-Control: no-cache`；
2. **APK 路径带版本号**，可以放心长缓存（`immutable`），并支持 `If-None-Match` 304；
3. **sha256 必须校验**（Kotlin 已做），防止半包 / 被篡改；
4. 正式上架建议再加一层 **APK 签名校验**（`PackageManager.getPackageArchiveInfo` + `GET_SIGNING_CERTIFICATES` 比对），这个需要你的签名证书摘要，我没法替你填；
5. 如果以后 APK 超过 10MB，建议改用对象存储（R2/S3），Next 只保留清单接口。
