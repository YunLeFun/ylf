import type {
  AuthVerificationError,
} from '../src/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import { YLF_AUTH_ISSUER } from '../src/protocol'
import {
  extractBearerToken,
  fetchUserInfo,
  verifyAccessToken,
} from '../src/server'

async function signAccessToken(
  privateKey: CryptoKey,
  overrides: {
    typ?: string
    issuer?: string
    audience?: string
    subject?: string
    clientId?: string
    azp?: string
    scope?: string
    sid?: string
    expiresIn?: string | number
  } = {},
): Promise<string> {
  const clientId = overrides.clientId ?? 'todo-web'
  const jwt = new SignJWT({
    client_id: clientId,
    azp: overrides.azp ?? clientId,
    scope: overrides.scope ?? 'openid profile email',
    ...(overrides.sid ? { sid: overrides.sid } : {}),
  })
    .setProtectedHeader({ alg: 'EdDSA', typ: overrides.typ ?? 'at+jwt', kid: 'test-ed25519' })
    .setIssuer(overrides.issuer ?? YLF_AUTH_ISSUER)
    .setAudience(overrides.audience ?? 'https://todo-api.yunle.fun')
    .setSubject(overrides.subject ?? 'user_123')
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? '5m')

  return jwt.sign(privateKey)
}

describe('auth server verifier', () => {
  it('extracts strict Bearer tokens', () => {
    expect(extractBearerToken('Bearer abcdefghijklmnop')).toBe('abcdefghijklmnop')
    expect(extractBearerToken('Bearer short')).toBeNull()
    expect(extractBearerToken('Basic abcdefghijklmnop')).toBeNull()
    expect(extractBearerToken(null)).toBeNull()
  })

  it('verifies a valid EdDSA at+jwt access token using local key or remote JWKS fetch', async () => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
    const jwk = await exportJWK(publicKey)
    jwk.kid = 'test-ed25519'
    jwk.alg = 'EdDSA'

    const token = await signAccessToken(privateKey, {
      sid: 'sess_abc',
      scope: 'openid profile todo:write',
    })

    const verifiedDirect = await verifyAccessToken(
      `Bearer ${token}`,
      {
        resource: 'https://todo-api.yunle.fun',
        allowedClientIds: ['todo-web'],
        requiredScopes: ['openid', 'todo:write'],
      },
      { key: publicKey },
    )

    expect(verifiedDirect).toMatchObject({
      userId: 'user_123',
      clientId: 'todo-web',
      audience: 'https://todo-api.yunle.fun',
      scopes: ['openid', 'profile', 'todo:write'],
      sessionId: 'sess_abc',
    })

    const verifiedViaJwks = await verifyAccessToken(
      token,
      { resource: 'https://todo-api.yunle.fun' },
      {
        fetch: async () => new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      },
    )
    expect(verifiedViaJwks.userId).toBe('user_123')
  })

  it('rejects wrong typ, aud, iss, azp mismatch, expired tokens, disallowed client_id, and missing scope', async () => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' })

    // Wrong typ
    const wrongTyp = await signAccessToken(privateKey, { typ: 'JWT' })
    await expect(verifyAccessToken(wrongTyp, { resource: 'https://todo-api.yunle.fun' }, { key: publicKey }))
      .rejects
      .toMatchObject({ statusCode: 401, code: 'AUTH_REQUIRED' } satisfies Partial<AuthVerificationError>)

    // Wrong aud / resource
    const wrongAud = await signAccessToken(privateKey, { audience: 'https://other-api.yunle.fun' })
    await expect(verifyAccessToken(wrongAud, { resource: 'https://todo-api.yunle.fun' }, { key: publicKey }))
      .rejects
      .toMatchObject({ statusCode: 401, code: 'AUTH_REQUIRED' })

    // Wrong issuer
    const wrongIss = await signAccessToken(privateKey, { issuer: 'https://evil.example.com' })
    await expect(verifyAccessToken(wrongIss, { resource: 'https://todo-api.yunle.fun' }, { key: publicKey }))
      .rejects
      .toMatchObject({ statusCode: 401, code: 'AUTH_REQUIRED' })

    // azp !== client_id
    const azpMismatch = await signAccessToken(privateKey, { clientId: 'todo-web', azp: 'other-client' })
    await expect(verifyAccessToken(azpMismatch, { resource: 'https://todo-api.yunle.fun' }, { key: publicKey }))
      .rejects
      .toMatchObject({ statusCode: 401, code: 'AUTH_REQUIRED' })

    // Expired
    const expired = await signAccessToken(privateKey, { expiresIn: -60 })
    await expect(verifyAccessToken(expired, { resource: 'https://todo-api.yunle.fun' }, { key: publicKey }))
      .rejects
      .toMatchObject({ statusCode: 401, code: 'AUTH_REQUIRED' })

    // Disallowed client
    const validToken = await signAccessToken(privateKey, { scope: 'openid' })
    await expect(verifyAccessToken(validToken, {
      resource: 'https://todo-api.yunle.fun',
      allowedClientIds: ['other-client'],
    }, { key: publicKey })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })

    // Missing scope
    await expect(verifyAccessToken(validToken, {
      resource: 'https://todo-api.yunle.fun',
      requiredScopes: ['admin'],
    }, { key: publicKey })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })

    // Misconfigured resource
    await expect(verifyAccessToken(validToken, {
      resource: 'http://todo-api.yunle.fun',
    }, { key: publicKey })).rejects.toMatchObject({ statusCode: 503, code: 'NOT_CONFIGURED' })
  })

  it('fetches userinfo and rejects anonymous or inactive accounts', async () => {
    const info = await fetchUserInfo('Bearer valid-access-token-123456', {
      fetch: async (_input, init) => {
        expect(init?.credentials).toBe('omit')
        expect(init?.redirect).toBe('error')
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer valid-access-token-123456')
        return new Response(JSON.stringify({
          sub: 'user_123',
          name: 'YunYou',
          preferred_username: 'YunYouJun',
          picture: 'https://api.yunle.fun/v1/avatars/a.webp',
          email: 'hi@yunle.fun',
          email_verified: true,
        }), { status: 200 })
      },
    })

    expect(info).toMatchObject({
      userId: 'user_123',
      name: 'YunYou',
      preferredUsername: 'YunYouJun',
      picture: 'https://api.yunle.fun/v1/avatars/a.webp',
      email: 'hi@yunle.fun',
      emailVerified: true,
    })

    await expect(fetchUserInfo('valid-access-token-123456', {
      fetch: async () => new Response(JSON.stringify({ sub: 'anon_1', isAnonymous: true }), { status: 200 }),
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })

    await expect(fetchUserInfo('valid-access-token-123456', {
      fetch: async () => new Response(JSON.stringify({ sub: 'user_2', status: 'suspended' }), { status: 200 }),
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })

    await expect(fetchUserInfo('valid-access-token-123456', {
      fetch: async () => new Response(null, { status: 401 }),
    })).rejects.toMatchObject({ statusCode: 401, code: 'AUTH_REQUIRED' })
  })
})
