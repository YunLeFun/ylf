import type { AuthFetch } from './client'
import { YLF_PLATFORM_API_RESOURCE } from './protocol'

export interface FetchUsageSummaryOptions {
  accessToken: string
  expectedUid: string
  fetchImpl?: AuthFetch
  signal?: AbortSignal
  business?: 'todo' | 'all'
}
export interface ListUsageTransactionsOptions extends FetchUsageSummaryOptions {
  cursor?: string | null
  limit?: number
}
interface Usage {
  schemaVersion: 1
  business: 'todo' | 'all'
  uid: string
}
export interface AccountUsageSummary extends Usage {
  period: { kind: 'month', timeZone: 'Asia/Shanghai', startAt: number, endAt: number }
  aiPoints: { chargedMicroPoints: number, refundedMicroPoints: number, netChargedMicroPoints: number, transactionCount: number }
}
export interface AccountUsageTransaction {
  id: string
  type: 'settle' | 'refund'
  appId: string
  scope: string
  taskId: string | null
  chargedMicroPoints: number
  availableDelta: number
  createdAt: number
}
export interface AccountUsageTransactionPage extends Usage {
  items: AccountUsageTransaction[]
  nextCursor: string | null
}

async function read<T extends Usage>(path: string, options: FetchUsageSummaryOptions, query = new URLSearchParams()): Promise<T> {
  const { accessToken, expectedUid, fetchImpl = fetch, signal, business } = options
  if (!accessToken.trim() || !expectedUid.trim())
    throw new Error('Missing credentials')
  if (business)
    query.set('business', business)
  signal?.throwIfAborted()
  const url = new URL(`/v1/account/usage/${path}`, YLF_PLATFORM_API_RESOURCE)
  url.search = query.toString()
  const response = await fetchImpl(url.href, {
    headers: { Authorization: `Bearer ${accessToken.trim()}` },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal,
  })
  if (!response.ok)
    throw new Error(`Usage unavailable (HTTP ${response.status})`)
  const data: T = await response.json()
  signal?.throwIfAborted()
  if (data?.schemaVersion !== 1 || data.uid !== expectedUid || !['todo', 'all'].includes(data.business) || (business && business !== data.business))
    throw new Error('Invalid usage identity')
  return data
}
function natural(n: number) {
  return Number.isSafeInteger(n) && n >= 0
}
export async function fetchUsageSummary(options: FetchUsageSummaryOptions) {
  const data = await read<AccountUsageSummary>('summary', options)
  const { period: p, aiPoints: a } = data
  if (p?.kind !== 'month' || p.timeZone !== 'Asia/Shanghai' || !natural(p.startAt) || !natural(p.endAt) || p.endAt <= p.startAt
    || !a || ![a.chargedMicroPoints, a.refundedMicroPoints, a.netChargedMicroPoints, a.transactionCount].every(natural)
    || a.netChargedMicroPoints !== Math.max(0, a.chargedMicroPoints - a.refundedMicroPoints)) {
    throw new Error('Invalid usage summary')
  }
  return data
}

export async function listUsageTransactions(options: ListUsageTransactionsOptions) {
  const { cursor, limit = 20 } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new RangeError('Invalid usage limit')
  const query = new URLSearchParams({ limit: String(limit) })
  if (cursor)
    query.set('cursor', cursor)
  const data = await read<AccountUsageTransactionPage>('transactions', options, query)
  const { items, nextCursor } = data
  if (!Array.isArray(items) || items.length > limit || new Set(items.map(i => i.id)).size !== items.length
    || (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor.trim() || nextCursor === cursor || !items.length))
    || items.some(i => typeof i.id !== 'string' || !i.id.trim() || typeof i.scope !== 'string' || typeof i.appId !== 'string'
      || (data.business === 'todo' && !['todo', 'todo-vision'].includes(i.appId))
      || !natural(i.createdAt) || !Number.isSafeInteger(i.availableDelta) || !Number.isSafeInteger(i.chargedMicroPoints)
      || !(i.type === 'settle' ? i.chargedMicroPoints > 0 : i.type === 'refund' && i.chargedMicroPoints < 0 && i.availableDelta === -i.chargedMicroPoints))) {
    throw new Error('Invalid usage page')
  }
  return data
}
