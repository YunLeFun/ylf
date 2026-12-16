import { describe, expect, it } from 'vitest'
import {
  buildAuthorizationUrl,
  buildLogoutUrl,
  decodeJwtExpMs,
  derivePkceChallenge,
  generateRandomBase64Url,
  hasAuthHintCookie,
  isPkceVerifier,
  isPlaceholderAuthEmail,
  isSecureAuthUrl,
  isSilentAuthError,
  normalizeIssuerUrl,
  parseAuthorizationCallback,
  resolveAuthEndpoints,
  sanitizeReturnPath,
  YLF_AUTH_AUTHORIZE_ENDPOINT,
  YLF_AUTH_ISSUER,
  YLF_AUTH_JWKS_URI,
  YLF_AUTH_LOGOUT_ENDPOINT,
  YLF_AUTH_TOKEN_ENDPOINT,
  YLF_AUTH_USERINFO_ENDPOINT,
} from '../src/protocol'

describe('auth protocol', () => {
  it('resolves default Yunle.fun OIDC endpoints', () => {
    const endpoints = resolveAuthEndpoints()
    expect(endpoints).toEqual({
      issuer: YLF_AUTH_ISSUER,
      authorizationEndpoint: YLF_AUTH_AUTHORIZE_ENDPOINT,
      tokenEndpoint: YLF_AUTH_TOKEN_ENDPOINT,
      jwksUri: YLF_AUTH_JWKS_URI,
      userinfoEndpoint: YLF_AUTH_USERINFO_ENDPOINT,
    })
  })

  it('normalizes trailing slash and rejects insecure URLs', () => {
    expect(normalizeIssuerUrl('https://auth.yunle.fun/api/auth/')).toBe(YLF_AUTH_ISSUER)
    expect(isSecureAuthUrl('http://localhost:3000/callback')).toBe(false)
    expect(isSecureAuthUrl('http://localhost:3000/callback', { allowLocalhostHttp: true })).toBe(true)
    expect(isSecureAuthUrl('http://127.0.0.1:8787/api/auth', { allowLocalhostHttp: true })).toBe(true)
    expect(isSecureAuthUrl('http://auth.yunle.fun/api/auth', { allowLocalhostHttp: true })).toBe(false)
    expect(isSecureAuthUrl('https://user:pass@auth.yunle.fun/api/auth')).toBe(false)
    expect(isSecureAuthUrl('https://auth.yunle.fun/api/auth#frag')).toBe(false)
  })

  it('derives RFC 7636 PKCE S256 challenge correctly', async () => {
    // Official RFC 7636 Appendix B test vector
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    expect(isPkceVerifier(verifier)).toBe(true)
    await expect(derivePkceChallenge(verifier)).resolves.toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    )

    expect(isPkceVerifier('short')).toBe(false)
    await expect(derivePkceChallenge('short')).rejects.toThrow('PKCE')

    const randomVerifier = generateRandomBase64Url(48)
    expect(isPkceVerifier(randomVerifier)).toBe(true)
  })

  it('builds authorization URL with required OAuth 2.1 / RFC 8707 params', async () => {
    const verifier = generateRandomBase64Url(48)
    const challenge = await derivePkceChallenge(verifier)
    const rawUrl = buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      scope: ['openid', 'profile', 'openid', 'email'],
      nonce: 'nonce_1234567890abcdef',
      prompt: 'login',
    })

    const url = new URL(rawUrl)
    expect(`${url.origin}${url.pathname}`).toBe(YLF_AUTH_AUTHORIZE_ENDPOINT)
    expect(url.searchParams.get('client_id')).toBe('client-web')
    expect(url.searchParams.get('redirect_uri')).toBe('https://todo.yunle.fun/auth/callback')
    expect(url.searchParams.get('resource')).toBe('https://todo-api.yunle.fun')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('code_challenge')).toBe(challenge)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBe('state_1234567890abcdef')
    expect(url.searchParams.get('scope')).toBe('openid profile email')
    expect(url.searchParams.get('nonce')).toBe('nonce_1234567890abcdef')
    expect(url.searchParams.get('prompt')).toBe('login')
    const combinedPromptUrl = new URL(buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      prompt: 'login select_account',
    }))
    expect(combinedPromptUrl.searchParams.get('prompt')).toBe('login select_account')

    const arrayPromptUrl = new URL(buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      prompt: ['login', 'consent', 'select_account', 'login'],
      screenHint: 'signup',
      maxAge: 300,
    }))
    expect(arrayPromptUrl.searchParams.get('prompt')).toBe('login consent select_account')
    expect(arrayPromptUrl.searchParams.get('screen_hint')).toBe('signup')
    expect(arrayPromptUrl.searchParams.get('max_age')).toBe('300')
  })

  it('rejects invalid resource, prompt, or screenHint in buildAuthorizationUrl', async () => {
    const challenge = await derivePkceChallenge(generateRandomBase64Url(48))
    expect(() => buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'http://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
    })).toThrow('resource')

    const silentUrl = new URL(buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      prompt: 'none',
    }))
    expect(silentUrl.searchParams.get('prompt')).toBe('none')

    expect(() => buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      prompt: 'unknown' as never,
    })).toThrow('prompt')

    expect(() => buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      prompt: 'login none' as never,
    })).toThrow('prompt')

    expect(() => buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      prompt: 'none',
      screenHint: 'login',
    })).toThrow('screenHint')

    expect(() => buildAuthorizationUrl({
      clientId: 'client-web',
      redirectUri: 'https://todo.yunle.fun/auth/callback',
      resource: 'https://todo-api.yunle.fun',
      state: 'state_1234567890abcdef',
      codeChallenge: challenge,
      screenHint: 'other' as never,
    })).toThrow('screenHint')
  })

  it('builds logout URLs and validates postLogoutRedirectUri', () => {
    const defaultLogout = new URL(buildLogoutUrl({
      clientId: 'ai-sfc-web',
      postLogoutRedirectUri: 'https://ai-sfc.yunle.fun/',
    }))
    expect(`${defaultLogout.origin}${defaultLogout.pathname}`).toBe(YLF_AUTH_LOGOUT_ENDPOINT)
    expect(defaultLogout.searchParams.get('client_id')).toBe('ai-sfc-web')
    expect(defaultLogout.searchParams.get('post_logout_redirect_uri')).toBe('https://ai-sfc.yunle.fun/')

    const customLogout = new URL(buildLogoutUrl({
      clientId: 'ai-sfc-web',
      logoutEndpoint: 'http://localhost:3000/logout',
      allowLocalhostHttp: true,
    }))
    expect(customLogout.href).toBe('http://localhost:3000/logout?client_id=ai-sfc-web')

    expect(() => buildLogoutUrl({
      clientId: 'ai-sfc-web',
      postLogoutRedirectUri: 'http://ai-sfc.yunle.fun/',
    })).toThrow('postLogoutRedirectUri')
  })

  it('sanitizes return paths, decodes JWT exp, and detects placeholder emails', () => {
    expect(sanitizeReturnPath('/history?tab=fav#top', { blockedPaths: ['/auth/callback'] })).toBe('/history?tab=fav#top')
    expect(sanitizeReturnPath('/auth/callback/?code=1', { blockedPaths: ['/auth/callback'] })).toBe('/')
    expect(sanitizeReturnPath('//evil.example/a')).toBe('/')
    expect(sanitizeReturnPath('/a/%2e%2e//other.example')).toBe('/')
    expect(sanitizeReturnPath('https://evil.example/a')).toBe('/')
    expect(sanitizeReturnPath(undefined, { fallback: '/home' })).toBe('/home')

    const payload = btoa(JSON.stringify({ exp: 1_800_000_000 }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '')
    expect(decodeJwtExpMs(`header.${payload}.sig`)).toBe(1_800_000_000_000)
    expect(decodeJwtExpMs('invalid')).toBeNull()

    expect(isPlaceholderAuthEmail('138@phone.auth.invalid')).toBe(true)
    expect(isPlaceholderAuthEmail('u1@auth.invalid')).toBe(true)
    expect(isPlaceholderAuthEmail('hi@yunle.fun')).toBe(false)
  })

  it('parses callback success, errors, duplicates, missing state, and non-callback URLs', () => {
    expect(parseAuthorizationCallback('?tab=inbox')).toBeNull()

    expect(parseAuthorizationCallback('?code=abc&state=xyz&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth')).toEqual({
      ok: true,
      code: 'abc',
      state: 'xyz',
      iss: 'https://auth.yunle.fun/api/auth',
    })

    expect(parseAuthorizationCallback('?error=access_denied&error_description=Cancelled&state=xyz')).toEqual({
      ok: false,
      error: 'access_denied',
      errorDescription: 'Cancelled',
      state: 'xyz',
    })

    expect(parseAuthorizationCallback('?code=abc&code=def&state=xyz')).toEqual({
      ok: false,
      error: 'invalid_callback',
      errorDescription: 'Duplicate query parameter: code',
    })

    expect(parseAuthorizationCallback('?code=abc')).toEqual({
      ok: false,
      error: 'missing_state',
      errorDescription: 'Authorization callback is missing required state parameter',
    })
  })

  it('detects ylf_auth_hint cookie and silent OAuth error codes', () => {
    expect(hasAuthHintCookie('foo=bar; ylf_auth_hint=1; baz=qux')).toBe(true)
    expect(hasAuthHintCookie('other_ylf_auth_hint=1; ylf_auth_hint=0')).toBe(false)
    expect(hasAuthHintCookie('ylf_auth_hint=')).toBe(false)
    expect(hasAuthHintCookie('')).toBe(false)
    expect(hasAuthHintCookie('custom_hint=1', 'custom_hint')).toBe(true)

    expect(isSilentAuthError('login_required')).toBe(true)
    expect(isSilentAuthError('consent_required')).toBe(true)
    expect(isSilentAuthError('interaction_required')).toBe(true)
    expect(isSilentAuthError('account_selection_required')).toBe(true)
    expect(isSilentAuthError('access_denied')).toBe(false)
    expect(isSilentAuthError(undefined)).toBe(false)
  })
})
