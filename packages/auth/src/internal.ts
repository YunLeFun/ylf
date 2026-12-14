import type { AuthFetch } from './client'

export const YLF_MEMBERSHIP_AUTHORITY_CONTRACT = 'membership-authority/v1'
export const YLF_MEMBERSHIP_AUTHORITY_HEADER = 'X-Yunle-Membership-Authority'
export const YLF_STORAGE_MEMBERSHIP_CONTRACT = 'file-quota-membership/v1'
export const YLF_STORAGE_MEMBERSHIP_HEADER = 'X-Yunle-Storage-Membership'

export type AccountStatusDecision = 'allow' | 'deny' | 'unavailable'

export interface AccountStatusClientOptions {
  url: string
  secret: string
  timeoutMs?: number
  maxInFlight?: number
  failureBackoffMs?: number
  fetch?: AuthFetch
  now?: () => number
}

export interface AccountStatusClient {
  check: (uid: string, clientId: string) => Promise<AccountStatusDecision>
}

export type MembershipAuthorityProtocol = 'membership-authority/v1' | 'file-quota-membership/v1'
export type MembershipAuthorityStatus = 'active' | 'inactive' | 'unavailable'

export interface MembershipAuthorityResult {
  status: MembershipAuthorityStatus
  active: boolean
  expireAt: number | null
  level: string | number | null
}

export interface MembershipAuthorityClientOptions {
  url: string
  secret: string
  protocol?: MembershipAuthorityProtocol
  expectedAuthority?: string
  timeoutMs?: number
  cacheTtlMs?: number
  maxCacheEntries?: number
  fetch?: AuthFetch
  now?: () => number
}

export interface MembershipAuthorityResolveOptions {
  bypassCache?: boolean
}

export interface MembershipAuthorityClient {
  resolve: (uid: string, options?: MembershipAuthorityResolveOptions) => Promise<MembershipAuthorityResult>
  clearCache: (uid?: string) => void
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateInternalHttpUrl(rawUrl: string, label: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  }
  catch {
    throw new Error(`${label} must be a valid HTTP(S) URL`)
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
  ) {
    throw new Error(`${label} must be an HTTP(S) URL without credentials, query, or hash`)
  }
  return parsed
}

function generateNonceHex(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let hex = ''
  for (const byte of bytes)
    hex += byte.toString(16).padStart(2, '0')
  return hex
}

function parseMembershipRecord(
  raw: unknown,
): { expireAt: number | null, level: string | number | null } | null {
  if (!isPlainObject(raw))
    return null
  const { expireAt, level } = raw
  const validExpiry = expireAt === null
    || (typeof expireAt === 'number' && Number.isFinite(expireAt) && expireAt > 0)
  if (!validExpiry)
    return null

  let normalizedLevel: string | number | null = null
  if (level !== null && level !== undefined) {
    if (typeof level === 'string') {
      if (level.length === 0 || level.length > 128)
        return null
      normalizedLevel = level
    }
    else if (typeof level === 'number' && Number.isSafeInteger(level) && level !== 0) {
      normalizedLevel = level
    }
    else {
      return null
    }
  }

  return {
    expireAt: typeof expireAt === 'number' ? expireAt : null,
    level: normalizedLevel,
  }
}

/**
 * Create a client for `YunLeFun/api` `POST /internal/account-status` admission checks.
 * Returns `'allow' | 'deny' | 'unavailable'` without coupling membership state.
 */
export function createAccountStatusClient(options: AccountStatusClientOptions): AccountStatusClient {
  const parsedUrl = validateInternalHttpUrl(options.url, 'Account status url')
  const secret = options.secret.trim()
  if (!secret)
    throw new Error('Account status secret is required')

  const fetchImpl = options.fetch ?? fetch
  const nowFn = options.now ?? (() => Date.now())
  const timeoutMs = Math.max(100, Math.floor(options.timeoutMs ?? 8500))
  const maxInFlight = Math.max(1, Math.floor(options.maxInFlight ?? 16))
  const failureBackoffMs = Math.max(0, Math.floor(options.failureBackoffMs ?? 1000))

  let pending = 0
  let retryAfter = 0

  return {
    async check(uid: string, clientId: string): Promise<AccountStatusDecision> {
      if (!uid || !clientId || pending >= maxInFlight || nowFn() < retryAfter)
        return 'unavailable'

      pending += 1
      try {
        const response = await fetchImpl(parsedUrl.href, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'Authorization': `Bearer ${secret}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ uid, clientId }),
        })
        if (!response.ok)
          throw new Error('Status service unavailable')

        const result = await response.json() as {
          uid?: unknown
          clientId?: unknown
          active?: unknown
        } | null
        const statusClient = result?.clientId ?? 'augma-todo-macos'
        if (statusClient !== clientId)
          return 'unavailable'
        if (result?.uid !== uid || typeof result.active !== 'boolean')
          throw new Error('Invalid status response')
        return result.active ? 'allow' : 'deny'
      }
      catch {
        if (failureBackoffMs > 0)
          retryAfter = nowFn() + failureBackoffMs
        return 'unavailable'
      }
      finally {
        pending -= 1
      }
    },
  }
}

/**
 * Create a client for `YunLeFun/api` `main-api` membership authority endpoints
 * (`membership-authority/v1` and legacy `file-quota-membership/v1`), with optional TTL caching
 * that never caches `'unavailable'`.
 */
export function createMembershipAuthorityClient(
  options: MembershipAuthorityClientOptions,
): MembershipAuthorityClient {
  const parsedUrl = validateInternalHttpUrl(options.url, 'Membership authority url')
  const secret = options.secret.trim()
  if (secret.length < 32)
    throw new Error('Membership authority secret must be at least 32 characters')

  const protocol: MembershipAuthorityProtocol = options.protocol
    ?? (parsedUrl.pathname.endsWith('/storage-membership')
      ? YLF_STORAGE_MEMBERSHIP_CONTRACT
      : YLF_MEMBERSHIP_AUTHORITY_CONTRACT)
  const headerName = protocol === YLF_STORAGE_MEMBERSHIP_CONTRACT
    ? YLF_STORAGE_MEMBERSHIP_HEADER
    : YLF_MEMBERSHIP_AUTHORITY_HEADER

  const expectedAuthority = (options.expectedAuthority ?? 'native').trim() || 'native'
  const timeoutMs = Math.max(100, Math.floor(options.timeoutMs ?? 5000))
  const cacheTtlMs = Math.max(0, Math.floor(options.cacheTtlMs ?? 0))
  const maxCacheEntries = Math.max(1, Math.floor(options.maxCacheEntries ?? 1024))
  const fetchImpl = options.fetch ?? fetch
  const nowFn = options.now ?? (() => Date.now())

  const cache = new Map<string, { result: MembershipAuthorityResult, updatedAt: number }>()

  function setCache(uid: string, result: MembershipAuthorityResult): void {
    if (cacheTtlMs <= 0 || result.status === 'unavailable')
      return
    if (!cache.has(uid) && cache.size >= maxCacheEntries) {
      const oldestKey = cache.keys().next().value
      if (oldestKey)
        cache.delete(oldestKey)
    }
    cache.set(uid, { result, updatedAt: nowFn() })
  }

  return {
    clearCache(uid?: string): void {
      if (uid === undefined)
        cache.clear()
      else
        cache.delete(uid)
    },

    async resolve(
      uid: string,
      resolveOptions: MembershipAuthorityResolveOptions = {},
    ): Promise<MembershipAuthorityResult> {
      const unavailable: MembershipAuthorityResult = {
        status: 'unavailable',
        active: false,
        expireAt: null,
        level: null,
      }

      if (!uid || uid !== uid.trim() || uid.length > 64 || uid === 'anon')
        return unavailable

      const bypassCache = resolveOptions.bypassCache === true
      if (bypassCache)
        cache.delete(uid)

      if (!bypassCache && cacheTtlMs > 0) {
        const cached = cache.get(uid)
        if (cached && (nowFn() - cached.updatedAt) < cacheTtlMs)
          return cached.result
        if (cached)
          cache.delete(uid)
      }

      const nonce = generateNonceHex()
      try {
        const response = await fetchImpl(parsedUrl.href, {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'Authorization': `Bearer ${secret}`,
            [headerName]: protocol,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            contract: protocol,
            uid,
            nonce,
          }),
        })
        if (!response.ok)
          return unavailable

        const data = await response.json().catch(() => null)
        if (!isPlainObject(data))
          return unavailable

        if (
          data.contract !== protocol
          || data.uid !== uid
          || data.nonce !== nonce
          || data.authority !== expectedAuthority
          || typeof data.tenant !== 'string'
          || data.tenant.trim().length === 0
        ) {
          return unavailable
        }

        if (protocol === YLF_MEMBERSHIP_AUTHORITY_CONTRACT && typeof data.membershipActive !== 'boolean')
          return unavailable

        let parsedMembership: { expireAt: number | null, level: string | number | null } | null = null
        if (data.membership !== null) {
          parsedMembership = parseMembershipRecord(data.membership)
          if (!parsedMembership)
            return unavailable
        }

        const expireAt = parsedMembership?.expireAt ?? null
        const level = parsedMembership?.level ?? null
        const computedActive = expireAt !== null && expireAt > nowFn()

        if (protocol === YLF_MEMBERSHIP_AUTHORITY_CONTRACT && data.membershipActive === true && !computedActive)
          return unavailable

        const active = protocol === YLF_MEMBERSHIP_AUTHORITY_CONTRACT
          ? data.membershipActive === true && computedActive
          : computedActive

        const result: MembershipAuthorityResult = {
          status: active ? 'active' : 'inactive',
          active,
          expireAt,
          level,
        }
        setCache(uid, result)
        return result
      }
      catch {
        return unavailable
      }
    },
  }
}
