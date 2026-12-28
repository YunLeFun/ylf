import type { AuthPrompt, AuthScreenHint, BuildLogoutUrlOptions } from './protocol'
import {
  buildAuthorizationUrl,
  buildLogoutUrl,
  derivePkceChallenge,
  generateRandomBase64Url,
  isPkceVerifier,
  isSecureAuthUrl,
  normalizeIssuerUrl,
  normalizePrompt,
  normalizeScope,
  parseAuthorizationCallback,
  resolveAuthEndpoints,
  sanitizeReturnPath,
  YLF_AUTH_CALLBACK_QUERY_KEYS,
} from './protocol'

export const YLF_AUTH_TRANSACTION_STORAGE_KEY = 'ylf:auth:v1:transaction'

const DEFAULT_TRANSACTION_TTL_MS = 10 * 60_000
const DEFAULT_TOKEN_TIMEOUT_MS = 10_000

export type AuthFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>

export type AuthStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export class AuthTokenError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly description?: string,
  ) {
    super(description ? `${code}: ${description}` : code)
    this.name = 'AuthTokenError'
  }
}

export interface StartAuthLoginOptions {
  clientId: string
  redirectUri: string
  resource: string
  scope?: string | readonly string[]
  prompt?: AuthPrompt
  screenHint?: AuthScreenHint
  returnTo?: string
  blockedReturnPaths?: readonly string[]
  nonce?: string | boolean
  issuer?: string
  authorizationEndpoint?: string
  allowLocalhostHttp?: boolean
  storage?: AuthStorage
  storageKey?: string
  navigate?: (url: string) => void
  ttlMs?: number
  now?: () => number
}

export interface StartAuthLoginResult {
  url: string
  state: string
}

export interface ConsumeAuthCallbackOptions {
  search?: string
  scrubUrl?: boolean
  storage?: AuthStorage
  storageKey?: string
  expectedIssuer?: string
  requireIss?: boolean
  allowLocalhostHttp?: boolean
  now?: () => number
}

export type ConsumedAuthCallback
  = | {
    ok: true
    code: string
    issuer: string
    clientId: string
    redirectUri: string
    resource: string
    codeVerifier: string
    scope: string
    nonce?: string
    returnTo?: string
  }
  | {
    ok: false
    error: string
    errorDescription?: string
    silent?: boolean
    returnTo?: string
  }

export interface AuthTokenResponse {
  accessToken: string
  tokenType: string
  expiresIn?: number
  refreshToken?: string
  idToken?: string
  scope?: string
}

export interface ExchangeAuthCodeOptions {
  tokenEndpoint?: string
  allowLocalhostHttp?: boolean
  fetch?: AuthFetch
  timeoutMs?: number
}

export interface RefreshAuthTokenOptions {
  refreshToken: string
  clientId: string
  resource: string
  scope?: string | readonly string[]
  issuer?: string
  tokenEndpoint?: string
  allowLocalhostHttp?: boolean
  fetch?: AuthFetch
  timeoutMs?: number
}

export interface StartAuthLogoutOptions extends BuildLogoutUrlOptions {
  navigate?: (url: string) => void
}

export type CompleteAuthCallbackOptions = ConsumeAuthCallbackOptions & ExchangeAuthCodeOptions

export type CompleteAuthCallbackResult
  = | {
    ok: true
    tokens: AuthTokenResponse
    callback: Extract<ConsumedAuthCallback, { ok: true }>
  }
  | {
    ok: false
    error: string
    errorDescription?: string
    silent?: boolean
    returnTo?: string
  }

interface StoredAuthTransaction {
  v: 1
  issuer: string
  clientId: string
  redirectUri: string
  resource: string
  scope: string
  state: string
  codeVerifier: string
  nonce?: string
  silent?: boolean
  returnTo?: string
  createdAt: number
  expiresAt: number
}

function resolveBrowserStorage(provided?: AuthStorage): AuthStorage | null {
  if (provided)
    return provided
  try {
    return globalThis.window?.sessionStorage ?? null
  }
  catch {
    return null
  }
}

function scrubAuthCallbackUrl(): void {
  const win = globalThis.window
  if (!win?.location?.href || typeof win.history?.replaceState !== 'function')
    return

  try {
    const url = new URL(win.location.href)
    let modified = false
    for (const key of YLF_AUTH_CALLBACK_QUERY_KEYS) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key)
        modified = true
      }
    }
    if (modified) {
      const nextRelative = `${url.pathname}${url.search}${url.hash}`
      win.history.replaceState(win.history.state, '', nextRelative)
    }
  }
  catch {
    // Ignore history restrictions in sandboxed environments
  }
}

function parseStoredTransaction(raw: string | null): StoredAuthTransaction | null {
  if (!raw)
    return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAuthTransaction>
    if (
      parsed?.v !== 1
      || typeof parsed.issuer !== 'string'
      || typeof parsed.clientId !== 'string'
      || typeof parsed.redirectUri !== 'string'
      || typeof parsed.resource !== 'string'
      || typeof parsed.scope !== 'string'
      || typeof parsed.state !== 'string'
      || typeof parsed.codeVerifier !== 'string'
      || typeof parsed.createdAt !== 'number'
      || typeof parsed.expiresAt !== 'number'
      || !Number.isFinite(parsed.expiresAt)
      || (parsed.returnTo !== undefined && typeof parsed.returnTo !== 'string')
    ) {
      return null
    }
    return {
      ...(parsed as StoredAuthTransaction),
      ...(parsed.silent === true ? { silent: true } : {}),
      ...(typeof parsed.returnTo === 'string' ? { returnTo: sanitizeReturnPath(parsed.returnTo) } : {}),
    }
  }
  catch {
    return null
  }
}

async function postTokenRequest(
  tokenEndpoint: string,
  body: URLSearchParams,
  options: { fetch?: AuthFetch, timeoutMs?: number },
): Promise<AuthTokenResponse> {
  const fetcher = options.fetch ?? globalThis.fetch
  if (typeof fetcher !== 'function')
    throw new AuthTokenError(503, 'fetch_unavailable', 'Fetch API is unavailable in this runtime')

  const timeoutMs = options.timeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS
  let response: Response
  try {
    response = await fetcher(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
      body: body.toString(),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
  }
  catch (err) {
    throw new AuthTokenError(
      503,
      'token_request_failed',
      err instanceof Error ? err.message : 'Token request failed',
    )
  }

  let payload: Record<string, unknown> | null = null
  try {
    const text = await response.text()
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  }
  catch {
    throw new AuthTokenError(response.status, 'invalid_token_response', 'Token endpoint returned invalid JSON')
  }

  if (!response.ok) {
    const errorCode = typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error.trim()
      : 'token_exchange_failed'
    const errorDescription = typeof payload?.error_description === 'string' && payload.error_description.trim()
      ? payload.error_description.trim()
      : `Token endpoint responded with HTTP ${response.status}`
    throw new AuthTokenError(response.status, errorCode, errorDescription)
  }

  const accessToken = typeof payload?.access_token === 'string' ? payload.access_token.trim() : ''
  const tokenType = typeof payload?.token_type === 'string' ? payload.token_type.trim() : ''
  if (!accessToken || !tokenType)
    throw new AuthTokenError(502, 'invalid_token_response', 'Token endpoint response is missing access_token or token_type')

  const result: AuthTokenResponse = {
    accessToken,
    tokenType,
  }

  if (typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in))
    result.expiresIn = payload.expires_in
  if (typeof payload.refresh_token === 'string' && payload.refresh_token)
    result.refreshToken = payload.refresh_token
  if (typeof payload.id_token === 'string' && payload.id_token)
    result.idToken = payload.id_token
  if (typeof payload.scope === 'string' && payload.scope)
    result.scope = payload.scope

  return result
}

/**
 * Starts an OAuth 2.1 / OIDC Authorization Code + PKCE login flow.
 * Persists a single-use transaction in sessionStorage before navigating to the IdP.
 */
export async function startAuthLogin(options: StartAuthLoginOptions): Promise<StartAuthLoginResult> {
  const endpoints = resolveAuthEndpoints(options.issuer, {
    authorizationEndpoint: options.authorizationEndpoint,
    allowLocalhostHttp: options.allowLocalhostHttp,
  })

  const state = generateRandomBase64Url(32)
  const codeVerifier = generateRandomBase64Url(48)
  const codeChallenge = await derivePkceChallenge(codeVerifier)
  const scope = normalizeScope(options.scope)

  let nonce: string | undefined
  if (options.nonce === true) {
    nonce = generateRandomBase64Url(24)
  }
  else if (typeof options.nonce === 'string') {
    const trimmed = options.nonce.trim()
    if (!trimmed)
      throw new Error('Invalid nonce')
    nonce = trimmed
  }

  const url = buildAuthorizationUrl({
    clientId: options.clientId,
    redirectUri: options.redirectUri,
    resource: options.resource,
    scope,
    state,
    codeChallenge,
    nonce,
    prompt: options.prompt,
    screenHint: options.screenHint,
    issuer: endpoints.issuer,
    authorizationEndpoint: endpoints.authorizationEndpoint,
    allowLocalhostHttp: options.allowLocalhostHttp,
  })

  const storage = resolveBrowserStorage(options.storage)
  if (!storage)
    throw new Error('Browser sessionStorage is unavailable; cannot safely start auth transaction')

  const now = (options.now ?? Date.now)()
  const ttlMs = options.ttlMs ?? DEFAULT_TRANSACTION_TTL_MS
  if (!Number.isFinite(ttlMs) || ttlMs <= 0)
    throw new Error('ttlMs must be a positive number')

  const normalizedPrompt = options.prompt !== undefined ? normalizePrompt(options.prompt) : undefined
  const silent = normalizedPrompt === 'none'

  const returnTo = options.returnTo !== undefined
    ? sanitizeReturnPath(options.returnTo, {
        fallback: '/',
        blockedPaths: options.blockedReturnPaths,
      })
    : undefined

  const transaction: StoredAuthTransaction = {
    v: 1,
    issuer: endpoints.issuer,
    clientId: options.clientId.trim(),
    redirectUri: options.redirectUri.trim(),
    resource: options.resource.trim(),
    scope,
    state,
    codeVerifier,
    ...(nonce ? { nonce } : {}),
    ...(silent ? { silent: true } : {}),
    ...(returnTo !== undefined ? { returnTo } : {}),
    createdAt: now,
    expiresAt: now + ttlMs,
  }

  const storageKey = options.storageKey ?? YLF_AUTH_TRANSACTION_STORAGE_KEY
  try {
    storage.setItem(storageKey, JSON.stringify(transaction))
  }
  catch (err) {
    throw new Error(
      `Failed to persist auth transaction in sessionStorage: ${err instanceof Error ? err.message : String(err)}`,
    )
  }

  const navigate = options.navigate ?? ((targetUrl: string) => {
    const win = globalThis.window
    if (!win?.location?.assign)
      throw new Error('window.location.assign is unavailable in this environment')
    win.location.assign(targetUrl)
  })
  navigate(url)

  return { url, state }
}

/**
 * Consumes an OIDC authorization callback on return to the application.
 * Scrubs callback params, consumes the matching transaction once, and validates TTL and RFC 9207 iss.
 */
export function consumeAuthCallback(options: ConsumeAuthCallbackOptions = {}): ConsumedAuthCallback | null {
  const search = options.search ?? globalThis.window?.location?.search ?? ''
  const parsed = parseAuthorizationCallback(search)
  if (!parsed)
    return null

  if (options.scrubUrl !== false)
    scrubAuthCallbackUrl()

  const storage = resolveBrowserStorage(options.storage)
  if (!storage) {
    return {
      ok: false,
      error: 'transaction_storage_unavailable',
      errorDescription: 'Browser sessionStorage is unavailable',
    }
  }
  const storageKey = options.storageKey ?? YLF_AUTH_TRANSACTION_STORAGE_KEY
  const now = (options.now ?? Date.now)()
  let transaction: StoredAuthTransaction | null
  try {
    const raw = storage.getItem(storageKey)
    transaction = parseStoredTransaction(raw)
    // A delayed callback (including cancellation) must not discard a newer login.
    // Consume a match synchronously, before any code exchange or error handling.
    if (raw !== null && (!transaction || now > transaction.expiresAt || parsed.state === transaction.state))
      storage.removeItem(storageKey)
  }
  catch {
    return {
      ok: false,
      error: 'transaction_storage_unavailable',
      errorDescription: 'Cannot read or consume the auth transaction',
    }
  }

  if (!parsed.ok) {
    const trustedTransaction = transaction
      && now <= transaction.expiresAt
      && parsed.state !== undefined
      && parsed.state === transaction.state
      ? transaction
      : null
    return {
      ok: false,
      error: parsed.error,
      ...(parsed.errorDescription ? { errorDescription: parsed.errorDescription } : {}),
      ...(trustedTransaction?.silent ? { silent: true } : {}),
      ...(trustedTransaction?.returnTo ? { returnTo: trustedTransaction.returnTo } : {}),
    }
  }

  if (!transaction) {
    return {
      ok: false,
      error: 'missing_transaction',
      errorDescription: 'Auth transaction was not found or already consumed',
    }
  }

  if (parsed.state !== transaction.state) {
    return {
      ok: false,
      error: 'state_mismatch',
      errorDescription: 'Authorization callback state does not match stored transaction',
    }
  }

  if (now > transaction.expiresAt) {
    return {
      ok: false,
      error: 'transaction_expired',
      errorDescription: 'Auth transaction has expired; please sign in again',
    }
  }

  const security = { allowLocalhostHttp: options.allowLocalhostHttp }
  const expectedIssuer = normalizeIssuerUrl(options.expectedIssuer ?? transaction.issuer, security)

  if (parsed.iss !== undefined) {
    let normalizedCallbackIssuer: string
    try {
      normalizedCallbackIssuer = normalizeIssuerUrl(parsed.iss, security)
    }
    catch {
      return {
        ok: false,
        error: 'issuer_mismatch',
        errorDescription: 'Authorization callback returned an invalid issuer',
      }
    }

    if (normalizedCallbackIssuer !== expectedIssuer) {
      return {
        ok: false,
        error: 'issuer_mismatch',
        errorDescription: 'Authorization callback issuer does not match expected issuer',
      }
    }
  }
  else if (options.requireIss !== false) {
    return {
      ok: false,
      error: 'missing_issuer',
      errorDescription: 'Authorization callback is missing RFC 9207 iss parameter',
    }
  }

  return {
    ok: true,
    code: parsed.code,
    issuer: transaction.issuer,
    clientId: transaction.clientId,
    redirectUri: transaction.redirectUri,
    resource: transaction.resource,
    codeVerifier: transaction.codeVerifier,
    scope: transaction.scope,
    ...(transaction.nonce ? { nonce: transaction.nonce } : {}),
    ...(transaction.returnTo ? { returnTo: transaction.returnTo } : {}),
  }
}

/**
 * Initiates RP-initiated logout via `auth.yunle.fun/logout`.
 */
export function startAuthLogout(options: StartAuthLogoutOptions): string {
  const url = buildLogoutUrl(options)
  const navigate = options.navigate ?? ((targetUrl: string) => {
    const win = globalThis.window
    if (!win?.location?.assign)
      throw new Error('window.location.assign is unavailable in this environment')
    win.location.assign(targetUrl)
  })
  navigate(url)
  return url
}

/**
 * Exchanges an authorization code + PKCE verifier at the OIDC token endpoint.
 */
export async function exchangeAuthCode(
  callback: Pick<
    Extract<ConsumedAuthCallback, { ok: true }>,
    'code' | 'clientId' | 'redirectUri' | 'resource' | 'codeVerifier' | 'issuer'
  >,
  options: ExchangeAuthCodeOptions = {},
): Promise<AuthTokenResponse> {
  if (!isPkceVerifier(callback.codeVerifier))
    throw new AuthTokenError(400, 'invalid_code_verifier', 'Invalid PKCE code_verifier')

  const endpoints = resolveAuthEndpoints(callback.issuer, {
    tokenEndpoint: options.tokenEndpoint,
    allowLocalhostHttp: options.allowLocalhostHttp,
  })

  if (!isSecureAuthUrl(callback.redirectUri, { allowLocalhostHttp: options.allowLocalhostHttp }))
    throw new AuthTokenError(400, 'invalid_redirect_uri', 'Invalid redirectUri')

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: callback.code,
    client_id: callback.clientId,
    redirect_uri: callback.redirectUri,
    resource: callback.resource,
    code_verifier: callback.codeVerifier,
  })

  return postTokenRequest(endpoints.tokenEndpoint, body, options)
}

/**
 * Refreshes an OAuth 2.1 access token using a refresh_token grant.
 */
export async function refreshAuthToken(options: RefreshAuthTokenOptions): Promise<AuthTokenResponse> {
  const refreshToken = typeof options.refreshToken === 'string' ? options.refreshToken.trim() : ''
  const clientId = typeof options.clientId === 'string' ? options.clientId.trim() : ''
  const resource = typeof options.resource === 'string' ? options.resource.trim() : ''

  if (!refreshToken || !clientId || !resource)
    throw new AuthTokenError(400, 'invalid_request', 'refreshToken, clientId, and resource are required')

  const endpoints = resolveAuthEndpoints(options.issuer, {
    tokenEndpoint: options.tokenEndpoint,
    allowLocalhostHttp: options.allowLocalhostHttp,
  })

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    resource,
  })

  if (options.scope !== undefined)
    body.set('scope', normalizeScope(options.scope))

  return postTokenRequest(endpoints.tokenEndpoint, body, options)
}

/**
 * Convenience helper that consumes an auth callback and exchanges the code for tokens in one step.
 */
export async function completeAuthCallback(
  options: CompleteAuthCallbackOptions = {},
): Promise<CompleteAuthCallbackResult | null> {
  const callback = consumeAuthCallback(options)
  if (!callback)
    return null
  if (!callback.ok)
    return callback

  const tokens = await exchangeAuthCode(callback, options)
  return {
    ok: true,
    tokens,
    callback,
  }
}

export {
  AuthVerificationError,
  extractBearerToken,
  fetchUserInfo,
} from './userinfo'
export type {
  AuthVerificationErrorCode,
  FetchUserInfoOptions,
  VerifiedUserInfo,
} from './userinfo'
