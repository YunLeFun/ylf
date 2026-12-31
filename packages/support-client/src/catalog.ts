import {
  BUNDLED_RECOMMENDATIONS_DOCUMENT,
  BUNDLED_SOCIAL_DOCUMENT,
  SUPPORT_BRAND_ICONS,
} from './catalog-data'
import { SupportClientError } from './index'

export { SUPPORT_BRAND_ICONS }

/** Schema version accepted by the recommendations & social catalog format. */
export const RECOMMENDATIONS_SCHEMA_VERSION = 1 as const

/** Canonical remote recommendations catalog URL shared with Apple & Android SDKs. */
export const RECOMMENDATIONS_ENDPOINT = 'https://raw.githubusercontent.com/YunLeFun/ylf/main/packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json' as const

/** Default client cache TTL for remote recommendations (1 hour). */
export const DEFAULT_RECOMMENDATIONS_CACHE_TTL_MS = 3_600_000 as const

/** Maximum accepted payload size for recommendations JSON (64 KiB). */
export const MAX_RECOMMENDATIONS_BYTES = 65_536 as const

/** Default localStorage key for cached recommendations. */
export const RECOMMENDATIONS_STORAGE_KEY = 'yunlefun.support.recommendations.v1' as const

/** Canonical YunLeFun privacy policy URL. */
export const DEFAULT_PRIVACY_POLICY_URL = 'https://www.yunle.fun/docs/privacy-policy' as const

/** Canonical YunLeFun official WeChat account name. */
export const OFFICIAL_WECHAT_ACCOUNT = '云乐坊工作室' as const

/** Accent style tokens accepted for product fallback icon badges. */
export const SUPPORT_APP_ACCENT_STYLES = ['indigo', 'orange', 'blue', 'cyan'] as const

export type SupportAppAccentStyle = typeof SUPPORT_APP_ACCENT_STYLES[number]

export type SupportBrandIconId = keyof typeof SUPPORT_BRAND_ICONS

export interface SupportBrandIconDefinition {
  readonly viewBox: string
  readonly path: string
}

export interface SupportAppCatalogItem {
  readonly id: string
  readonly name: string
  readonly subtitle: string
  readonly systemImage: string
  readonly accentStyle: SupportAppAccentStyle
  readonly appStoreID?: string
  readonly websiteURL: string
  readonly iconURL?: string
}

export interface SupportSocialLink {
  readonly id: string
  readonly title: string
  readonly value?: string
  readonly url?: string
}

export interface FetchRecommendationsOptions {
  /** Override catalog URL (must be canonical endpoint, official yunle.fun HTTPS, or loopback HTTP). */
  readonly endpoint?: string
  /** Custom fetch implementation for tests or restricted runtimes. */
  readonly fetch?: typeof globalThis.fetch
  /** Request timeout in milliseconds (defaults to 10_000). */
  readonly timeoutMs?: number
  /** Optional caller abort signal. */
  readonly signal?: AbortSignal
}

export interface CachedRecommendationsResult {
  readonly items: SupportAppCatalogItem[]
  readonly updatedAt: number
  readonly fresh: boolean
}

const PRODUCT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const STORE_ID_PATTERN = /^\d{1,18}$/
const ACCENT_STYLE_SET = new Set<string>(SUPPORT_APP_ACCENT_STYLES)
const DEFAULT_FETCH_TIMEOUT_MS = 10_000

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLoopbackHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' || url.username || url.password)
      return false
    return url.hostname === 'localhost'
      || url.hostname === '127.0.0.1'
      || url.hostname === '[::1]'
  }
  catch {
    return false
  }
}

/**
 * Returns true only for HTTPS URLs hosted on `yunle.fun` or its subdomains,
 * without embedded credentials or explicit port numbers.
 */
export function isOfficialYunleUrl(raw: string): boolean {
  if (typeof raw !== 'string')
    return false
  const authorityMatch = /^https:\/\/([^/?#]+)/i.exec(raw)
  if (!authorityMatch)
    return false
  const authority = authorityMatch[1]
  if (authority.includes('@') || authority.includes(':'))
    return false
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port)
    return false
  const host = url.hostname.toLowerCase()
  return host === 'yunle.fun' || host.endsWith('.yunle.fun')
}

function isSafeHttpsUrl(raw: string): boolean {
  if (typeof raw !== 'string')
    return false
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    return false
  }
  return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
}

function parseJsonInput(input: unknown, label: string): unknown {
  if (typeof input !== 'string')
    return input
  try {
    return JSON.parse(input) as unknown
  }
  catch {
    throw new SupportClientError('INVALID_INPUT', `${label} is not valid JSON`)
  }
}

/**
 * Parse and strictly validate a recommendations catalog v1 document.
 * Matches the field constraints enforced by Apple (`YunleSupportUI`) and Android (`fun.yunle:support-ui`).
 */
export function parseRecommendationsCatalog(input: unknown): SupportAppCatalogItem[] {
  const document = parseJsonInput(input, 'Recommendations catalog')
  if (!isRecord(document))
    throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog must be an object')
  if (document.schemaVersion !== RECOMMENDATIONS_SCHEMA_VERSION)
    throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog schemaVersion is not supported')
  if (!Array.isArray(document.items) || document.items.length > 32)
    throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog items must be an array of at most 32 entries')

  const seen = new Set<string>()
  const result: SupportAppCatalogItem[] = []
  for (const row of document.items) {
    if (!isRecord(row))
      throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog item must be an object')
    const id = row.id
    const name = row.name
    const subtitle = row.subtitle
    const systemImage = row.systemImage
    const accentStyle = row.accentStyle
    const appStoreID = row.appStoreID
    const websiteURL = row.websiteURL
    const iconURL = row.iconURL

    if (typeof id !== 'string' || !PRODUCT_ID_PATTERN.test(id) || seen.has(id))
      throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog item has an invalid or duplicate id')
    seen.add(id)

    if (typeof name !== 'string' || !name.trim() || name.length > 48)
      throw new SupportClientError('INVALID_INPUT', `Recommendations catalog item "${id}" has an invalid name`)
    if (typeof subtitle !== 'string' || subtitle.length > 160)
      throw new SupportClientError('INVALID_INPUT', `Recommendations catalog item "${id}" has an invalid subtitle`)
    if (typeof systemImage !== 'string' || !systemImage.trim())
      throw new SupportClientError('INVALID_INPUT', `Recommendations catalog item "${id}" has an invalid systemImage`)
    if (typeof accentStyle !== 'string' || !ACCENT_STYLE_SET.has(accentStyle))
      throw new SupportClientError('INVALID_INPUT', `Recommendations catalog item "${id}" has an invalid accentStyle`)
    if (appStoreID !== undefined && appStoreID !== null && (typeof appStoreID !== 'string' || !STORE_ID_PATTERN.test(appStoreID)))
      throw new SupportClientError('INVALID_INPUT', `Recommendations catalog item "${id}" has an invalid appStoreID`)
    if (typeof websiteURL !== 'string' || !isOfficialYunleUrl(websiteURL))
      throw new SupportClientError('INVALID_INPUT', `Recommendations catalog item "${id}" has an invalid websiteURL`)
    if (iconURL !== undefined && iconURL !== null && (typeof iconURL !== 'string' || !isOfficialYunleUrl(iconURL)))
      throw new SupportClientError('INVALID_INPUT', `Recommendations catalog item "${id}" has an invalid iconURL`)

    const item: SupportAppCatalogItem = {
      id,
      name,
      subtitle,
      systemImage,
      accentStyle: accentStyle as SupportAppAccentStyle,
      websiteURL,
      ...(typeof appStoreID === 'string' ? { appStoreID } : {}),
      ...(typeof iconURL === 'string' ? { iconURL } : {}),
    }
    result.push(Object.freeze(item))
  }
  return result
}

/**
 * Parse and validate a social links v1 document.
 */
export function parseSocialCatalog(input: unknown): SupportSocialLink[] {
  const document = parseJsonInput(input, 'Social catalog')
  if (!isRecord(document))
    throw new SupportClientError('INVALID_INPUT', 'Social catalog must be an object')
  if (document.schemaVersion !== RECOMMENDATIONS_SCHEMA_VERSION)
    throw new SupportClientError('INVALID_INPUT', 'Social catalog schemaVersion is not supported')
  if (!Array.isArray(document.items))
    throw new SupportClientError('INVALID_INPUT', 'Social catalog items must be an array')

  const seen = new Set<string>()
  const result: SupportSocialLink[] = []
  for (const row of document.items) {
    if (!isRecord(row))
      throw new SupportClientError('INVALID_INPUT', 'Social catalog item must be an object')
    const id = row.id
    const title = row.title
    const value = row.value
    const url = row.url

    if (typeof id !== 'string' || !PRODUCT_ID_PATTERN.test(id) || seen.has(id))
      throw new SupportClientError('INVALID_INPUT', 'Social catalog item has an invalid or duplicate id')
    seen.add(id)
    if (typeof title !== 'string' || !title.trim())
      throw new SupportClientError('INVALID_INPUT', `Social catalog item "${id}" has an invalid title`)
    if (value !== undefined && value !== null && typeof value !== 'string')
      throw new SupportClientError('INVALID_INPUT', `Social catalog item "${id}" has an invalid value`)

    if (id === 'wechat') {
      if ((url !== undefined && url !== null) || typeof value !== 'string' || !value.trim())
        throw new SupportClientError('INVALID_INPUT', 'WeChat social entry must include a value and omit url')
    }
    else if (typeof url !== 'string' || !isSafeHttpsUrl(url)) {
      throw new SupportClientError('INVALID_INPUT', `Social catalog item "${id}" has an invalid url`)
    }

    const entry: SupportSocialLink = {
      id,
      title,
      ...(typeof value === 'string' ? { value } : {}),
      ...(typeof url === 'string' ? { url } : {}),
    }
    result.push(Object.freeze(entry))
  }
  return result
}

/** Bundled offline recommendations catalog generated from apple-support Resources. */
export const DEFAULT_RECOMMENDATIONS: readonly SupportAppCatalogItem[] = Object.freeze(
  parseRecommendationsCatalog(BUNDLED_RECOMMENDATIONS_DOCUMENT),
)

/** Bundled offline social links generated from apple-support Resources. */
export const DEFAULT_SOCIAL_LINKS: readonly SupportSocialLink[] = Object.freeze(
  parseSocialCatalog(BUNDLED_SOCIAL_DOCUMENT),
)

/**
 * Filter recommendations to exclude the current product ID (case/whitespace insensitive).
 * Returns a shallow copy containing all items when `excludingProductId` is null/blank.
 */
export function filterRecommendations(
  items: readonly SupportAppCatalogItem[],
  excludingProductId?: string | null,
): SupportAppCatalogItem[] {
  const normalized = excludingProductId?.trim().toLowerCase()
  if (!normalized)
    return [...items]
  return items.filter(item => item.id.toLowerCase() !== normalized)
}

function validateEndpoint(endpoint: string): string {
  if (endpoint === RECOMMENDATIONS_ENDPOINT || isOfficialYunleUrl(endpoint) || isLoopbackHttpUrl(endpoint))
    return endpoint
  throw new SupportClientError('INVALID_ORIGIN', 'Recommendations endpoint is not allowed')
}

async function readResponseTextLimited(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers?.get?.('content-length')
  if (contentLength) {
    const parsedLength = Number.parseInt(contentLength, 10)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes)
      throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog exceeds maximum size')
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const next = await reader.read()
        if (next.done)
          break
        total += next.value.byteLength
        if (total > maxBytes)
          throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog exceeds maximum size')
        chunks.push(next.value)
      }
    }
    finally {
      try {
        await reader.cancel()
      }
      catch {
        // Ignore cancellation failures after stream completes or aborts.
      }
      reader.releaseLock()
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(merged)
  }

  const text = await response.text()
  const byteLength = new TextEncoder().encode(text).byteLength
  if (byteLength > maxBytes)
    throw new SupportClientError('INVALID_INPUT', 'Recommendations catalog exceeds maximum size')
  return text
}

/**
 * Fetch and strictly validate the remote recommendations catalog.
 * Disables redirects and credentials and enforces a 64 KiB body limit.
 */
export async function fetchRecommendationsCatalog(
  options: FetchRecommendationsOptions = {},
): Promise<SupportAppCatalogItem[]> {
  const endpoint = validateEndpoint(options.endpoint ?? RECOMMENDATIONS_ENDPOINT)
  const fetchFn = options.fetch ?? globalThis.fetch
  if (typeof fetchFn !== 'function')
    throw new SupportClientError('INVALID_INPUT', 'Fetch API is not available')

  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onExternalAbort = () => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer)
      throw options.signal.reason ?? new Error('Aborted')
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const response = await fetchFn(endpoint, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      headers: {
        accept: 'application/json',
      },
      signal: controller.signal,
    })
    if (!response.ok)
      throw new SupportClientError('INVALID_INPUT', `Recommendations request failed with HTTP ${response.status}`)
    const text = await readResponseTextLimited(response, MAX_RECOMMENDATIONS_BYTES)
    return parseRecommendationsCatalog(text)
  }
  catch (error) {
    if (timedOut)
      throw new SupportClientError('INVALID_INPUT', 'Recommendations request timed out')
    throw error
  }
  finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onExternalAbort)
  }
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
  }
  catch {
    return null
  }
}

/**
 * Safely read and validate cached recommendations from Web Storage.
 * Returns `null` when missing, inaccessible, or corrupted.
 */
export function readCachedRecommendations(
  storage: Storage | null = getDefaultStorage(),
  ttlMs: number = DEFAULT_RECOMMENDATIONS_CACHE_TTL_MS,
  now: number = Date.now(),
): CachedRecommendationsResult | null {
  if (!storage)
    return null
  try {
    const raw = storage.getItem(RECOMMENDATIONS_STORAGE_KEY)
    if (!raw)
      return null
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed) || typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt))
      return null
    const items = parseRecommendationsCatalog(parsed.document)
    const age = now - parsed.updatedAt
    const fresh = age >= 0 && age < ttlMs
    return {
      items,
      updatedAt: parsed.updatedAt,
      fresh,
    }
  }
  catch {
    return null
  }
}

/**
 * Safely persist validated recommendations into Web Storage.
 */
export function writeCachedRecommendations(
  items: readonly SupportAppCatalogItem[],
  storage: Storage | null = getDefaultStorage(),
  now: number = Date.now(),
): void {
  if (!storage)
    return
  try {
    const validated = parseRecommendationsCatalog({
      schemaVersion: RECOMMENDATIONS_SCHEMA_VERSION,
      items,
    })
    storage.setItem(
      RECOMMENDATIONS_STORAGE_KEY,
      JSON.stringify({
        updatedAt: now,
        document: {
          schemaVersion: RECOMMENDATIONS_SCHEMA_VERSION,
          items: validated,
        },
      }),
    )
  }
  catch {
    // Ignore quota/security errors or invalid cache writes.
  }
}
