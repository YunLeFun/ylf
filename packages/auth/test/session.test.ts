import type { AuthFetch, AuthStorage } from '../src/client'
import type { StoredAuthSession } from '../src/session'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { YLF_AUTH_ISSUER, YLF_AUTH_LOGOUT_ENDPOINT } from '../src/protocol'
import { createBrowserAuthClient } from '../src/session'

function createMemoryStorage(): AuthStorage & { dump: () => Record<string, string> } {
  const map = new Map<string, string>()
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    dump: () => Object.fromEntries(map.entries()),
  }
}

describe('browser auth session client', () => {
  it('exchanges only the latest login when a stale callback arrives first', async () => {
    const transactionStorage = createMemoryStorage()
    const exchange = vi.fn(async () => Response.json({ access_token: 'at-fixture', token_type: 'Bearer', expires_in: 3600 }))
    const open = () => createBrowserAuthClient({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      transactionStorage,
      navigate: () => {},
      fetch: exchange,
    })
    const earlier = await open().login({ prompt: 'none', returnTo: '/old' })
    const latest = await open().login({ returnTo: '/current' })
    const finish = (state: string, code: string) => open().completeCallback({
      search: `?state=${state}&code=${code}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      scrubUrl: false,
    })
    await expect(finish(earlier.state, 'old')).resolves.toMatchObject({ ok: false, error: 'state_mismatch' })
    expect(exchange).not.toHaveBeenCalled()
    await expect(finish(latest.state, 'current')).resolves.toMatchObject({ ok: true, returnTo: '/current' })
    await expect(finish(latest.state, 'current')).resolves.toMatchObject({ ok: false, error: 'missing_transaction' })
    expect(exchange).toHaveBeenCalledOnce()
  })

  it('completes login -> completeCallback -> storage persistence -> sanitized returnTo', async () => {
    const storage = createMemoryStorage()
    const txStorage = createMemoryStorage()
    const changes: Array<StoredAuthSession | null> = []
    const now = 1_700_000_000_000
    let navigatedUrl = ''

    const client = createBrowserAuthClient({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      postLogoutRedirectUri: 'https://ai-sfc.yunle.fun/',
      storage,
      transactionStorage: txStorage,
      now: () => now,
      navigate: (url) => {
        navigatedUrl = url
      },
      onChange: (session) => {
        changes.push(session)
      },
      fetch: async () => new Response(JSON.stringify({
        access_token: 'at-initial',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'rt-initial',
      }), { status: 200 }),
    })

    const { state } = await client.login({
      returnTo: '/history?tab=fav',
      screenHint: 'login',
    })
    expect(new URL(navigatedUrl).searchParams.get('screen_hint')).toBe('login')

    const result = await client.completeCallback({
      search: `?code=code-1&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      scrubUrl: false,
    })
    expect(result).toMatchObject({
      ok: true,
      returnTo: '/history?tab=fav',
      session: {
        accessToken: 'at-initial',
        refreshToken: 'rt-initial',
        expiresAt: now + 3_600_000,
      },
    })
    expect(changes).toHaveLength(1)
    expect(JSON.parse(storage.getItem('ylf:auth:v1:session:ai-sfc-web')!)).toEqual({
      accessToken: 'at-initial',
      refreshToken: 'rt-initial',
      expiresAt: now + 3_600_000,
    })

    // Loop protection: callback path as returnTo falls back to '/'
    const loopLogin = await client.login({ returnTo: '/auth/callback?code=stale' })
    const loopResult = await client.completeCallback({
      search: `?code=code-2&state=${encodeURIComponent(loopLogin.state)}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      scrubUrl: false,
    })
    expect(loopResult).toMatchObject({ ok: true, returnTo: '/' })
  })

  it.each([400, 401, 403])('deduplicates refresh, clears on %i, and keeps unexpired token on 503', async (status) => {
    let now = 1_700_000_000_000
    const storage = createMemoryStorage()
    const fetchMock = vi.fn<AuthFetch>()

    const client = createBrowserAuthClient({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      storage,
      refreshLeewayMs: 60_000,
      now: () => now,
      fetch: fetchMock,
    })

    client.setSession({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      expiresAt: now + 120_000,
    })

    // Outside leeway -> returns cached token immediately
    await expect(client.getAccessToken()).resolves.toBe('at-1')
    expect(fetchMock).not.toHaveBeenCalled()

    // Within leeway -> concurrent calls share one refresh request
    now += 80_000
    let resolveRefresh!: (res: Response) => void
    fetchMock.mockReturnValueOnce(new Promise((resolve) => {
      resolveRefresh = resolve
    }))

    const p1 = client.getAccessToken()
    const p2 = client.getAccessToken()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resolveRefresh(new Response(JSON.stringify({
      access_token: 'at-2',
      token_type: 'Bearer',
      expires_in: 600,
      refresh_token: 'rt-2',
    }), { status: 200 }))

    await expect(Promise.all([p1, p2])).resolves.toEqual(['at-2', 'at-2'])
    expect(client.getSession()?.accessToken).toBe('at-2')

    // Transient 503 before expiry -> keeps existing unexpired token
    now += 550_000
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 503 }))
    await expect(client.getAccessToken()).resolves.toBe('at-2')
    expect(client.getSession()?.accessToken).toBe('at-2')

    now += 60_000
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 503 }))
    await expect(client.getAccessToken()).resolves.toBeNull()
    expect(client.getSession()?.refreshToken).toBe('rt-2')

    const error = status === 403 ? 'ADMISSION_INCONSISTENT' : 'invalid_grant'
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error }), { status }))
    await expect(client.getAccessToken()).resolves.toBeNull()
    expect(client.getSession()).toBeNull()
    expect(storage.getItem('ylf:auth:v1:session:ai-sfc-web')).toBeNull()
  })

  it('retains refresh credentials on HTTP 503 invalid_grant, non-terminal HTTP 400, and expired-token network errors', async () => {
    const now = 1_700_000_000_000
    const storage = createMemoryStorage()
    const fetchMock = vi.fn<AuthFetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'at-recovered',
        token_type: 'Bearer',
        expires_in: 600,
        refresh_token: 'rt-recovered',
      }), { status: 200 }))

    const client = createBrowserAuthClient({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      storage,
      refreshLeewayMs: 60_000,
      now: () => now,
      fetch: fetchMock,
    })

    client.setSession({
      accessToken: 'at-expired',
      refreshToken: 'rt-keep',
      expiresAt: now - 1_000,
    })

    await expect(client.getAccessToken()).resolves.toBeNull()
    expect(client.getSession()?.refreshToken).toBe('rt-keep')

    await expect(client.getAccessToken()).resolves.toBeNull()
    expect(client.getSession()?.refreshToken).toBe('rt-keep')

    await expect(client.getAccessToken()).resolves.toBeNull()
    expect(client.getSession()?.refreshToken).toBe('rt-keep')

    await expect(client.getAccessToken()).resolves.toBe('at-recovered')
    expect(client.getSession()?.refreshToken).toBe('rt-recovered')
  })

  it('prevents an in-flight refresh from resurrecting a cleared session', async () => {
    const now = 1_700_000_000_000
    let resolveRefresh!: (res: Response) => void
    const fetchMock = vi.fn<AuthFetch>(() => new Promise((resolve) => {
      resolveRefresh = resolve
    }))

    const client = createBrowserAuthClient({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      now: () => now,
      fetch: fetchMock,
    })

    client.setSession({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      expiresAt: now + 10_000,
    })

    const pendingToken = client.getAccessToken()
    client.logout({ localOnly: true })
    expect(client.getSession()).toBeNull()

    resolveRefresh(new Response(JSON.stringify({
      access_token: 'at-resurrected',
      token_type: 'Bearer',
      expires_in: 3600,
    }), { status: 200 }))

    await expect(pendingToken).resolves.toBeNull()
    expect(client.getSession()).toBeNull()
  })

  it('supports custom onRefresh cookie bootstrap, fetchUserInfo 401 auto-clear, and redirect logout', async () => {
    const now = 1_700_000_000_000
    let navigatedUrl = ''
    const fetchMock = vi.fn<AuthFetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        sub: 'user-1',
        name: '云游君',
        email: '13800000000@phone.auth.invalid',
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))

    const onRefresh = vi.fn(async () => ({
      accessToken: 'cookie-access-token-1',
      refreshToken: '',
      expiresAt: now + 3_600_000,
    }))

    const client = createBrowserAuthClient({
      clientId: 'www-web',
      redirectUri: 'https://www.yunle.fun/auth/callback',
      postLogoutRedirectUri: 'https://www.yunle.fun/login',
      onRefresh,
      now: () => now,
      fetch: fetchMock,
      navigate: (url) => {
        navigatedUrl = url
      },
    })

    expect(client.getSession()).toBeNull()
    await expect(client.getAccessToken({ forceRefresh: true })).resolves.toBe('cookie-access-token-1')
    expect(onRefresh).toHaveBeenCalledTimes(1)

    const user = await client.fetchUserInfo()
    expect(user).toMatchObject({ userId: 'user-1', name: '云游君' })
    expect(user?.email).toBeUndefined()

    // Next userinfo call returns 401 -> clears session and returns null
    await expect(client.fetchUserInfo()).resolves.toBeNull()
    expect(client.getSession()).toBeNull()

    const logoutUrl = client.logout()
    expect(logoutUrl).toBe(navigatedUrl)
    const parsedLogout = new URL(logoutUrl!)
    expect(`${parsedLogout.origin}${parsedLogout.pathname}`).toBe(YLF_AUTH_LOGOUT_ENDPOINT)
    expect(parsedLogout.searchParams.get('client_id')).toBe('www-web')
    expect(parsedLogout.searchParams.get('post_logout_redirect_uri')).toBe('https://www.yunle.fun/login')
  })

  it('skips automatic redirects when cookies or the attempt marker are inaccessible', async () => {
    const blocked = () => {
      throw new Error('storage unavailable')
    }
    for (const readCookie of [blocked, () => 'ylf_auth_hint=1']) {
      const client = createBrowserAuthClient({
        clientId: 'example-web',
        redirectUri: 'https://example.test/auth/callback',
        autoLogin: 'hint',
        autoLoginAttemptStorage: { getItem: blocked, setItem: blocked, removeItem: blocked },
        transactionStorage: createMemoryStorage(),
        readCookie,
        navigate: blocked,
      })
      await expect(client.trySilentLogin()).resolves.toBeNull()
    }
  })

  it('supports hint-gated trySilentLogin, prevents repeat/logout/callback loops, and handles silent error callback', async () => {
    const storage = createMemoryStorage()
    const txStorage = createMemoryStorage()
    const attemptStorage = createMemoryStorage()
    let cookieString = ''
    let navigatedUrl = ''
    const now = 1_700_000_000_000

    const client = createBrowserAuthClient({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      postLogoutRedirectUri: 'https://ai-sfc.yunle.fun/',
      storage,
      transactionStorage: txStorage,
      autoLogin: 'hint',
      autoLoginAttemptStorage: attemptStorage,
      readCookie: () => cookieString,
      now: () => now,
      navigate: (url) => {
        navigatedUrl = url
      },
      fetch: async () => new Response(JSON.stringify({
        access_token: 'at-silent',
        token_type: 'Bearer',
        expires_in: 3600,
      }), { status: 200 }),
    })

    // 1. Without hint cookie, trySilentLogin is a no-op
    await expect(client.trySilentLogin({ returnTo: '/gallery' })).resolves.toBeNull()
    expect(navigatedUrl).toBe('')

    // 2. With ylf_auth_hint=1, triggers prompt=none once per session
    cookieString = 'ylf_auth_hint=1'
    const firstAttempt = await client.trySilentLogin({ returnTo: '/gallery' })
    expect(firstAttempt?.state).toBeTruthy()
    expect(new URL(navigatedUrl).searchParams.get('prompt')).toBe('none')

    // Second attempt in same session is deduplicated
    await expect(client.trySilentLogin({ returnTo: '/gallery' })).resolves.toBeNull()

    // Silent failure callback returns silent + sanitized returnTo without clearing session error unexpectedly
    const silentErr = await client.completeCallback({
      search: `?error=login_required&state=${encodeURIComponent(firstAttempt!.state)}`,
      scrubUrl: false,
    })
    expect(silentErr).toEqual({
      ok: false,
      error: 'login_required',
      silent: true,
      returnTo: '/gallery',
    })
    // Attempt marker stays set after silent failure to avoid looping
    await expect(client.trySilentLogin({ returnTo: '/gallery' })).resolves.toBeNull()

    // 3. Explicit login resets attempt marker, and success clears marker too
    const explicit = await client.login({ returnTo: '/history', screenHint: 'login' })
    expect(attemptStorage.getItem('ylf:auth:v1:auto-login:ai-sfc-web')).toBeNull()
    const okResult = await client.completeCallback({
      search: `?code=code-ok&state=${encodeURIComponent(explicit.state)}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      scrubUrl: false,
    })
    expect(okResult).toMatchObject({ ok: true, returnTo: '/history' })

    // If session already exists, trySilentLogin skips
    await expect(client.trySilentLogin()).resolves.toBeNull()

    // 4. Logout marks logged_out so hint cookie does not immediately re-login
    client.logout({ localOnly: true })
    await expect(client.trySilentLogin()).resolves.toBeNull()

    // 5. Does not run on the callback pathname
    const originalWindow = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { pathname: '/auth/callback', origin: 'https://ai-sfc.yunle.fun', search: '', hash: '' } },
    })
    try {
      await expect(client.trySilentLogin({ force: true })).resolves.toBeNull()
    }
    finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
    }
  })

  it('keeps jose strictly isolated to the server bundle', () => {
    const distDir = resolve(import.meta.dirname, '../dist')
    for (const file of ['index.mjs', 'protocol.mjs', 'client.mjs', 'session.mjs']) {
      const contents = readFileSync(resolve(distDir, file), 'utf8')
      expect(contents, file).not.toContain('from \'jose\'')
      expect(contents, file).not.toContain('from "jose"')
    }
    const serverContents = readFileSync(resolve(distDir, 'server.mjs'), 'utf8')
    expect(serverContents).toContain('jose')
  })
})
