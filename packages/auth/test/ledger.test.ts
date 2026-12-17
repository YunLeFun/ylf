import { describe, expect, it, vi } from 'vitest'
import { listAiPointTransactions, listCoinTransactions } from '../src/ledger'

const coin = { _id: 'c', userId: 'u', type: 'consume', amount: -2, balanceAfter: 0, createdAt: 1 }
const point = { id: 'p', type: 'charge', appId: 'todo', scope: 'ai', taskId: null, availableDelta: -1, reservedDelta: 0, chargedMicroPoints: 1, availableAfter: 0, reservedAfter: 0, createdAt: 2 }
describe('read-only ledger', () => {
  it('keeps offset and cursor queries separate', async () => {
    const read = vi.fn().mockResolvedValueOnce({ items: [coin], nextSkip: 3 }).mockResolvedValueOnce({ schemaVersion: 2, items: [point], nextCursor: 'opaque_2' })
    expect((await listCoinTransactions(read, { expectedUid: 'u', skip: 2, limit: 1 })).nextSkip).toBe(3)
    expect((await listAiPointTransactions(read, { cursor: 'opaque_1', limit: 1 })).nextCursor).toBe('opaque_2')
    expect(read.mock.calls).toEqual([
      ['/v1/billing/transactions', { method: 'GET', requiresAuth: true, query: { skip: 2, limit: 1 } }],
      ['/v1/billing/ai-points/transactions', { method: 'GET', requiresAuth: true, query: { cursor: 'opaque_1', limit: 1 } }],
    ])
  })
  it('rejects unsafe amounts, duplicate ids, mixed accounts and non-advancing pages', async () => {
    for (const items of [[coin, coin], [{ ...coin, userId: 'b' }], [{ ...coin, amount: 2 ** 53 }]])
      await expect(listCoinTransactions(async () => ({ items, nextSkip: null }), { expectedUid: 'u' })).rejects.toThrow()
    for (const patch of [{ schemaVersion: 1 }, { nextCursor: 'old' }, { items: [point, point] }, { items: [{ ...point, availableDelta: 0.1 }] }])
      await expect(listAiPointTransactions(async () => ({ schemaVersion: 2, items: [point], nextCursor: null, ...patch }), { limit: 1, cursor: 'old' })).rejects.toThrow()
    const read = vi.fn()
    await expect(listAiPointTransactions(read, { limit: 51 })).rejects.toThrow()
    await expect(listCoinTransactions(read, { expectedUid: 'u', skip: -1 })).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()
  })
})
