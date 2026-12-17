import { describe, expect, it } from 'vitest'
import { fetchAccountBalances, formatAiPointBalance } from '../src/balances'

describe('account balances', () => {
  it('only accepts exact account-bound balances', async () => {
    const account = { uid: 'u', coin: 0, availableMicroPoints: 301 }
    const read = (value: unknown) => fetchAccountBalances({
      expectedUid: 'u',
      accessToken: 'test',
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://api.yunle.fun/v1/account/balances')
        expect(init?.redirect).toBe('error')
        expect(init?.headers).toMatchObject({ Authorization: 'Bearer test' })
        return Response.json(value)
      },
    })
    expect(await read(account)).toEqual(account)
    for (const patch of [{ uid: 'other' }, { coin: null }, { availableMicroPoints: -1 }, { coin: 1.5 }])
      await expect(read({ ...account, ...patch })).rejects.toThrow()
    expect(formatAiPointBalance(301)).toBe('0.301')
    expect(formatAiPointBalance(1)).toBe('0.001')
  })
})
