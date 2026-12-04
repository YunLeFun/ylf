# @yunlefun/auth

云乐坊（Yunle.fun）零 CloudBase 依赖的标准 OAuth 2.1 / OIDC 登录与验签 SDK，直接对接自建统一认证中心 `https://auth.yunle.fun/api/auth`。

## 为什么是 `@yunlefun/auth`

- **零 `@cloudbase/*` 依赖**：仅依赖 `jose`，无 CloudBase SDK、无 `sso-ticket`、无 `ylf-identity+jwt` 桥接。
- **原生跨站 SSO**：多个子站共用 `https://auth.yunle.fun/api/auth` 中心会话 Cookie。A 站登录后，B 站跳转授权端点即可无感签发授权码回跳。
- **全运行时通用**：浏览器端纯 Web 标准（Web Crypto PKCE、RFC 9207 `iss` 校验、RFC 8707 `resource` 绑定）；服务端支持 Node.js、Bun 与 Cloudflare Workers（无 `node:*` 导入）。

## 浏览器端接入（PKCE + OIDC）

```ts
import { completeAuthCallback, fetchUserInfo, refreshAuthToken, startAuthLogin } from '@yunlefun/auth'

// 1. 发起登录（自动生成 PKCE S256 与 state 并存入 sessionStorage）
await startAuthLogin({
  clientId: 'your-client-id',
  redirectUri: `${window.location.origin}/auth/callback`,
  resource: 'https://api.yunle.fun',
  scope: 'openid profile email',
})

// 2. 回调页完成验参与换取 token（校验 state、TTL、RFC 9207 iss，自动清理地址栏参数）
const result = await completeAuthCallback()
if (result?.ok) {
  const { accessToken, refreshToken } = result.tokens
  const userInfo = await fetchUserInfo(accessToken)
  // userInfo.name / userInfo.picture / userInfo.preferredUsername
}

// 3. 刷新 token
const refreshed = await refreshAuthToken({
  refreshToken: '...',
  clientId: 'your-client-id',
  resource: 'https://api.yunle.fun',
})
```

如只需拿回授权码给 BFF 后端代换 token，可只调用 `consumeAuthCallback()`。

## 服务端 / Edge 验签（`@yunlefun/auth/server`）

```ts
import { fetchUserInfo, verifyAccessToken } from '@yunlefun/auth/server'

// 校验 EdDSA (`at+jwt`) access token，强绑定 resource (aud)、issuer、azp === client_id
const verified = await verifyAccessToken(request.headers.get('authorization'), {
  resource: 'https://api.yunle.fun',
  allowedClientIds: ['your-client-id'],
  requiredScopes: ['openid'],
})

// 按需拉取 userinfo（自动拒绝匿名、封禁、停用账号）
const user = await fetchUserInfo(request.headers.get('authorization'))
```

## 与 `@yunlefun/sso` 的关系

- 新项目与新迁移服务一律使用 `@yunlefun/auth`。
- `@yunlefun/sso`（0.x）仅保留给仍在迁移中的 CloudBase 历史应用。
