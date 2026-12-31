import type {
  AuthFetch,
  AuthStorage,
  AuthTokenResponse,
  CompleteAuthCallbackOptions,
  ConsumedAuthCallback,
  StartAuthLoginResult,
} from './client'
import type { AuthPrompt, AuthScreenHint } from './protocol'
import type { FetchUserInfoOptions, VerifiedUserInfo } from './userinfo'
import {
  AuthTokenError,
  completeAuthCallback,
  refreshAuthToken,
  startAuthLogin,
  startAuthLogout,
} from './client'
import { computeExpiresAt } from './expiry'
import {
  hasAuthHintCookie,
  normalizePrompt,
  parseAuthorizationCallback,
  sanitizeReturnPath,
  YLF_AUTH_HINT_COOKIE,
  YLF_AUTH_ISSUER,
  YLF_PLATFORM_API_RESOURCE,
} from './protocol'
import { AuthVerificationError, fetchUserInfo } from './userinfo'

const DEFAULT_SCOPE = 'openid profile email offline_access'
const DEFAULT_REFRESH_LEEWAY_MS = 60_000
const DEFAULT_EXPIRES_IN_SECONDS = 3_600

export interface StoredAuthSession {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export type BrowserAutoLoginMode = 'off' | 'hint'

export interface TrySilentLoginOptions {
  returnTo?: string
  force?: boolean
}

export interface BrowserAuthClientOptions {
  clientId: string
  resource?: string
  issuer?: string
  authorizationEndpoint?: string
  tokenEndpoint?: string
  userinfoEndpoint?: string
  logoutEndpoint?: string
  redirectUri?: string | (() => string)
  postLogoutRedirectUri?: string | (() => string)
  scope?: string | readonly string[]
  storage?: AuthStorage | null
  storageKey?: string
  transactionStorage?: AuthStorage
  transactionStorageKey?: string
  autoLogin?: BrowserAutoLoginMode
  /** Opt in to one fresh, hint-gated attempt after leaving an interrupted callback route. */
  recoverInterruptedLogin?: boolean
  authHintCookieName?: string
  autoLoginAttemptStorage?: AuthStorage
  autoLoginAttemptStorageKey?: string
  readCookie?: () => string
  refreshLeewayMs?: number
  defaultExpiresInSeconds?: number
  blockedReturnPaths?: readonly string[]
  stripPlaceholderEmail?: boolean
  allowLocalhostHttp?: boolean
  fetch?: AuthFetch
  navigate?: (url: string) => void
  now?: () => number
  onRefresh?: (current: StoredAuthSession | null) => Promise<StoredAuthSession | null>
  onChange?: (session: StoredAuthSession | null) => void
}

export interface BrowserLoginOptions {
  returnTo?: string
  prompt?: AuthPrompt
  screenHint?: AuthScreenHint
  scope?: string | readonly string[]
  nonce?: string | boolean
}

export interface BrowserLogoutOptions {
  postLogoutRedirectUri?: string
  localOnly?: boolean
}

export type CompleteBrowserCallbackResult
  = | {
    ok: true
    session: StoredAuthSession
    tokens: AuthTokenResponse
    returnTo: string
    callback: Extract<ConsumedAuthCallback, { ok: true }>
  }
  | {
    ok: false
    error: string
    errorDescription?: string
    silent?: boolean
    /** A fresh navigation was started. Do not show an error or start a second login. */
    recoveryStarted?: true
    returnTo?: string
  }

export interface BrowserAuthClient {
  getSession: () => StoredAuthSession | null
  setSession: (next: StoredAuthSession | null) => void
  clearSession: () => void
  getAccessToken: (options?: { forceRefresh?: boolean }) => Promise<string | null>
  login: (options?: BrowserLoginOptions) => Promise<StartAuthLoginResult>
  trySilentLogin: (options?: TrySilentLoginOptions) => Promise<StartAuthLoginResult | null>
  completeCallback: (options?: CompleteAuthCallbackOptions) => Promise<CompleteBrowserCallbackResult | null>
  fetchUserInfo: (options?: FetchUserInfoOptions) => Promise<VerifiedUserInfo | null>
  logout: (options?: BrowserLogoutOptions) => string | null
}

function normalizeSession(value: unknown): StoredAuthSession | null {
  if (!value || typeof value !== 'object')
    return null
  const record = value as Partial<StoredAuthSession>
  const accessToken = typeof record.accessToken === 'string' ? record.accessToken.trim() : ''
  const refreshToken = typeof record.refreshToken === 'string' ? record.refreshToken : ''
  const expiresAt = record.expiresAt
  if (!accessToken || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt))
    return null
  return {
    accessToken,
    refreshToken,
    expiresAt,
  }
}

function readStoredSession(storage: AuthStorage | null | undefined, storageKey: string): StoredAuthSession | null {
  if (!storage)
    return null
  try {
    const raw = storage.getItem(storageKey)
    if (!raw)
      return null
    return normalizeSession(JSON.parse(raw) as unknown)
  }
  catch {
    return null
  }
}

function writeStoredSession(
  storage: AuthStorage | null | undefined,
  storageKey: string,
  session: StoredAuthSession | null,
): void {
  if (!storage)
    return
  try {
    if (session)
      storage.setItem(storageKey, JSON.stringify(session))
    else
      storage.removeItem(storageKey)
  }
  catch {
    // Ignore storage write restrictions; memory session remains authoritative for the tab.
  }
}

function currentBrowserReturnPath(): string {
  const loc = globalThis.window?.location
  if (!loc || typeof loc.pathname !== 'string')
    return '/'
  return `${loc.pathname}${loc.search ?? ''}${loc.hash ?? ''}`
}

function resolveDefaultOriginUrl(path: string): string {
  const origin = globalThis.window?.location?.origin
  if (!origin)
    throw new Error(`Unable to resolve ${path} without window.location.origin; provide an explicit URI`)
  return new URL(path, origin).toString()
}

function resolveStringOrFactory(
  value: string | (() => string) | undefined,
  fallbackPath: string,
): string {
  if (typeof value === 'function')
    return value()
  if (typeof value === 'string' && value.trim())
    return value.trim()
  return resolveDefaultOriginUrl(fallbackPath)
}

function extractCallbackPathname(redirectUri: string): string | null {
  try {
    return new URL(redirectUri).pathname
  }
  catch {
    return null
  }
}

function normalizeRoutePathname(pathname: string): string {
  if (pathname === '/')
    return '/'
  return pathname.replace(/\/+$/, '') || '/'
}

/**
 * Creates a framework-agnostic browser OIDC session client managing tokens,
 * pre-expiry refresh deduplication, returnTo sanitization, userinfo, and logout.
 */
export function createBrowserAuthClient(options: BrowserAuthClientOptions): BrowserAuthClient {
  const clientId = typeof options.clientId === 'string' ? options.clientId.trim() : ''
  if (!clientId)
    throw new Error('clientId is required')

  const resource = options.resource?.trim() || YLF_PLATFORM_API_RESOURCE
  const issuer = options.issuer ?? YLF_AUTH_ISSUER
  const defaultScope = options.scope ?? DEFAULT_SCOPE
  const storage = options.storage ?? null
  const storageKey = options.storageKey?.trim() || `ylf:auth:v1:session:${clientId}`
  const autoLogin = options.autoLogin ?? 'off'
  const authHintCookieName = options.authHintCookieName?.trim() || YLF_AUTH_HINT_COOKIE
  const attemptKey = options.autoLoginAttemptStorageKey?.trim() || `ylf:auth:v1:auto-login:${clientId}`
  const refreshLeewayMs = options.refreshLeewayMs ?? DEFAULT_REFRESH_LEEWAY_MS
  const defaultExpiresInSeconds = options.defaultExpiresInSeconds ?? DEFAULT_EXPIRES_IN_SECONDS
  const now = options.now ?? Date.now

  let hydrated = false
  let memorySession: StoredAuthSession | null = null
  let sessionEpoch = 0
  let inflightRefresh: Promise<string | null> | null = null

  function resolveAttemptStorage(): AuthStorage | null {
    if (options.autoLoginAttemptStorage)
      return options.autoLoginAttemptStorage
    if (options.transactionStorage)
      return options.transactionStorage
    try {
      return globalThis.window?.sessionStorage ?? null
    }
    catch {
      return null
    }
  }

  function readAttemptFlag(): string | null {
    const attemptStorage = resolveAttemptStorage()
    if (!attemptStorage)
      return null
    try {
      return attemptStorage.getItem(attemptKey)
    }
    catch {
      return null
    }
  }

  function writeAttemptFlag(value: 'attempted' | 'logged_out'): void {
    const attemptStorage = resolveAttemptStorage()
    if (!attemptStorage)
      return
    try {
      attemptStorage.setItem(attemptKey, value)
    }
    catch {
      // Ignore storage write restrictions
    }
  }

  function clearAttemptFlag(): void {
    const attemptStorage = resolveAttemptStorage()
    if (!attemptStorage)
      return
    try {
      attemptStorage.removeItem(attemptKey)
    }
    catch {
      // Ignore storage removal restrictions
    }
  }

  function tryResolveRedirectUri(): string | undefined {
    try {
      return resolveStringOrFactory(options.redirectUri, '/auth/callback')
    }
    catch {
      return undefined
    }
  }

  function isOnCallbackRoute(): boolean {
    const pathname = globalThis.window?.location?.pathname
    if (typeof pathname !== 'string' || !pathname)
      return false
    const callbackPath = extractCallbackPathname(tryResolveRedirectUri() ?? '') ?? '/auth/callback'
    return normalizeRoutePathname(pathname) === normalizeRoutePathname(callbackPath)
  }

  function ensureHydrated(): StoredAuthSession | null {
    if (!hydrated) {
      hydrated = true
      memorySession = readStoredSession(storage, storageKey)
    }
    return memorySession ? { ...memorySession } : null
  }

  function getSession(): StoredAuthSession | null {
    return ensureHydrated()
  }

  function setSession(next: StoredAuthSession | null): void {
    hydrated = true
    sessionEpoch += 1
    memorySession = normalizeSession(next)
    writeStoredSession(storage, storageKey, memorySession)
    options.onChange?.(memorySession ? { ...memorySession } : null)
  }

  function clearSession(): void {
    inflightRefresh = null
    setSession(null)
  }

  function resolveBlockedPaths(redirectUri?: string): string[] {
    const blocked = [...(options.blockedReturnPaths ?? [])]
    if (redirectUri) {
      const callbackPath = extractCallbackPathname(redirectUri)
      if (callbackPath)
        blocked.push(callbackPath)
    }
    return blocked
  }

  async function runRefresh(current: StoredAuthSession | null, forceRefresh: boolean): Promise<string | null> {
    if (inflightRefresh)
      return inflightRefresh

    const startEpoch = sessionEpoch
    let currentTask: Promise<string | null> | null = null
    const task = (async () => {
      try {
        let next: StoredAuthSession | null = null
        if (options.onRefresh) {
          next = normalizeSession(await options.onRefresh(current ? { ...current } : null))
        }
        else {
          if (!current?.refreshToken) {
            if (current && now() < current.expiresAt && !forceRefresh)
              return current.accessToken
            if (sessionEpoch === startEpoch)
              clearSession()
            return null
          }
          const refreshed = await refreshAuthToken({
            refreshToken: current.refreshToken,
            clientId,
            resource,
            issuer,
            tokenEndpoint: options.tokenEndpoint,
            allowLocalhostHttp: options.allowLocalhostHttp,
            fetch: options.fetch,
          })
          next = {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken || current.refreshToken,
            expiresAt: computeExpiresAt(refreshed, now(), defaultExpiresInSeconds),
          }
        }

        if (sessionEpoch !== startEpoch)
          return null
        if (!next?.accessToken) {
          clearSession()
          return null
        }

        setSession(next)
        return next.accessToken
      }
      catch (err) {
        if (sessionEpoch !== startEpoch)
          return null
        if (err instanceof AuthTokenError) {
          const isTerminal = err.statusCode === 401
            || err.statusCode === 403
            || (err.statusCode === 400 && (
              err.code === 'invalid_grant'
              || err.code === 'invalid_token'
              || err.code === 'unauthorized_client'
              || err.code === 'invalid_client'
            ))
          if (isTerminal) {
            clearSession()
            return null
          }
        }
        if (current && now() < current.expiresAt)
          return current.accessToken
        // Retain the refresh credential across transient outages, network failures, and non-terminal 400 errors; never return an expired token.
        if (current?.refreshToken)
          return null
        clearSession()
        return null
      }
      finally {
        if (inflightRefresh === currentTask)
          inflightRefresh = null
      }
    })()

    currentTask = task
    inflightRefresh = task
    return task
  }

  async function getAccessToken(tokenOptions: { forceRefresh?: boolean } = {}): Promise<string | null> {
    const forceRefresh = tokenOptions.forceRefresh === true
    const current = getSession()
    if (!current?.accessToken) {
      if (forceRefresh && options.onRefresh)
        return runRefresh(null, true)
      return null
    }

    if (!forceRefresh && now() < current.expiresAt - refreshLeewayMs)
      return current.accessToken

    return runRefresh(current, forceRefresh)
  }

  async function login(loginOptions: BrowserLoginOptions = {}): Promise<StartAuthLoginResult> {
    const redirectUri = resolveStringOrFactory(options.redirectUri, '/auth/callback')
    const blockedReturnPaths = resolveBlockedPaths(redirectUri)
    const rawReturnTo = loginOptions.returnTo ?? currentBrowserReturnPath()
    const returnTo = sanitizeReturnPath(rawReturnTo, {
      fallback: '/',
      blockedPaths: blockedReturnPaths,
    })

    const normalizedPrompt = loginOptions.prompt !== undefined
      ? normalizePrompt(loginOptions.prompt)
      : undefined
    if (normalizedPrompt !== 'none')
      clearAttemptFlag()

    return startAuthLogin({
      clientId,
      redirectUri,
      resource,
      scope: loginOptions.scope ?? defaultScope,
      prompt: loginOptions.prompt,
      screenHint: loginOptions.screenHint,
      returnTo,
      blockedReturnPaths,
      nonce: loginOptions.nonce,
      issuer,
      authorizationEndpoint: options.authorizationEndpoint,
      allowLocalhostHttp: options.allowLocalhostHttp,
      storage: options.transactionStorage,
      storageKey: options.transactionStorageKey,
      navigate: options.navigate,
      now: options.now,
    })
  }

  async function trySilentLogin(silentOptions: TrySilentLoginOptions = {}): Promise<StartAuthLoginResult | null> {
    if (getSession()?.accessToken)
      return null
    if (isOnCallbackRoute())
      return null

    if (silentOptions.force !== true) {
      if (autoLogin !== 'hint')
        return null
      try {
        const cookieString = options.readCookie
          ? options.readCookie()
          : (globalThis.document?.cookie ?? '')
        if (!hasAuthHintCookie(cookieString, authHintCookieName))
          return null
      }
      catch {
        return null
      }
      if (readAttemptFlag())
        return null
    }

    writeAttemptFlag('attempted')
    // Without durable loop prevention a silent callback can immediately
    // send a restricted browser back to the issuer.
    if (silentOptions.force !== true && readAttemptFlag() !== 'attempted')
      return null
    return login({
      prompt: 'none',
      returnTo: silentOptions.returnTo,
    })
  }

  // A browser that discards sessionStorage during the trip to the issuer
  // also loses the per-tab attempt marker. Persist only a short cooldown.
  const recoveryKey = `ylf:auth:v1:recovery:${clientId}`
  function clearRecovery() {
    if (!options.recoverInterruptedLogin)
      return
    try {
      globalThis.window?.localStorage.removeItem(recoveryKey)
    }
    catch {
      // A storage failure must not invalidate a successful sign-in.
    }
  }

  async function recoverInterruptedLogin(search: string, error: string): Promise<boolean> {
    if (error !== 'missing_transaction' && error !== 'transaction_expired')
      return false
    const parsed = parseAuthorizationCallback(search)
    // Never treat an error string, a foreign issuer or a missing issuer as
    // evidence that a previously started login can be retried.
    if (!parsed?.ok || parsed.iss !== issuer)
      return false

    try {
      const durable = globalThis.window?.localStorage
      if (!durable)
        return false
      const previous = Number(durable.getItem(recoveryKey))
      const time = now()
      if (previous > 0 && time - previous < 60_000)
        return false
      durable.setItem(recoveryKey, String(time))
      if (durable.getItem(recoveryKey) !== String(time))
        return false
    }
    catch {
      return false
    }

    if (await trySilentLogin({ returnTo: '/' }))
      return true
    clearRecovery()
    return false
  }

  let callbacksInProgress = 0
  async function completeCallback(
    callbackOptions: CompleteAuthCallbackOptions = {},
  ): Promise<CompleteBrowserCallbackResult | null> {
    const mayRecover = options.recoverInterruptedLogin === true && autoLogin === 'hint' && callbacksInProgress === 0
    callbacksInProgress++
    try {
      return await handleCallback(callbackOptions, mayRecover)
    }
    finally {
      callbacksInProgress--
    }
  }

  async function handleCallback(
    callbackOptions: CompleteAuthCallbackOptions,
    mayRecover: boolean,
  ): Promise<CompleteBrowserCallbackResult | null> {
    const search = callbackOptions.search ?? globalThis.window?.location?.search ?? ''
    const result = await completeAuthCallback({
      expectedIssuer: issuer,
      tokenEndpoint: options.tokenEndpoint,
      allowLocalhostHttp: options.allowLocalhostHttp,
      storage: options.transactionStorage,
      storageKey: options.transactionStorageKey,
      fetch: options.fetch,
      now: options.now,
      ...callbackOptions,
    })
    if (!result)
      return null
    if (!result.ok) {
      if (mayRecover && await recoverInterruptedLogin(search, result.error))
        return { ok: false, error: result.error, recoveryStarted: true }
      if (result.silent)
        clearRecovery()
      const blockedReturnPaths = resolveBlockedPaths(tryResolveRedirectUri())
      const returnTo = result.returnTo !== undefined
        ? sanitizeReturnPath(result.returnTo, {
            fallback: '/',
            blockedPaths: blockedReturnPaths,
          })
        : undefined
      return {
        ok: false,
        error: result.error,
        ...(result.errorDescription ? { errorDescription: result.errorDescription } : {}),
        ...(result.silent ? { silent: true } : {}),
        ...(returnTo !== undefined ? { returnTo } : {}),
      }
    }

    clearRecovery()
    clearAttemptFlag()
    const session: StoredAuthSession = {
      accessToken: result.tokens.accessToken,
      refreshToken: result.tokens.refreshToken ?? '',
      expiresAt: computeExpiresAt(result.tokens, now(), defaultExpiresInSeconds),
    }
    setSession(session)

    const blockedReturnPaths = resolveBlockedPaths(result.callback.redirectUri)
    const returnTo = sanitizeReturnPath(result.callback.returnTo, {
      fallback: '/',
      blockedPaths: blockedReturnPaths,
    })

    return {
      ok: true,
      session,
      tokens: result.tokens,
      returnTo,
      callback: result.callback,
    }
  }

  async function fetchCurrentUserInfo(
    userInfoOptions: FetchUserInfoOptions = {},
  ): Promise<VerifiedUserInfo | null> {
    const token = await getAccessToken()
    if (!token)
      return null

    try {
      return await fetchUserInfo(token, {
        issuer,
        userinfoEndpoint: options.userinfoEndpoint,
        allowLocalhostHttp: options.allowLocalhostHttp,
        fetch: options.fetch,
        stripPlaceholderEmail: options.stripPlaceholderEmail ?? true,
        ...userInfoOptions,
      })
    }
    catch (err) {
      if (err instanceof AuthVerificationError && err.statusCode === 401) {
        clearSession()
        return null
      }
      throw err
    }
  }

  function logout(logoutOptions: BrowserLogoutOptions = {}): string | null {
    writeAttemptFlag('logged_out')
    clearSession()
    if (logoutOptions.localOnly === true)
      return null

    const postLogoutRedirectUri = logoutOptions.postLogoutRedirectUri
      ?? resolveStringOrFactory(options.postLogoutRedirectUri, '/')

    return startAuthLogout({
      clientId,
      postLogoutRedirectUri,
      issuer,
      logoutEndpoint: options.logoutEndpoint,
      allowLocalhostHttp: options.allowLocalhostHttp,
      navigate: options.navigate,
    })
  }

  return {
    getSession,
    setSession,
    clearSession,
    getAccessToken,
    login,
    trySilentLogin,
    completeCallback,
    fetchUserInfo: fetchCurrentUserInfo,
    logout,
  }
}
