package `fun`.yunle.updater

import android.content.Context
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.security.MessageDigest
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppUpdateSdkTest {
    private val todoConfig = AppUpdateConfig(
        appName = "云待办",
        githubRepo = "YunLeFun/todo",
        apkAssetPrefix = "yunle-todo",
        manifestUrl = "https://dl.yunle.fun/todo/android-latest.json",
        prefsName = "yunle_todo_update_prefs",
        userAgentPrefix = "YunTodo-Android",
    )

    private val cookConfig = AppUpdateConfig(
        appName = "云食册",
        githubRepo = "YunLeFun/cook",
        apkAssetPrefix = "yunle-cook",
        manifestUrl = "https://dl.yunle.fun/cook/android-latest.json",
        prefsName = "yunle_cook_update_prefs",
        userAgentPrefix = "YunCook-Android",
    )

    private class InMemoryPreferencesStore(
        var current: AppUpdatePreferences = AppUpdatePreferences(),
    ) : UpdatePreferencesStore {
        override fun load(): AppUpdatePreferences = current
        override fun save(preferences: AppUpdatePreferences) {
            current = preferences
        }
    }

    private class FakeFetcher(
        var latestRelease: AppUpdateRelease? = null,
        var downloadedFile: File? = null,
    ) : AppUpdateFetcher {
        var checkCalls = 0
        override suspend fun checkLatest(currentVersionCode: Int, currentVersionName: String): AppUpdateRelease? {
            checkCalls += 1
            return latestRelease
        }

        override suspend fun downloadAndVerify(
            release: AppUpdateRelease,
            cacheDir: File,
            onProgress: (bytesRead: Long, totalBytes: Long?) -> Unit,
        ): File {
            onProgress(100L, 100L)
            return downloadedFile ?: error("No fake downloaded file")
        }
    }

    private class FakeInstaller(
        var canInstall: Boolean = false,
    ) : ApkInstallLauncher {
        val launchedFiles = mutableListOf<File>()
        override fun canRequestPackageInstalls(context: Context): Boolean = canInstall
        override fun openInstallPermissionSettings(context: Context): Boolean = false
        override fun launchInstallApk(context: Context, apkFile: File): Boolean {
            launchedFiles.add(apkFile)
            return true
        }
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    @Test
    fun preferencesPolicyAndCorruptJsonFailClosed() {
        val base = 1_700_000_000_000L
        assertTrue(AppUpdatePreferences().due(base))

        val checked = AppUpdatePreferences().checked(base)
        assertFalse(checked.due(base + AppUpdatePreferences.DAY_MS - 1L))
        assertTrue(checked.due(base + AppUpdatePreferences.DAY_MS))
        assertTrue(checked.due(base - 1_000L))

        val later = checked.later(base)
        assertFalse(later.due(base + AppUpdatePreferences.REMIND_LATER_MS - 1L))
        assertTrue(later.due(base + AppUpdatePreferences.REMIND_LATER_MS))

        val skipped = checked.skip("v0.2.0")
        assertFalse(skipped.shouldOffer("v0.2.0", manual = false))
        assertTrue(skipped.shouldOffer("v0.2.0", manual = true))

        assertFalse(SharedPrefsUpdatePreferencesStore.parseJson("{broken").automatic)
    }

    @Test
    fun trustedUrlAllowlistIsolatesDlAndGitHubHosts() {
        assertTrue(AppUpdateParser.isTrustedUpdateUrl("https://dl.yunle.fun/todo/android-latest.json"))
        assertTrue(AppUpdateParser.isTrustedUpdateUrl("https://dl.yunle.fun/cook/android-latest.json"))
        assertTrue(AppUpdateParser.isTrustedUpdateUrl("https://github.com/YunLeFun/cook/releases/download/v1.0.0/yunle-cook.apk"))
        assertTrue(AppUpdateParser.isTrustedUpdateUrl("https://release-assets.githubusercontent.com/item"))
        assertTrue(AppUpdateParser.isTrustedUpdateUrl("https://custom.example.com/a.json", extraTrustedHosts = setOf("custom.example.com")))

        assertFalse(AppUpdateParser.isTrustedUpdateUrl("https://downloads.yunle.fun/cook/android-latest.json"))
        assertFalse(AppUpdateParser.isTrustedUpdateUrl("https://assets.yunle.fun/cook/android-latest.json"))
        assertFalse(AppUpdateParser.isTrustedUpdateUrl("http://dl.yunle.fun/cook/android-latest.json"))
        assertFalse(AppUpdateParser.isTrustedUpdateUrl("https://user:pass@dl.yunle.fun/cook/android-latest.json"))
    }

    @Test
    fun parserSupportsBothTodoAndCookConfigs() {
        val digest = "a".repeat(64)
        val cookReleases = """
            [
              {
                "tag_name": "web-v9.9.9",
                "draft": false,
                "prerelease": false,
                "assets": [
                  { "name": "yunle-cook.apk", "browser_download_url": "https://github.com/YunLeFun/cook/releases/download/web-v9.9.9/yunle-cook.apk" }
                ]
              },
              {
                "tag_name": "v1.2.0",
                "draft": false,
                "prerelease": false,
                "html_url": "https://github.com/YunLeFun/cook/releases/tag/v1.2.0",
                "body": "云食册更新",
                "assets": [
                  { "name": "yunle-cook-v1.2.0.apk", "browser_download_url": "https://github.com/YunLeFun/cook/releases/download/v1.2.0/yunle-cook-v1.2.0.apk", "digest": "sha256:$digest" },
                  { "name": "android-latest.json", "browser_download_url": "https://github.com/YunLeFun/cook/releases/download/v1.2.0/android-latest.json" }
                ]
              }
            ]
        """.trimIndent()
        val candidate = AppUpdateParser.parseGitHubReleasesJson(
            rawJson = cookReleases,
            config = cookConfig,
            currentVersionCode = 1,
            currentVersionName = "1.1.0",
        )
        assertNotNull(candidate)
        assertEquals("v1.2.0", candidate!!.tag)
        assertEquals("yunle-cook-v1.2.0.apk", candidate.apkFileName)
        assertEquals(digest, candidate.sha256)
        assertEquals("云食册更新", candidate.notes)
        assertNotNull(candidate.manifestAssetUrl)

        val todoManifest = """
            {
              "schemaVersion": 1,
              "tag": "v0.1.7",
              "versionName": "0.1.7",
              "versionCode": 8,
              "apkUrl": "https://dl.yunle.fun/todo/v0.1.7/yunle-todo-v0.1.7.apk",
              "sha256": "$digest"
            }
        """.trimIndent()
        val parsedTodo = AppUpdateParser.parseManifestJson(todoManifest, todoConfig, 7, "0.1.6")
        assertNotNull(parsedTodo)
        assertEquals("yunle-todo-v0.1.7.apk", parsedTodo!!.apkFileName)
        assertEquals("https://github.com/YunLeFun/todo/releases/tag/v0.1.7", parsedTodo.releaseUrl)
        assertNull(AppUpdateParser.parseManifestJson(todoManifest, todoConfig, 8, "0.1.7"))
    }

    @Test
    fun httpFetcherFallsBackOn404AndVerifiesSha256() = runTest {
        val payload = "cook-apk-bytes".toByteArray(Charsets.UTF_8)
        val digest = sha256Hex(payload)
        val tempDir = createTempDirectory("updater-sdk-").toFile()
        var primaryStatus = 404

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val port = server.address.port
        val manifestBytes = """
            {
              "schemaVersion": 1,
              "tag": "v1.3.0",
              "versionName": "1.3.0",
              "versionCode": 5,
              "apkFileName": "yunle-cook-v1.3.0.apk",
              "apkUrl": "http://127.0.0.1:$port/cook/v1.3.0/yunle-cook-v1.3.0.apk",
              "sha256": "$digest"
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val releasesBytes = """
            [
              {
                "tag_name": "v1.2.0",
                "draft": false,
                "prerelease": false,
                "assets": [
                  { "name": "yunle-cook-v1.2.0.apk", "browser_download_url": "http://127.0.0.1:$port/github/v1.2.0/yunle-cook-v1.2.0.apk" },
                  { "name": "SHA256SUMS.txt", "browser_download_url": "http://127.0.0.1:$port/github/v1.2.0/SHA256SUMS.txt" }
                ]
              }
            ]
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val sumsBytes = "$digest  yunle-cook-v1.2.0.apk\n".toByteArray(Charsets.UTF_8)

        server.createContext("/cook/android-latest.json") { ex ->
            if (primaryStatus == 200) {
                ex.sendResponseHeaders(200, manifestBytes.size.toLong())
                ex.responseBody.use { it.write(manifestBytes) }
            } else {
                ex.sendResponseHeaders(primaryStatus, 0)
                ex.responseBody.close()
            }
        }
        server.createContext("/repos/YunLeFun/cook/releases") { ex ->
            ex.sendResponseHeaders(200, releasesBytes.size.toLong())
            ex.responseBody.use { it.write(releasesBytes) }
        }
        server.createContext("/github/v1.2.0/SHA256SUMS.txt") { ex ->
            ex.sendResponseHeaders(200, sumsBytes.size.toLong())
            ex.responseBody.use { it.write(sumsBytes) }
        }
        server.createContext("/cook/v1.3.0/yunle-cook-v1.3.0.apk") { ex ->
            ex.sendResponseHeaders(200, payload.size.toLong())
            ex.responseBody.use { it.write(payload) }
        }
        server.start()

        try {
            val localConfig = cookConfig.copy(
                manifestUrl = "http://127.0.0.1:$port/cook/android-latest.json",
                githubReleasesApiUrl = "http://127.0.0.1:$port/repos/YunLeFun/cook/releases?per_page=100",
            )
            val fetcher = HttpAppUpdateFetcher(
                config = localConfig,
                urlValidator = { it.startsWith("http://127.0.0.1:$port/") },
            )

            val fallback = fetcher.checkLatest(2, "1.1.0")
            assertEquals("v1.2.0", fallback?.tag)
            assertEquals(digest, fallback?.sha256)

            primaryStatus = 200
            val primary = fetcher.checkLatest(2, "1.1.0")
            assertEquals("v1.3.0", primary?.tag)
            assertEquals(5, primary?.versionCode)

            val apk = fetcher.downloadAndVerify(primary!!, tempDir) { _, _ -> }
            assertEquals("yunle-cook-v1.3.0.apk", apk.name)
            assertEquals(digest, sha256Hex(apk.readBytes()))

            try {
                fetcher.downloadAndVerify(primary.copy(sha256 = "f".repeat(64)), tempDir) { _, _ -> }
                fail("Expected SecurityException")
            } catch (_: SecurityException) {
            }
        } finally {
            server.stop(0)
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun managerUsesConfiguredAppNameInPermissionErrorAndResumesInstall() = runTest {
        val context = RuntimeEnvironment.getApplication()
        val dispatcher = StandardTestDispatcher(testScheduler)
        val managerScope = CoroutineScope(SupervisorJob() + dispatcher)
        val tempDir = createTempDirectory("updater-mgr-").toFile()
        val fakeApk = File(tempDir, "yunle-cook-v1.3.0.apk").apply { writeText("apk") }
        val installer = FakeInstaller(canInstall = false)
        val release = AppUpdateRelease(
            versionCode = 5,
            versionName = "1.3.0",
            tag = "v1.3.0",
            apkFileName = "yunle-cook-v1.3.0.apk",
            apkUrl = "https://dl.yunle.fun/cook/v1.3.0/yunle-cook-v1.3.0.apk",
            fallbackUrl = null,
            releaseUrl = "https://github.com/YunLeFun/cook/releases/tag/v1.3.0",
            sha256 = "a".repeat(64),
            notes = null,
        )

        try {
            val manager = DirectAppUpdateManager(
                config = cookConfig,
                currentVersionCode = 2,
                currentVersionName = "1.1.0",
                cacheDir = tempDir,
                preferencesStore = InMemoryPreferencesStore(),
                fetcher = FakeFetcher(latestRelease = release, downloadedFile = fakeApk),
                installer = installer,
                scope = managerScope,
                autoCheckDelayMs = 0L,
            )

            manager.scheduleAutomaticCheckIfDue()
            advanceUntilIdle()
            assertTrue(manager.state.value.showDialog)

            manager.startDownloadAndInstall(context)
            advanceUntilIdle()
            assertTrue(manager.state.value.downloadState is AppUpdateDownloadState.NeedsInstallPermission)

            manager.openUnknownSourcesSettings(context)
            val err = manager.state.value.downloadState as AppUpdateDownloadState.Error
            assertTrue(err.message.contains("云食册"))

            manager.startDownloadAndInstall(context)
            advanceUntilIdle()
            installer.canInstall = true
            manager.onHostResumed(context)
            assertEquals(listOf(fakeApk), installer.launchedFiles)
        } finally {
            tempDir.deleteRecursively()
        }
    }
}
