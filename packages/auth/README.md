# @yunlefun/auth

云乐坊（Yunle.fun）零 CloudBase 依赖的标准 OAuth 2.1 / OIDC 登录与验签 SDK，直接对接统一认证中心 `https://auth.yunle.fun/api/auth`。

## 按需子路径导出（Tree-shakeable）

| 子路径                    | 适用场景                                                                                                                                         | 依赖 `jose` |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `@yunlefun/auth/protocol` | 纯 URL 构造（授权 / 登出）、PKCE S256、`prompt=none` / `ylf_auth_hint` Cookie 检测、安全回跳 `sanitizeReturnPath`、JWT `exp` 解码、占位邮箱判断  | 否          |
| `@yunlefun/auth/client`   | 浏览器单次 PKCE 登录 `startAuthLogin`、回调消费/换 token、刷新、登出与 `fetchUserInfo`                                                           | 否          |
| `@yunlefun/auth/session`  | 框架无关浏览器会话管理器 `createBrowserAuthClient`（自动提前续期、并发折叠、`autoLogin: 'hint'` 静默探测、`401` 清态、支持纯 SPA 与 Cookie BFF） | 否          |
| `@yunlefun/auth/host`     | 原生宿主授权、并发请求合并、站点会话复核                                                                                                         | 否          |
| `@yunlefun/auth/server`   | Edge / Node 服务端 EdDSA (`at+jwt`) JWKS 验签与 `fetchUserInfo`                                                                                  | 是          |

## 网页登录回调

每个标签页的每个 `storageKey` 只保留最新的一次登录。新登录会替换此前的记录。
`consumeAuthCallback` 和 `completeCallback` 会拒绝无匹配记录的授权码，保留其他仍有效的登录。
匹配当前 `state` 的成功或取消回调只消费一次。存储不可用或读写失败时返回 `transaction_storage_unavailable`，不会换取令牌。

调用方应在页面跳转完成前避免重复发起登录。新标签页没有原记录、登录真正过期或浏览器拒绝存储时，需要重新发起登录。
只根据本次成功校验的记录恢复站内路径。不要重放旧授权码，也不要在用户主动退出后自动登录。

### 可选的中断恢复

需要自动恢复的站点可在 `createBrowserAuthClient` 中同时设置 `autoLogin: 'hint'` 和
`recoverInterruptedLogin: true`。默认不自动恢复。页面先保存回调的 `search`，再用
`history.replaceState` 回到安全的站内路径，最后调用 `completeCallback({ search, scrubUrl: false })`。
若返回 `!result.ok && result.recoveryStarted`，保持跳转状态，无需展示错误或再次发起登录。

仅当授权码回调的签发方与配置一致、记录缺失或匹配的记录已过期时，客户端才会尝试一次新的静默登录，
返回路径固定为 `/`。旧授权码不会用于换取令牌。恢复仍受登录提示、主动退出标记及每标签页尝试次数的限制。
为防止导航时丢失标签页记录导致循环，客户端在 localStorage 中仅存放每个客户端的恢复时间戳，冷却 60 秒。
存储不可用、回调不匹配、用户取消或没有登录提示时保留手动登录入口。

## WebView 中的站点登录

对已有服务端会话的站点，先检查站点登录状态。需要登录时每个页面创建一个客户端。原生授权成功后，
客户端调用站点提供的 `verifySession` 复核 HttpOnly Cookie 对应的服务端会话。不要只检查本地缓存或信任桥接返回值。

```ts
import { createHostLogin } from '@yunlefun/auth/host'

const host = createHostLogin({
  isCurrent: () => !disposed,
  verifySession: async () => {
    await session.fetch()
    return session.loggedIn.value
  },
})
const result = await host.login()
if (result === 'ok')
  resumePage()
else if (result === 'unsupported')
  await startBrowserLogin()
```

`disposed` 由页面生命周期维护。仅在 `unsupported` 时允许自动转入普通网页登录。
取消、账号不符、权限拒绝或会话检查失败时保留当前页面，让用户主动重试。
`isAvailable()` 仅用于决定是否展示按钮。身份和权限始终由站点服务端核验。
`trySilentLogin()` 属于浏览器 OIDC 流程，需要当前浏览器内有可复用的登录状态。

从 0.4.0 起，原生适配直接从 `@yunlefun/auth/host` 导入。Drive、CMS、Home 使用
`startWebsiteLogin` 发起 PKCE，回调页在路由清理参数前调用一次 `receiveWebsiteLogin`。
Web Resume（`web-resume-web`，受众 `https://api.yunle.fun`）及其他需要保持当前文档不重载的站点，
可从 0.7.3 起使用 `canUseWebsiteLogin`（仅用于界面展示）与 `requestWebsiteLogin` 原地完成宿主授权；
仅在返回 `{ status: 'unsupported' }` 时回退到浏览器跳转，`canIUse` 抛错会失败关闭并抛出 `authorization_failed`。
`receiveWebsiteLogin` 返回 `null` 表示已交回系统会话。其余结果先校验授权事务和签发方，换码后用
`matchesWebsiteAccount` 核对账号，再保存会话。新增站点需同步登记客户端、受众、回调地址及宿主白名单。

## 1. 纯 SPA 接入（`@yunlefun/auth/session`）

```ts
import { isSilentAuthError } from '@yunlefun/auth/protocol'
import { createBrowserAuthClient } from '@yunlefun/auth/session'

export const auth = createBrowserAuthClient({
  clientId: 'ai-sfc-web',
  storage: localStorage, // 不传则仅保留在内存
  autoLogin: 'hint', // 可选：仅当检测到父域 ylf_auth_hint=1 时才走 prompt=none 静默探测
  onChange(session) {
    // 同步响应式状态
  },
})

// 0. 可选：按 hint 尝试一次无感登录（游客直接跳过，不闪屏）
await auth.trySilentLogin()

// 1. 发起显式登录（默认记录当前站内路径并拦截开放重定向 / 回调循环）
await auth.login({ screenHint: 'login' })

// 2. 在 /auth/callback 页面完成换取令牌并跳回原页面
const result = await auth.completeCallback()
if (result?.ok) {
  const user = await auth.fetchUserInfo()
  window.location.replace(result.returnTo)
}
else if (result && result.silent && isSilentAuthError(result.error)) {
  // 静默探测未登录：静默退回原页面保持游客态
  window.location.replace(result.returnTo ?? '/')
}

// 3. 请求业务 API 时自动在临近过期前刷新并折叠并发请求
const token = await auth.getAccessToken()

// 4. 清理本地会话并跳转中心退出登录（同时清除父域 hint Cookie）
auth.logout()
```

## 2. Cookie BFF 模式接入（内存令牌 + httpOnly Cookie 续期）

```ts
import { createBrowserAuthClient } from '@yunlefun/auth/session'

export const auth = createBrowserAuthClient({
  clientId: 'www-web',
  // 不传 storage，accessToken 仅留在内存
  async onRefresh() {
    const res = await fetch('/api/session/bootstrap', { method: 'POST' })
    if (!res.ok)
      return null
    const data = await res.json() as { accessToken?: string, expiresAt?: number }
    return data.accessToken
      ? { accessToken: data.accessToken, refreshToken: '', expiresAt: data.expiresAt ?? Date.now() + 3600_000 }
      : null
  },
})

// 页面首次恢复登录态时强制从服务端 Cookie 恢复一次
const token = await auth.getAccessToken({ forceRefresh: true })
```

## 3. 轻量底层调用（`@yunlefun/auth/client` & `@yunlefun/auth/protocol`）

```ts
import { completeAuthCallback, fetchUserInfo, refreshAuthToken, startAuthLogin, startAuthLogout } from '@yunlefun/auth/client'

await startAuthLogin({
  clientId: 'your-client-id',
  redirectUri: `${window.location.origin}/auth/callback`,
  resource: 'https://api.yunle.fun',
  scope: 'openid profile email offline_access',
  returnTo: '/settings',
  screenHint: 'signup',
})

const result = await completeAuthCallback()
if (result?.ok) {
  const userInfo = await fetchUserInfo(result.tokens.accessToken, { stripPlaceholderEmail: true })
}

const refreshed = await refreshAuthToken({
  refreshToken: '...',
  clientId: 'your-client-id',
  resource: 'https://api.yunle.fun',
})

startAuthLogout({
  clientId: 'your-client-id',
  postLogoutRedirectUri: `${window.location.origin}/`,
})
```

如只需拿回授权码给 BFF 后端代换 token，可只调用 `consumeAuthCallback()`。

## 4. 服务端 / Edge 验签与内部权威查询（`@yunlefun/auth/server`）

```ts
import {
  createAccountStatusClient,
  createMembershipAuthorityClient,
  fetchUserInfo,
  verifyAccessToken,
} from '@yunlefun/auth/server'

// 校验 EdDSA (`at+jwt`) access token，强绑定 resource (aud)、issuer、azp === client_id
const verified = await verifyAccessToken(request.headers.get('authorization'), {
  resource: 'https://api.yunle.fun',
  allowedClientIds: ['your-client-id'],
  requiredScopes: ['openid'],
})

// 按需拉取 userinfo（自动拒绝匿名、封禁、停用账号）
const user = await fetchUserInfo(request.headers.get('authorization'))

// 内部账号准入核验（POST /internal/account-status，仅负责 active 准入，不含会员态）
const accountStatus = createAccountStatusClient({
  url: 'http://yunlefun-auth:3001/internal/account-status',
  secret: process.env.AUTH_STATUS_SECRET!,
})

// 内部会员权威查询（POST /internal/v1/finance/membership-authority，三态 active / inactive / unavailable）
const membershipAuthority = createMembershipAuthorityClient({
  url: 'http://yunlefun-main-api:3816/internal/v1/finance/membership-authority',
  secret: process.env.MEMBERSHIP_AUTHORITY_SECRET!,
  cacheTtlMs: 120_000,
})
```

### 服务端按会话续期

每个已验证的应用会话单独创建一个实例，保存在服务端进程内。应用负责会话校验、绝对有效期和缓存容量。多进程环境需要由应用协调令牌轮换。

```ts
import { createServerTokenGrant } from '@yunlefun/auth/server'

// tokens 来自 exchangeAuthCode
const grant = createServerTokenGrant(tokens, { clientId, resource })

// 请求时先校验应用会话，再读取该会话的令牌
const accessToken = await grant.getAccessToken()

// 登出或淘汰会话时调用，忽略尚未返回的续期结果
grant.clear()
```

默认提前 60 秒续期，同一实例合并并发请求。返回 `null` 表示无可用令牌。遇到 `invalid_grant` 会清空令牌并抛出错误，调用方应撤销对应会话。遇到 429 或 5xx 时仅可复用仍有效的旧令牌。不要记录令牌或将刷新令牌传给浏览器。

## 与 `@yunlefun/sso` 的关系

- 新项目与新迁移服务一律使用 `@yunlefun/auth`。
- `@yunlefun/sso`（0.x）已废弃，对应中心端旧 `/v1/auth/sso/tickets` 已永久下线。
