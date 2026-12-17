import type { AuthFetch } from './client'
import { YLF_PLATFORM_API_RESOURCE } from './protocol'

export const YLF_ACCOUNT_HISTORY_URL = 'https://www.yunle.fun/wallet?view=history&asset=ai-points'

export interface AccountBalances {
  uid: string
  coin: number
  availableMicroPoints: number
}

/** Thousandths, without rounding small balances to zero. */
export function formatAiPointBalance(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Invalid point balance')
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(value / 1000)
}

export async function fetchAccountBalances(options: {
  accessToken: string
  expectedUid: string
  signal?: AbortSignal
  fetchImpl?: AuthFetch
}): Promise<AccountBalances> {
  const { accessToken, expectedUid, signal, fetchImpl = fetch } = options
  if (!expectedUid.trim() || !accessToken.trim())
    throw new Error('Missing account credentials')
  const response = await fetchImpl(`${YLF_PLATFORM_API_RESOURCE}/v1/account/balances`, {
    headers: { Authorization: `Bearer ${accessToken.trim()}`, Accept: 'application/json' },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal,
  })
  if (!response.ok)
    throw new Error(`Account balances unavailable (HTTP ${response.status})`)
  const data: AccountBalances = await response.json()
  if (data?.uid !== expectedUid || !Number.isSafeInteger(data.coin) || data.coin < 0
    || !Number.isSafeInteger(data.availableMicroPoints) || data.availableMicroPoints < 0) {
    throw new Error('Invalid account balances')
  }
  return { uid: data.uid, coin: data.coin, availableMicroPoints: data.availableMicroPoints }
}
