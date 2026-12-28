import { afterEach, describe, expect, it, vi } from 'vitest'
import { YLF_AUTH_ISSUER } from '../src/protocol'
import { createBrowserAuthClient } from '../src/session'

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
    values: () => [...data.values()],
  }
}

function setup() {
  const tab = memoryStorage()
  const durable = memoryStorage()
  vi.stubGlobal('window', { localStorage: durable, sessionStorage: tab, location: { pathname: '/' } })
  let time = 1_700_000_000_000
  const navigate = vi.fn<(url: string) => void>()
  const exchange = vi.fn(async () => Response.json({ access_token: 'fixture', token_type: 'Bearer', expires_in: 3600 }))
  const open = (recover = true, hint = true) => createBrowserAuthClient({
    clientId: 'fixture-web',
    redirectUri: 'https://fixture.example/auth/callback',
    postLogoutRedirectUri: 'https://fixture.example/',
    autoLogin: 'hint',
    recoverInterruptedLogin: recover,
    readCookie: () => hint ? 'ylf_auth_hint=1' : '',
    now: () => time,
    navigate,
    fetch: exchange,
  })
  const advance = (ms: number) => {
    time += ms
  }
  return { open, advance, navigate, exchange, durable, tab }
}

function callback(state = 'earlier') {
  return { search: `?code=fixture&state=${state}&iss=${encodeURIComponent(YLF_AUTH_ISSUER)}` }
}

afterEach(() => vi.unstubAllGlobals())

describe('interrupted login recovery', () => {
  it('uses one fresh silent request without reusing a code, even when tab storage is lost twice', async () => {
    const { open, navigate, exchange, durable, tab, advance } = setup()
    await expect(open().completeCallback(callback())).resolves.toMatchObject({
      ok: false,
      error: 'missing_transaction',
      recoveryStarted: true,
    })
    const first = new URL(navigate.mock.calls[0]![0])
    expect(first.searchParams.get('prompt')).toBe('none')
    expect(first.searchParams.get('state')).not.toBe('earlier')
    expect(durable.values()).toEqual(['1700000000000'])
    tab.clear()
    await open().completeCallback(callback(first.searchParams.get('state')!))
    expect(navigate).toHaveBeenCalledOnce()
    expect(exchange).not.toHaveBeenCalled()
    advance(61_000)
    await open().completeCallback(callback())
    expect(navigate).toHaveBeenCalledTimes(2)
    const fresh = new URL(navigate.mock.calls[1]![0]).searchParams.get('state')!
    await expect(open().completeCallback(callback(fresh))).resolves.toMatchObject({ ok: true, returnTo: '/' })
    expect(exchange).toHaveBeenCalledOnce()
    expect(durable.values()).toEqual([])
  })

  it('recovers an expired matching manual login only when enabled with a hint', async () => {
    const { open, advance, navigate, exchange } = setup()
    await open(false).completeCallback(callback())
    await open(true, false).completeCallback(callback())
    expect(navigate).not.toHaveBeenCalled()
    const { state } = await open().login()
    advance(610_000)
    await expect(open().completeCallback(callback(state))).resolves.toMatchObject({
      ok: false,
      error: 'transaction_expired',
      recoveryStarted: true,
    })
    expect(navigate).toHaveBeenCalledTimes(2)
    expect(exchange).not.toHaveBeenCalled()
  })

  it('does not restart on mismatches, cancellation, untrusted failures or explicit logout', async () => {
    const { open, navigate, exchange, durable } = setup()
    const { state } = await open().login()
    navigate.mockClear()
    await open().completeCallback(callback())
    await open().completeCallback({ search: `?error=access_denied&state=${state}` })
    await open().completeCallback({ search: '?code=fixture&state=wrong&iss=https://example.org' })
    await open().completeCallback({ search: '?code=fixture&state=wrong' })
    await open().completeCallback({ search: `?error=missing_transaction&state=earlier&iss=${YLF_AUTH_ISSUER}` })
    open().logout({ localOnly: true })
    await open().completeCallback(callback())
    expect(navigate).not.toHaveBeenCalled()
    expect(exchange).not.toHaveBeenCalled()
    expect(durable.values()).toEqual([])
  })

  it('does not restart on a second delivery while the first exchange is in progress', async () => {
    const { open, navigate, exchange } = setup()
    const client = open()
    const { state } = await client.login()
    const first = client.completeCallback(callback(state))
    const duplicate = client.completeCallback(callback(state))
    await expect(duplicate).resolves.toEqual({ ok: false, error: 'missing_transaction', errorDescription: expect.any(String) })
    await expect(first).resolves.toMatchObject({ ok: true })
    expect(navigate).toHaveBeenCalledOnce()
    expect(exchange).toHaveBeenCalledOnce()
  })

  it('never recovers a mismatched callback even when the pending record has expired', async () => {
    const { open, advance, navigate } = setup()
    await open().login()
    advance(610_000)
    await expect(open().completeCallback(callback())).resolves.toMatchObject({ ok: false, error: 'state_mismatch' })
    expect(navigate).toHaveBeenCalledOnce()
  })

  it('keeps manual login available when durable storage is blocked', async () => {
    const { open, navigate, durable } = setup()
    durable.setItem = () => {
      throw new Error('Blocked')
    }
    await expect(open().completeCallback(callback())).resolves.toMatchObject({ ok: false, error: 'missing_transaction' })
    expect(navigate).not.toHaveBeenCalled()
    await open().login()
    expect(navigate).toHaveBeenCalledOnce()
  })
})
