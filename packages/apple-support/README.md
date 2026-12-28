# Apple 应用支持

云乐坊应用系列的共享 SwiftUI 支持界面。最低支持 iOS 16 / macOS 13，以根目录 `Package.swift` 作为远程 Swift Package 入口。

同一 Swift Package 提供三个可单独链接的产品。已有 YunleSupportUI 菜单、TestFlight 指引和网页容器无需改动。新应用可直接链接 YunleFeedback，自动引入 YunleDiagnostics。只采集诊断时链接 YunleDiagnostics 即可。旧本地副本与同名 SwiftPM 模块不能同时加入同一目标。

## 原生访客反馈

在 Xcode 添加该仓库的 Swift Package，选择含对应模块的修订。先在 Support 完成产品登记。将下面的入口放进已有 NavigationStack 的设置表单。

```swift
import SwiftUI
import YunleFeedback

struct FeedbackEntry: View {
    var body: some View {
        if let config = YunleSupport.configure(product: "life", appName: "云生") {
            NavigationLink("意见反馈") { YunleFeedbackView(config) }
        }
    }
}
```

配置是不可变值，只验证格式。表单默认以访客身份提交，不读取宿主账号、截图或日志。宿主在切换账号时用 `.id(sessionScope)` 重置页面，访客自行保存私密工单链接。登录态、截图及自定义提交流程使用 SupportFeedbackClient，永远不要向 Support 传入宿主访问令牌。

需要可选诊断时向 YunleFeedbackView 传入 capture 闭包，只在用户勾选时生成 FeedbackDiagnostics 快照。固定事件白名单，时间戳用毫秒。网络层按可信主机创建 FeedbackFailures，收到响应时调用 `record(_:scope:)`。会话隔离标识只留在本地。提交与诊断补传独立重试。

iOS 主应用还可在服务端已登记异常上报、配置采样并完成隐私说明后，从主线程调用 config.startIncidents() 并在设置 Form 中加入 IncidentConsentSection()。首次启用由用户决定，不在扩展中启动。supportsIncidentReporting 仅反映客户端内置的产品列表。

## YunleSupportUI

## 设置图标

设置行使用 `SettingsRowLabel("设置", systemImage: "gearshape", color: .gray)`。自定义布局使用 `SettingsIconBadge(systemImage:color:)`，大型快捷入口传入 `style: .shortcut`。保留原有 `systemName:`、`symbol:` 和 `image:` 入口。品牌、应用封面和头像继续使用独立素材。

默认底板为 29 pt，快捷入口为 48 pt。SF Symbols 等比居中，长边限制为底板的 20/29。尺寸随正文字号缩放，辅助字号下共享设置行省略装饰图标。宿主不再设置字形字号、留白、圆角和渐变。新增特殊比例的符号时补充 `SettingsIconTests` 样本，在 iOS 模拟器上验证深浅色、默认和 XXXL 字号的实际字形边界。

## 推荐作品目录

[Android Compose 组件](../android-support/README.md) 复用此目录、离线作品 PNG、品牌 SVG 和 `Resources/social.json`。社交链接及公众号随 SDK 发布，作品目录可独立远程刷新。

在「关于」页使用 `SupportAppsSection(currentProductID:openWebsite:)`，按远程目录排序并排除当前应用。云乐坊传 `yunlefun`，云待办传 `todo`。

- [接入与维护指南](https://docs.yunle.fun/sdk/support/recommendations)（[源文件](../../docs/guide/apple-recommendations.md)）包含 XcodeGen 配置、SwiftUI 示例、应用 ID、缓存和验收说明。
- [编辑推荐目录](Sources/YunleSupportUI/Resources/recommendations.json) · [查看线上 JSON](https://raw.githubusercontent.com/YunLeFun/ylf/main/packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json)

## 接入

XcodeGen 在 `packages` 中添加 `https://github.com/YunLeFun/ylf.git`，固定已验证的提交，并在目标的依赖中选择 `YunleSupportUI` 产品。

```swift
import YunleSupportUI

Link(destination: URL(string: "https://support.yunle.fun/")!) {
    SupportMenuLabel("支持中心", icon: .system("questionmark.circle"), external: true)
}
.supportMenuRow()
```

`SupportMenuLabel` 使用统一 24pt 图标列、12pt 图文间距、36pt 最小内容高度；`supportMenuRow()` 为原生 Form/List 行设置上下各 10pt、左右各 16pt 的内边距。默认单行菜单为 56pt，标题或辅助字号需要更多空间时自然增高。保留系统分隔线、Button/Link/NavigationLink 语义和 VoiceOver 文案，不用固定高度裁剪文字。

`SupportSocialSection(openWebsite:copyOfficialAccount:)` 共用公众号和社交网站条目，调用方负责打开页面及复制名称。iOS 在辅助字号下将公众号名称移至标题下方。macOS 始终使用双行布局，可用 `SupportAboutLabel` 为其它链接对齐图标、文字和箭头。

`SupportMenuDetail.value` 用于账号等短值，`SupportMenuDetail.subtitle` 用于菜单说明；副标题始终在标题下方。带说明的帮助菜单与普通单行操作共用图标列和行距规则，不为追求等高而截断内容。

`TestFlightFeedbackSection(appName:isTestFlight:)` 接受 App 解析出的分发状态。调用方在稳定的父视图 `.task` 中使用 `await TestFlightDistribution.current()`；不要把任务挂在可能为空的指引内容上。App Store、调试版、模拟器和带本地描述文件的构建均不显示指引。

## 完整支持页面（iOS）

```swift
import YunleSupportUI

.sheet(isPresented: $showingSupport) {
    SupportBrowser(configuration: SupportConfiguration(
        productID: "cook",
        appName: "云食册"
    ))
}
```

默认直达 `/contact`，自动带入 Bundle 版本与构建号，供用户检查后提交。可指定 `destination: .help`、`.tickets` 或 `.roadmap`。产品标识使用稳定的小写 slug，需先在 Support 的 `apps/web/shared/support-products.ts` 登记产品；新增 iOS App 不需要修改 SDK 的产品枚举。完整接入说明见 [原生支持接入](https://docs.yunle.fun/sdk/support/native-support)（[源文件](../../docs/guide/native-support.md)）。

容器统一提供完成/返回/重新载入、加载与失败状态、外链打开和未发送草稿的关闭提示。每次呈现使用隔离的内存 WebKit 数据存储，关闭不保证恢复网页会话；网页草稿只在当前会话内恢复，不保存联系方式，不承诺跨 App 或重启后的历史。

宿主已验证 Support 会话时，可用 `SupportBrowser(url:title:cookies:)` 打开工单或其他页面。仅同源、Secure、HttpOnly、根路径的两种 Support Cookie 会进入容器；宿主须在切号时以 `.id(identityGeneration)` 重建、关闭页面并撤销原会话。不会把原生 token 放入网页或 URL，也不会自动把网页登录认作宿主登录。

没有注入会话时，访客可直接反馈。用户选择登录会在 App 内的 Safari 窗口从完整 Support 页面开始；登录请求、校验器和回调都留在该窗口，随后在那里继续工单操作，不声称将会话同步回原容器。旧网站尚未支持 `/2` 时应先部署网站，再分发 App。

`origin:` 只用于明确指定的自托管环境和隔离验收；默认始终为正式 Support。只允许 HTTPS 或 HTTP 回环地址，并按实际 origin 限制顶层导航、消息与 Cookie，不接受 URL 中的账号密码。生产 App 不应从远端或用户输入设置 origin。

截图附件上传和回复通知属于服务端能力，当前容器没有提供虚假的上传或推送按钮，按支持中心对应链路独立接入和验收。

## 图标来源

- GitHub：从 [GitHub 官方品牌工具包](https://brand.github.com/foundations/logo) 的 `GitHub_Logos.zip` 使用 `GitHub_Invertocat_Black.svg`。黑白显示随系统主题调整。
- 微信：复用云食册已有的微信双气泡品牌矢量，来源为 [Simple Icons 的 WeChat 图标](https://github.com/simple-icons/simple-icons/blob/develop/icons/wechat.svg)；形状参照[微信官方品牌资源](https://wechat.design/brand/)。
- X、哔哩哔哩：使用 [Simple Icons](https://github.com/simple-icons/simple-icons) 的 `x.svg`、`bilibili.svg` 品牌矢量（CC0），而非系统通用图标。相关品牌分别见 [X 品牌指引](https://about.x.com/content/dam/about-twitter/x/brand-toolkit/x-brand-guidelines.pdf)和[哔哩哔哩](https://www.bilibili.com/)。

资源随 Swift Package 离线打包，不在用户打开反馈页时请求第三方图标服务。品牌商标权归各自所有者，SDK 的 MIT 许可不重新许可这些商标。

## 验证

在仓库根目录运行 `swift test`，可验证 TestFlight 判定的四组行为。三个 App 还需分别执行原生构建，并通过小屏、深浅色与辅助字号检查集成后的布局。
