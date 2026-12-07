import type { AuthFetch } from './client'
import {
  isPlaceholderAuthEmail,
  isSecureAuthUrl,
  resolveAuthEndpoints,
  YLF_AUTH_ISSUER,
} from './protocol'

const BEARER_HEADER_RE = /^Bearer ([\w.-]{16,8192})$/
const COMPACT_TOKEN_RE = /^[\w.-]{16,8192}$/
const DEFAULT_USERINFO_TIMEOUT_MS = 5_000
const INACTIVE_ACCOUNT_STATUSES = new Set(['banned', 'disabled', 'suspended', 'deleted'])

export type AuthVerificationErrorCode
  = | 'INVALID_INPUT'
    | 'AUTH_REQUIRED'
    | 'FORBIDDEN'
    | 'NOT_CONFIGURED'
    | 'SERVICE_UNAVAILABLE'

export class AuthVerificationError extends Error {
  constructor(
    readonly statusCode: 400 | 401 | 403 | 503,
    readonly code: AuthVerificationErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AuthVerificationError'
  }
}

export interface FetchUserInfoOptions {
  issuer?: string
  userinfoEndpoint?: string
  allowLocalhostHttp?: boolean
  fetch?: AuthFetch
  timeoutMs?: number
  allowAnonymous?: boolean
  stripPlaceholderEmail?: boolean
}

export interface VerifiedUserInfo {
  userId: string
  name?: string
  nickname?: string
  preferredUsername?: string
  email?: string
  emailVerified?: boolean
  phoneNumber?: string
  phoneNumberVerified?: boolean
  picture?: string
  raw: Record<string, unknown>
}

/**
 * Extracts a raw bearer token from an HTTP Authorization header using strict `Bearer <token>` matching.
 */
export function extractBearerToken(authorizationHeader: unknown): string | null {
  if (typeof authorizationHeader !== 'string')
    return null
  const match = authorizationHeader.trim().match(BEARER_HEADER_RE)
  return match?.[1] ?? null
}

/**
 * Reads and validates an access token from either a raw compact JWT or `Bearer <token>` header.
 */
export function readTokenInput(tokenOrHeader: unknown): string {
  if (typeof tokenOrHeader !== 'string')
    throw new AuthVerificationError(401, 'AUTH_REQUIRED', 'Access token is required')

  const trimmed = tokenOrHeader.trim()
  if (!trimmed)
    throw new AuthVerificationError(401, 'AUTH_REQUIRED', 'Access token is required')

  if (trimmed.startsWith('Bearer ')) {
    const extracted = extractBearerToken(trimmed)
    if (!extracted)
      throw new AuthVerificationError(401, 'AUTH_REQUIRED', 'Malformed Authorization bearer header')
    return extracted
  }

  if (!COMPACT_TOKEN_RE.test(trimmed))
    throw new AuthVerificationError(401, 'AUTH_REQUIRED', 'Malformed access token')

  return trimmed
}

/**
 * Fetches and validates user profile claims from the OIDC userinfo endpoint.
 */
export async function fetchUserInfo(
  accessTokenOrHeader: unknown,
  options: FetchUserInfoOptions = {},
): Promise<VerifiedUserInfo> {
  const token = readTokenInput(accessTokenOrHeader)

  let userinfoEndpoint: string
  try {
    const endpoints = resolveAuthEndpoints(options.issuer ?? YLF_AUTH_ISSUER, {
      userinfoEndpoint: options.userinfoEndpoint,
      allowLocalhostHttp: options.allowLocalhostHttp,
    })
    userinfoEndpoint = endpoints.userinfoEndpoint
  }
  catch (err) {
    throw new AuthVerificationError(
      503,
      'NOT_CONFIGURED',
      err instanceof Error ? err.message : 'Userinfo endpoint is misconfigured',
    )
  }

  const fetcher = options.fetch ?? globalThis.fetch
  if (typeof fetcher !== 'function')
    throw new AuthVerificationError(503, 'SERVICE_UNAVAILABLE', 'Fetch API is unavailable in this runtime')

  let response: Response
  try {
    response = await fetcher(userinfoEndpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_USERINFO_TIMEOUT_MS),
    })
  }
  catch {
    throw new AuthVerificationError(503, 'SERVICE_UNAVAILABLE', 'Failed to reach auth userinfo endpoint')
  }

  if (response.status === 401)
    throw new AuthVerificationError(401, 'AUTH_REQUIRED', 'Access token was rejected by userinfo endpoint')
  if (response.status === 403)
    throw new AuthVerificationError(403, 'FORBIDDEN', 'Access to userinfo endpoint was forbidden')
  if (!response.ok)
    throw new AuthVerificationError(503, 'SERVICE_UNAVAILABLE', `Userinfo endpoint responded with HTTP ${response.status}`)

  let raw: Record<string, unknown>
  try {
    raw = (await response.json()) as Record<string, unknown>
  }
  catch {
    throw new AuthVerificationError(503, 'SERVICE_UNAVAILABLE', 'Userinfo endpoint returned invalid JSON')
  }

  const userId = typeof raw?.sub === 'string' ? raw.sub.trim() : ''
  if (!userId)
    throw new AuthVerificationError(401, 'AUTH_REQUIRED', 'Userinfo payload is missing sub')

  const isAnonymous = raw.isAnonymous === true || raw.is_anonymous === true
  if (isAnonymous && options.allowAnonymous !== true)
    throw new AuthVerificationError(403, 'FORBIDDEN', 'Anonymous users are not allowed')

  const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
  if (
    raw.banned === true
    || raw.disabled === true
    || raw.suspended === true
    || raw.deleted === true
    || (status && INACTIVE_ACCOUNT_STATUSES.has(status))
  ) {
    throw new AuthVerificationError(403, 'FORBIDDEN', 'User account is disabled or suspended')
  }

  const emailVerified = typeof raw.email_verified === 'boolean'
    ? raw.email_verified
    : typeof raw.emailVerified === 'boolean'
      ? raw.emailVerified
      : undefined
  const phoneNumber = typeof raw.phone_number === 'string'
    ? raw.phone_number
    : typeof raw.phoneNumber === 'string'
      ? raw.phoneNumber
      : undefined
  const phoneNumberVerified = typeof raw.phone_number_verified === 'boolean'
    ? raw.phone_number_verified
    : typeof raw.phoneNumberVerified === 'boolean'
      ? raw.phoneNumberVerified
      : undefined

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined
  const nickname = typeof raw.nickname === 'string' && raw.nickname.trim() ? raw.nickname.trim() : undefined
  const preferredUsername = typeof raw.preferred_username === 'string' && raw.preferred_username.trim()
    ? raw.preferred_username.trim()
    : undefined
  const rawPicture = typeof raw.picture === 'string' ? raw.picture.trim() : ''
  const picture = rawPicture && isSecureAuthUrl(rawPicture, { allowLocalhostHttp: options.allowLocalhostHttp })
    ? rawPicture
    : undefined

  const rawEmail = typeof raw.email === 'string' && raw.email ? raw.email : undefined
  const email = rawEmail && !(options.stripPlaceholderEmail === true && isPlaceholderAuthEmail(rawEmail))
    ? rawEmail
    : undefined

  return {
    userId,
    ...(name ? { name } : {}),
    ...(nickname ? { nickname } : {}),
    ...(preferredUsername ? { preferredUsername } : {}),
    ...(email ? { email } : {}),
    ...(emailVerified !== undefined ? { emailVerified } : {}),
    ...(phoneNumber ? { phoneNumber } : {}),
    ...(phoneNumberVerified !== undefined ? { phoneNumberVerified } : {}),
    ...(picture ? { picture } : {}),
    raw,
  }
}
