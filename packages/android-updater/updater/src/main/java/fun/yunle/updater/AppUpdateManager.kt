package `fun`.yunle.updater

import android.content.Context
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

interface AppUpdateManager {
    val state: StateFlow<AppUpdateUiState>
    val currentVersionName: String
    val currentVersionCode: Int

    fun scheduleAutomaticCheckIfDue()
    fun checkForUpdates(manual: Boolean)
    fun openAvailableUpdateDialog()
    fun setAutomaticCheckEnabled(enabled: Boolean)
    fun remindLater()
    fun skipAvailableUpdate()
    fun dismissDialog()
    fun clearStatusMessage()
    fun startDownloadAndInstall(context: Context)
    fun cancelDownload()
    fun openUnknownSourcesSettings(context: Context)
    fun onHostResumed(context: Context)
    fun launchReadyInstall(context: Context)
}

class DirectAppUpdateManager(
    private val config: AppUpdateConfig,
    override val currentVersionCode: Int,
    override val currentVersionName: String,
    private val cacheDir: File,
    private val preferencesStore: UpdatePreferencesStore,
    private val fetcher: AppUpdateFetcher = HttpAppUpdateFetcher(config),
    private val installer: ApkInstallLauncher = AndroidApkInstallLauncher(config.fileProviderAuthority),
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val autoCheckDelayMs: Long = DEFAULT_AUTO_CHECK_DELAY_MS,
) : AppUpdateManager {

    private var preferences: AppUpdatePreferences = preferencesStore.load()
    private val _state = MutableStateFlow(
        AppUpdateUiState(
            automaticCheckEnabled = preferences.automatic,
            lastCheckMs = preferences.lastCheckMs,
        ),
    )
    override val state: StateFlow<AppUpdateUiState> = _state.asStateFlow()

    private var autoCheckScheduled = false
    private var checkJob: Job? = null
    private var downloadJob: Job? = null

    init {
        scope.launch {
            HttpAppUpdateFetcher.cleanupStaleApks(cacheDir)
        }
    }

    override fun scheduleAutomaticCheckIfDue() {
        if (autoCheckScheduled) return
        autoCheckScheduled = true
        if (!preferences.due(nowMs())) return
        scope.launch {
            if (autoCheckDelayMs > 0L) delay(autoCheckDelayMs)
            if (preferences.due(nowMs())) {
                performCheck(manual = false)
            }
        }
    }

    override fun checkForUpdates(manual: Boolean) {
        if (checkJob?.isActive == true) return
        checkJob = scope.launch {
            performCheck(manual = manual)
        }
    }

    private suspend fun performCheck(manual: Boolean) {
        _state.update {
            it.copy(
                checking = true,
                statusMessage = if (manual) null else it.statusMessage,
                statusIsError = if (manual) false else it.statusIsError,
            )
        }
        val result = runCatching {
            fetcher.checkLatest(
                currentVersionCode = currentVersionCode,
                currentVersionName = currentVersionName,
            )
        }
        val checkedAt = nowMs()
        result.fold(
            onSuccess = { release ->
                preferences = preferences.checked(checkedAt)
                preferencesStore.save(preferences)
                if (release != null) {
                    val shouldShow = preferences.shouldOffer(release.tag, manual)
                    _state.update { current ->
                        val keepDownloadState = current.availableUpdate?.tag == release.tag
                        current.copy(
                            checking = false,
                            lastCheckMs = preferences.lastCheckMs,
                            availableUpdate = release,
                            showDialog = current.showDialog || shouldShow,
                            statusMessage = if (manual) "发现新版本 v${release.versionName}" else current.statusMessage,
                            statusIsError = false,
                            downloadState = if (keepDownloadState) current.downloadState else AppUpdateDownloadState.Idle,
                        )
                    }
                } else {
                    _state.update {
                        it.copy(
                            checking = false,
                            lastCheckMs = preferences.lastCheckMs,
                            availableUpdate = null,
                            showDialog = false,
                            statusMessage = if (manual) "当前已是最新版本 (v$currentVersionName)" else it.statusMessage,
                            statusIsError = false,
                            downloadState = AppUpdateDownloadState.Idle,
                        )
                    }
                }
            },
            onFailure = { error ->
                _state.update {
                    it.copy(
                        checking = false,
                        statusMessage = if (manual) {
                            error.message?.takeIf { msg -> msg.isNotBlank() } ?: "检查更新失败，请稍后重试。"
                        } else {
                            it.statusMessage
                        },
                        statusIsError = if (manual) true else it.statusIsError,
                    )
                }
            },
        )
    }

    override fun openAvailableUpdateDialog() {
        if (_state.value.availableUpdate == null) return
        _state.update { it.copy(showDialog = true) }
    }

    override fun setAutomaticCheckEnabled(enabled: Boolean) {
        preferences = preferences.withAutomatic(enabled)
        preferencesStore.save(preferences)
        _state.update { it.copy(automaticCheckEnabled = enabled) }
    }

    override fun remindLater() {
        cancelDownload()
        preferences = preferences.later(nowMs())
        preferencesStore.save(preferences)
        _state.update {
            it.copy(
                showDialog = false,
                downloadState = AppUpdateDownloadState.Idle,
            )
        }
    }

    override fun skipAvailableUpdate() {
        val tag = _state.value.availableUpdate?.tag ?: return
        cancelDownload()
        preferences = preferences.skip(tag)
        preferencesStore.save(preferences)
        _state.update {
            it.copy(
                showDialog = false,
                downloadState = AppUpdateDownloadState.Idle,
            )
        }
    }

    override fun dismissDialog() {
        val dl = _state.value.downloadState
        if (dl is AppUpdateDownloadState.Downloading || dl is AppUpdateDownloadState.Verifying) {
            return
        }
        _state.update { it.copy(showDialog = false) }
    }

    override fun clearStatusMessage() {
        _state.update { it.copy(statusMessage = null, statusIsError = false) }
    }

    override fun startDownloadAndInstall(context: Context) {
        val release = _state.value.availableUpdate ?: return
        if (downloadJob?.isActive == true) return
        val appContext = context.applicationContext
        downloadJob = scope.launch {
            _state.update {
                it.copy(
                    downloadState = AppUpdateDownloadState.Downloading(0L, null),
                    showDialog = true,
                )
            }
            try {
                val apkFile = fetcher.downloadAndVerify(
                    release = release,
                    cacheDir = cacheDir,
                    onProgress = { bytesRead, totalBytes ->
                        _state.update { current ->
                            if (current.downloadState is AppUpdateDownloadState.Downloading) {
                                current.copy(
                                    downloadState = AppUpdateDownloadState.Downloading(bytesRead, totalBytes),
                                )
                            } else {
                                current
                            }
                        }
                    },
                )
                _state.update { it.copy(downloadState = AppUpdateDownloadState.Verifying) }
                if (installer.canRequestPackageInstalls(appContext)) {
                    _state.update {
                        it.copy(downloadState = AppUpdateDownloadState.ReadyToInstall(apkFile, release))
                    }
                    val launched = installer.launchInstallApk(appContext, apkFile)
                    if (!launched) {
                        _state.update {
                            it.copy(
                                downloadState = AppUpdateDownloadState.Error(
                                    message = "无法拉起系统安装器，请点击「立即安装」重试或使用浏览器下载。",
                                    release = release,
                                ),
                            )
                        }
                    }
                } else {
                    _state.update {
                        it.copy(downloadState = AppUpdateDownloadState.NeedsInstallPermission(apkFile, release))
                    }
                }
            } catch (e: CancellationException) {
                _state.update { it.copy(downloadState = AppUpdateDownloadState.Idle) }
                throw e
            } catch (e: Throwable) {
                _state.update {
                    it.copy(
                        downloadState = AppUpdateDownloadState.Error(
                            message = e.message?.takeIf { msg -> msg.isNotBlank() } ?: "下载或校验安装包失败，请重试。",
                            release = release,
                        ),
                    )
                }
            }
        }
    }

    override fun cancelDownload() {
        downloadJob?.cancel()
        downloadJob = null
        _state.update { current ->
            if (current.downloadState is AppUpdateDownloadState.Downloading ||
                current.downloadState is AppUpdateDownloadState.Verifying
            ) {
                current.copy(downloadState = AppUpdateDownloadState.Idle)
            } else {
                current
            }
        }
    }

    override fun openUnknownSourcesSettings(context: Context) {
        val opened = installer.openInstallPermissionSettings(context)
        if (!opened) {
            val current = _state.value.downloadState
            val release = when (current) {
                is AppUpdateDownloadState.NeedsInstallPermission -> current.release
                is AppUpdateDownloadState.ReadyToInstall -> current.release
                else -> _state.value.availableUpdate
            } ?: return
            _state.update {
                it.copy(
                    downloadState = AppUpdateDownloadState.Error(
                        message = "无法打开系统安装权限设置，请在系统设置中允许${config.appName}安装未知应用后重试。",
                        release = release,
                    ),
                )
            }
        }
    }

    override fun onHostResumed(context: Context) {
        val dl = _state.value.downloadState
        if (dl !is AppUpdateDownloadState.NeedsInstallPermission) return
        if (!installer.canRequestPackageInstalls(context)) return
        if (!dl.apkFile.isFile) {
            _state.update {
                it.copy(
                    downloadState = AppUpdateDownloadState.Error(
                        message = "安装包缓存已失效，请重新下载。",
                        release = dl.release,
                    ),
                )
            }
            return
        }
        _state.update {
            it.copy(downloadState = AppUpdateDownloadState.ReadyToInstall(dl.apkFile, dl.release))
        }
        installer.launchInstallApk(context, dl.apkFile)
    }

    override fun launchReadyInstall(context: Context) {
        val dl = _state.value.downloadState as? AppUpdateDownloadState.ReadyToInstall ?: return
        if (!dl.apkFile.isFile) {
            _state.update {
                it.copy(
                    downloadState = AppUpdateDownloadState.Error(
                        message = "安装包缓存已失效，请重新下载。",
                        release = dl.release,
                    ),
                )
            }
            return
        }
        if (!installer.canRequestPackageInstalls(context)) {
            _state.update {
                it.copy(downloadState = AppUpdateDownloadState.NeedsInstallPermission(dl.apkFile, dl.release))
            }
            return
        }
        if (!installer.launchInstallApk(context, dl.apkFile)) {
            _state.update {
                it.copy(
                    downloadState = AppUpdateDownloadState.Error(
                        message = "无法拉起系统安装器，请改用浏览器下载安装。",
                        release = dl.release,
                    ),
                )
            }
        }
    }

    companion object {
        const val DEFAULT_AUTO_CHECK_DELAY_MS: Long = 8_000L
    }
}
