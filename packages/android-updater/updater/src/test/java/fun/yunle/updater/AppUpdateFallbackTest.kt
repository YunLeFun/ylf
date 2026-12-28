package `fun`.yunle.updater

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.SSLHandshakeException
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppUpdateFallbackTest {
    private val config = AppUpdateConfig(
        appName = "云待办",
        githubRepo = "YunLeFun/todo",
        apkAssetPrefix = "yunle-todo",
        manifestUrl = "https://dl.yunle.fun/todo/android-latest.json",
    )
    private val latest = "https://github.com/YunLeFun/todo/releases/latest/download/android-update.json"
    private val base = "https://github.com/YunLeFun/todo/releases/download/v0.1.10"
    private val asset = "$base/yunle-todo-v0.1.10.apk"
    private val payload = "apk fixture".toByteArray()
    private val digest = MessageDigest.getInstance("SHA-256").digest(payload).joinToString("") { "%02x".format(it) }
    private val manifest = """
        { "schemaVersion": 1, "tag": "v0.1.10", "versionName": "0.1.10", "versionCode": 11,
          "apkFileName": "yunle-todo-v0.1.10.apk", "apkUrl": "$asset",
          "fallbackUrl": "$base/yunle-todo.apk", "sha256": "$digest" }
    """.trimIndent()
    private val requests = mutableListOf<String>()

    private class Reply(
        url: URL,
        private val status: Int = 200,
        private val content: ByteArray = byteArrayOf(),
        private val location: String? = null,
    ) : HttpURLConnection(url) {
        override fun connect() = Unit
        override fun disconnect() = Unit
        override fun usingProxy() = false
        override fun getResponseCode() = status
        override fun getInputStream() = content.inputStream()
        override fun getHeaderField(name: String?) = if (name == "Location") location else null
        override fun getContentLengthLong() = content.size.toLong()
    }

    private fun client(
        settings: AppUpdateConfig = config,
        reply: (URL) -> HttpURLConnection,
    ) = HttpAppUpdateFetcher(settings, { AppUpdateParser.isTrustedUpdateUrl(it) }) {
        requests.add(it.toString())
        reply(it)
    }

    @Test
    fun tlsFailureAndExhaustedApiQuotaStillAllowVerifiedDownload() = runTest {
        val redirected = "https://release-assets.githubusercontent.com/manifest"
        val fetcher = client { url ->
            when (url.toString()) {
                config.manifestUrl -> throw SSLHandshakeException("EOF after ClientHello")
                config.githubReleasesApiUrl -> Reply(url, 403)
                latest -> Reply(url, 302, location = "$base/android-update.json")
                "$base/android-update.json" -> Reply(url, 302, location = redirected)
                redirected -> Reply(url, content = manifest.toByteArray())
                asset -> Reply(url, content = payload)
                else -> error("Unexpected request: $url")
            }
        }
        val update = requireNotNull(fetcher.checkLatest(10, "0.1.9"))
        assertEquals(11, update.versionCode)
        assertEquals(digest, update.sha256)
        val dir = createTempDirectory("verified-apk-").toFile()
        try {
            val file = fetcher.downloadAndVerify(update, dir) { _, _ -> }
            assertTrue(file.readBytes().contentEquals(payload))
            assertEquals(listOf(config.manifestUrl, latest, "$base/android-update.json", redirected, asset), requests)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun validPrimaryStopsTheSearchAndApkNetworkFailureUsesItsFallback() = runTest {
        val primary = "https://dl.yunle.fun/todo/v0.1.10/yunle-todo-v0.1.10.apk"
        val json = manifest.replace(asset, primary).replace("$base/yunle-todo.apk", asset)
        val fetcher = client { url ->
            when (url.toString()) {
                config.manifestUrl -> Reply(url, content = json.toByteArray())
                primary -> throw SSLHandshakeException("EOF")
                asset -> Reply(url, 302, location = "https://release-assets.githubusercontent.com/apk")
                "https://release-assets.githubusercontent.com/apk" -> Reply(url, content = payload)
                else -> error("Unexpected request: $url")
            }
        }
        assertNull(fetcher.checkLatest(11, "0.1.10"))
        val update = requireNotNull(fetcher.checkLatest(10, "0.1.9"))
        val dir = createTempDirectory("fallback-apk-").toFile()
        try {
            val file = fetcher.downloadAndVerify(update, dir) { _, _ -> }
            assertTrue(file.readBytes().contentEquals(payload))
            assertEquals(
                listOf(config.manifestUrl, config.manifestUrl, primary, asset, "https://release-assets.githubusercontent.com/apk"),
                requests,
            )
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun currentOrOlderArchiveDoesNotCallApiOrDowngrade() = runTest {
        val fetcher = client { url ->
            when (url.toString()) {
                config.manifestUrl -> Reply(url, 503)
                latest -> Reply(url, content = manifest.toByteArray())
                else -> error("Unexpected request: $url")
            }
        }
        assertNull(fetcher.checkLatest(11, "0.1.10"))
        assertNull(fetcher.checkLatest(12, "0.1.11"))
        assertNull(fetcher.checkLatest(11, "0.1.9"))
        assertEquals(List(3) { listOf(config.manifestUrl, latest) }.flatten(), requests)
    }

    @Test
    fun missingInvalidOrUntrustedArchiveUsesReleaseList() = runTest {
        val releases = """
            [{"tag_name":"v0.1.10","assets":[{
              "name":"yunle-todo-v0.1.10.apk","browser_download_url":"$asset","digest":"sha256:$digest"
            }]}]
        """.trimIndent()
        val invalidReplies = listOf<(URL) -> Reply>(
            { Reply(it, 404) },
            { Reply(it, 302, location = "https://example.com/manifest.json") },
            { Reply(it, 302, location = "http://github.com/insecure") },
            { Reply(it, content = "not JSON".toByteArray()) },
            { Reply(it, content = manifest.replace("YunLeFun/todo", "Another/repo").toByteArray()) },
            { Reply(it, content = manifest.replace(digest, "missing").toByteArray()) },
            { Reply(it, content = manifest.replace("\"versionCode\": 11", "\"versionCode\": 0").toByteArray()) },
            { Reply(it, content = manifest.replace("\"schemaVersion\": 1", "\"schemaVersion\": 2").toByteArray()) },
        )
        for (invalid in invalidReplies) {
            requests.clear()
            val fetcher = client { url ->
                when (url.toString()) {
                    config.manifestUrl -> Reply(url, 502)
                    latest -> invalid(url)
                    config.githubReleasesApiUrl -> Reply(url, content = releases.toByteArray())
                    else -> error("Unexpected request: $url")
                }
            }
            val update = requireNotNull(fetcher.checkLatest(10, "0.1.9"))
            assertEquals(listOf(config.manifestUrl, latest, config.githubReleasesApiUrl), requests)
            assertEquals(asset, update.apkUrl)
            assertEquals(digest, update.sha256)
        }
    }

    @Test
    fun noSourceAvailableReportsFailureAndCustomFeedsKeepTheirOrder() = runTest {
        val configurations = listOf(
            config,
            config.copy(manifestUrl = ""),
            config.copy(manifestUrl = latest),
            config.copy(githubReleasesApiUrl = "https://api.github.com/custom"),
        )
        for (settings in configurations) {
            requests.clear()
            val fetcher = client(settings) { url -> Reply(url, if (url.toString() == settings.githubReleasesApiUrl) 429 else 404) }
            try {
                fetcher.checkLatest(10, "0.1.9")
                fail("All metadata sources failed")
            } catch (_: IOException) {
                val expected = listOfNotNull(
                    settings.manifestUrl.takeIf { it.isNotEmpty() },
                    latest.takeIf { settings == config || settings.manifestUrl.isEmpty() },
                    settings.githubReleasesApiUrl,
                )
                assertEquals(expected, requests)
            }
        }
    }

    @Test
    fun githubOnlyFeedHandlesOptionalNullsAndRepositoryCasing() = runTest {
        val archive = manifest
            .replace("YunLeFun/todo", "yunlefun/Todo")
            .replace("\"versionName\": \"0.1.10\"", "\"versionName\": null")
            .replace("\"apkFileName\": \"yunle-todo-v0.1.10.apk\"", "\"apkFileName\": null, \"notes\": null")
        val fetcher = client(config.copy(manifestUrl = "")) { url ->
            check(url.toString() == latest)
            Reply(url, content = archive.toByteArray())
        }
        val update = requireNotNull(fetcher.checkLatest(10, "0.1.9"))
        assertEquals("yunle-todo-v0.1.10.apk", update.apkFileName)
        assertEquals("0.1.10", update.versionName)
        assertNull(update.notes)
        assertEquals(listOf(latest), requests)
    }

    @Test
    fun apiDigestIsOnlyInheritedForTheSameAsset() = runTest {
        val releases = """
            [{"tag_name":"v0.1.10","assets":[
              {"name":"yunle-todo-v0.1.10.apk","browser_download_url":"$asset","digest":"sha256:$digest"},
              {"name":"android-update.json","browser_download_url":"$base/android-update.json"}
            ]}]
        """.trimIndent()
        for (target in listOf(asset, "$base/different.apk")) {
            val archive = manifest.replace(digest, "").replace(asset, target)
            val fetcher = client { url ->
                when (url.toString()) {
                    config.manifestUrl, latest -> Reply(url, 404)
                    config.githubReleasesApiUrl -> Reply(url, content = releases.toByteArray())
                    "$base/android-update.json" -> Reply(url, content = archive.toByteArray())
                    else -> error("Unexpected request: $url")
                }
            }
            val update = requireNotNull(fetcher.checkLatest(10, "0.1.9"))
            assertEquals(if (target == asset) digest else null, update.sha256)
        }
    }

    @Test
    fun cancellationDoesNotStartAnotherRequest() = runTest {
        val fetcher = client { throw CancellationException("cancel") }
        try {
            fetcher.checkLatest(10, "0.1.9")
            fail("Expected cancellation")
        } catch (_: CancellationException) {
            assertEquals(listOf(config.manifestUrl), requests)
        }
    }

    @Test
    fun badApkDigestStopsWithoutInstallingOrTryingAnotherUrl() = runTest {
        val fetcher = client { url ->
            when (url.toString()) {
                config.manifestUrl -> Reply(url, 503)
                latest -> Reply(url, content = manifest.toByteArray())
                asset -> Reply(url, content = "bad bytes".toByteArray())
                else -> error("Unexpected request: $url")
            }
        }
        val update = requireNotNull(fetcher.checkLatest(10, "0.1.9"))
        val dir = createTempDirectory("bad-apk-").toFile()
        try {
            fetcher.downloadAndVerify(update, dir) { _, _ -> }
            fail("Invalid APK was accepted")
        } catch (_: SecurityException) {
            assertTrue(dir.walkTopDown().none { it.isFile })
            assertEquals(listOf(config.manifestUrl, latest, asset), requests)
        } finally {
            dir.deleteRecursively()
        }
    }
}
