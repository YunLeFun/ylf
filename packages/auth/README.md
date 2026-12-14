# @yunlefun/auth

云乐坊（Yunle.fun）零 CloudBase 依赖的标准 OAuth 2.1 / OIDC 登录与验签 SDK，直接对接统一认证中心 `https://auth.yunle.fun/api/auth`。

## 按需子路径导出（Tree-shakeable）

| 子路径                    | 适用场景                                                                                                                                         | 依赖 `jose` |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `@yunlefun/auth/protocol` | 纯 URL 构造（授权 / 登出）、PKCE S256、`prompt=none` / `ylf_auth_hint` Cookie 检测、安全回跳 `sanitizeReturnPath`、JWT `exp` 解码、占位邮箱判断  | 否          |
| `@yunlefun/auth/client`   | 浏览器单次 PKCE 登录 `startAuthLogin`、回调消费/换 token、刷新、登出与 `fetchUserInfo`                                                           | 否          |
| `@yunlefun/auth/session`  | 框架无关浏览器会话管理器 `createBrowserAuthClient`（自动提前续期、并发折叠、`autoLogin: 'hint'` 静默探测、`401` 清态、支持纯 SPA 与 Cookie BFF） | 否          |
| `@yunlefun/auth/server`   | Edge / Node 服务端 EdDSA (`at+jwt`) JWKS 验签与 `fetchUserInfo`                                                                                  | 是          |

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

## 与 `@yunlefun/sso` 的关系

- 新项目与新迁移服务一律使用 `@yunlefun/auth`。
- `@yunlefun/sso`（0.x）已废弃，对应中心端旧 `/v1/auth/sso/tickets` 已永久下线。
