package `fun`.yunle.updater

import java.net.URI
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

data class GitHubReleaseCandidate(
    val tag: String,
    val versionName: String,
    val apkFileName: String,
    val apkUrl: String,
    val releaseUrl: String,
    val sha256: String?,
    val manifestAssetUrl: String?,
    val checksumsAssetUrl: String?,
    val notes: String?,
)

object AppUpdateParser {
    val SHA256_HEX_REGEX = Regex("^[0-9a-f]{64}$")
    private val TAG_REGEX = Regex("^v([0-9]{1,5})\\.([0-9]{1,5})\\.([0-9]{1,5})$")
    private val VERSION_REGEX = Regex("^v?([0-9]{1,5})\\.([0-9]{1,5})\\.([0-9]{1,5})$")

    private val TRUSTED_EXACT_HOSTS = setOf(
        "dl.yunle.fun",
        "github.com",
        "api.github.com",
        "raw.githubusercontent.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
        "codeload.github.com",
    )

    const val ANDROID_MANIFEST_ASSET_NAME = "android-update.json"
    const val ANDROID_LATEST_MANIFEST_ASSET_NAME = "android-latest.json"
    const val SHA256_SUMS_ASSET_NAME = "SHA256SUMS.txt"

    fun isTrustedUpdateUrl(
        rawUrl: String,
        extraTrustedOrigin: String? = null,
        extraTrustedHosts: Set<String> = emptySet(),
    ): Boolean {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return false
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return false
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        if (!uri.rawUserInfo.isNullOrEmpty()) return false
        val host = uri.host?.lowercase(Locale.US)?.trimEnd('.') ?: return false
        if (host.isEmpty()) return false
        if (host in TRUSTED_EXACT_HOSTS) return true
        if (extraTrustedHosts.any { it.trim().lowercase(Locale.US).trimEnd('.') == host }) return true

        val extraHost = extraTrustedOrigin
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?.let { runCatching { URI(it) }.getOrNull() }
            ?.takeIf { it.scheme.equals("https", ignoreCase = true) && it.rawUserInfo.isNullOrEmpty() }
            ?.host
            ?.lowercase(Locale.US)
            ?.trimEnd('.')
        return extraHost != null && host == extraHost
    }

    fun normalizeSha256(raw: String?): String? {
        val trimmed = raw?.trim()?.lowercase(Locale.US).orEmpty()
        if (trimmed.isEmpty()) return null
        val hex = trimmed.removePrefix("sha256:")
        return hex.takeIf { SHA256_HEX_REGEX.matches(it) }
    }

    fun parseSemVer(raw: String): Triple<Int, Int, Int>? {
        val match = VERSION_REGEX.matchEntire(raw.trim()) ?: return null
        val major = match.groupValues[1].toIntOrNull() ?: return null
        val minor = match.groupValues[2].toIntOrNull() ?: return null
        val patch = match.groupValues[3].toIntOrNull() ?: return null
        return Triple(major, minor, patch)
    }

    fun compareSemVer(a: String, b: String): Int {
        val parsedA = parseSemVer(a) ?: return -1
        val parsedB = parseSemVer(b) ?: return 1
        if (parsedA.first != parsedB.first) return parsedA.first.compareTo(parsedB.first)
        if (parsedA.second != parsedB.second) return parsedA.second.compareTo(parsedB.second)
        return parsedA.third.compareTo(parsedB.third)
    }

    fun isNewerVersion(
        candidateVersionCode: Int?,
        candidateVersionName: String,
        currentVersionCode: Int,
        currentVersionName: String,
    ): Boolean {
        if (parseSemVer(candidateVersionName) == null) return false
        return if (candidateVersionCode != null && candidateVersionCode > 0) {
            candidateVersionCode > currentVersionCode && compareSemVer(candidateVersionName, currentVersionName) >= 0
        } else {
            compareSemVer(candidateVersionName, currentVersionName) > 0
        }
    }

    fun isValidApkFileName(name: String): Boolean {
        val trimmed = name.trim()
        if (trimmed.isEmpty() || !trimmed.endsWith(".apk", ignoreCase = true)) return false
        return !trimmed.contains('/') && !trimmed.contains('\\') && !trimmed.contains("..")
    }

    fun parseManifestJson(
        rawJson: String,
        config: AppUpdateConfig,
        currentVersionCode: Int,
        currentVersionName: String,
        extraTrustedOrigin: String? = null,
        urlValidator: (String) -> Boolean = {
            isTrustedUpdateUrl(
                rawUrl = it,
                extraTrustedOrigin = extraTrustedOrigin,
                extraTrustedHosts = config.extraTrustedHosts,
            )
        },
    ): AppUpdateRelease? = parseManifest(rawJson, config, urlValidator)?.takeIf {
        isNewerVersion(it.versionCode, it.versionName, currentVersionCode, currentVersionName)
    }

    // A valid current release stops the search. An invalid manifest must not mask another source.
    internal fun parseManifest(
        rawJson: String,
        config: AppUpdateConfig,
        urlValidator: (String) -> Boolean,
    ): AppUpdateRelease? {
        val obj = JSONObject(rawJson)
        fun text(key: String) = if (obj.isNull(key)) "" else obj.optString(key).trim()

        if (obj.has("schemaVersion") && obj.opt("schemaVersion") != 1) return null
        val tag = text("tag")
        val tagMatch = TAG_REGEX.matchEntire(tag) ?: return null
        val versionName = text("versionName").ifEmpty { tag.removePrefix("v") }
        if (parseSemVer(versionName) == null) return null
        val tagSemVer = "${tagMatch.groupValues[1]}.${tagMatch.groupValues[2]}.${tagMatch.groupValues[3]}"
        if (compareSemVer(versionName, tagSemVer) != 0) return null

        val versionCode = obj.optInt("versionCode", 0).takeIf { it > 0 }
        val apkFileName = text("apkFileName").ifEmpty { "${config.apkAssetPrefix}-$tag.apk" }
        if (!isValidApkFileName(apkFileName)) return null

        val apkUrl = text("apkUrl")
        if (!urlValidator(apkUrl)) return null

        val fallbackUrl = text("fallbackUrl")
            .takeIf { it.isNotEmpty() && urlValidator(it) }

        val defaultReleaseUrl = "${config.releaseTagBaseUrl}/$tag"
        val releaseUrl = text("releaseUrl")
            .takeIf { it.isNotEmpty() && urlValidator(it) }
            ?: defaultReleaseUrl

        val sha256 = normalizeSha256(text("sha256"))
        val notes = text("notes").takeIf { it.isNotEmpty() }

        return AppUpdateRelease(
            versionCode = versionCode,
            versionName = versionName,
            tag = tag,
            apkFileName = apkFileName,
            apkUrl = apkUrl,
            fallbackUrl = fallbackUrl,
            releaseUrl = releaseUrl,
            sha256 = sha256,
            notes = notes,
        )
    }

    fun parseGitHubReleasesJson(
        rawJson: String,
        config: AppUpdateConfig,
        currentVersionCode: Int,
        currentVersionName: String,
        urlValidator: (String) -> Boolean = {
            isTrustedUpdateUrl(rawUrl = it, extraTrustedHosts = config.extraTrustedHosts)
        },
    ): GitHubReleaseCandidate? {
        val array = JSONArray(rawJson)
        var best: GitHubReleaseCandidate? = null
        val genericApkName = "${config.apkAssetPrefix}.apk"
        for (i in 0 until array.length()) {
            val release = array.optJSONObject(i) ?: continue
            if (release.optBoolean("draft", false) || release.optBoolean("prerelease", false)) {
                continue
            }
            val tag = release.optString("tag_name").trim()
            val match = TAG_REGEX.matchEntire(tag) ?: continue
            val versionName = "${match.groupValues[1]}.${match.groupValues[2]}.${match.groupValues[3]}"
            if (!isNewerVersion(null, versionName, currentVersionCode, currentVersionName)) {
                continue
            }
            if (best != null && compareSemVer(versionName, best.versionName) <= 0) {
                continue
            }

            val assets = release.optJSONArray("assets") ?: continue
            val versionedApkName = "${config.apkAssetPrefix}-$tag.apk"
            var versionedApk: JSONObject? = null
            var genericApk: JSONObject? = null
            var updateManifestAssetUrl: String? = null
            var latestManifestAssetUrl: String? = null
            var checksumsAssetUrl: String? = null

            for (j in 0 until assets.length()) {
                val asset = assets.optJSONObject(j) ?: continue
                val name = asset.optString("name").trim()
                val downloadUrl = asset.optString("browser_download_url").trim()
                if (!urlValidator(downloadUrl)) continue
                when (name) {
                    versionedApkName -> versionedApk = asset
                    genericApkName -> genericApk = asset
                    ANDROID_MANIFEST_ASSET_NAME -> updateManifestAssetUrl = downloadUrl
                    ANDROID_LATEST_MANIFEST_ASSET_NAME -> latestManifestAssetUrl = downloadUrl
                    SHA256_SUMS_ASSET_NAME -> checksumsAssetUrl = downloadUrl
                }
            }
            val manifestAssetUrl = updateManifestAssetUrl ?: latestManifestAssetUrl

            val chosenApk = versionedApk ?: genericApk ?: continue
            val apkFileName = chosenApk.optString("name").trim()
            if (!isValidApkFileName(apkFileName)) continue
            val apkUrl = chosenApk.optString("browser_download_url").trim()
            val sha256 = normalizeSha256(chosenApk.optString("digest").takeIf { it.isNotBlank() })
            val htmlUrl = release.optString("html_url").trim()
                .takeIf { it.isNotEmpty() && urlValidator(it) }
                ?: "${config.releaseTagBaseUrl}/$tag"
            val notes = release.optString("body").trim().takeIf { it.isNotEmpty() }

            best = GitHubReleaseCandidate(
                tag = tag,
                versionName = versionName,
                apkFileName = apkFileName,
                apkUrl = apkUrl,
                releaseUrl = htmlUrl,
                sha256 = sha256,
                manifestAssetUrl = manifestAssetUrl,
                checksumsAssetUrl = checksumsAssetUrl,
                notes = notes,
            )
        }
        return best
    }

    fun parseSha256Sums(text: String, fileName: String): String? {
        val target = fileName.trim()
        if (target.isEmpty()) return null
        for (rawLine in text.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            val parts = line.split(Regex("\\s+"), limit = 2)
            if (parts.size != 2) continue
            val hash = normalizeSha256(parts[0]) ?: continue
            val name = parts[1].trim().removePrefix("*").removePrefix("./")
            if (name == target) {
                return hash
            }
        }
        return null
    }
}
