# YunleUpdater Android (`fun.yunle:updater`)

云乐坊共享 Android 应用内更新 SDK（`minSdk 26`，Java 17，AGP 9.5+），供云待办（`YunLeFun/todo`）、云食册（`YunLeFun/cook`）等直装 APK 渠道复用。

## 设计原则

- **商店合规隔离**：本库 Manifest 仅声明 `INTERNET`，**绝不声明** `REQUEST_INSTALL_PACKAGES`。宿主应通过 Gradle `productFlavors`（`direct` / `store`）配合 `directImplementation("fun.yunle:updater:0.1.0")` 使用，使商店渠道 APK 零安装权限、零自更新字节码。
- **公共分发规范**：默认严格信任 `https://dl.yunle.fun` 与 GitHub Releases 相关域名；主清单不可用（404 / 网络异常）时自动回退 GitHub Releases API 与同版本 `SHA256SUMS.txt`。
- **安全校验**：逐跳验证 HTTPS 重定向域名白名单，流式校验 `SHA-256`（不匹配即删包终止），150 MiB 上限保护，损坏偏好数据 `fail-closed` 关闭自动检查。

## 宿主接入（如 `YunLeFun/cook`）

1. `settings.gradle.kts` 加入静态 Maven 仓库：

```kotlin
maven { url = uri("https://raw.githubusercontent.com/YunLeFun/ylf/maven") }
```

2. `app/build.gradle.kts` 仅在 `direct` 渠道引入：

```kotlin
directImplementation("fun.yunle:updater:0.1.0")
```

3. 在 `src/direct/AndroidManifest.xml` 声明 `REQUEST_INSTALL_PACKAGES`，并在 `src/direct/res/xml/file_paths.xml` 添加 `<cache-path name="app_updates" path="app_updates/" />`。

4. 构造 `AppUpdateConfig` 与 `DirectAppUpdateManager`：

```kotlin
val config = AppUpdateConfig(
    appName = "云食册",
    githubRepo = "YunLeFun/cook",
    apkAssetPrefix = "yunle-cook",
    manifestUrl = "https://dl.yunle.fun/cook/android-latest.json",
    prefsName = "yunle_cook_update_prefs",
    userAgentPrefix = "YunCook-Android",
)
```

## 发布

```bash
cd packages/android-updater
./gradlew :updater:testDebugUnitTest :updater:assembleRelease :updater:publishReleasePublicationToLocalRepoRepository --no-daemon
```

发布后将 `updater/build/maven-repo/fun/yunle/updater/` 同步到 `maven` 分支，并打 `android-updater-v<version>` 标签。
