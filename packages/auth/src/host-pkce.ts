import type { StartAuthLoginOptions } from './client'
import { startAuthLogin } from './client'

const issuer = 'https://auth.yunle.fun/api/auth'
const key = 'ylf:host:callback'
const sites = new Set(['drive', 'cms', 'home'])

interface PKCEHost {
  canIUse: (method: string) => Promise<boolean>
  invoke: (method: string, params: { challenge: string, state: string }) => Promise<unknown>
}

/** The requesting document keeps the verifier. A supported host owns the interaction until it settles. */
export async function startWebsiteLogin(options: StartAuthLoginOptions): Promise<void> {
  const host = (globalThis as typeof globalThis & { ylf?: PKCEHost }).ylf
  const site = typeof window === 'undefined' ? '' : window.location.hostname.split('.')[0]!
  const method = 'authorizeWebsitePKCE'
  if (!host?.invoke || !host.canIUse || options.prompt || options.issuer !== issuer
    || !sites.has(site) || options.clientId !== `${site}-web`
    || options.resource !== `https://${site}.yunle.fun` || window.location.origin !== options.resource
    || options.redirectUri !== `${options.resource}/auth/callback` || !await host.canIUse(method)) {
    await startAuthLogin(options)
    return
  }
  const { url, state } = await startAuthLogin({ ...options, navigate: () => {} })
  const challenge = new URL(url).searchParams.get('code_challenge')!
  const request = (): Promise<unknown> => host.invoke(method, { state, challenge })
  const first = await request()
  const result = first === 'retry' ? await request() : first
  if (result === 'cancelled')
    throw new Error('authorization_cancelled')
  if (!result || typeof result !== 'object' || !('state' in result) || result.state !== state
    || !('code' in result) || typeof result.code !== 'string' || !result.code || result.code.length > 2048
    || !('binding' in result) || typeof result.binding !== 'string' || !/^[a-f0-9]{64}$/.test(result.binding)) {
    throw new Error('authorization_failed')
  }

  window.sessionStorage.setItem(key, JSON.stringify({ state, code: result.code, binding: result.binding }))
  window.location.replace(`/auth/callback#ylf=${state}`)
}

/** Relay only the tagged system-browser callback to the fixed, site-specific host session. */
export function receiveWebsiteLogin(): { search: string, binding?: string } | null {
  const { location, history, sessionStorage } = window
  const params = new URLSearchParams(location.search)
  const state = params.get('state') ?? ''
  const site = location.hostname.split('.')[0]!
  if (!sites.has(site) || location.origin !== `https://${site}.yunle.fun` || location.pathname !== '/auth/callback')
    return { search: location.search }
  if (/^ylf_ios_[\w-]{43}$/.test(state)) {
    const code = params.get('code')
    const error = params.get('error')
    if (params.get('iss') !== issuer || Boolean(code) === Boolean(error)
      || ['state', 'iss', 'code', 'error'].some(name => params.getAll(name).length > 1)) {
      throw new Error('invalid_callback')
    }
    const relay = new URLSearchParams({ state, iss: issuer })
    if (code)
      relay.set('code', code)
    else
      relay.set('error', error === 'access_denied' ? error : 'authorization_failed')
    history.replaceState(null, '', location.pathname)
    location.replace(`yunlefun://${site}/oidc?${relay}`)
    return null
  }
  if (!location.hash.startsWith('#ylf='))
    return { search: location.search }
  const expected = location.hash.slice(5)
  history.replaceState(null, '', location.pathname)
  const raw = sessionStorage.getItem(key)
  let result: { state: string, code: string, binding: string } | null = null
  try {
    result = JSON.parse(raw ?? 'null')
  }
  catch {
    // Discard corrupt data below, even when the callback was restored from history.
  }
  if (!result || typeof result.state !== 'string' || !/^[\w-]{43}$/.test(result.state)
    || typeof result.code !== 'string' || typeof result.binding !== 'string' || !/^[a-f0-9]{64}$/.test(result.binding)) {
    sessionStorage.removeItem(key)
    throw new Error('invalid_callback')
  }
  if (expected !== result.state)
    throw new Error('invalid_callback')
  sessionStorage.removeItem(key)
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
