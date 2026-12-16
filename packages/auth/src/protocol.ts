export const YLF_AUTH_ORIGIN = 'https://auth.yunle.fun'
export const YLF_AUTH_ISSUER = 'https://auth.yunle.fun/api/auth'
export const YLF_AUTH_AUTHORIZE_ENDPOINT = 'https://auth.yunle.fun/api/auth/oauth2/authorize'
export const YLF_AUTH_TOKEN_ENDPOINT = 'https://auth.yunle.fun/api/auth/oauth2/token'
export const YLF_AUTH_JWKS_URI = 'https://auth.yunle.fun/api/auth/jwks'
export const YLF_AUTH_USERINFO_ENDPOINT = 'https://auth.yunle.fun/api/auth/oauth2/userinfo'
export const YLF_AUTH_LOGOUT_ENDPOINT = 'https://auth.yunle.fun/logout'
export const YLF_PLATFORM_API_RESOURCE = 'https://api.yunle.fun'
export const YLF_AUTH_HINT_COOKIE = 'ylf_auth_hint'
export const YLF_SILENT_AUTH_ERROR_CODES = [
  'login_required',
  'consent_required',
  'interaction_required',
  'account_selection_required',
] as const

export type AuthSilentErrorCode = (typeof YLF_SILENT_AUTH_ERROR_CODES)[number]

export const YLF_AUTH_CALLBACK_QUERY_KEYS = [
  'code',
  'state',
  'iss',
  'error',
  'error_description',
  'session_state',
] as const

export type AuthScreenHint = 'login' | 'signup'
export type AuthPromptToken = 'none' | 'login' | 'consent' | 'select_account'
export type AuthPrompt
  = | AuthPromptToken
    | 'login select_account'
    | 'login consent'
    | 'consent select_account'
    | 'login consent select_account'
    | readonly AuthPromptToken[]

export interface AuthUrlSecurityOptions {
  allowLocalhostHttp?: boolean
}

export interface AuthEndpoints {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  jwksUri: string
  userinfoEndpoint: string
}

export type AuthEndpointOverrides = Partial<Omit<AuthEndpoints, 'issuer'>> & AuthUrlSecurityOptions

export interface BuildAuthorizationUrlOptions {
  clientId: string
  redirectUri: string
  resource: string
  state: string
  codeChallenge: string
  scope?: string | readonly string[]
  nonce?: string
  prompt?: AuthPrompt
  screenHint?: AuthScreenHint
  maxAge?: number
  issuer?: string
  authorizationEndpoint?: string
  allowLocalhostHttp?: boolean
}

export interface BuildLogoutUrlOptions {
  clientId: string
  postLogoutRedirectUri?: string
  issuer?: string
  logoutEndpoint?: string
  allowLocalhostHttp?: boolean
}

export interface SanitizeReturnPathOptions {
  fallback?: string
  blockedPaths?: readonly string[]
}

export type AuthorizationCallbackResult
  = | {
    ok: true
    code: string
    state: string
    iss?: string
  }
  | {
    ok: false
    error: string
    errorDescription?: string
    state?: string
    iss?: string
  }

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const PKCE_VERIFIER_RE = /^[\w.~-]{43,128}$/
const PKCE_CHALLENGE_RE = /^[\w-]{43,128}$/
const STATE_RE = /^[\w.~-]{16,256}$/
const VALID_PROMPTS = new Set<AuthPromptToken>(['none', 'login', 'consent', 'select_account'])
const VALID_SCREEN_HINTS = new Set<AuthScreenHint>(['login', 'signup'])
const SILENT_AUTH_ERROR_SET = new Set<string>(YLF_SILENT_AUTH_ERROR_CODES)
const RESERVED_CALLBACK_KEYS = ['code', 'state', 'iss', 'error', 'error_description'] as const
const PLACEHOLDER_EMAIL_DOMAINS = ['@auth.invalid', '@phone.auth.invalid'] as const

/**
 * Checks whether a URL is acceptable for OAuth 2.1 / OIDC protocol transport.
 * Rejects embedded credentials and URL fragments; allows HTTP only for explicit loopback dev mode.
 */
export function isSecureAuthUrl(raw: string, options?: AuthUrlSecurityOptions): boolean {
  if (typeof raw !== 'string')
    return false
  const trimmed = raw.trim()
  if (!trimmed)
    return false

  let url: URL
  try {
    url = new URL(trimmed)
  }
  catch {
    return false
  }

  if (url.username || url.password || url.hash)
    return false

  if (url.protocol === 'https:')
    return true

  if (options?.allowLocalhostHttp === true && url.protocol === 'http:')
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase())

  return false
}

/**
 * Normalizes and validates an OIDC issuer base URL (no trailing slash, no query or fragment).
 */
export function normalizeIssuerUrl(raw: string, options?: AuthUrlSecurityOptions): string {
  if (!isSecureAuthUrl(raw, options))
    throw new Error(`Invalid auth issuer URL: ${raw}`)

  const url = new URL(raw.trim())
  if (url.search)
    throw new Error(`Auth issuer URL must not contain query parameters: ${raw}`)

  const pathname = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${pathname}`
}

/**
 * Resolves OIDC discovery endpoints from an issuer base URL and validates any overrides.
 */
export function resolveAuthEndpoints(
  issuer: string = YLF_AUTH_ISSUER,
  overrides: AuthEndpointOverrides = {},
): AuthEndpoints {
  const security: AuthUrlSecurityOptions = { allowLocalhostHttp: overrides.allowLocalhostHttp }
  const normalizedIssuer = normalizeIssuerUrl(issuer, security)

  const resolveEndpoint = (override: string | undefined, suffix: string, label: string): string => {
    const candidate = override === undefined ? `${normalizedIssuer}${suffix}` : override.trim()
    if (!isSecureAuthUrl(candidate, security))
      throw new Error(`Invalid ${label} URL: ${candidate}`)
    return candidate
  }

  return {
    issuer: normalizedIssuer,
    authorizationEndpoint: resolveEndpoint(overrides.authorizationEndpoint, '/oauth2/authorize', 'authorizationEndpoint'),
    tokenEndpoint: resolveEndpoint(overrides.tokenEndpoint, '/oauth2/token', 'tokenEndpoint'),
    jwksUri: resolveEndpoint(overrides.jwksUri, '/jwks', 'jwksUri'),
    userinfoEndpoint: resolveEndpoint(overrides.userinfoEndpoint, '/oauth2/userinfo', 'userinfoEndpoint'),
  }
}

/**
 * Pure Web/JS base64url encoder without Node Buffer dependency.
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1)
    binary += String.fromCharCode(bytes[i]!)

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/**
 * Generates a cryptographically random base64url string using Web Crypto.
 */
export function generateRandomBase64Url(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 256)
    throw new Error('byteLength must be an integer between 16 and 256')

  const cryptoApi = globalThis.crypto
  if (!cryptoApi?.getRandomValues)
    throw new Error('Web Crypto getRandomValues is unavailable in this runtime')

  const bytes = new Uint8Array(byteLength)
  cryptoApi.getRandomValues(bytes)
  return encodeBase64Url(bytes)
}

/**
 * Validates an RFC 7636 PKCE code_verifier string (43-128 unreserved characters).
 */
export function isPkceVerifier(value: string): boolean {
  return typeof value === 'string' && PKCE_VERIFIER_RE.test(value)
}

/**
 * Derives an S256 PKCE code_challenge from a PKCE code_verifier via Web Crypto SHA-256.
 */
export async function derivePkceChallenge(verifier: string): Promise<string> {
  if (!isPkceVerifier(verifier))
    throw new Error('Invalid PKCE code_verifier: must be 43-128 unreserved characters')

  const subtle = globalThis.crypto?.subtle
  if (!subtle?.digest)
    throw new Error('Web Crypto subtle.digest is unavailable in this runtime')

  const input = new TextEncoder().encode(verifier)
  const digest = await subtle.digest('SHA-256', input)
  return encodeBase64Url(new Uint8Array(digest))
}

/**
 * Normalizes an OAuth 2.1 / OIDC scope list into a deduplicated space-delimited string.
 */
export function normalizeScope(scope?: string | readonly string[]): string {
  const rawTokens = Array.isArray(scope)
    ? scope.flatMap(entry => String(entry).split(/\s+/))
    : typeof scope === 'string'
      ? scope.split(/\s+/)
      : []

  const unique: string[] = []
  const seen = new Set<string>()
  for (const token of rawTokens) {
    const trimmed = token.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      unique.push(trimmed)
    }
  }

  return unique.length > 0 ? unique.join(' ') : 'openid'
}

/**
 * Normalizes and validates OIDC Core `prompt` values (supports space-delimited combinations or arrays).
 */
export function normalizePrompt(prompt: AuthPrompt): string {
  const rawTokens = Array.isArray(prompt)
    ? prompt.flatMap(entry => String(entry).split(/\s+/))
    : typeof prompt === 'string'
      ? prompt.split(/\s+/)
      : []

  const unique: AuthPromptToken[] = []
  const seen = new Set<string>()
  for (const token of rawTokens) {
    const trimmed = token.trim()
    if (!trimmed)
      continue
    if (!VALID_PROMPTS.has(trimmed as AuthPromptToken))
      throw new Error(`Unsupported OIDC prompt: ${String(prompt)}`)
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      unique.push(trimmed as AuthPromptToken)
    }
  }

  if (unique.length === 0)
    throw new Error(`Unsupported OIDC prompt: ${String(prompt)}`)

  if (seen.has('none') && unique.length > 1)
    throw new Error('OIDC prompt "none" cannot be combined with other prompt values')

  return unique.join(' ')
}

/**
 * Builds an OAuth 2.1 / OIDC authorization URL matching auth.yunle.fun requirements.
 */
export function buildAuthorizationUrl(options: BuildAuthorizationUrlOptions): string {
  const security: AuthUrlSecurityOptions = { allowLocalhostHttp: options.allowLocalhostHttp }
  const endpoints = resolveAuthEndpoints(options.issuer, {
    authorizationEndpoint: options.authorizationEndpoint,
    allowLocalhostHttp: options.allowLocalhostHttp,
  })

  const clientId = typeof options.clientId === 'string' ? options.clientId.trim() : ''
  if (!clientId)
    throw new Error('clientId is required')

  const redirectUri = typeof options.redirectUri === 'string' ? options.redirectUri.trim() : ''
  if (!isSecureAuthUrl(redirectUri, security))
    throw new Error(`Invalid redirectUri: ${options.redirectUri}`)

  const resource = typeof options.resource === 'string' ? options.resource.trim() : ''
  if (!isSecureAuthUrl(resource, security) || new URL(resource).search)
    throw new Error(`Invalid resource indicator: ${options.resource}`)

  if (typeof options.state !== 'string' || !STATE_RE.test(options.state))
    throw new Error('state must be 16-256 URL-safe characters')

  if (typeof options.codeChallenge !== 'string' || !PKCE_CHALLENGE_RE.test(options.codeChallenge))
    throw new Error('codeChallenge must be a valid base64url SHA-256 string')

  const url = new URL(endpoints.authorizationEndpoint)
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('resource', resource)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('code_challenge', options.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', options.state)
  url.searchParams.set('scope', normalizeScope(options.scope))

  if (options.nonce !== undefined) {
    const nonce = options.nonce.trim()
    if (!nonce || /\s/.test(nonce) || nonce.length > 256)
      throw new Error('Invalid nonce')
    url.searchParams.set('nonce', nonce)
  }

  const normalizedPrompt = options.prompt !== undefined ? normalizePrompt(options.prompt) : undefined
  if (normalizedPrompt !== undefined)
    url.searchParams.set('prompt', normalizedPrompt)

  if (options.screenHint !== undefined) {
    if (!VALID_SCREEN_HINTS.has(options.screenHint))
      throw new Error(`Unsupported OIDC screenHint: ${String(options.screenHint)}`)
    if (normalizedPrompt === 'none')
      throw new Error('OIDC prompt "none" cannot be combined with screenHint')
    url.searchParams.set('screen_hint', options.screenHint)
  }

  if (options.maxAge !== undefined) {
    if (!Number.isInteger(options.maxAge) || options.maxAge < 0)
      throw new Error('maxAge must be a non-negative integer')
    url.searchParams.set('max_age', String(options.maxAge))
  }

  return url.toString()
}

/**
 * Builds an OIDC RP-initiated logout URL for auth.yunle.fun.
 */
export function buildLogoutUrl(options: BuildLogoutUrlOptions): string {
  const security: AuthUrlSecurityOptions = { allowLocalhostHttp: options.allowLocalhostHttp }
  const clientId = typeof options.clientId === 'string' ? options.clientId.trim() : ''
  if (!clientId)
    throw new Error('clientId is required')

  let logoutEndpoint: string
  if (options.logoutEndpoint !== undefined) {
    const candidate = options.logoutEndpoint.trim()
    if (!isSecureAuthUrl(candidate, security))
      throw new Error(`Invalid logoutEndpoint URL: ${options.logoutEndpoint}`)
    logoutEndpoint = candidate
  }
  else {
    const normalizedIssuer = normalizeIssuerUrl(options.issuer ?? YLF_AUTH_ISSUER, security)
    logoutEndpoint = new URL('/logout', normalizedIssuer).toString()
  }

  const url = new URL(logoutEndpoint)
  url.searchParams.set('client_id', clientId)

  if (options.postLogoutRedirectUri !== undefined) {
    const postLogoutRedirectUri = typeof options.postLogoutRedirectUri === 'string'
      ? options.postLogoutRedirectUri.trim()
      : ''
    if (!isSecureAuthUrl(postLogoutRedirectUri, security))
      throw new Error(`Invalid postLogoutRedirectUri: ${options.postLogoutRedirectUri}`)
    url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri)
  }

  return url.toString()
}

function normalizePathOnly(pathname: string): string {
  if (pathname === '/')
    return '/'
  return pathname.replace(/\/+$/, '') || '/'
}

/**
 * Validates that a post-login return path stays on the same origin and avoids callback redirect loops.
 */
export function sanitizeReturnPath(
  raw: unknown,
  options: SanitizeReturnPathOptions = {},
): string {
  const fallback = options.fallback ?? '/'
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//'))
    return fallback

  try {
    const base = new URL('https://yunle.invalid')
    const parsed = new URL(raw, base)
    if (parsed.origin !== base.origin || parsed.pathname.startsWith('//'))
      return fallback

    const normalizedPath = normalizePathOnly(parsed.pathname)
    if (options.blockedPaths?.some(blocked => normalizePathOnly(blocked) === normalizedPath))
      return fallback

    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  }
  catch {
    return fallback
  }
}

/**
 * Decodes the `exp` claim (in milliseconds since epoch) from a compact JWT without verifying its signature.
 */
export function decodeJwtExpMs(token: string | null | undefined): number | null {
  if (typeof token !== 'string' || !token)
    return null
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1])
    return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const json = atob(padded)
    const parsed = JSON.parse(json) as { exp?: unknown }
    return typeof parsed.exp === 'number' && Number.isFinite(parsed.exp)
      ? parsed.exp * 1000
      : null
  }
  catch {
    return null
  }
}

/**
 * Detects synthetic placeholder email addresses generated for phone-only accounts.
 */
export function isPlaceholderAuthEmail(email: string | null | undefined): boolean {
  if (typeof email !== 'string' || !email)
    return false
  const lower = email.trim().toLowerCase()
  return PLACEHOLDER_EMAIL_DOMAINS.some(suffix => lower.endsWith(suffix))
}

/**
 * Detects whether an OAuth callback error code is an expected silent prompt=none outcome.
 */
export function isSilentAuthError(error: string | null | undefined): error is AuthSilentErrorCode {
  return typeof error === 'string' && SILENT_AUTH_ERROR_SET.has(error)
}

/**
 * Checks whether the parent-domain auth hint cookie (`ylf_auth_hint=1`) is present.
 */
export function hasAuthHintCookie(
  cookieString: string | null | undefined = globalThis.document?.cookie,
  cookieName: string = YLF_AUTH_HINT_COOKIE,
): boolean {
  if (typeof cookieString !== 'string' || !cookieString || !cookieName)
    return false

  for (const segment of cookieString.split(';')) {
    const eqIndex = segment.indexOf('=')
    if (eqIndex <= 0)
      continue
    const name = segment.slice(0, eqIndex).trim()
    if (name !== cookieName)
      continue
    const value = segment.slice(eqIndex + 1).trim()
    if (value === '1')
      return true
  }

  return false
}

/**
 * Parses OAuth 2.1 / OIDC authorization callback query parameters (`code`, `state`, `iss`, `error`).
 * Returns `null` when the query string is not an authorization callback.
 */
export function parseAuthorizationCallback(search: string): AuthorizationCallbackResult | null {
  const normalizedSearch = typeof search === 'string'
    ? (search.startsWith('?') ? search.slice(1) : search)
    : ''
  const params = new URLSearchParams(normalizedSearch)

  for (const key of RESERVED_CALLBACK_KEYS) {
    if (params.getAll(key).length > 1) {
      return {
        ok: false,
        error: 'invalid_callback',
        errorDescription: `Duplicate query parameter: ${key}`,
      }
    }
  }

  const error = params.get('error')?.trim()
  const errorDescription = params.get('error_description')?.trim() || undefined
  const code = params.get('code')?.trim()
  const state = params.get('state')?.trim() || undefined
  const iss = params.get('iss')?.trim() || undefined

  if (!error && !code)
    return null

  if (error) {
    return {
      ok: false,
      error,
      ...(errorDescription ? { errorDescription } : {}),
      ...(state ? { state } : {}),
      ...(iss ? { iss } : {}),
    }
  }

  if (!state) {
    return {
      ok: false,
      error: 'missing_state',
      errorDescription: 'Authorization callback is missing required state parameter',
      ...(iss ? { iss } : {}),
    }
  }

  return {
    ok: true,
    code: code!,
    state,
    ...(iss ? { iss } : {}),
  }
}
