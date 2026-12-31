import type { AuthTokenStore } from '../auth'
import { createServer } from 'node:http'
import { exchangeAuthCode } from '@yunlefun/auth/client'
import { buildAuthorizationUrl, derivePkceChallenge, generateRandomBase64Url, YLF_AUTH_ISSUER } from '@yunlefun/auth/protocol'
import { apiOrigin } from './client'

const callback = new URL('http://127.0.0.1:43822/oauth/callback')
const client = { clientId: 'ylf-apps-cli', redirectUri: callback.href, resource: apiOrigin, issuer: YLF_AUTH_ISSUER }

export async function login(store: AuthTokenStore, prompt: (url: string) => void) {
  const state = generateRandomBase64Url()
  const codeVerifier = generateRandomBase64Url()
  const url = buildAuthorizationUrl({
    ...client,
    state,
    codeChallenge: await derivePkceChallenge(codeVerifier),
    scope: 'openid profile',
    allowLocalhostHttp: true,
  })
  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const [pathname, search] = (req.url || '').split('?', 2)
      const query = new URLSearchParams(search)
      if (req.method !== 'GET' || req.headers.host !== callback.host || pathname !== callback.pathname
        || query.get('state') !== state || (query.has('iss') && query.get('iss') !== client.issuer)) {
        res.writeHead(400).end()
        return
      }
      const value = query.get('code')
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
      res.end('请返回终端查看登录结果。')
      close()
      if (!value || query.has('error'))
        reject(new Error('应用授权未完成'))
      else
        resolve(value)
    })
    const timer = setTimeout(() => {
      close()
      reject(new Error('等待登录超时'))
    }, 180000)
    function close() {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
    }
    server.once('error', () => {
      clearTimeout(timer)
      reject(new Error('无法监听本机授权回调端口 43822'))
    })
    server.listen(Number(callback.port), callback.hostname, () => prompt(url))
  })
  const tokens = await exchangeAuthCode({ ...client, code, codeVerifier }, {
    allowLocalhostHttp: true,
    timeoutMs: 15000,
  }).catch(() => { throw new Error('应用授权失败，请重新登录') })
  if (!tokens.expiresIn || tokens.expiresIn <= 0 || tokens.tokenType.toLowerCase() !== 'bearer')
    throw new Error('应用授权响应无效')
  // Short-lived access only. This account never holds an Admin refresh token.
  await store.save({
    version: 1,
    apiBaseUrl: apiOrigin,
    accessToken: tokens.accessToken,
    accessExpiresAt: Date.now() + tokens.expiresIn * 1000,
    refreshToken: '',
    refreshExpiresAt: 0,
  })
}
