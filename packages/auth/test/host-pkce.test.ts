import { afterEach, expect, it, vi } from 'vitest'
import { consumeAuthCallback, YLF_AUTH_TRANSACTION_STORAGE_KEY } from '../src/client'
import {
  canUseWebsiteLogin,
  matchesWebsiteAccount,
  receiveWebsiteLogin,
  requestWebsiteLogin,
  startWebsiteLogin,
} from '../src/host'

afterEach(() => vi.unstubAllGlobals())

const issuer = 'https://auth.yunle.fun/api/auth'

function setup(app: string) {
  const origin = `https://${app}.yunle.fun`
  const data = new Map<string, string>()
  const replace = vi.fn()
  const replaceState = vi.fn()
  const assign = vi.fn()
  const location = { origin, hostname: `${app}.yunle.fun`, pathname: '/', search: '', hash: '', replace, assign }
  const sessionStorage = {
    setItem: (k: string, v: string) => data.set(k, v),
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => data.delete(k),
  }
  vi.stubGlobal('window', {
    location,
    history: { replaceState },
    sessionStorage,
  })
  const config = app === 'resume'
    ? { issuer, clientId: 'web-resume-web', resource: 'https://api.yunle.fun', redirectUri: `${origin}/auth/callback`, scope: 'openid profile email' }
    : { issuer, clientId: `${app}-web`, resource: origin, redirectUri: `${origin}/auth/callback`, scope: 'openid profile' }
  return { location, config, data, sessionStorage, replaceState }
}

it.each(['home', 'drive', 'cms', 'resume'])('binds %s PKCE to a single callback without putting the code in the app URL', async (app) => {
  const { location, config } = setup(app)
  const invoke = vi.fn(async (_method, { state }) => ({ state, code: 'one-use-code', binding: 'a'.repeat(64) }))
  vi.stubGlobal('ylf', { canIUse: async () => true, invoke })
  await startWebsiteLogin(config)
  expect(invoke.mock.calls[0]![0]).toBe('authorizeWebsitePKCE')
  expect(Object.keys(invoke.mock.calls[0]![1]).sort()).toEqual(['challenge', 'state'])
  const next = new URL(location.replace.mock.calls[0]![0], location.origin)
  expect(next.href).not.toContain('one-use-code')
  location.pathname = next.pathname
  location.hash = next.hash
  const incoming = receiveWebsiteLogin()!
  expect(consumeAuthCallback({ search: incoming.search })).toMatchObject({ ok: true, code: 'one-use-code', clientId: config.clientId })
  expect(() => receiveWebsiteLogin()).toThrow()
})

it('supports in-place requestWebsiteLogin without redirecting and retries once', async () => {
  const { location, config } = setup('resume')
  const binding = 'c'.repeat(64)
  const invoke = vi.fn()
    .mockResolvedValueOnce('retry')
    .mockImplementationOnce(async (_method, { state }) => ({ state, code: 'in-place-code', binding }))
  vi.stubGlobal('ylf', { canIUse: async () => true, invoke })

  expect(await canUseWebsiteLogin(config)).toBe(true)
  const result = await requestWebsiteLogin(config)
  expect(result.status).toBe('authorized')
  if (result.status !== 'authorized')
    throw new Error('expected authorized')
  expect(result.binding).toBe(binding)
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(location.replace).not.toHaveBeenCalled()
  expect(location.assign).not.toHaveBeenCalled()
  expect(consumeAuthCallback({ search: result.search, scrubUrl: false })).toMatchObject({
    ok: true,
    code: 'in-place-code',
    clientId: 'web-resume-web',
    resource: 'https://api.yunle.fun',
  })
})

it('fails closed when canIUse throws and reports false only from presentation helper', async () => {
  const { config, location } = setup('resume')
  const invoke = vi.fn()
  const navigate = vi.fn()
  vi.stubGlobal('ylf', {
    canIUse: async () => {
      throw new Error('bridge_error')
    },
    invoke,
  })

  expect(await canUseWebsiteLogin(config)).toBe(false)
  await expect(requestWebsiteLogin({ ...config, navigate })).rejects.toThrow('authorization_failed')
  await expect(startWebsiteLogin({ ...config, navigate })).rejects.toThrow('authorization_failed')
  expect(invoke).not.toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
  expect(location.assign).not.toHaveBeenCalled()
})

it('clears only the owned transaction on cancellation or failure', async () => {
  const { config, data, sessionStorage } = setup('resume')
  let resolveFirst!: (value: unknown) => void
  let markFirstInvoked!: () => void
  const firstInvoked = new Promise<void>((resolve) => {
    markFirstInvoked = resolve
  })
  const invoke = vi.fn()
    .mockImplementationOnce(() => {
      markFirstInvoked()
      return new Promise((resolve) => {
        resolveFirst = resolve
      })
    })
    .mockResolvedValueOnce('cancelled')
  vi.stubGlobal('ylf', { canIUse: async () => true, invoke })

  const first = requestWebsiteLogin({ ...config, storage: sessionStorage })
  await firstInvoked
  const firstRaw = data.get(YLF_AUTH_TRANSACTION_STORAGE_KEY)
  expect(firstRaw).toBeTruthy()
  const firstState = JSON.parse(firstRaw!).state as string

  // A newer login overwrites the shared transaction key before the first settles.
  const secondState = 'z'.repeat(43)
  data.set(YLF_AUTH_TRANSACTION_STORAGE_KEY, JSON.stringify({ state: secondState }))
  resolveFirst('cancelled')
  await expect(first).resolves.toEqual({ status: 'cancelled' })
  expect(JSON.parse(data.get(YLF_AUTH_TRANSACTION_STORAGE_KEY)!).state).toBe(secondState)
  expect(firstState).not.toBe(secondState)

  // When the cancelling request still owns the transaction, it is removed.
  await expect(requestWebsiteLogin({ ...config, storage: sessionStorage })).resolves.toEqual({ status: 'cancelled' })
  expect(data.has(YLF_AUTH_TRANSACTION_STORAGE_KEY)).toBe(false)
})

it('retains a pending host result when an earlier callback page is restored', async () => {
  const { location, config } = setup('drive')
  const invoke = vi.fn(async (_method, { state }) => ({ state, code: 'latest', binding: 'a'.repeat(64) }))
  vi.stubGlobal('ylf', { canIUse: async () => true, invoke })
  await startWebsiteLogin(config)
  const next = new URL(location.replace.mock.calls[0]![0], location.origin)
  location.pathname = next.pathname
  location.hash = `#ylf=${'x'.repeat(43)}`
  expect(() => receiveWebsiteLogin()).toThrow('invalid_callback')
  location.hash = next.hash
  const incoming = receiveWebsiteLogin()!
  expect(consumeAuthCallback({ search: incoming.search })).toMatchObject({ ok: true, code: 'latest' })
  expect(() => receiveWebsiteLogin()).toThrow('invalid_callback')
})

it('removes a malformed host result without passing it to the site', () => {
  const { location } = setup('home')
  location.pathname = '/auth/callback'
  location.hash = `#ylf=${'y'.repeat(43)}`
  window.sessionStorage.setItem('ylf:host:callback', '{')
  expect(() => receiveWebsiteLogin()).toThrow('invalid_callback')
  expect(window.sessionStorage.getItem('ylf:host:callback')).toBeNull()
})

it('limits the system callback to the right scheme, issuer and state and always scrubs URL', () => {
  const { location, replaceState } = setup('drive')
  location.pathname = '/auth/callback'
  location.search = `?state=ylf_ios_${'a'.repeat(43)}&iss=${issuer}&code=c`
  expect(receiveWebsiteLogin()).toBeNull()
  expect(replaceState).toHaveBeenCalledWith(null, '', '/auth/callback')
  expect(location.replace.mock.calls[0]![0]).toMatch(/^yunlefun:\/\/drive\/oidc\?/)

  replaceState.mockClear()
  location.search += '&code=second'
  expect(() => receiveWebsiteLogin()).toThrow('invalid_callback')
  expect(replaceState).toHaveBeenCalledWith(null, '', '/auth/callback')

  replaceState.mockClear()
  location.search = `?state=ylf_ios_${'a'.repeat(43)}&iss=https://evil.example/api/auth&code=c`
  expect(() => receiveWebsiteLogin()).toThrow('invalid_callback')
  expect(replaceState).toHaveBeenCalledWith(null, '', '/auth/callback')
})

it('does not redirect on native cancellation and rejects other accounts', async () => {
  const { config, location } = setup('cms')
  vi.stubGlobal('ylf', { canIUse: async () => true, invoke: async () => 'cancelled' })
  await expect(startWebsiteLogin(config)).rejects.toThrow('authorization_cancelled')
  expect(location.assign).not.toHaveBeenCalled()
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('code:alice'))
  const binding = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  expect(await matchesWebsiteAccount(binding, 'code', 'alice')).toBe(true)
  expect(await matchesWebsiteAccount(binding, 'code', 'bob')).toBe(false)
})

it('relays the resume system callback to the resume scheme', () => {
  const { location } = setup('resume')
  location.pathname = '/auth/callback'
  location.search = `?state=ylf_ios_${'b'.repeat(43)}&iss=${issuer}&code=c`
  expect(receiveWebsiteLogin()).toBeNull()
  expect(location.replace.mock.calls[0]![0]).toMatch(/^yunlefun:\/\/resume\/oidc\?/)
})

it('keeps mismatched site and client registrations out of the native bridge', async () => {
  const { config } = setup('drive')
  const invoke = vi.fn()
  const navigate = vi.fn()
  vi.stubGlobal('ylf', { canIUse: async () => true, invoke })
  await startWebsiteLogin({ ...config, clientId: 'cms-web', navigate })
  expect(invoke).not.toHaveBeenCalled()
  expect(navigate).toHaveBeenCalledOnce()

  const resumeSetup = setup('resume')
  navigate.mockClear()
  expect(await canUseWebsiteLogin({ ...resumeSetup.config, resource: 'https://resume.yunle.fun' })).toBe(false)
  await startWebsiteLogin({ ...resumeSetup.config, resource: 'https://resume.yunle.fun', navigate })
  expect(invoke).not.toHaveBeenCalled()
  expect(navigate).toHaveBeenCalledOnce()
})

it('defers sessionStorage access in receiveWebsiteLogin and normalizes blocked storage', () => {
  const { location, replaceState } = setup('resume')
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    get() {
      throw new DOMException('Blocked', 'SecurityError')
    },
  })

  location.pathname = '/auth/callback'
  location.search = `?state=ylf_ios_${'b'.repeat(43)}&iss=${issuer}&code=c`
  expect(receiveWebsiteLogin()).toBeNull()
  expect(replaceState).toHaveBeenCalledWith(null, '', '/auth/callback')
  expect(location.replace.mock.calls[0]![0]).toMatch(/^yunlefun:\/\/resume\/oidc\?/)

  replaceState.mockClear()
  location.search = '?code=c&state=s'
  expect(receiveWebsiteLogin()).toEqual({ search: '?code=c&state=s' })

  replaceState.mockClear()
  location.search = ''
  location.hash = `#ylf=${'c'.repeat(43)}`
  expect(() => receiveWebsiteLogin()).toThrow('transaction_storage_unavailable')
  expect(replaceState).toHaveBeenCalledWith(null, '', '/auth/callback')
})
