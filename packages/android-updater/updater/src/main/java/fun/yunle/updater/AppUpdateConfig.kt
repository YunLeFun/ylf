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
    val githubReleasesApiUrl: String = "https://api.github.com/repos/$githubRepo/releases?per_page=100",
) {
    val releaseTagBaseUrl: String
        get() = "https://github.com/$githubRepo/releases/tag"
}
