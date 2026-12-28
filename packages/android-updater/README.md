# YunleUpdater Android (`fun.yunle:updater`)

云乐坊共享 Android 应用内更新 SDK（`minSdk 26`，Java 17，AGP 9.5+），供云待办（`YunLeFun/todo`）、云食册（`YunYouJun/cook`）等直装 APK 渠道复用。

## 设计原则

- **商店合规隔离**：本库 Manifest 仅声明 `INTERNET`，**绝不声明** `REQUEST_INSTALL_PACKAGES`。宿主应通过 Gradle `productFlavors`（`direct` / `store`）配合 `directImplementation("fun.yunle:updater:0.1.1")` 使用，使商店渠道 APK 零安装权限、零自更新字节码。
- **公共分发规范**：默认严格信任 `https://dl.yunle.fun` 与 GitHub Releases 相关域名；主清单不可用时，先读取 GitHub Release 的 `android-update.json`，最后查询 GitHub Releases API。
- **安全校验**：逐跳验证 HTTPS 重定向域名白名单，流式校验 `SHA-256`（不匹配即删包终止），150 MiB 上限保护，损坏偏好数据 `fail-closed` 关闭自动检查。

## 更新源和下载校验

1. 优先检查宿主配置的主清单。清单有效且当前已是最新版本时，不再请求其他来源。
2. 如果主清单留空、连接中断或内容无法解析，使用默认 GitHub API 的宿主会先读取 `https://github.com/<owner>/<repo>/releases/latest/download/android-update.json`。这条路径无需请求 GitHub REST API。备用清单须提供有效的版本号、正整数 `versionCode` 和 SHA-256，下载链接必须指向同一仓库、同一版本的 APK。多端共用仓库时，非 Android 版本发布应保留 `--latest=false`。
3. 若最新 Release 缺少可用的 Android 清单，继续查询原发布列表，兼容旧版附件和 `SHA256SUMS.txt`。显式配置自定义发布列表时，直接使用该列表作为主清单的后备来源。所有来源都不可用时会报告检查失败。
4. APK 下载遇到连接错误时可尝试清单指定的备用链接。每次重定向均校验 HTTPS 与主机，摘要不符立即删除临时文件并终止安装。若两条下载线路都无法访问，可以稍后重试或从官方发布页手动下载。

## 宿主接入（如 `YunYouJun/cook`）

1. `settings.gradle.kts` 加入静态 Maven 仓库：

```kotlin
maven { url = uri("https://raw.githubusercontent.com/YunLeFun/ylf/maven") }
```

2. `app/build.gradle.kts` 仅在 `direct` 渠道引入：

```kotlin
directImplementation("fun.yunle:updater:0.1.1")
```

3. 在 `src/direct/AndroidManifest.xml` 声明 `REQUEST_INSTALL_PACKAGES`，并在 `src/direct/res/xml/file_paths.xml` 添加 `<cache-path name="app_updates" path="app_updates/" />`。

4. 构造 `AppUpdateConfig` 与 `DirectAppUpdateManager`：

```kotlin
val config = AppUpdateConfig(
    appName = "云食册",
    githubRepo = "YunYouJun/cook",
    apkAssetPrefix = "yunle-cook",
    manifestUrl = "https://dl.yunle.fun/cook/android-latest.json",
    prefsName = "yunle_cook_update_prefs",
    userAgentPrefix = "YunCook-Android",
)
```

## CI 发布到 `dl.yunle.fun`（R2）

直装 APK 的 GitHub Actions 流水线可直接复用本仓库的零依赖 Composite Action [`publish-android-r2`](../../.github/actions/publish-android-r2/action.yml)（遵循 `YunLeFun/infra/docs/release-distribution.md` 的不可变条件写、公网 `HEAD` 校验与单调指针晋升约束）：

1. 在目标仓库配置 Secrets：`RELEASE_S3_ENDPOINT`、`RELEASE_S3_BUCKET`、`RELEASE_S3_ACCESS_KEY_ID`、`RELEASE_S3_SECRET_ACCESS_KEY`；首轮验收通过后将 Variable `RELEASE_REQUIRE_R2` 设为 `true`。
2. 依次调用三个步骤（`apk-prefix` 省略时默认 `yunle-<app-prefix>`）：

```yaml
- id: r2_config
  uses: YunLeFun/ylf/.github/actions/publish-android-r2@android-r2-v0.1.0
  env:
    RELEASE_S3_ENDPOINT: ${{ secrets.RELEASE_S3_ENDPOINT }}
    RELEASE_S3_BUCKET: ${{ secrets.RELEASE_S3_BUCKET }}
    RELEASE_S3_ACCESS_KEY_ID: ${{ secrets.RELEASE_S3_ACCESS_KEY_ID }}
    RELEASE_S3_SECRET_ACCESS_KEY: ${{ secrets.RELEASE_S3_SECRET_ACCESS_KEY }}
    RELEASE_REQUIRE_R2: ${{ vars.RELEASE_REQUIRE_R2 }}
  with:
    command: validate-r2-config
    tag: ${{ steps.meta.outputs.tag }}
    app-prefix: cook

- uses: YunLeFun/ylf/.github/actions/publish-android-r2@android-r2-v0.1.0
  with:
    command: generate-manifests
    gradle-path: apps/android/app/build.gradle.kts
    assets-dir: release-assets
    tag: ${{ steps.meta.outputs.tag }}
    repo: ${{ github.repository }}
    app-prefix: cook
    r2-meta-dir: ${{ steps.r2_config.outputs.r2_enabled == 'true' && 'r2-meta' || '' }}

- if: steps.r2_config.outputs.r2_enabled == 'true'
  uses: YunLeFun/ylf/.github/actions/publish-android-r2@android-r2-v0.1.0
  env:
    AWS_ACCESS_KEY_ID: ${{ secrets.RELEASE_S3_ACCESS_KEY_ID }}
    AWS_SECRET_ACCESS_KEY: ${{ secrets.RELEASE_S3_SECRET_ACCESS_KEY }}
    AWS_DEFAULT_REGION: auto
    AWS_REQUEST_CHECKSUM_CALCULATION: when_required
    AWS_RESPONSE_CHECKSUM_VALIDATION: when_required
  with:
    command: publish-r2
    assets-dir: release-assets
    manifest: r2-meta/android-latest.json
    checksums: r2-meta/SHA256SUMS.txt
    tag: ${{ steps.meta.outputs.tag }}
    bucket: ${{ secrets.RELEASE_S3_BUCKET }}
    endpoint: ${{ secrets.RELEASE_S3_ENDPOINT }}
    app-prefix: cook
```

## 发布

```bash
cd packages/android-updater
./gradlew :updater:testDebugUnitTest :updater:assembleRelease :updater:publishReleasePublicationToLocalRepoRepository --no-daemon
```

发布后将 `updater/build/maven-repo/fun/yunle/updater/` 同步到 `maven` 分支，并打 `android-updater-v<version>` 标签。
