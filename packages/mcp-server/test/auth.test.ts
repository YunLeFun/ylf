import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import {
  createProtectedResourceMetadataHandler,
  createYunleBearerAuthenticator,
  filterToolsByScopes,
  formatBearerChallenge,
} from '../src/auth'

describe('@yunlefun/mcp-server/auth', () => {
  it('formats RFC 6750 Bearer challenge safely and serves RFC 9728 metadata', async () => {
    const challenge = formatBearerChallenge({
      realm: '云空间"test\nline',
      resourceMetadataUrl: 'https://storage.yunle.fun/.well-known/oauth-protected-resource',
      error: 'insufficient_scope',
      scope: 'storage:read',
    })
    expect(challenge).toContain('realm="\\"test line"')
    expect(() => new Headers({ 'www-authenticate': challenge })).not.toThrow()
    expect(challenge).toContain('resource_metadata="https://storage.yunle.fun/.well-known/oauth-protected-resource"')
    expect(challenge).toContain('error="insufficient_scope"')

    const metadata = createProtectedResourceMetadataHandler({
      resource: 'https://storage.yunle.fun/mcp/',
      authorizationServers: ['https://auth.yunle.fun/api/auth'],
      scopesSupported: ['storage:read'],
    })

    const getRes = metadata(new Request('https://storage.yunle.fun/.well-known/oauth-protected-resource'))
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('access-control-allow-origin')).toBe('*')
    expect(await getRes.json()).toEqual({
      resource: 'https://storage.yunle.fun/mcp/',
      authorization_servers: ['https://auth.yunle.fun/api/auth'],
      scopes_supported: ['storage:read'],
      bearer_methods_supported: ['header'],
    })

    const postRes = metadata(new Request('https://storage.yunle.fun/.well-known/oauth-protected-resource', { method: 'POST' }))
    expect(postRes.status).toBe(405)
    expect(postRes.headers.get('allow')).toBe('GET, HEAD')
  })

  it('verifies EdDSA access tokens with @yunlefun/auth/server and enforces assertActiveAccount', async () => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA')
    const publicJwk = await exportJWK(publicKey)
    publicJwk.kid = 'k1'
    publicJwk.alg = 'EdDSA'

    const nowSec = Math.floor(Date.now() / 1000)
    const signToken = (sub: string, scope: string, aud = 'https://storage.yunle.fun') =>
      new SignJWT({ azp: 'bot-storage', client_id: 'bot-storage', scope })
        .setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt', kid: 'k1' })
        .setIssuer('https://auth.yunle.fun/api/auth')
        .setAudience(aud)
        .setSubject(sub)
        .setIssuedAt(nowSec)
        .setExpirationTime(nowSec + 300)
        .sign(privateKey)

    const authenticate = createYunleBearerAuthenticator({
      resource: 'https://storage.yunle.fun',
      allowedClientIds: ['bot-storage'],
      requiredScopes: ['storage:read'],
      resourceMetadataUrl: 'https://storage.yunle.fun/.well-known/oauth-protected-resource',
      dependencies: { key: publicKey },
      assertActiveAccount: token => token.userId === 'u-active',
    })

    const missing = await authenticate(new Request('https://storage.yunle.fun/v1/storage/mcp'))
    expect(missing).toMatchObject({ ok: false, status: 401 })

    const okTok = await signToken('u-active', 'openid storage:read')
    const ok = await authenticate(new Request('https://storage.yunle.fun/v1/storage/mcp', {
      headers: { authorization: `bearer ${okTok}` },
    }))
    expect(ok).toMatchObject({ ok: true, principal: { userId: 'u-active', clientId: 'bot-storage' } })

    const bannedTok = await signToken('u-banned', 'openid storage:read')
    const banned = await authenticate(new Request('https://storage.yunle.fun/v1/storage/mcp', {
      headers: { authorization: `Bearer ${bannedTok}` },
    }))
    expect(banned).toMatchObject({ ok: false, status: 403 })

    const wrongScopeTok = await signToken('u-active', 'openid')
    const wrongScope = await authenticate(new Request('https://storage.yunle.fun/v1/storage/mcp', {
      headers: { authorization: `Bearer ${wrongScopeTok}` },
    }))
    expect(wrongScope).toMatchObject({ ok: false, status: 403 })
    if (!wrongScope.ok)
      expect(wrongScope.wwwAuthenticate).toContain('error="insufficient_scope"')

    const wrongClientTok = await new SignJWT({ azp: 'evil-client', client_id: 'evil-client', scope: 'openid storage:read' })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt', kid: 'k1' })
      .setIssuer('https://auth.yunle.fun/api/auth')
      .setAudience('https://storage.yunle.fun')
      .setSubject('u-active')
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 300)
      .sign(privateKey)
    const wrongClient = await authenticate(new Request('https://storage.yunle.fun/v1/storage/mcp', {
      headers: { authorization: `Bearer ${wrongClientTok}` },
    }))
    expect(wrongClient).toMatchObject({ ok: false, status: 403 })
    if (!wrongClient.ok)
      expect(wrongClient.wwwAuthenticate).toBeUndefined()
    expect(filterToolsByScopes([
      { name: 'r', description: '', requiredScopes: ['storage:read'], handler: () => ({}) },
      { name: 'w', description: '', requiredScopes: ['storage:write'], handler: () => ({}) },
    ], ['storage:read']).map(t => t.name)).toEqual(['r'])
  })
})
