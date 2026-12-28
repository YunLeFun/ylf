# 云乐坊 Android 公共组件

`fun.yunle:support-ui:0.1.0` 提供 Jetpack Compose 的作品推荐和社交媒体分组。支持 Android 8.0（API 26）起的应用，构建使用 JDK 21、Java 17 字节码和 Android SDK 37.2。

## 接入

在 `settings.gradle.kts` 的 `dependencyResolutionManagement.repositories` 中加入云乐坊 Maven 仓库，保留 `google()` 和 `mavenCentral()`。

```kotlin
maven { url = uri("https://raw.githubusercontent.com/YunLeFun/ylf/maven") }
```

在启用了 Compose 的应用模块中添加 `implementation("fun.yunle:support-ui:0.1.0")`。在关于页的 `Column` 中使用共用分组。

```kotlin
import `fun`.yunle.support.SupportAppsSection
import `fun`.yunle.support.SupportSocialSection

SupportAppsSection(currentProductId = "todo", onOpenWebsite = openWebsite)
SupportSocialSection(onOpenWebsite = openWebsite, onCopyOfficialAccount = copyOfficialAccount)
```

两个回调的类型均为 `(String) -> Unit`。宿主负责打开 HTTPS 网址和复制公众号名称。`currentProductId` 取自目录的 `id`，传 `null` 展示全部。作品点击使用 `websiteURL`，不会尝试打开 Apple 商店。直装和商店渠道均可使用，仅声明网络权限。宿主的其他网页入口也可复用 `fun.yunle.support.R.drawable` 下的 `ylf_support_globe` 和 `ylf_support_open_in_new`。

## 内容与离线行为

- 与 Apple 端共用[资源目录](../apple-support/Sources/YunleSupportUI/Resources)。Gradle 将 `recommendations.json`、`product-<id>.png` 和 `social.json` 打包到 AAR，并将四个单路径品牌 SVG 转成 Android 矢量资源。无需再向应用复制图片。
- 进入页面先读取有效的本地缓存，缺失或损坏时回退到包内文件。作品清单 1 小时、图标 24 小时后在后台刷新。更新顺序和移除作品都由清单决定，新增产品可先用远程图片，首次离线需要随 SDK 带上对应 PNG。
- 共用[线上目录](https://raw.githubusercontent.com/YunLeFun/ylf/main/packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json)及 [v1 字段约定](../../docs/guide/apple-recommendations.md)。网址和图标必须为云乐坊域名的 HTTPS 地址。拒绝重定向、重复 ID、损坏或过大的响应。目录限 64 KiB，图标限 1 MiB、每边最多 4096 像素，按 URL 缓存。更换图片后可更换 URL 触发重新获取。
- 社交媒体的标识、文案和地址只来自包内 `social.json`。公众号点击只调用复制回调。远程作品目录无法修改社交入口或剪贴板内容。
- 自动化测试可用 `support.apps.<id>`、`support.wechat-official.copy` 和 `support.social.<id>` 定位控件。品牌资源来源见 [Apple Support 说明](../apple-support/README.md#图标来源)。

## 测试和发布

在 `packages/android-support` 下执行以下命令。

```bash
./gradlew :support-ui:testDebugUnitTest :support-ui:assembleRelease :support-ui:publishReleasePublicationToLocalRepoRepository
python3 verify-artifact.py
```

CI 通过后，将 `support-ui/build/maven-repo/fun/yunle/support-ui/` 的新版本和元数据发布到 `maven` 分支，保留已发布版本，并将 `android-support-v<version>` 标签指向通过检查的源码。更新共享资源时同时检查 Apple Support UI 与 Android Support UI 两个工作流。
