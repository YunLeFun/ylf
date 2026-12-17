import { expect, it } from 'vitest'
import { fetchUsageSummary, listUsageTransactions } from '../src/usage'

it('validates monthly totals, identity, signed refunds and page progress', async () => {
  const base = { uid: 'u', schemaVersion: 1, business: 'todo' }
  const item = { id: 'i', type: 'refund', appId: 'todo', scope: 'smart', taskId: null, createdAt: 1, availableDelta: 1, chargedMicroPoints: -1 }
  const body = { ...base, items: [item], nextCursor: 'next', period: { kind: 'month', timeZone: 'Asia/Shanghai', startAt: 0, endAt: 1 }, aiPoints: { transactionCount: 1, chargedMicroPoints: 0, refundedMicroPoints: 1, netChargedMicroPoints: 0 } }
  const options = { accessToken: 'test', expectedUid: 'u', fetchImpl: async () => Response.json(body) }
  await expect(fetchUsageSummary(options)).resolves.toMatchObject(base)
  await expect(listUsageTransactions(options)).resolves.toMatchObject(base)
  await expect(listUsageTransactions({ ...options, cursor: 'next' })).rejects.toThrow()
  body.items.push(item)
  await expect(listUsageTransactions(options)).rejects.toThrow()
  body.aiPoints.netChargedMicroPoints = -1
  await expect(fetchUsageSummary(options)).rejects.toThrow()
  await expect(fetchUsageSummary({ ...options, expectedUid: 'v' })).rejects.toThrow()
})
