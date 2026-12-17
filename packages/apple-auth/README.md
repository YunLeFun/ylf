# YunleAuth & YunleAuthBrowser (Apple)

YunLeFun 原生 Apple 平台（iOS 16+ / macOS 13+）OAuth 2.0 Authorization Code + PKCE 客户端 SDK，与 `@yunlefun/auth` 共享同一套 `packages/auth-conformance` 协议约束，涵盖 RFC 7636（PKCE S256）、RFC 8252（Native Apps）、RFC 8707（`resource` 绑定）、RFC 9207（`iss` 精确校验）、RFC 9700 与 OIDC UserInfo 资料校验。

> 注：本 SDK 面向 `https://auth.yunle.fun/api/auth` OAuth 2.0 + UserInfo 协议（OAuth 2.1 草案配置），不内建旧版 `www.yunle.fun` SSO v3 或跨 App 调起。

## 模块拆分（App Extension 安全）

- **`YunleAuth`**：仅依赖 `Foundation`、`CryptoKit`、`Security`，100% 兼容 `APPLICATION_EXTENSION_API_ONLY = YES`（可安全用于 Widget / Share Extension）及 Swift 5 / Swift 6 严格并发模式。
- **`YunleAuthBrowser`**：基于 `ASWebAuthenticationSession` 的宿主 App 浏览器认证会话封装（`YunleWebAuthSession`），不依赖 `UIApplication.shared` / `NSApplication.shared`，显式传入 `ASPresentationAnchor`。

## 接入方式

在 XcodeGen（`project.yml`）或 `Package.swift` 中添加 `https://github.com/YunLeFun/ylf.git`（同一包内含 `YunleSupportUI`、`YunleAuth`、`YunleAuthBrowser`，遵循 `v*` SemVer tag）。

```swift
import YunleAuth
import YunleAuthBrowser

let config = YunleAuthConfig(
    clientID: "life-ios",
    redirect: .https(URL(string: "https://life.yunle.fun/auth/callback")!),
    resource: "https://api.yunle.fun",
    scopes: ["openid", "offline_access", "profile"],
    storageNamespace: "life.production.ios.platform",
    useDataProtectionKeychain: true
)

let authClient = YunleAuthClient(config: config, loadOnInit: false)
```

### 新客户端如何复用

1. 在认证服务为每个平台登记公共客户端、唯一回调、目标资源与最小权限。配置示例用于新应用，已发布应用沿用原有的 `storageNamespace` 和钥匙串访问组，变更前先迁移存量会话。
2. 每个应用只创建一个平台登录客户端供各窗口使用。启动时调用 `await authClient.initialize()`。用 `currentSnapshot()` 或 `snapshots()` 向界面同步状态。系统浏览器可复用云乐坊登录，应用之间各自保管刷新令牌。
3. 登录时用 `beginSignIn(mode:)` 创建请求，将请求和发起窗口传给 `YunleWebAuthSession.authenticate(request:anchor:)`。回调交给 `completeCallback(url:attemptID:)`，取消时调用 `cancelSignIn(attemptID:)`。切号使用 `.switchAccount`，成功后才替换界面上的账号。
4. 同一站点下的 Web、原生和文件授权各用独立回调路径。额外资源单独配置客户端和存储命名空间，通过 `subjectValidator` 核对与当前平台会话相同的账号后再保存。退出时逐个清理并检查 `signOut` 的返回值。

### HTTPS 回调与 Custom Scheme 选择

- **`.https(URL)`（推荐）**：依赖 iOS 17.4+ / macOS 14.4+ 的 `ASWebAuthenticationSession.Callback.https(host:path:)` 与 AASA `webcredentials` 关联，服务端可启用 `skipConsent: true`。在 iOS 16–17.3 上会 fail-closed 抛出 `YunleAuthError.unsupportedPlatformForHTTPSCallback`。
- **`.customScheme(scheme:path:)`**：兼容不支持 HTTPS 回调或尚未配置 AASA 的客户端（例如 `fun.yunle.todo:/oauth/callback`），默认采用 `.explicitConsent`（`consent` / `login consent select_account`）。

### 单写者（Single Refresh Writer）与 macOS Keychain 保护

`refresh_token` 会按次轮换：对于带 Widget / Share Extension 的宿主 App，**只应由主 App 作为该 `storageNamespace` 的写入和刷新主体**。Extension 只需读取主 App 同步的非敏感快照状态，避免多进程并发刷新同一 `refresh_token` 家族导致吊销。

在 macOS 上，`keychainAccessGroup` 与 `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` 仅在使用 **Data Protection Keychain**（`useDataProtectionKeychain: true`）时生效；当配置了 `keychainAccessGroup` 时 SDK 会自动开启该选项（无签名的命令行测试环境不传 `keychainAccessGroup` 可保持 `false`）。如希望延迟在主线程外读取 Keychain，可在初始化时传入 `loadOnInit: false` 并在后台任务调用 `await authClient.initialize()`。

### Todo 存量 Keychain 迁移模式

迁移自旧 `TodoAuthManager` 时，可在创建 `YunleAuthClient` 前用独立一次性迁移器或自定义 `AuthSessionStorage` 适配器：

1. 读取旧 Keychain 记录（`service = Bundle.main.bundleIdentifier`, `account = "todo-ios-session"`）。
2. 无 `deploymentId` 的旧记录仅绑定官方部署，写入新 `PersistedAuthSession`（显式绑定 `namespace`、`issuer`、`clientID`、`resource` 并保留原 `sessionID`）。
3. 清理旧 `todo-ios-pending-flow`，新写入确认落盘后再删除旧记录。

### iOS 跨应用快速登录

`YunleNativeContinuation` 支持由云乐坊 App（`apps-native`）或云生 iOS（`life-ios`）向云待办 iOS（`todo-ios`）与小云 Bot iOS（`bot-ios`）发放单次续登凭据。两端主应用将 `$(AppIdentifierPrefix)fun.yunle.shared.continuation` 同时写入钥匙串组和 Info.plist 的 `YunleContinuationGroup`。账号提示只用于展示。源应用在登录成功且确认 UID 后调用 publish，切换或退出时调用 clear。目标应用用 available 检查当前 UID，用户确认后以新建的 PKCE 请求调用 redeem。返回值只交给原有回调校验器，写入会话前再核对资源服务器的 UID。不要打开返回 URL，也不要共享业务令牌。
