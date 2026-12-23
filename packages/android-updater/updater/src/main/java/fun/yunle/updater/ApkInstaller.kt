package `fun`.yunle.updater

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File

interface ApkInstallLauncher {
    fun canRequestPackageInstalls(context: Context): Boolean
    fun openInstallPermissionSettings(context: Context): Boolean
    fun launchInstallApk(context: Context, apkFile: File): Boolean
}

class AndroidApkInstallLauncher(
    private val fileProviderAuthority: String? = null,
) : ApkInstallLauncher {
    override fun canRequestPackageInstalls(context: Context): Boolean {
        return runCatching { context.packageManager.canRequestPackageInstalls() }.getOrDefault(false)
    }

    override fun openInstallPermissionSettings(context: Context): Boolean {
        return runCatching {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    override fun launchInstallApk(context: Context, apkFile: File): Boolean {
        if (!apkFile.isFile) return false
        return runCatching {
            val authority = fileProviderAuthority?.takeIf { it.isNotBlank() }
                ?: "${context.packageName}.fileprovider"
            val contentUri = FileProvider.getUriForFile(
                context,
                authority,
                apkFile,
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, APK_MIME_TYPE)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    companion object {
        const val APK_MIME_TYPE = "application/vnd.android.package-archive"
    }
}
