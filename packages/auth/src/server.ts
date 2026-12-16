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
import {
  AuthVerificationError,
  extractBearerToken,
  fetchUserInfo,
  readTokenInput,
} from './userinfo'

export { createServerTokenGrant } from './grant'
export type { ServerTokenGrant, ServerTokenGrantOptions } from './grant'
export {
  createAccountStatusClient,
  createMembershipAuthorityClient,
  YLF_MEMBERSHIP_AUTHORITY_CONTRACT,
  YLF_MEMBERSHIP_AUTHORITY_HEADER,
  YLF_STORAGE_MEMBERSHIP_CONTRACT,
  YLF_STORAGE_MEMBERSHIP_HEADER,
} from './internal'
export type {
  AccountStatusClient,
  AccountStatusClientOptions,
  AccountStatusDecision,
  MembershipAuthorityClient,
  MembershipAuthorityClientOptions,
  MembershipAuthorityProtocol,
  MembershipAuthorityResolveOptions,
  MembershipAuthorityResult,
  MembershipAuthorityStatus,
} from './internal'
export {
  AuthVerificationError,
  extractBearerToken,
  fetchUserInfo,
  YLF_AUTH_ISSUER,
  YLF_AUTH_JWKS_URI,
  YLF_AUTH_USERINFO_ENDPOINT,
}
export type {
  AuthVerificationErrorCode,
  FetchUserInfoOptions,
  VerifiedUserInfo,
} from './userinfo'

const DEFAULT_JWKS_TIMEOUT_MS = 5_000
const DEFAULT_CLOCK_TOLERANCE_SECONDS = 5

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

const remoteJwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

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
