import type {
  VerifiedAuthToken,
  VerifyAccessTokenConfig,
  VerifyAccessTokenDependencies,
} from '@yunlefun/auth/server'
import type { McpAuthOutcome, McpToolDefinition } from './index'
import {
  AuthVerificationError,
  verifyAccessToken,
  YLF_AUTH_ISSUER,
} from '@yunlefun/auth/server'

/** RFC 6750 Bearer challenge parameters formatted into `WWW-Authenticate`. */
export interface BearerChallengeOptions {
  realm?: string
  resourceMetadataUrl?: string
  error?: 'invalid_request' | 'invalid_token' | 'insufficient_scope'
  errorDescription?: string
  scope?: string
}

/** RFC 9728 OAuth 2.0 Protected Resource Metadata configuration. */
export interface ProtectedResourceMetadataOptions {
  resource: string
  authorizationServers: readonly string[]
  scopesSupported?: readonly string[]
  bearerMethodsSupported?: readonly string[]
  resourceName?: string
  resourceDocumentation?: string
}

/** Options configuring {@link createYunleBearerAuthenticator}. */
export interface YunleBearerAuthenticatorOptions extends VerifyAccessTokenConfig {
  realm?: string
  resourceMetadataUrl?: string
  /** Optional product-specific lifecycle/active-account check invoked after JWT verification. */
  assertActiveAccount?: (token: VerifiedAuthToken, request: Request) => Promise<boolean> | boolean
  dependencies?: VerifyAccessTokenDependencies
}

function escapeQuotedString(raw: string): string {
  // HTTP header values must remain printable US-ASCII ByteStrings.
  let ascii = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    ascii += code >= 0x20 && code <= 0x7E
      ? raw[i]!
      : ' '
  }
  return ascii
    .replace(/ +/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .trim()
}

/**
 * Format an RFC 6750 `WWW-Authenticate: Bearer ...` challenge header with optional RFC 9728
 * `resource_metadata` discovery pointer.
 */
export function formatBearerChallenge(options: BearerChallengeOptions = {}): string {
  const parts: string[] = []
  if (options.realm)
    parts.push(`realm="${escapeQuotedString(options.realm)}"`)
  if (options.resourceMetadataUrl)
    parts.push(`resource_metadata="${escapeQuotedString(options.resourceMetadataUrl)}"`)
  if (options.error)
    parts.push(`error="${options.error}"`)
  if (options.errorDescription)
    parts.push(`error_description="${escapeQuotedString(options.errorDescription)}"`)
  if (options.scope)
    parts.push(`scope="${escapeQuotedString(options.scope)}"`)
  return parts.length > 0 ? `Bearer ${parts.join(', ')}` : 'Bearer'
}

/**
 * Create a framework-agnostic RFC 9728 `/.well-known/oauth-protected-resource` metadata handler.
 */
export function createProtectedResourceMetadataHandler(
  options: ProtectedResourceMetadataOptions,
): (request: Request) => Response {
  const payload = {
    resource: options.resource.trim(),
    authorization_servers: [...options.authorizationServers],
    ...(options.scopesSupported ? { scopes_supported: [...options.scopesSupported] } : {}),
    bearer_methods_supported: [...(options.bearerMethodsSupported ?? ['header'])],
    ...(options.resourceName ? { resource_name: options.resourceName } : {}),
    ...(options.resourceDocumentation ? { resource_documentation: options.resourceDocumentation } : {}),
  }

  return (request: Request): Response => {
    const baseHeaders: Record<string, string> = {
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=300',
    }
    if (request.method === 'HEAD')
      return new Response(null, { status: 200, headers: { ...baseHeaders, 'content-type': 'application/json; charset=utf-8' } })
    if (request.method !== 'GET')
      return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { ...baseHeaders, allow: 'GET, HEAD' } })
    return Response.json(payload, { status: 200, headers: { ...baseHeaders, 'content-type': 'application/json; charset=utf-8' } })
  }
}

/**
 * Filter MCP tool definitions to those permitted by the caller's granted OAuth scopes.
 */
export function filterToolsByScopes<TPrincipal>(
  tools: readonly McpToolDefinition<TPrincipal>[],
  grantedScopes: readonly string[],
): McpToolDefinition<TPrincipal>[] {
  const scopeSet = new Set(grantedScopes)
  return tools.filter(tool => !tool.requiredScopes || tool.requiredScopes.every(scope => scopeSet.has(scope)))
}

/**
 * Create an MCP HTTP request authenticator backed by `@yunlefun/auth/server`'s `verifyAccessToken`.
 * Preserves product-specific active-account enforcement via `assertActiveAccount`.
 */
export function createYunleBearerAuthenticator(
  options: YunleBearerAuthenticatorOptions,
): (request: Request) => Promise<McpAuthOutcome<VerifiedAuthToken>> {
  const {
    realm,
    resourceMetadataUrl,
    assertActiveAccount,
    dependencies,
    ...verifyConfig
  } = options
  const issuer = verifyConfig.issuer ?? YLF_AUTH_ISSUER

  return async (request: Request): Promise<McpAuthOutcome<VerifiedAuthToken>> => {
    const authHeader = request.headers.get('authorization')
    const bearerMatch = authHeader ? /^bearer\s+(\S.*)$/i.exec(authHeader.trim()) : null
    if (!bearerMatch) {
      return {
        ok: false,
        status: 401,
        error: 'AUTH_REQUIRED',
        message: 'Bearer access token is required.',
        wwwAuthenticate: formatBearerChallenge({
          realm,
          resourceMetadataUrl,
          scope: verifyConfig.requiredScopes?.join(' '),
        }),
      }
    }
    const normalizedAuthHeader = `Bearer ${bearerMatch[1]!.trim()}`

    let verified: VerifiedAuthToken
    try {
      verified = await verifyAccessToken(normalizedAuthHeader, { ...verifyConfig, issuer }, dependencies)
    }
    catch (error) {
      if (error instanceof AuthVerificationError) {
        if (error.statusCode === 401) {
          return {
            ok: false,
            status: 401,
            error: error.code,
            message: error.message,
            wwwAuthenticate: formatBearerChallenge({
              realm,
              resourceMetadataUrl,
              error: 'invalid_token',
              errorDescription: error.message,
            }),
          }
        }
        if (error.statusCode === 403) {
          const isMissingScope = error.message.startsWith('Missing required scope:')
          return {
            ok: false,
            status: 403,
            error: error.code,
            message: error.message,
            ...(isMissingScope
              ? {
                  wwwAuthenticate: formatBearerChallenge({
                    realm,
                    resourceMetadataUrl,
                    error: 'insufficient_scope',
                    errorDescription: error.message,
                    scope: verifyConfig.requiredScopes?.join(' '),
                  }),
                }
              : {}),
          }
        }
        return {
          ok: false,
          status: 503,
          error: error.code,
          message: error.message,
        }
      }
      return {
        ok: false,
        status: 503,
        error: 'SERVICE_UNAVAILABLE',
        message: 'Unable to verify access token.',
      }
    }

    if (assertActiveAccount) {
      let active: boolean
      try {
        active = await assertActiveAccount(verified, request)
      }
      catch {
        return {
          ok: false,
          status: 503,
          error: 'SERVICE_UNAVAILABLE',
          message: 'Account status check is temporarily unavailable.',
        }
      }
      if (!active) {
        return {
          ok: false,
          status: 403,
          error: 'FORBIDDEN',
          message: 'Account is not permitted to perform this operation.',
        }
      }
    }

    return {
      ok: true,
      principal: verified,
      scopes: verified.scopes,
    }
  }
}
