import type { AuthFetch, AuthStorage, AuthTokenError } from '../src/client'
import { describe, expect, it, vi } from 'vitest'
import {
  completeAuthCallback,
  consumeAuthCallback,
  exchangeAuthCode,
  fetchUserInfo,
  refreshAuthToken,
  startAuthLogin,
  startAuthLogout,
  YLF_AUTH_TRANSACTION_STORAGE_KEY,
} from '../src/client'
import { derivePkceChallenge, YLF_AUTH_ISSUER, YLF_AUTH_LOGOUT_ENDPOINT, YLF_AUTH_TOKEN_ENDPOINT, YLF_AUTH_USERINFO_ENDPOINT } from '../src/protocol'

function createMemoryStorage(): AuthStorage & { dump: () => Record<string, string> } {
  const map = new Map<string, string>()
  return {
    getItem(key) {
      return map.get(key) ?? null
    },
    setItem(key, value) {
      map.set(key, value)
    },
    removeItem(key) {
      map.delete(key)
    },
    dump() {
      return Object.fromEntries(map.entries())
    },
  }
}

describe('auth client PKCE flow', () => {
  it('completes startAuthLogin -> consumeAuthCallback -> exchangeAuthCode -> refreshAuthToken', async () => {
    const storage = createMemoryStorage()
    let navigatedUrl = ''
    let now = 1_700_000_000_000

    const startResult = await startAuthLogin({
      clientId: 'todo-web',
      redirectUri: 'https://todo.yunle.fun/callback',
      resource: 'https://todo-api.yunle.fun',
      scope: 'openid profile offline_access',
      nonce: true,
      storage,
      now: () => now,
      navigate: (url) => {
        navigatedUrl = url
      },
    })

    const authUrl = new URL(navigatedUrl)
    expect(authUrl.searchParams.get('client_id')).toBe('todo-web')
    expect(authUrl.searchParams.get('resource')).toBe('https://todo-api.yunle.fun')
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('state')).toBe(startResult.state)

    const saved = JSON.parse(storage.getItem(YLF_AUTH_TRANSACTION_STORAGE_KEY)!)
    expect(await derivePkceChallenge(saved.codeVerifier)).toBe(authUrl.searchParams.get('code_challenge'))

    now += 5_000
    const consumed = consumeAuthCallback({
      search: `?code=auth-code-123&state=${encodeURIComponent(startResult.state)}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      storage,
      now: () => now,
    })

    expect(consumed).toEqual({
      ok: true,
      code: 'auth-code-123',
      issuer: YLF_AUTH_ISSUER,
      clientId: 'todo-web',
      redirectUri: 'https://todo.yunle.fun/callback',
      resource: 'https://todo-api.yunle.fun',
      codeVerifier: saved.codeVerifier,
      scope: 'openid profile offline_access',
      nonce: saved.nonce,
    })
    // Transaction must be single-use and removed after consume
    expect(storage.getItem(YLF_AUTH_TRANSACTION_STORAGE_KEY)).toBeNull()

    const fetchMock = vi.fn<AuthFetch>(async () => {
      return new Response(JSON.stringify({
        access_token: 'at.jwt.token',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'rt-123',
        id_token: 'id.jwt.token',
        scope: 'openid profile offline_access',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    if (!consumed || !consumed.ok)
      throw new Error('Expected consumed callback to succeed')

    const tokens = await exchangeAuthCode(consumed, { fetch: fetchMock })
    expect(tokens).toEqual({
      accessToken: 'at.jwt.token',
      tokenType: 'Bearer',
      expiresIn: 3600,
      refreshToken: 'rt-123',
      idToken: 'id.jwt.token',
      scope: 'openid profile offline_access',
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [endpoint, init] = fetchMock.mock.calls[0]!
    expect(endpoint).toBe(YLF_AUTH_TOKEN_ENDPOINT)
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('omit')
    expect(init?.redirect).toBe('error')
    expect(init?.cache).toBe('no-store')
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded')

    const bodyParams = new URLSearchParams(String(init?.body))
    expect(bodyParams.get('grant_type')).toBe('authorization_code')
    expect(bodyParams.get('code')).toBe('auth-code-123')
    expect(bodyParams.get('client_id')).toBe('todo-web')
    expect(bodyParams.get('redirect_uri')).toBe('https://todo.yunle.fun/callback')
    expect(bodyParams.get('resource')).toBe('https://todo-api.yunle.fun')
    expect(bodyParams.get('code_verifier')).toBe(saved.codeVerifier)

    const refreshed = await refreshAuthToken({
      refreshToken: 'rt-123',
      clientId: 'todo-web',
      resource: 'https://todo-api.yunle.fun',
      fetch: fetchMock,
    })
    expect(refreshed.accessToken).toBe('at.jwt.token')
    const refreshParams = new URLSearchParams(String(fetchMock.mock.calls[1]![1]?.body))
    expect(refreshParams.get('grant_type')).toBe('refresh_token')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(refreshParams.get('refresh_token')).toBe('rt-123')
    expect(refreshParams.get('resource')).toBe('https://todo-api.yunle.fun')
  })

  it('preserves screenHint, sanitized returnTo round-trip, logout navigation, and strips placeholder emails', async () => {
    const storage = createMemoryStorage()
    let navigatedUrl = ''

    const { state } = await startAuthLogin({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      resource: 'https://api.yunle.fun',
      screenHint: 'signup',
      returnTo: '/history?tab=1',
      blockedReturnPaths: ['/auth/callback'],
      storage,
      navigate: (url) => {
        navigatedUrl = url
      },
    })

    const authUrl = new URL(navigatedUrl)
    expect(authUrl.searchParams.get('screen_hint')).toBe('signup')

    const consumed = consumeAuthCallback({
      search: `?code=code-1&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      storage,
    })
    expect(consumed).toMatchObject({
      ok: true,
      returnTo: '/history?tab=1',
    })

    let logoutUrl = ''
    const builtLogout = startAuthLogout({
      clientId: 'ai-sfc-web',
      postLogoutRedirectUri: 'https://ai-sfc.yunle.fun/',
      navigate: (url) => {
        logoutUrl = url
      },
    })
    expect(logoutUrl).toBe(builtLogout)
    expect(new URL(builtLogout).origin + new URL(builtLogout).pathname).toBe(YLF_AUTH_LOGOUT_ENDPOINT)

    const userInfo = await fetchUserInfo('at-valid-token-123456', {
      stripPlaceholderEmail: true,
      fetch: async () => new Response(JSON.stringify({
        sub: 'user_123',
        email: '13800000000@phone.auth.invalid',
        phone_number: '13800000000',
      }), { status: 200 }),
    })
    expect(userInfo.email).toBeUndefined()
    expect(userInfo.phoneNumber).toBe('13800000000')
  })

  it('propagates silent flag and trusted returnTo on matching error callback only', async () => {
    const storage = createMemoryStorage()
    const { state } = await startAuthLogin({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      resource: 'https://api.yunle.fun',
      prompt: 'none',
      returnTo: '/history?tab=2',
      storage,
      navigate: () => {},
    })

    const silentError = consumeAuthCallback({
      search: `?error=login_required&error_description=Login%20required&state=${encodeURIComponent(state)}`,
      storage,
    })
    expect(silentError).toEqual({
      ok: false,
      error: 'login_required',
      errorDescription: 'Login required',
      silent: true,
      returnTo: '/history?tab=2',
    })

    // Mismatched state must NOT inherit returnTo or silent metadata
    const forgedStart = await startAuthLogin({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      resource: 'https://api.yunle.fun',
      prompt: 'none',
      returnTo: '/secret',
      storage,
      navigate: () => {},
    })
    expect(forgedStart.state).toBeTruthy()
    expect(consumeAuthCallback({
      search: '?error=login_required&state=forged-state',
      storage,
    })).toEqual({
      ok: false,
      error: 'login_required',
    })
  })

  it.each([
    ['?error=access_denied&state=previous', 'access_denied'],
    ['?error=login_required', 'login_required'],
    ['?code=old', 'missing_state'],
    ['?code=old&state=a&state=b', 'invalid_callback'],
  ])('preserves a pending login when another callback arrives (%s)', async (search, error) => {
    const storage = createMemoryStorage()
    const storageKey = 'custom-login'
    const { state } = await startAuthLogin({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      resource: 'https://api.yunle.fun',
      prompt: 'none',
      returnTo: '/history',
      storage,
      storageKey,
      navigate: () => {},
    })
    const pending = storage.getItem(storageKey)
    const stale = consumeAuthCallback({ search, storage, storageKey })
    expect(stale).toMatchObject({ ok: false, error })
    expect(stale).not.toHaveProperty('returnTo')
    expect(stale).not.toHaveProperty('silent')
    expect(storage.getItem(storageKey)).toBe(pending)

    expect(consumeAuthCallback({
      search: `?error=access_denied&state=${state}`,
      storage,
      storageKey,
    })).toEqual({ ok: false, error: 'access_denied', silent: true, returnTo: '/history' })
    expect(storage.getItem(storageKey)).toBeNull()
  })

  it('distinguishes blocked browser storage from a missing record', () => {
    vi.stubGlobal('window', {
      get sessionStorage() {
        throw new Error('Storage blocked')
      },
    })
    try {
      expect(consumeAuthCallback({
        search: '?code=current&state=current',
      })).toMatchObject({ ok: false, error: 'transaction_storage_unavailable' })
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('cleans up unreadable records even when the callback state is unrelated', () => {
    const storage = createMemoryStorage()
    storage.setItem(YLF_AUTH_TRANSACTION_STORAGE_KEY, '{')
    expect(consumeAuthCallback({
      search: '?code=old&state=previous',
      storage,
    })).toMatchObject({ ok: false, error: 'missing_transaction' })
    expect(storage.getItem(YLF_AUTH_TRANSACTION_STORAGE_KEY)).toBeNull()
  })

  it.each(['getItem', 'removeItem'] as const)('does not exchange a code if storage.%s fails', async (operation) => {
    const storage = createMemoryStorage()
    const { state } = await startAuthLogin({
      clientId: 'ai-sfc-web',
      redirectUri: 'https://ai-sfc.yunle.fun/auth/callback',
      resource: 'https://api.yunle.fun',
      storage,
      navigate: () => {},
    })
    const exchange = vi.fn()
    storage[operation] = () => {
      throw new Error('Storage unavailable')
    }
    await expect(completeAuthCallback({
      search: `?code=fixture&state=${state}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      storage,
      fetch: exchange,
    })).resolves.toMatchObject({ ok: false, error: 'transaction_storage_unavailable' })
    expect(exchange).not.toHaveBeenCalled()
  })

  it('fetches sanitized OIDC userinfo from client entrypoint without jose', async () => {
    const info = await fetchUserInfo('at-valid-token-123456', {
      fetch: async (input, init) => {
        expect(input).toBe(YLF_AUTH_USERINFO_ENDPOINT)
        expect(init?.credentials).toBe('omit')
        expect(init?.redirect).toBe('error')
        return new Response(JSON.stringify({
          sub: 'user_123',
          name: '云游君',
          nickname: '云游',
          preferred_username: 'YunYouJun',
          picture: 'https://api.yunle.fun/v1/avatars/avatar.webp',
        }), { status: 200 })
      },
    })

    expect(info).toMatchObject({
      userId: 'user_123',
      name: '云游君',
      nickname: '云游',
      preferredUsername: 'YunYouJun',
      picture: 'https://api.yunle.fun/v1/avatars/avatar.webp',
    })

    const unsafeCloud = await fetchUserInfo('at-valid-token-123456', {
      fetch: async () => new Response(JSON.stringify({
        sub: 'user_123',
        picture: 'cloud://env.bucket/avatars/a.png',
      }), { status: 200 }),
    })
    expect(unsafeCloud.picture).toBeUndefined()

    const unsafeJs = await fetchUserInfo('at-valid-token-123456', {
      fetch: async () => new Response(JSON.stringify({
        sub: 'user_123',
        picture: 'javascript:alert(1)',
      }), { status: 200 }),
    })
    expect(unsafeJs.picture).toBeUndefined()
  })

  it('scrubs auth callback query params while keeping unrelated query params and hash', async () => {
    const storage = createMemoryStorage()
    const replaceState = vi.fn()
    const originalWindow = globalThis.window

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: {
          href: 'https://todo.yunle.fun/callback?view=today&code=c1&state=s1234567890123456&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth#section',
          search: '?view=today&code=c1&state=s1234567890123456&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth',
        },
        history: {
          state: { page: 1 },
          replaceState,
        },
      },
    })

    try {
      const { state } = await startAuthLogin({
        clientId: 'todo-web',
        redirectUri: 'https://todo.yunle.fun/callback',
        resource: 'https://todo-api.yunle.fun',
        storage,
        navigate: () => {},
      })

      ;(globalThis.window as unknown as { location: { search: string, href: string } }).location = {
        href: `https://todo.yunle.fun/callback?view=today&code=c1&state=${state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth#section`,
        search: `?view=today&code=c1&state=${state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth`,
      }

      const result = await completeAuthCallback({
        storage,
        fetch: async () => new Response(JSON.stringify({
          access_token: 'new-token',
          token_type: 'Bearer',
        }), { status: 200 }),
      })

      expect(result?.ok).toBe(true)
      expect(replaceState).toHaveBeenCalledWith({ page: 1 }, '', '/callback?view=today#section')
    }
    finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      })
    }
  })

  it('fails closed when sessionStorage is unavailable or rejects state/iss/TTL', async () => {
    await expect(startAuthLogin({
      clientId: 'todo-web',
      redirectUri: 'https://todo.yunle.fun/callback',
      resource: 'https://todo-api.yunle.fun',
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: () => {},
      },
      navigate: () => {},
    })).rejects.toThrow('QuotaExceededError')

    const storage = createMemoryStorage()
    let now = 1_700_000_000_000

    const start1 = await startAuthLogin({
      clientId: 'todo-web',
      redirectUri: 'https://todo.yunle.fun/callback',
      resource: 'https://todo-api.yunle.fun',
      storage,
      now: () => now,
      navigate: () => {},
    })

    // Wrong state
    expect(consumeAuthCallback({
      search: `?code=old&state=wrong-state&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      storage,
      now: () => now,
    })).toEqual({
      ok: false,
      error: 'state_mismatch',
      errorDescription: 'Authorization callback state does not match stored transaction',
    })

    // A different state cannot consume the current login. Replaying a match still fails.
    expect(consumeAuthCallback({
      search: `?code=c1&state=${start1.state}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      storage,
      now: () => now,
    })).toMatchObject({ ok: true, code: 'c1' })
    expect(consumeAuthCallback({
      search: `?code=c1&state=${start1.state}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      storage,
      now: () => now,
    })).toEqual({
      ok: false,
      error: 'missing_transaction',
      errorDescription: 'Auth transaction was not found or already consumed',
    })

    // Issuer mismatch (RFC 9207)
    const start2 = await startAuthLogin({
      clientId: 'todo-web',
      redirectUri: 'https://todo.yunle.fun/callback',
      resource: 'https://todo-api.yunle.fun',
      storage,
      now: () => now,
      navigate: () => {},
    })
    expect(consumeAuthCallback({
      search: `?code=c1&state=${start2.state}&iss=https%3A%2F%2Fevil.example.com`,
      storage,
      now: () => now,
    })).toEqual({
      ok: false,
      error: 'issuer_mismatch',
      errorDescription: 'Authorization callback issuer does not match expected issuer',
    })

    expect(storage.getItem(YLF_AUTH_TRANSACTION_STORAGE_KEY)).toBeNull()

    // Expired transaction
    const start3 = await startAuthLogin({
      clientId: 'todo-web',
      redirectUri: 'https://todo.yunle.fun/callback',
      resource: 'https://todo-api.yunle.fun',
      storage,
      ttlMs: 1_000,
      now: () => now,
      navigate: () => {},
    })
    now += 2_000
    expect(consumeAuthCallback({
      search: `?code=c1&state=${start3.state}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}`,
      storage,
      now: () => now,
    })).toEqual({
      ok: false,
      error: 'transaction_expired',
      errorDescription: 'Auth transaction has expired; please sign in again',
    })
    expect(storage.getItem(YLF_AUTH_TRANSACTION_STORAGE_KEY)).toBeNull()
  })

  it('throws AuthTokenError when token endpoint returns OAuth error', async () => {
    await expect(exchangeAuthCode({
      code: 'bad-code',
      issuer: YLF_AUTH_ISSUER,
      clientId: 'todo-web',
      redirectUri: 'https://todo.yunle.fun/callback',
      resource: 'https://todo-api.yunle.fun',
      codeVerifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    }, {
      fetch: async () => new Response(JSON.stringify({
        error: 'invalid_grant',
        error_description: 'Authorization code expired',
      }), { status: 400 }),
    })).rejects.toMatchObject({
      name: 'AuthTokenError',
      statusCode: 400,
      code: 'invalid_grant',
      description: 'Authorization code expired',
    } satisfies Partial<AuthTokenError>)
  })
})
