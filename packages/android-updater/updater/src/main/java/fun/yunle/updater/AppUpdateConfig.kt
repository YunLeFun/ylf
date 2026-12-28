package `fun`.yunle.updater

/**
 * Product-specific update feed and installer configuration supplied by the host app.
 */
data class AppUpdateConfig(
    val appName: String,
    val githubRepo: String,
    val apkAssetPrefix: String,
    val manifestUrl: String,
    val prefsName: String = "yunle_app_update_prefs",
    val userAgentPrefix: String = "YunleApp-Android",
    val fileProviderAuthority: String? = null,
    val extraTrustedHosts: Set<String> = emptySet(),
    val githubReleasesApiUrl: String = releasesApiUrl(githubRepo),
) {
    internal val githubArchiveUrl: String?
        get() {
            if (githubReleasesApiUrl != releasesApiUrl(githubRepo) || githubRepo.isBlank()) return null
            val latest = "https://github.com/$githubRepo/releases/latest/download/${AppUpdateParser.ANDROID_MANIFEST_ASSET_NAME}"
            return latest.takeUnless { it == manifestUrl.trim() }
        }

    val releaseTagBaseUrl: String
        get() = "https://github.com/$githubRepo/releases/tag"
}

private fun releasesApiUrl(repo: String) = "https://api.github.com/repos/$repo/releases?per_page=100"
