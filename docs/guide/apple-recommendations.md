# iOS 与 macOS 接入云乐坊推荐作品

在「关于」页使用 [YunleSupportUI](../../packages/apple-support/README.md) 的 `SupportAppsSection`。组件按[推荐目录](../../packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json)里的顺序展示作品，自动排除当前应用。已有客户端只调整推荐内容时，可直接跳到[维护目录](#维护目录)。

## 接入应用

支持 iOS 16 和 macOS 13 及以上版本。在 Xcode 添加 Swift Package `https://github.com/YunLeFun/ylf.git`，选择 [已验证的提交](https://github.com/YunLeFun/ylf/commit/23cc7e3f00aac74bf3de1294871272576b1bc86a)，将 `YunleSupportUI` 链接到应用目标。已有 ylf 依赖的项目复用同一包和已验证的兼容版本，避免重复声明或降级。

使用 XcodeGen 时，将以下配置合并到已有的 `project.yml`，替换目标名，再运行 `xcodegen generate`。macOS 沙箱应用需允许出站网络连接。

```yaml
packages:
  YunleSupport:
    url: https://github.com/YunLeFun/ylf.git
    revision: 23cc7e3f00aac74bf3de1294871272576b1bc86a
targets:
  YourApp:
    dependencies:
      - package: YunleSupport
        product: YunleSupportUI
```

在现有 `Form` 或 `List` 中放入推荐分组。下面用云乐坊作为示例。

```swift
import SwiftUI
import YunleSupportUI

struct AboutView: View {
    @Environment(\.openURL) private var openURL

    var body: some View {
        Form {
            SupportAppsSection(currentProductID: "yunlefun") { url in
                openURL(url)
            }
        }
    }
}
```

`currentProductID` 填当前应用的目录 ID。Bundle ID、App Store 数字 ID 和中文名称都不能代替它。组件会忽略首尾空白和大小写。省略参数或传入未匹配的值时，会显示完整列表。

| 应用   | 目录 ID    | 接入示例                                                                                                                                                                                                               |
| ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 云乐坊 | `yunlefun` | [iOS](https://github.com/YunLeFun/apps.yunle.fun/blob/main/apps/ios/YunleFun/Features/Me/MeView.swift) · [macOS](https://github.com/YunLeFun/apps.yunle.fun/blob/main/apps/macos/YunleFunMac/App/YunleFunMacApp.swift) |
| 云待办 | `todo`     | [iOS](https://github.com/YunLeFun/todo/blob/main/apps/ios/YunleTodo/UI/Account/AboutView.swift) · [macOS](https://github.com/YunLeFun/todo/blob/main/apps/macos/YunleTodoMac/UI/MacAccountSettingsView.swift)          |
| 云食册 | `cook`     | —                                                                                                                                                                                                                      |
| 云生   | `life`     | —                                                                                                                                                                                                                      |

iOS 有 `appStoreID` 时优先通过 StoreKit 展示产品页，缺少 ID 或加载失败时调用宿主的网页回调。macOS 直接调用网页回调。显式传入 `items:` 会跳过远程目录，仍按当前应用 ID 过滤。需要跟随统一推荐时省略该参数。

## 维护目录

1. 编辑 [recommendations.json](../../packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json)。按推荐顺序排列 `items`，新增或移除条目即可调整推荐范围，空数组隐藏分组。保留既有 ID，避免旧客户端再次推荐自己。移除推荐不影响应用的上架或账号状态。
2. 在 ylf 仓库根目录运行 `swift test`，检查目录和图标，再合入 `main`。核对 [线上 JSON](https://raw.githubusercontent.com/YunLeFun/ylf/main/packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json) 与提交内容一致。需要回滚时恢复上一份有效配置。
3. 在两款宿主的「关于」页检查排序、当前应用过滤、图标和跳转。以初始目录为例，云乐坊显示云食册、云生、云待办，云待办显示云乐坊、云食册、云生。断网重开页面，确认仍能展示推荐。

### 配置约束

- 文件最多 64 KiB，`schemaVersion` 为 1，`items` 最多 32 项。每项 `id` 唯一，长度为 1 到 64 个字符，以小写英文字母或数字开头，其余字符还允许连字符。
- `name` 长度为 1 到 48 个字符，`subtitle` 最长 160 个字符。`appStoreID` 可省略，如提供则使用 1 到 18 位数字字符串。
- `websiteURL` 和可选的 `iconURL` 使用 yunle.fun 或其子域的 HTTPS 地址，不带用户名、密码或显式端口。图标使用不重定向的 PNG 直链，最大 1 MiB。
- `systemImage` 使用 SF Symbols 名称，`accentStyle` 可选 `indigo`、`orange`、`blue`、`cyan`。缺少可用图片时，组件使用这两个字段绘制占位图。

### 更新何时生效

| 改动                             | 生效方式                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 推荐名单、排序、文案、跳转地址   | 已接入的客户端在目录缓存到期后再次打开页面时更新。目录缓存 1 小时                                                              |
| 更换图标                         | 图片按 URL 缓存 24 小时。使用新 URL 可在下次目录刷新时拉取新图                                                                 |
| 新增首次离线可用的图标           | 在 [Resources](../../packages/apple-support/Sources/YunleSupportUI/Resources) 添加 `product-<id>.png`，随宿主下次升级 SDK 发布 |
| 组件交互、布局或不兼容的协议变更 | 先发布兼容的 SDK 并升级宿主，保留旧客户端可读的目录                                                                            |

网络异常或目录校验失败时保留上次有效缓存。首次离线或缓存被清理时使用安装包内的目录和图标。若显示内容未更新，先检查是否传入了 `items:`、目录版本和缓存时间，再排查设备能否访问 GitHub Raw 及图标地址。

实现见 [SupportAppsSection](../../packages/apple-support/Sources/YunleSupportUI/SupportAppsSection.swift) 和 [RecommendationCatalog](../../packages/apple-support/Sources/YunleSupportUI/RecommendationCatalog.swift)。反馈、工单和帮助页面另见[原生支持中心接入指南](native-support.md)。
