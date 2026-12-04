export const YLF_AUTH_ISSUER = 'https://auth.yunle.fun/api/auth'
export const YLF_AUTH_AUTHORIZE_ENDPOINT = 'https://auth.yunle.fun/api/auth/oauth2/authorize'
export const YLF_AUTH_TOKEN_ENDPOINT = 'https://auth.yunle.fun/api/auth/oauth2/token'
export const YLF_AUTH_JWKS_URI = 'https://auth.yunle.fun/api/auth/jwks'
export const YLF_AUTH_USERINFO_ENDPOINT = 'https://auth.yunle.fun/api/auth/oauth2/userinfo'

export const YLF_AUTH_CALLBACK_QUERY_KEYS = [
  'code',
  'state',
  'iss',
  'error',
  'error_description',
  'session_state',
] as const

export type AuthPromptToken = 'login' | 'consent' | 'select_account'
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
  issuer?: string
  authorizationEndpoint?: string
  allowLocalhostHttp?: boolean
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
const VALID_PROMPTS = new Set<AuthPromptToken>(['login', 'consent', 'select_account'])
const RESERVED_CALLBACK_KEYS = ['code', 'state', 'iss', 'error', 'error_description'] as const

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

  if (options.prompt !== undefined)
    url.searchParams.set('prompt', normalizePrompt(options.prompt))

  return url.toString()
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
