import type {
  CryptoKey,
  JWK,
  JWTPayload,
  JWTVerifyGetKey,
  JWTVerifyOptions,
  KeyObject,
} from 'jose'
import type { AuthFetch } from './client'
import {
  createRemoteJWKSet,
  customFetch,
  errors,
  jwtVerify,
} from 'jose'
import {
  isSecureAuthUrl,
  resolveAuthEndpoints,
  YLF_AUTH_ISSUER,
  YLF_AUTH_JWKS_URI,
  YLF_AUTH_USERINFO_ENDPOINT,
} from './protocol'

export {
  YLF_AUTH_ISSUER,
  YLF_AUTH_JWKS_URI,
  YLF_AUTH_USERINFO_ENDPOINT,
}

const BEARER_HEADER_RE = /^Bearer ([\w.-]{16,8192})$/
const COMPACT_TOKEN_RE = /^[\w.-]{16,8192}$/
const DEFAULT_USERINFO_TIMEOUT_MS = 5_000
const DEFAULT_JWKS_TIMEOUT_MS = 5_000
const DEFAULT_CLOCK_TOLERANCE_SECONDS = 5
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

export type AuthVerificationKey
  = | CryptoKey
    | KeyObject
    | JWK
    | Uint8Array
    | JWTVerifyGetKey

export interface VerifyAccessTokenConfig {
  resource: string
  issuer?: string
  jwksUri?: string
  allowedClientIds?: readonly string[]
  requiredScopes?: readonly string[]
  clockToleranceSeconds?: number
  maxTokenAgeSeconds?: number
  allowLocalhostHttp?: boolean
}

export interface VerifyAccessTokenDependencies {
  key?: AuthVerificationKey
  fetch?: AuthFetch
}

export interface VerifiedAuthToken {
  userId: string
  clientId: string
  audience: string | string[]
  scopes: string[]
  sessionId?: string
  issuedAt: number
  expiresAt: number
  claims: JWTPayload
}

export interface FetchUserInfoOptions {
  issuer?: string
  userinfoEndpoint?: string
  allowLocalhostHttp?: boolean
  fetch?: AuthFetch
  timeoutMs?: number
  allowAnonymous?: boolean
}

export interface VerifiedUserInfo {
  userId: string
  name?: string
  email?: string
  emailVerified?: boolean
  phoneNumber?: string
  phoneNumberVerified?: boolean
  picture?: string
  raw: Record<string, unknown>
}

const remoteJwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

/**
 * Extracts a raw bearer token from an HTTP Authorization header using strict `Bearer <token>` matching.
 */
export function extractBearerToken(authorizationHeader: unknown): string | null {
  if (typeof authorizationHeader !== 'string')
    return null
  const match = authorizationHeader.trim().match(BEARER_HEADER_RE)
  return match?.[1] ?? null
}

function readTokenInput(tokenOrHeader: unknown): string {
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

function getVerificationKey(
  jwksUri: string,
  dependencies: VerifyAccessTokenDependencies,
): AuthVerificationKey {
  if (dependencies.key)
    return dependencies.key

  if (dependencies.fetch) {
    return createRemoteJWKSet(new URL(jwksUri), {
      [customFetch]: dependencies.fetch,
      timeoutDuration: DEFAULT_JWKS_TIMEOUT_MS,
    })
  }

  let cached = remoteJwksCache.get(jwksUri)
  if (!cached) {
    cached = createRemoteJWKSet(new URL(jwksUri), {
      timeoutDuration: DEFAULT_JWKS_TIMEOUT_MS,
    })
    remoteJwksCache.set(jwksUri, cached)
  }
  return cached
}

function isTokenValidationFailure(err: unknown): boolean {
  return (
    err instanceof errors.JWTExpired
    || err instanceof errors.JWTClaimValidationFailed
    || err instanceof errors.JWTInvalid
    || err instanceof errors.JWSSignatureVerificationFailed
    || err instanceof errors.JWSInvalid
    || err instanceof errors.JWKSNoMatchingKey
    || err instanceof errors.JWKSMultipleMatchingKeys
  )
}

function parseScopes(scopeClaim: unknown): string[] {
  if (typeof scopeClaim !== 'string')
    return []
  const unique: string[] = []
  const seen = new Set<string>()
  for (const part of scopeClaim.split(/\s+/)) {
    const trimmed = part.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      unique.push(trimmed)
    }
  }
  return unique
}

/**
 * Verifies an EdDSA (`at+jwt`) access token issued by auth.yunle.fun against resource, issuer, and JWKS.
 */
export async function verifyAccessToken(
  tokenOrHeader: unknown,
  config: VerifyAccessTokenConfig,
  dependencies: VerifyAccessTokenDependencies = {},
): Promise<VerifiedAuthToken> {
  const security = { allowLocalhostHttp: config.allowLocalhostHttp }
  const resource = typeof config.resource === 'string' ? config.resource.trim() : ''

  let issuer: string
  let jwksUri: string
  try {
    if (!isSecureAuthUrl(resource, security))
      throw new Error('Invalid resource indicator')

    const endpoints = resolveAuthEndpoints(config.issuer ?? YLF_AUTH_ISSUER, {
      jwksUri: config.jwksUri,
      allowLocalhostHttp: config.allowLocalhostHttp,
    })
    issuer = endpoints.issuer
    jwksUri = endpoints.jwksUri
  }
  catch (err) {
    throw new AuthVerificationError(
      503,
      'NOT_CONFIGURED',
      err instanceof Error ? err.message : 'Auth verifier is misconfigured',
    )
  }

  const token = readTokenInput(tokenOrHeader)
  const verificationKey = getVerificationKey(jwksUri, dependencies)

  const verifyOptions: JWTVerifyOptions = {
    issuer,
    audience: resource,
    algorithms: ['EdDSA'],
    typ: 'at+jwt',
    requiredClaims: ['iat', 'exp', 'sub', 'azp', 'client_id'],
    clockTolerance: config.clockToleranceSeconds ?? DEFAULT_CLOCK_TOLERANCE_SECONDS,
    ...(config.maxTokenAgeSeconds ? { maxTokenAge: config.maxTokenAgeSeconds } : {}),
  }

  let payload: JWTPayload
  try {
    const verified = await jwtVerify(token, verificationKey as Parameters<typeof jwtVerify>[1], verifyOptions)
    payload = verified.payload
  }
  catch (err) {
    if (err instanceof AuthVerificationError)
      throw err
    if (isTokenValidationFailure(err)) {
      throw new AuthVerificationError(
        401,
        'AUTH_REQUIRED',
        err instanceof Error ? err.message : 'Invalid or expired access token',
      )
    }
    throw new AuthVerificationError(
      503,
      'SERVICE_UNAVAILABLE',
      err instanceof Error ? err.message : 'Unable to verify access token with JWKS',
    )
  }

  const userId = typeof payload.sub === 'string' ? payload.sub.trim() : ''
  const clientId = typeof payload.client_id === 'string' ? payload.client_id.trim() : ''
  const azp = typeof payload.azp === 'string' ? payload.azp.trim() : ''
  const issuedAt = payload.iat
  const expiresAt = payload.exp

  if (
    !userId
    || !clientId
    || !azp
    || azp !== clientId
    || typeof issuedAt !== 'number'
    || typeof expiresAt !== 'number'
  ) {
    throw new AuthVerificationError(401, 'AUTH_REQUIRED', 'Access token has invalid identity or client claims')
  }

  if (config.allowedClientIds && config.allowedClientIds.length > 0 && !config.allowedClientIds.includes(clientId))
    throw new AuthVerificationError(403, 'FORBIDDEN', `Client ${clientId} is not allowed for this resource`)

  const scopes = parseScopes(payload.scope)
  if (config.requiredScopes && config.requiredScopes.length > 0) {
    const scopeSet = new Set(scopes)
    for (const required of config.requiredScopes) {
      if (!scopeSet.has(required))
        throw new AuthVerificationError(403, 'FORBIDDEN', `Missing required scope: ${required}`)
    }
  }

  const sessionId = typeof payload.sid === 'string' && payload.sid.trim() ? payload.sid.trim() : undefined

  return {
    userId,
    clientId,
    audience: payload.aud as string | string[],
    scopes,
    ...(sessionId ? { sessionId } : {}),
    issuedAt,
    expiresAt,
    claims: payload,
  }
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

  return {
    userId,
    ...(typeof raw.name === 'string' && raw.name ? { name: raw.name } : {}),
    ...(typeof raw.email === 'string' && raw.email ? { email: raw.email } : {}),
    ...(emailVerified !== undefined ? { emailVerified } : {}),
    ...(phoneNumber ? { phoneNumber } : {}),
    ...(phoneNumberVerified !== undefined ? { phoneNumberVerified } : {}),
    ...(typeof raw.picture === 'string' && raw.picture ? { picture: raw.picture } : {}),
    raw,
  }
}
