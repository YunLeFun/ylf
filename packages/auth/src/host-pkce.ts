import type { StartAuthLoginOptions } from './client'
import { startAuthLogin, YLF_AUTH_TRANSACTION_STORAGE_KEY } from './client'

const issuer = 'https://auth.yunle.fun/api/auth'
const key = 'ylf:host:callback'

interface WebsitePKCEConfig {
  clientId: string
  origin: string
  resource: string
}

const siteConfigs = new Map<string, WebsitePKCEConfig>([
  ['drive', { clientId: 'drive-web', origin: 'https://drive.yunle.fun', resource: 'https://drive.yunle.fun' }],
  ['cms', { clientId: 'cms-web', origin: 'https://cms.yunle.fun', resource: 'https://cms.yunle.fun' }],
  ['home', { clientId: 'home-web', origin: 'https://home.yunle.fun', resource: 'https://home.yunle.fun' }],
  ['resume', { clientId: 'web-resume-web', origin: 'https://resume.yunle.fun', resource: 'https://api.yunle.fun' }],
])

interface PKCEHost {
  canIUse: (method: string) => Promise<boolean>
  invoke: (method: string, params: { challenge: string, state: string }) => Promise<unknown>
}

export type WebsiteLoginResult
  = | { status: 'unsupported' }
    | { status: 'cancelled' }
    | { status: 'authorized', search: string, binding: string }

type EligibleOptions = Pick<StartAuthLoginOptions, 'clientId' | 'issuer' | 'prompt' | 'redirectUri' | 'resource'>

const PKCE_METHOD = 'authorizeWebsitePKCE'
const HEX_64_RE = /^[a-f0-9]{64}$/

function resolveEligibleHost(options: EligibleOptions): PKCEHost | null {
  if (typeof window === 'undefined')
    return null
  const host = (globalThis as typeof globalThis & { ylf?: PKCEHost }).ylf
  const site = window.location.hostname.split('.')[0]!
  const siteConfig = siteConfigs.get(site)
  if (!host?.invoke || !host.canIUse || options.prompt || options.issuer !== issuer
    || !siteConfig || options.clientId !== siteConfig.clientId
    || options.resource !== siteConfig.resource || window.location.origin !== siteConfig.origin
    || options.redirectUri !== `${siteConfig.origin}/auth/callback`) {
    return null
  }
  return host
}

function resolveHostStorage(
  provided?: Pick<Storage, 'getItem' | 'removeItem'>,
): Pick<Storage, 'getItem' | 'removeItem'> | undefined {
  if (provided)
    return provided
  try {
    return window.sessionStorage
  }
  catch {
    return undefined
  }
}

function clearOwnedTransaction(
  storage: Pick<Storage, 'getItem' | 'removeItem'> | undefined,
  storageKey: string,
  expectedState: string,
): void {
  if (!storage)
    return
  try {
    const raw = storage.getItem(storageKey)
    if (!raw)
      return
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && 'state' in parsed && parsed.state === expectedState)
      storage.removeItem(storageKey)
  }
  catch {
    // Do not wipe unrelated or newer transactions on read/parse failure.
  }
}

/** UI presentation check only; authorization-time calls must use `requestWebsiteLogin`. */
export async function canUseWebsiteLogin(options: EligibleOptions): Promise<boolean> {
  const host = resolveEligibleHost(options)
  if (!host)
    return false
  try {
    return await host.canIUse(PKCE_METHOD) === true
  }
  catch {
    return false
  }
}

/**
 * In-place native PKCE request that keeps the requesting document mounted.
 * Only `{ status: 'unsupported' }` permits automatic browser redirect fallback.
 */
export async function requestWebsiteLogin(options: StartAuthLoginOptions): Promise<WebsiteLoginResult> {
  const host = resolveEligibleHost(options)
  if (!host)
    return { status: 'unsupported' }

  let supported: boolean
  try {
    supported = await host.canIUse(PKCE_METHOD) === true
  }
  catch {
    throw new Error('authorization_failed')
  }
  if (!supported)
    return { status: 'unsupported' }

  const { url, state } = await startAuthLogin({ ...options, navigate: () => {} })
  const storageKey = options.storageKey ?? YLF_AUTH_TRANSACTION_STORAGE_KEY
  const storage = resolveHostStorage(options.storage)
  const challenge = new URL(url).searchParams.get('code_challenge')
  if (!challenge) {
    clearOwnedTransaction(storage, storageKey, state)
    throw new Error('authorization_failed')
  }

  const request = (): Promise<unknown> => host.invoke(PKCE_METHOD, { state, challenge })
  let result: unknown
  try {
    const first = await request()
    result = first === 'retry' ? await request() : first
  }
  catch {
    clearOwnedTransaction(storage, storageKey, state)
    throw new Error('authorization_failed')
  }
  if (result === 'cancelled') {
    clearOwnedTransaction(storage, storageKey, state)
    return { status: 'cancelled' }
  }
  if (!result || typeof result !== 'object' || !('state' in result) || result.state !== state
    || !('code' in result) || typeof result.code !== 'string' || !result.code || result.code.length > 2048
    || !('binding' in result) || typeof result.binding !== 'string' || !HEX_64_RE.test(result.binding)) {
    clearOwnedTransaction(storage, storageKey, state)
    throw new Error('authorization_failed')
  }

  const search = new URLSearchParams({ code: result.code, state, iss: issuer }).toString()
  return { status: 'authorized', search, binding: result.binding }
}

/** The requesting document keeps the verifier. A supported host owns the interaction until it settles. */
export async function startWebsiteLogin(options: StartAuthLoginOptions): Promise<void> {
  const result = await requestWebsiteLogin(options)
  if (result.status === 'unsupported') {
    await startAuthLogin(options)
    return
  }
  if (result.status === 'cancelled')
    throw new Error('authorization_cancelled')

  const params = new URLSearchParams(result.search)
  const code = params.get('code')!
  const state = params.get('state')!
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ state, code, binding: result.binding }))
  }
  catch {
    throw new Error('transaction_storage_unavailable')
  }
  window.location.replace(`/auth/callback#ylf=${state}`)
}

/** Relay only the tagged system-browser callback to the fixed, site-specific host session. */
export function receiveWebsiteLogin(): { search: string, binding?: string } | null {
  const { location, history } = window
  const params = new URLSearchParams(location.search)
  const state = params.get('state') ?? ''
  const site = location.hostname.split('.')[0]!
  const siteConfig = siteConfigs.get(site)
  if (!siteConfig || location.origin !== siteConfig.origin || location.pathname !== '/auth/callback')
    return { search: location.search }
  if (/^ylf_ios_[\w-]{43}$/.test(state)) {
    const code = params.get('code')
    const error = params.get('error')
    history.replaceState(null, '', location.pathname)
    if (params.get('iss') !== issuer || Boolean(code) === Boolean(error)
      || ['state', 'iss', 'code', 'error'].some(name => params.getAll(name).length > 1)) {
      throw new Error('invalid_callback')
    }
    const relay = new URLSearchParams({ state, iss: issuer })
    if (code)
      relay.set('code', code)
    else
      relay.set('error', error === 'access_denied' ? error : 'authorization_failed')
    location.replace(`yunlefun://${site}/oidc?${relay}`)
    return null
  }
  if (!location.hash.startsWith('#ylf='))
    return { search: location.search }
  const expected = location.hash.slice(5)
  history.replaceState(null, '', location.pathname)
  let storage: Storage
  let raw: string | null
  try {
    storage = window.sessionStorage
    raw = storage.getItem(key)
  }
  catch {
    throw new Error('transaction_storage_unavailable')
  }
  let result: { state: string, code: string, binding: string } | null = null
  try {
    result = JSON.parse(raw ?? 'null')
  }
  catch {
    // Discard corrupt data below, even when the callback was restored from history.
  }
  if (!result || typeof result.state !== 'string' || !/^[\w-]{43}$/.test(result.state)
    || typeof result.code !== 'string' || typeof result.binding !== 'string' || !HEX_64_RE.test(result.binding)) {
    try {
      storage.removeItem(key)
    }
    catch {
      // Preserve invalid_callback classification when cleanup also fails.
    }
    throw new Error('invalid_callback')
  }
  if (expected !== result.state)
    throw new Error('invalid_callback')
  try {
    storage.removeItem(key)
  }
  catch {
    throw new Error('transaction_storage_unavailable')
  }
  const search = new URLSearchParams({ code: result.code, state: expected, iss: issuer }).toString()
  return { search, binding: result.binding }
}

/** Check the account selected in the native panel before persisting a site session. */
export async function matchesWebsiteAccount(binding: unknown, code: unknown, subject: string): Promise<boolean> {
  if (binding === undefined)
    return true
  if (typeof binding !== 'string' || typeof code !== 'string')
    return false
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${code}:${subject}`))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('') === binding
}
