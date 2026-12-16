import { describe, expect, it, vi } from 'vitest'
import { createHostLogin } from '../src/host'

describe('host website authorization', () => {
  it('distinguishes unsupported hosts from user cancellation, errors and policy denials', async () => {
    const verifySession = vi.fn(async () => true)
    for (const host of [undefined, {}, { authorizeWebsite: false }]) {
      const client = createHostLogin({ resolveHost: () => host, verifySession })
      expect(await client.isAvailable()).toBe(false)
      expect(await client.login()).toBe('unsupported')
    }
    for (const status of ['cancelled', 'unavailable', 'unsupported', 'account_mismatch', 'not_allowed', 'phone_verification_required']) {
      const authorizeWebsite = vi.fn(async () => status)
      const client = createHostLogin({ resolveHost: () => ({ authorizeWebsite }), verifySession })
      expect(await client.login()).toBe(status)
      expect(authorizeWebsite.mock.calls).toEqual([[]])
    }
    for (const status of ['retry', { ok: true }, 'sensitive error', undefined]) {
      const client = createHostLogin({ resolveHost: () => ({ authorizeWebsite: async () => status }), verifySession })
      expect(await client.login()).toBe('failed')
    }
    expect(verifySession).not.toHaveBeenCalled()
  })

  it('coalesces concurrent clicks and requires a verified site session, allowing later retries', async () => {
    const host = { canIUse: vi.fn(async () => true), authorizeWebsite: vi.fn(async () => 'ok') }
    const verifySession = vi.fn(async () => true).mockResolvedValueOnce(false)
    const client = createHostLogin({ resolveHost: () => host, verifySession })
    expect(await client.isAvailable()).toBe(true)
    expect(host.canIUse).toHaveBeenCalledWith('authorizeWebsite')
    expect(await Promise.all([client.login(), client.login()])).toEqual(['failed', 'failed'])
    expect(host.authorizeWebsite).toHaveBeenCalledTimes(1)
    expect(await client.login()).toBe('ok')
    expect(verifySession).toHaveBeenCalledTimes(2)
  })

  it('drops stale responses before and after site verification', async () => {
    let current = true
    const verifySession = vi.fn(async () => {
      current = false
      return true
    })
    const host = { authorizeWebsite: vi.fn(async () => 'ok') }
    const client = createHostLogin({ resolveHost: () => host, isCurrent: () => current, verifySession })
    const first = client.login()
    current = false
    expect(await first).toBe('cancelled')
    expect(verifySession).not.toHaveBeenCalled()
    current = true
    expect(await client.login()).toBe('cancelled')
    expect(verifySession).toHaveBeenCalledOnce()
  })

  it('does not start web login after a bridge or verification failure', async () => {
    const fail = async () => {
      throw new Error('private detail')
    }
    const host = { authorizeWebsite: vi.fn(async () => 'ok').mockImplementationOnce(fail), canIUse: fail }
    const client = createHostLogin({ resolveHost: () => host, verifySession: fail })
    expect(await client.isAvailable()).toBe(false)
    expect(await client.login()).toBe('failed')
    expect(await client.login()).toBe('failed')
  })
})
