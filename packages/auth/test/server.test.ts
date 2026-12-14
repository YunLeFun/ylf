import type {
  AuthVerificationError,
} from '../src/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import { YLF_AUTH_ISSUER } from '../src/protocol'
import {
  createAccountStatusClient,
  createMembershipAuthorityClient,
  extractBearerToken,
  fetchUserInfo,
  verifyAccessToken,
  YLF_MEMBERSHIP_AUTHORITY_CONTRACT,
  YLF_STORAGE_MEMBERSHIP_CONTRACT,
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

describe('internal account status & membership authority clients', () => {
  it('checks account admission status with failure backoff and strict clientId/uid validation', async () => {
    let nowMs = 1_700_000_000_000
    let mode: 'allow' | 'deny' | 'wrong_client' | '503' = 'allow'
    let calls = 0

    const client = createAccountStatusClient({
      url: 'http://yunlefun-auth:3001/internal/account-status',
      secret: 'status-secret',
      failureBackoffMs: 1000,
      now: () => nowMs,
      fetch: async (_input, init) => {
        calls += 1
        expect(init?.redirect).toBe('error')
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer status-secret')
        if (mode === '503')
          return new Response('down', { status: 503 })
        const body = JSON.parse(String(init?.body ?? '{}')) as { uid: string, clientId: string }
        return new Response(JSON.stringify({
          uid: body.uid,
          clientId: mode === 'wrong_client' ? 'other-client' : body.clientId,
          active: mode === 'allow',
        }), { status: 200 })
      },
    })

    expect(await client.check('u-1', 'todo-ios')).toBe('allow')
    mode = 'deny'
    expect(await client.check('u-1', 'todo-ios')).toBe('deny')
    mode = 'wrong_client'
    expect(await client.check('u-1', 'todo-ios')).toBe('unavailable')

    mode = '503'
    expect(await client.check('u-1', 'todo-ios')).toBe('unavailable')
    const callsAfter503 = calls
    // Within backoff window -> short-circuits to unavailable without calling fetch
    expect(await client.check('u-1', 'todo-ios')).toBe('unavailable')
    expect(calls).toBe(callsAfter503)

    nowMs += 1001
    mode = 'allow'
    expect(await client.check('u-1', 'todo-ios')).toBe('allow')
    expect(calls).toBe(callsAfter503 + 1)
  })

  it('resolves membership-authority/v1 and file-quota-membership/v1, validates nonces/records, caches confirmed states only, and respects bypassCache', async () => {
    let nowMs = 1_700_000_000_000
    const secret = 'm'.repeat(32)

    expect(() => createMembershipAuthorityClient({
      url: 'http://yunlefun-main-api:3816/internal/v1/finance/membership-authority',
      secret: 'short',
    })).toThrow(/at least 32/)

    // 1. Canonical membership-authority/v1 (auto-detected)
    let canonicalCalls = 0
    let canonicalMode: 'active' | 'expired' | 'null' | 'bad_nonce' | 'inconsistent' | '503' = 'active'
    const canonicalClient = createMembershipAuthorityClient({
      url: 'http://yunlefun-main-api:3816/internal/v1/finance/membership-authority',
      secret,
      cacheTtlMs: 60_000,
      now: () => nowMs,
      fetch: async (_input, init) => {
        canonicalCalls += 1
        const headers = init?.headers as Record<string, string>
        expect(headers.Authorization).toBe(`Bearer ${secret}`)
        expect(headers['X-Yunle-Membership-Authority']).toBe(YLF_MEMBERSHIP_AUTHORITY_CONTRACT)
        const body = JSON.parse(String(init?.body ?? '{}')) as { contract: string, uid: string, nonce: string }
        expect(body.contract).toBe(YLF_MEMBERSHIP_AUTHORITY_CONTRACT)
        expect(body.nonce).toMatch(/^[0-9a-f]{64}$/)

        if (canonicalMode === '503')
          return new Response('unavailable', { status: 503 })

        const base = {
          contract: YLF_MEMBERSHIP_AUTHORITY_CONTRACT,
          uid: body.uid,
          nonce: canonicalMode === 'bad_nonce' ? '0'.repeat(64) : body.nonce,
          tenant: 'yunlefun-8g7ybcxc7345c490',
          authority: 'native',
        }
        if (canonicalMode === 'null')
          return new Response(JSON.stringify({ ...base, membershipActive: false, membership: null }), { status: 200 })

        if (canonicalMode === 'inconsistent') {
          return new Response(JSON.stringify({
            ...base,
            membershipActive: true,
            membership: { expireAt: nowMs - 1000, level: 'pro' },
          }), { status: 200 })
        }

        const expireAt = canonicalMode === 'active' ? nowMs + 10_000 : nowMs - 1000
        return new Response(JSON.stringify({
          ...base,
          membershipActive: canonicalMode === 'active',
          membership: { expireAt, level: 'pro' },
        }), { status: 200 })
      },
    })

    const first = await canonicalClient.resolve('u-1')
    expect(first).toEqual({ status: 'active', active: true, expireAt: nowMs + 10_000, level: 'pro' })
    expect(canonicalCalls).toBe(1)

    // Cached hit within TTL
    const cached = await canonicalClient.resolve('u-1')
    expect(cached).toEqual(first)
    expect(canonicalCalls).toBe(1)

    // bypassCache refreshes immediately
    canonicalMode = 'expired'
    const expired = await canonicalClient.resolve('u-1', { bypassCache: true })
    expect(expired).toEqual({ status: 'inactive', active: false, expireAt: nowMs - 1000, level: 'pro' })
    expect(canonicalCalls).toBe(2)

    // TTL expiry triggers fresh fetch
    nowMs += 60_001
    canonicalMode = 'null'
    const nullResult = await canonicalClient.resolve('u-1')
    expect(nullResult).toEqual({ status: 'inactive', active: false, expireAt: null, level: null })
    expect(canonicalCalls).toBe(3)

    // Never caches unavailable
    canonicalMode = '503'
    const unavail1 = await canonicalClient.resolve('u-1', { bypassCache: true })
    expect(unavail1).toEqual({ status: 'unavailable', active: false, expireAt: null, level: null })
    canonicalMode = 'bad_nonce'
    const unavail2 = await canonicalClient.resolve('u-1')
    expect(unavail2.status).toBe('unavailable')
    canonicalMode = 'inconsistent'
    const unavail3 = await canonicalClient.resolve('u-1')
    expect(unavail3.status).toBe('unavailable')
    expect(canonicalCalls).toBe(6)

    // 2. Legacy file-quota-membership/v1 (auto-detected by /storage-membership)
    const legacyClient = createMembershipAuthorityClient({
      url: 'http://yunlefun-main-api:3816/internal/v1/finance/storage-membership',
      secret,
      now: () => nowMs,
      fetch: async (_input, init) => {
        const headers = init?.headers as Record<string, string>
        expect(headers['X-Yunle-Storage-Membership']).toBe(YLF_STORAGE_MEMBERSHIP_CONTRACT)
        const body = JSON.parse(String(init?.body ?? '{}')) as { contract: string, uid: string, nonce: string }
        expect(body.contract).toBe(YLF_STORAGE_MEMBERSHIP_CONTRACT)
        return new Response(JSON.stringify({
          contract: YLF_STORAGE_MEMBERSHIP_CONTRACT,
          uid: body.uid,
          nonce: body.nonce,
          tenant: 'yunlefun-8g7ybcxc7345c490',
          authority: 'native',
          membership: { expireAt: nowMs + 5000, level: 2 },
        }), { status: 200 })
      },
    })
    expect(await legacyClient.resolve('u-2')).toEqual({
      status: 'active',
      active: true,
      expireAt: nowMs + 5000,
      level: 2,
    })
  })
})
