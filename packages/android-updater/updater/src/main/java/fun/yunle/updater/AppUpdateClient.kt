package `fun`.yunle.updater

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONException

interface AppUpdateFetcher {
    suspend fun checkLatest(currentVersionCode: Int, currentVersionName: String): AppUpdateRelease?
    suspend fun downloadAndVerify(
        release: AppUpdateRelease,
        cacheDir: File,
        onProgress: (bytesRead: Long, totalBytes: Long?) -> Unit,
    ): File
}

class HttpAppUpdateFetcher internal constructor(
    private val config: AppUpdateConfig,
    private val urlValidator: (String) -> Boolean,
    private val connect: (URL) -> HttpURLConnection,
) : AppUpdateFetcher {
    constructor(
        config: AppUpdateConfig,
        urlValidator: (String) -> Boolean = { raw ->
            AppUpdateParser.isTrustedUpdateUrl(
                rawUrl = raw,
                extraTrustedOrigin = config.manifestUrl,
                extraTrustedHosts = config.extraTrustedHosts,
            )
        },
    ) : this(config, urlValidator, { it.openConnection() as HttpURLConnection })

    override suspend fun checkLatest(
        currentVersionCode: Int,
        currentVersionName: String,
    ): AppUpdateRelease? = withContext(Dispatchers.IO) {
        fun AppUpdateRelease.newerOrNull() = takeIf {
            AppUpdateParser.isNewerVersion(versionCode, versionName, currentVersionCode, currentVersionName)
        }

        val userAgent = "${config.userAgentPrefix}/$currentVersionName"
        val manifestUrl = config.manifestUrl.trim()
        if (manifestUrl.isNotEmpty() && urlValidator(manifestUrl)) {
            readManifest(manifestUrl, userAgent)?.let { return@withContext it.newerOrNull() }
        }

        // Our R2 publisher also attaches an independent manifest to the stable GitHub release.
        // Keep the list API for older releases and repositories whose latest tag isn't Android.
        config.githubArchiveUrl?.let { url ->
            readManifest(url, userAgent)?.takeIf { it.isGitHubArchive() }?.let {
                return@withContext it.newerOrNull()
            }
        }

        val releasesJson = fetchText(
            urlString = config.githubReleasesApiUrl,
            accept = "application/vnd.github+json",
            userAgent = userAgent,
            maxBytes = MAX_RELEASES_JSON_BYTES,
        )
        val candidate = AppUpdateParser.parseGitHubReleasesJson(
            rawJson = releasesJson,
            config = config,
            currentVersionCode = currentVersionCode,
            currentVersionName = currentVersionName,
            urlValidator = urlValidator,
        ) ?: return@withContext null

        val manifestAssetUrl = candidate.manifestAssetUrl
        if (manifestAssetUrl != null) {
            val parsed = readManifest(manifestAssetUrl, userAgent)
            if (parsed != null && parsed.tag == candidate.tag) {
                if (parsed.newerOrNull() == null) return@withContext null
                return@withContext parsed.copy(
                    notes = parsed.notes ?: candidate.notes,
                    sha256 = parsed.sha256 ?: candidate.sha256.takeIf { parsed.apkUrl == candidate.apkUrl },
                    fallbackUrl = parsed.fallbackUrl ?: candidate.apkUrl.takeIf {
                        it != parsed.apkUrl && (candidate.sha256 == null || candidate.sha256 == parsed.sha256)
                    },
                )
            }
        }

        var sha256 = candidate.sha256
        if (sha256 == null && candidate.checksumsAssetUrl != null) {
            sha256 = try {
                val sums = fetchText(
                    urlString = candidate.checksumsAssetUrl,
                    accept = "text/plain",
                    userAgent = userAgent,
                    maxBytes = MAX_METADATA_BYTES,
                )
                AppUpdateParser.parseSha256Sums(sums, candidate.apkFileName)
            } catch (_: IOException) {
                null
            } catch (_: SecurityException) {
                null
            }
        }

        AppUpdateRelease(
            versionCode = null,
            versionName = candidate.versionName,
            tag = candidate.tag,
            apkFileName = candidate.apkFileName,
            apkUrl = candidate.apkUrl,
            fallbackUrl = null,
            releaseUrl = candidate.releaseUrl,
            sha256 = sha256,
            notes = candidate.notes,
        )
    }

    private fun AppUpdateRelease.isGitHubArchive(): Boolean {
        val origin = "https://github.com/${config.githubRepo}/releases/"
        fun matches(url: String, path: String) =
            url.startsWith(origin, ignoreCase = true) && url.substring(origin.length) == path

        val base = "download/$tag"
        return versionCode != null && hasVerifiableDigest &&
            apkFileName == "${config.apkAssetPrefix}-$tag.apk" &&
            matches(apkUrl, "$base/$apkFileName") &&
            (fallbackUrl == null || matches(fallbackUrl, "$base/${config.apkAssetPrefix}.apk")) &&
            matches(releaseUrl, "tag/$tag")
    }

    private suspend fun readManifest(url: String, userAgent: String): AppUpdateRelease? {
        return try {
            val json = fetchText(url, "application/json", userAgent, MAX_METADATA_BYTES)
            AppUpdateParser.parseManifest(json, config, urlValidator)
        } catch (_: IOException) {
            null
        } catch (_: JSONException) {
            null
        } catch (_: SecurityException) {
            // Reject this source. Every subsequent URL is independently validated.
            null
        }
    }

    override suspend fun downloadAndVerify(
        release: AppUpdateRelease,
        cacheDir: File,
        onProgress: (bytesRead: Long, totalBytes: Long?) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val expectedSha256 = release.sha256?.takeIf { AppUpdateParser.SHA256_HEX_REGEX.matches(it) }
            ?: throw SecurityException("缺少可校验的 SHA-256 摘要，请前往浏览器下载安装。")

        val updatesDir = File(cacheDir, UPDATES_DIR_NAME)
        cleanupStaleApks(cacheDir)
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw IOException("无法创建更新缓存目录。")
        }

        val targetFileName = "${config.apkAssetPrefix}-${release.tag}.apk"
        if (!AppUpdateParser.isValidApkFileName(targetFileName)) {
            throw SecurityException("无效的安装包文件名。")
        }
        val partFile = File(updatesDir, "$targetFileName.part")
        val targetFile = File(updatesDir, targetFileName)

        val urls = buildList {
            add(release.apkUrl)
            release.fallbackUrl?.takeIf { it.isNotBlank() && it != release.apkUrl }?.let(::add)
        }

        var lastError: Throwable? = null
        var downloadedSha256: String? = null
        for (url in urls) {
            currentCoroutineContext().ensureActive()
            partFile.delete()
            try {
                downloadedSha256 = downloadFileWithSha256(
                    urlString = url,
                    destFile = partFile,
                    onProgress = onProgress,
                )
                lastError = null
                break
            } catch (e: CancellationException) {
                partFile.delete()
                throw e
            } catch (e: Throwable) {
                partFile.delete()
                lastError = e
            }
        }

        if (lastError != null || downloadedSha256 == null) {
            partFile.delete()
            throw lastError ?: IOException("下载安装包失败。")
        }

        if (!downloadedSha256.equals(expectedSha256, ignoreCase = true)) {
            partFile.delete()
            throw SecurityException("安装包 SHA-256 校验失败，已取消安装。")
        }

        if (targetFile.exists()) {
            targetFile.delete()
        }
        if (!partFile.renameTo(targetFile)) {
            partFile.copyTo(targetFile, overwrite = true)
            partFile.delete()
        }
        cleanupStaleApks(cacheDir, keepFileName = targetFile.name)
        targetFile
    }

    private suspend fun fetchText(
        urlString: String,
        accept: String,
        userAgent: String,
        maxBytes: Int,
    ): String {
        currentCoroutineContext().ensureActive()
        val conn = openValidatedConnection(
            initialUrl = urlString,
            accept = accept,
            userAgent = userAgent,
            readTimeoutMs = METADATA_TIMEOUT_MS,
        )
        try {
            val code = conn.responseCode
            if (code == 403 || code == 429) {
                throw IOException("检查更新请求过于频繁，请稍后再试。")
            }
            if (code !in 200..299) {
                throw IOException("检查更新失败（HTTP $code）。")
            }
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8 * 1024)
            var total = 0
            conn.inputStream.use { input ->
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > maxBytes) {
                        throw IOException("更新信息响应过大。")
                    }
                    out.write(buf, 0, read)
                }
            }
            return out.toString(Charsets.UTF_8.name())
        } finally {
            conn.disconnect()
        }
    }

    private suspend fun downloadFileWithSha256(
        urlString: String,
        destFile: File,
        onProgress: (bytesRead: Long, totalBytes: Long?) -> Unit,
    ): String {
        val conn = openValidatedConnection(
            initialUrl = urlString,
            accept = "application/vnd.android.package-archive,application/octet-stream,*/*",
            userAgent = "${config.userAgentPrefix}-Updater",
            readTimeoutMs = DOWNLOAD_READ_TIMEOUT_MS,
        )
        try {
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IOException("下载安装包失败（HTTP $code）。")
            }
            val contentLength = conn.contentLengthLong.takeIf { it > 0L }
            if (contentLength != null && contentLength > MAX_APK_BYTES) {
                throw IOException("安装包大小超出安全上限。")
            }

            val digest = MessageDigest.getInstance("SHA-256")
            var totalRead = 0L
            val buffer = ByteArray(32 * 1024)
            onProgress(0L, contentLength)
            conn.inputStream.use { input ->
                FileOutputStream(destFile).use { output ->
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val read = input.read(buffer)
                        if (read <= 0) break
                        totalRead += read
                        if (totalRead > MAX_APK_BYTES) {
                            throw IOException("安装包大小超出安全上限。")
                        }
                        digest.update(buffer, 0, read)
                        output.write(buffer, 0, read)
                        onProgress(totalRead, contentLength)
                    }
                }
            }
            if (totalRead <= 0L) {
                throw IOException("下载的安装包为空。")
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        } finally {
            conn.disconnect()
        }
    }

    private fun openValidatedConnection(
        initialUrl: String,
        accept: String,
        userAgent: String,
        readTimeoutMs: Int,
    ): HttpURLConnection {
        var currentUrl = initialUrl.trim()
        repeat(MAX_REDIRECTS + 1) { attempt ->
            if (!urlValidator(currentUrl)) {
                throw SecurityException("已拦截不受信任的更新地址。")
            }
            val conn = connect(URL(currentUrl)).apply {
                instanceFollowRedirects = false
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = readTimeoutMs
                requestMethod = "GET"
                setRequestProperty("Accept", accept)
                setRequestProperty("User-Agent", userAgent)
            }
            val status = try {
                conn.responseCode
            } catch (e: Throwable) {
                conn.disconnect()
                throw e
            }
            if (status in REDIRECT_STATUS_CODES) {
                val location = conn.getHeaderField("Location")?.trim()
                conn.disconnect()
                if (location.isNullOrEmpty() || attempt >= MAX_REDIRECTS) {
                    throw IOException("更新地址重定向异常。")
                }
                val resolved = runCatching { URL(URL(currentUrl), location).toString() }.getOrNull()
                    ?: throw SecurityException("无法解析重定向地址。")
                currentUrl = resolved
            } else {
                return conn
            }
        }
        throw IOException("更新地址重定向次数过多。")
    }

    companion object {
        const val UPDATES_DIR_NAME = "app_updates"
        const val MAX_APK_BYTES = 150L * 1024L * 1024L
        private const val MAX_METADATA_BYTES = 512 * 1024
        private const val MAX_RELEASES_JSON_BYTES = 5 * 1024 * 1024
        private const val MAX_REDIRECTS = 5
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val METADATA_TIMEOUT_MS = 20_000
        private const val DOWNLOAD_READ_TIMEOUT_MS = 60_000
        private val REDIRECT_STATUS_CODES = setOf(301, 302, 303, 307, 308)

        fun cleanupStaleApks(cacheDir: File, keepFileName: String? = null) {
            val dir = File(cacheDir, UPDATES_DIR_NAME)
            if (!dir.isDirectory) return
            val children = dir.listFiles() ?: return
            for (file in children) {
                if (keepFileName != null && file.name == keepFileName) continue
                try {
                    if (file.isDirectory) file.deleteRecursively() else file.delete()
                } catch (_: Throwable) {
                }
            }
        }
    }
}
