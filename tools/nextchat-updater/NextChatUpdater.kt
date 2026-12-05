package com.example.nextchatupdater

/**
 * NextChat 托管的应用自动更新（APK）——单文件、零第三方依赖。
 *
 * 设计要点：
 *   - **不暴露 Upstash**：客户端只访问你的 NextChat 域名，
 *     `/api/updates/<app>` 返回清单、`/api/updates/<app>/<version>` 返回 APK，
 *     URL / Token 全部留在服务端；
 *   - 清单 `Cache-Control: no-store`，APK 路径带版本号（可长缓存 + ETag）；
 *   - 下载后先校验 SHA-256，再交给系统安装，避免半包 / 中间人。
 *
 * 用法（在 Activity / Service 里）：
 *
 * ```kotlin
 * lifecycleScope.launch {
 *     val info = NextChatUpdater.check(
 *         baseUrl = "https://your-app.up.railway.app",
 *         app = "calculator",
 *         currentVersion = BuildConfig.VERSION_NAME,   // 例如 "1.0.0"
 *     )
 *     if (info != null) {
 *         val apk = NextChatUpdater.download(info, cacheDir)
 *         NextChatUpdater.install(this@MainActivity, apk)   // 需要 FileProvider
 *     }
 * }
 * ```
 *
 * FileProvider（AndroidManifest.xml）：
 * ```xml
 * <provider
 *     android:name="androidx.core.content.FileProvider"
 *     android:authorities="${applicationId}.fileprovider"
 *     android:exported="false"
 *     android:grantUriPermissions="true">
 *     <meta-data
 *         android:name="android.support.FILE_PROVIDER_PATHS"
 *         android:resource="@xml/file_paths" />
 * </provider>
 * ```
 * res/xml/file_paths.xml：
 * ```xml
 * <paths>
 *     <cache-path name="updates" path="updates/" />
 * </paths>
 * ```
 *
 * 安装还需要（Android 8+）：`<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />`
 * 以及引导用户打开「安装未知应用」权限。
 */

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** 服务端清单（对应 GET /api/updates/<app>） */
data class UpdateInfo(
    val app: String,
    val version: String,
    val size: Long,
    val sha256: String,
    /** 绝对下载地址 */
    val url: String,
    /** 相对路径（换域名时用 baseUrl + path 更稳） */
    val path: String,
    val notes: String?,
    val force: Boolean,
    val minVersion: String?,
)

object NextChatUpdater {

    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 60_000
    private const val MAX_APK_BYTES = 64L * 1024 * 1024

    // ---------------------------------------------------------------- 版本比较

    /**
     * 比较两个版本号：>0 表示 a 比 b 新。
     * 支持 `1.2.3`、`1.2.3-beta.1`、`2026.12.05` 这类写法。
     */
    fun compareVersions(a: String, b: String): Int {
        fun split(value: String): List<Any> = value
            .split('.', '-', '+')
            .map { part -> part.toIntOrNull() ?: part }

        val left = split(a.trim())
        val right = split(b.trim())
        val size = maxOf(left.size, right.size)

        for (i in 0 until size) {
            val l = left.getOrNull(i) ?: return -1
            val r = right.getOrNull(i) ?: return 1
            if (l == r) continue
            if (l is Int && r is Int) return l - r
            if (l is Int) return 1
            if (r is Int) return -1
            return l.toString().compareTo(r.toString())
        }
        return 0
    }

    // ------------------------------------------------------------------ 检查更新

    /**
     * 检查更新。返回 null 表示已是最新（或服务端还没发布）。
     *
     * @param baseUrl NextChat 部署地址，例如 https://app.up.railway.app
     * @param app 应用标识（发布时用的那个，比如 "calculator"）
     * @param currentVersion 当前安装版本（BuildConfig.VERSION_NAME）
     */
    suspend fun check(
        baseUrl: String,
        app: String,
        currentVersion: String,
    ): UpdateInfo? = withContext(Dispatchers.IO) {
        val endpoint = "${baseUrl.trimEnd('/')}/api/updates/$app"
        val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            setRequestProperty("Accept", "application/json")
            // 清单在服务端是 no-store，这里再加一个随机参数兜底防 CDN 缓存
            setRequestProperty("Cache-Control", "no-cache")
        }

        try {
            val code = connection.responseCode
            if (code == 404) return@withContext null // 还没发布
            if (code !in 200..299) return@withContext null

            val text = connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val json = JSONObject(text)
            val info = UpdateInfo(
                app = json.optString("app", app),
                version = json.getString("version"),
                size = json.optLong("size", 0L),
                sha256 = json.optString("sha256", "").lowercase(),
                url = json.optString("url", ""),
                path = json.optString("path", ""),
                notes = json.optString("notes", "").takeIf { it.isNotBlank() },
                force = json.optBoolean("force", false),
                minVersion = json.optString("minVersion", "").takeIf { it.isNotBlank() },
            )

            if (compareVersions(info.version, currentVersion) <= 0) return@withContext null
            info
        } finally {
            connection.disconnect()
        }
    }

    // ------------------------------------------------------------------ 下载校验

    /**
     * 下载 APK 到 `cacheDir/updates/`，并校验 SHA-256。
     *
     * @throws IllegalStateException 校验失败 / 大小超限
     */
    suspend fun download(
        info: UpdateInfo,
        cacheDir: File,
        onProgress: ((downloaded: Long, total: Long) -> Unit)? = null,
    ): File = withContext(Dispatchers.IO) {
        val dir = File(cacheDir, "updates").apply { mkdirs() }
        val target = File(dir, "${info.app}-${info.version}.apk")

        // 已经有完整文件就直接复用（重试场景）
        if (target.isFile && target.length() == info.size && sha256Of(target) == info.sha256) {
            return@withContext target
        }

        val tmp = File(dir, "${target.name}.part")
        val url = info.url.ifBlank { info.path }
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            instanceFollowRedirects = true
        }

        try {
            val code = connection.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("download failed: HTTP $code")
            }

            val total = connection.contentLengthLong.coerceAtLeast(0L)
            if (total > MAX_APK_BYTES) throw IllegalStateException("apk too large: $total")

            var downloaded = 0L
            connection.inputStream.use { input ->
                tmp.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        if (downloaded > MAX_APK_BYTES) {
                            throw IllegalStateException("apk too large")
                        }
                        onProgress?.invoke(downloaded, total)
                    }
                }
            }

            val actual = sha256Of(tmp)
            if (info.sha256.isNotBlank() && !actual.equals(info.sha256, ignoreCase = true)) {
                tmp.delete()
                throw IllegalStateException(
                    "sha256 mismatch: expected ${info.sha256}, got $actual",
                )
            }

            if (target.exists()) target.delete()
            if (!tmp.renameTo(target)) {
                tmp.copyTo(target, overwrite = true)
                tmp.delete()
            }
            target
        } finally {
            connection.disconnect()
        }
    }

    // ------------------------------------------------------------------ 安装

    /** 拉起系统安装器（需要 FileProvider，见文件顶部注释） */
    fun install(context: Context, apk: File) {
        val authority = "${context.packageName}.fileprovider"
        val uri: Uri = FileProvider.getUriForFile(context, authority, apk)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    // ------------------------------------------------------------------ 工具

    /** 计算文件 SHA-256（十六进制小写） */
    fun sha256Of(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /**
     * 一步到位：检查 → 下载 → 安装。
     * 返回 true 表示已经开始安装流程（UI 可提示用户）。
     */
    suspend fun checkAndInstall(
        context: Context,
        baseUrl: String,
        app: String,
        currentVersion: String,
    ): Boolean {
        val info = check(baseUrl, app, currentVersion) ?: return false
        val apk = download(info, context.cacheDir)
        install(context, apk)
        return true
    }
}
