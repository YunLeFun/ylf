import { afterEach, expect, it, vi } from 'vitest'
import { consumeAuthCallback } from '../src/client'
import { matchesWebsiteAccount, receiveWebsiteLogin, startWebsiteLogin } from '../src/host'

afterEach(() => vi.unstubAllGlobals())

const issuer = 'https://auth.yunle.fun/api/auth'

function setup(app: string) {
  const origin = `https://${app}.yunle.fun`
  const data = new Map<string, string>()
  const replace = vi.fn()
  const location = { origin, hostname: `${app}.yunle.fun`, pathname: '/', search: '', hash: '', replace, assign: vi.fn() }
  vi.stubGlobal('window', {
    location,
    history: { replaceState: vi.fn() },
    sessionStorage: {
      setItem: (k: string, v: string) => data.set(k, v),
      getItem: (k: string) => data.get(k) ?? null,
      removeItem: (k: string) => data.delete(k),
    },
  })
  const config = { issuer, clientId: `${app}-web`, resource: origin, redirectUri: `${origin}/auth/callback`, scope: 'openid profile' }
  return { location, config }
}

it.each(['home', 'drive', 'cms'])('binds %s PKCE to a single callback without putting the code in the app URL', async (app) => {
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

it('limits the system callback to the right scheme, issuer and state', () => {
  const { location } = setup('drive')
  location.pathname = '/auth/callback'
  location.search = `?state=ylf_ios_${'a'.repeat(43)}&iss=${issuer}&code=c`
  expect(receiveWebsiteLogin()).toBeNull()
  expect(location.replace.mock.calls[0]![0]).toMatch(/^yunlefun:\/\/drive\/oidc\?/)
  location.search += '&code=second'
  expect(() => receiveWebsiteLogin()).toThrow()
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

it('keeps mismatched site and client registrations out of the native bridge', async () => {
  const { config } = setup('drive')
  const invoke = vi.fn()
  const navigate = vi.fn()
  vi.stubGlobal('ylf', { canIUse: async () => true, invoke })
  await startWebsiteLogin({ ...config, clientId: 'cms-web', navigate })
  expect(invoke).not.toHaveBeenCalled()
  expect(navigate).toHaveBeenCalledOnce()
})
