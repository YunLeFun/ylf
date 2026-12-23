package `fun`.yunle.updater

import java.io.File

data class AppUpdateRelease(
    val versionCode: Int?,
    val versionName: String,
    val tag: String,
    val apkFileName: String,
    val apkUrl: String,
    val fallbackUrl: String?,
    val releaseUrl: String,
    val sha256: String?,
    val notes: String?,
) {
    val hasVerifiableDigest: Boolean
        get() = sha256 != null && AppUpdateParser.SHA256_HEX_REGEX.matches(sha256)
}

data class AppUpdatePreferences(
    val automatic: Boolean = true,
    val lastCheckMs: Long? = null,
    val skippedTag: String? = null,
    val remindAfterMs: Long? = null,
) {
    fun due(nowMs: Long): Boolean {
        if (!automatic) return false
        val reminder = remindAfterMs
        if (reminder != null) {
            return nowMs >= reminder || reminder > nowMs + DAY_MS
        }
        val last = lastCheckMs ?: return true
        return last > nowMs || nowMs - last >= DAY_MS
    }

    fun shouldOffer(tag: String, manual: Boolean): Boolean =
        manual || (automatic && tag != skippedTag)

    fun checked(nowMs: Long): AppUpdatePreferences =
        copy(lastCheckMs = nowMs, remindAfterMs = null)

    fun later(nowMs: Long): AppUpdatePreferences =
        copy(skippedTag = null, remindAfterMs = nowMs + REMIND_LATER_MS)

    fun skip(tag: String): AppUpdatePreferences =
        copy(skippedTag = tag, remindAfterMs = null)

    fun withAutomatic(enabled: Boolean): AppUpdatePreferences =
        copy(automatic = enabled)

    companion object {
        const val DAY_MS: Long = 24L * 60L * 60L * 1000L
        const val REMIND_LATER_MS: Long = 4L * 60L * 60L * 1000L
    }
}

sealed interface AppUpdateDownloadState {
    data object Idle : AppUpdateDownloadState
    data class Downloading(val bytesRead: Long, val totalBytes: Long?) : AppUpdateDownloadState
    data object Verifying : AppUpdateDownloadState
    data class NeedsInstallPermission(val apkFile: File, val release: AppUpdateRelease) : AppUpdateDownloadState
    data class ReadyToInstall(val apkFile: File, val release: AppUpdateRelease) : AppUpdateDownloadState
    data class Error(val message: String, val release: AppUpdateRelease) : AppUpdateDownloadState
}

data class AppUpdateUiState(
    val automaticCheckEnabled: Boolean = true,
    val lastCheckMs: Long? = null,
    val checking: Boolean = false,
    val availableUpdate: AppUpdateRelease? = null,
    val showDialog: Boolean = false,
    val statusMessage: String? = null,
    val statusIsError: Boolean = false,
    val downloadState: AppUpdateDownloadState = AppUpdateDownloadState.Idle,
)
