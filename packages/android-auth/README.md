# YunleAuth Android (`fun.yunle:auth`)

YunLeFun 原生 Android 平台（`minSdk 26`，Java 17，AGP 9.5+ 内置 Kotlin）OAuth 2.0 Authorization Code + PKCE 客户端 SDK，对齐 `packages/auth-conformance`（RFC 7636、RFC 8252、RFC 8707、RFC 9207、RFC 9700 与 OIDC UserInfo 资料校验）。

## 核心特性

- **双回调模型**：支持 `AuthRedirect.Https`（App Links + `autoVerify` + Digital Asset Links）与 `AuthRedirect.CustomScheme`（如 `fun.yunle.todo:/oauth/callback`），`OAuthProtocol` 对参数、固定 query 与 `iss` 严格单次解码校验。
- **全加密无备份存储**：`KeystoreAuthStorage` 将加密的 **session 与 pending PKCE flow** 保存在 `Context.noBackupFilesDir/yunle_auth/`（系统自动排除于 Android Auto Backup 与换机迁移之外，不依赖宿主额外编写 XML 规则），使用 `AndroidKeyStore` AES-256-GCM 加密，每次写入生成随机 12 字节 IV，并将 `namespace:recordType` 绑定到 GCM AAD；硬件/系统 KeyStore 不可用时 fail-closed，绝不降级明文。如旧密钥永久失效（`KeyPermanentlyInvalidatedException`），新写入会自动重建密钥以便用户重新登录。
- **并发与生命周期安全**：`sessionStateMutex` 串行化持久化状态跃迁、`NonCancellable` 保护刷新轮换与取消清理、`activeSessionCache` + `pendingDurableSession` 在存储瞬时异常后保底恢复、非阻塞默认构造（启动后调用 `suspend fun initialize()`）。
- **清单声明**：内置声明 `android.permission.INTERNET`，对外通过 `api` 导出 `kotlinx-coroutines-core`。

## 本地联调与发布

- **远程静态 Maven 仓库（推荐宿主与独立 CI 使用）**：在宿主 `settings.gradle.kts` 中配置：

```kotlin
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://raw.githubusercontent.com/YunLeFun/ylf/maven") }
    }
}
```

并在模块 `build.gradle.kts` 中引入 `implementation("fun.yunle:auth:0.2.0")`。

- **本地复合构建（可选，研发期通过 `-PuseLocalYlfAuth=true` 开启）**：在宿主 `settings.gradle.kts` 中按需加入：

```kotlin
if (providers.gradleProperty("useLocalYlfAuth").orNull == "true") {
    includeBuild("../../ylf/packages/android-auth") {
        dependencySubstitution {
            substitute(module("fun.yunle:auth")).using(project(":auth"))
        }
    }
}
```

- **独立发版 Tag 与 Maven 发布**：Android 发行使用独立 tag 前缀 `android-auth-v*`，并通过 `./gradlew :auth:publishReleasePublicationToLocalRepoRepository` 将 Maven 工件同步到 `maven` 分支。

## Activity 回调接线

在 `onCreate` 与 `onNewIntent` 中使用 `YunleAuthBrowser.extractCallbackUri(intent, config.redirect)` 校验回调意图后交给 `authClient.completeCallback(uri)`；普通 `onResume` 不应清掉 `pending` 事务，需由用户显式取消或等待 TTL 过期。

## Todo 存量 KeyStore 迁移模式

迁移自旧 `KeystoreAuthSessionStorage` 时：

1. 读取旧 `yunle_todo_auth_secure` / `session_v1`（alias `yunle_todo_auth_key_v1`），无 `deploymentId` 的旧记录仅归属官方部署。
2. 保留原 `sessionId`，写入 `KeystoreAuthStorage` 后再清理旧偏好与旧 `yunle_todo_auth_flow`（旧明文 pending flow 直接丢弃）。
