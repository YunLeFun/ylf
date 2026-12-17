import type { CoinTransaction } from '@yunlefun/types'

export interface CoinTransactionPage {
  items: CoinTransaction[]
  nextSkip: number | null
}

export interface AiPointTransaction {
  id: string
  type: string
  appId: string
  scope: string
  taskId: string | null
  availableDelta: number
  reservedDelta: number
  chargedMicroPoints: number
  availableAfter: number
  reservedAfter: number
  createdAt: number
}

export interface AiPointTransactionPage {
  schemaVersion: 2
  items: AiPointTransaction[]
  nextCursor: string | null
}

/** The host owns token refresh and session lifetime. No credentials in query parameters. */
export type LedgerTransport = (path: string, options: {
  method: 'GET'
  requiresAuth: true
  query: Record<string, string | number>
}) => Promise<unknown>

function valid(value: unknown): asserts value {
  if (!value)
    throw new Error('Invalid account transaction page')
}

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

function nonnegative(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

function cursorValid(value: string) {
  return text(value) && /^[\w-]{1,256}$/.test(value)
}

export async function listCoinTransactions(read: LedgerTransport, options: {
  expectedUid: string
  skip?: number
  limit?: number
}): Promise<CoinTransactionPage> {
  const { skip = 0, limit = 20, expectedUid } = options
  if (!text(expectedUid) || !nonnegative(skip) || skip > 1_000_000 || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new RangeError('Invalid coin transaction query')
  const page = await read('/v1/billing/transactions', { method: 'GET', requiresAuth: true, query: { skip, limit } }) as CoinTransactionPage
  valid(Array.isArray(page?.items) && page.items.length <= limit)
  valid(page.nextSkip === null || (page.items.length === limit && page.nextSkip === skip + limit))
  const ids = new Set<string>()
  for (const item of page.items) {
    valid(text(item?._id) && item._id.length <= 200 && !ids.has(item._id) && item.userId === expectedUid
      && text(item.type) && Number.isSafeInteger(item.amount) && nonnegative(item.balanceAfter)
      && nonnegative(item.createdAt) && item.createdAt <= 253402300799000)
    ids.add(item._id)
  }
  return page
}

export async function listAiPointTransactions(read: LedgerTransport, options: {
  cursor?: string | null
  limit?: number
} = {}): Promise<AiPointTransactionPage> {
  const { limit = 20, cursor = null } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (cursor !== null && !cursorValid(cursor)))
    throw new RangeError('Invalid AI point transaction query')
  const page = await read('/v1/billing/ai-points/transactions', {
    method: 'GET',
    requiresAuth: true,
    query: cursor === null ? { limit } : { cursor, limit },
  }) as AiPointTransactionPage
  valid(page?.schemaVersion === 2 && Array.isArray(page.items) && page.items.length <= limit)
  valid(page.nextCursor === null || (page.items.length === limit && cursorValid(page.nextCursor) && page.nextCursor !== cursor))
  const ids = new Set<string>()
  for (const item of page.items) {
    valid(text(item?.id) && !ids.has(item.id) && text(item.type) && text(item.scope) && text(item.appId)
      && (item.taskId === null || text(item.taskId))
      && [item.availableDelta, item.reservedDelta, item.chargedMicroPoints].every(Number.isSafeInteger)
      && [item.availableAfter, item.reservedAfter, item.createdAt].every(nonnegative) && item.createdAt <= 253402300799000)
    ids.add(item.id)
  }
  return page
}
