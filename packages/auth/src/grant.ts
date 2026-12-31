import type { AuthTokenResponse, RefreshAuthTokenOptions } from './client'
import { AuthTokenError, refreshAuthToken } from './client'
import { computeExpiresAt } from './expiry'

export interface ServerTokenGrantOptions extends Omit<RefreshAuthTokenOptions, 'refreshToken'> {
  refreshLeewayMs?: number
  now?: () => number
}

export interface ServerTokenGrant {
  getAccessToken: () => Promise<string | null>
  clear: () => void
}

/**
 * One process-local grant per authenticated application session.
 * The caller owns session admission, absolute expiry and eviction.
 */
export function createServerTokenGrant(
  initial: Pick<AuthTokenResponse, 'accessToken' | 'refreshToken' | 'expiresIn'>,
  options: ServerTokenGrantOptions,
): ServerTokenGrant {
  const { now = Date.now, refreshLeewayMs = 60_000, ...config } = options
  if (!Number.isFinite(refreshLeewayMs) || refreshLeewayMs < 0)
    throw new RangeError('Invalid refreshLeewayMs')
  if (!initial.accessToken.trim() || !config.clientId.trim() || !config.resource.trim())
    throw new TypeError('An access token, clientId and resource are required')

  let access = initial.accessToken
  let refresh = initial.refreshToken
  let expiresAt = computeExpiresAt(initial, now(), 3600)
  let pending: Promise<string | null> | undefined

  function clear() {
    access = ''
    refresh = undefined
    expiresAt = 0
  }

  function current() {
    return access && now() < expiresAt ? access : null
  }

  function getAccessToken(): Promise<string | null> {
    if (!access)
      return Promise.resolve(null)
    if (pending)
      return pending
    if (!refresh || now() + refreshLeewayMs < expiresAt)
      return Promise.resolve(current())

    pending = refreshAuthToken({ ...config, refreshToken: refresh }).then((tokens) => {
      // Logout or eviction may have happened during the exchange.
      if (!access)
        return null
      access = tokens.accessToken
      refresh = tokens.refreshToken ?? refresh
      expiresAt = computeExpiresAt(tokens, now(), 3600)
      return current()
    }).catch((error) => {
      if (!access)
        return null
      if (error instanceof AuthTokenError) {
        const isTerminal = error.statusCode === 401
          || error.statusCode === 403
          || (error.statusCode === 400 && (
            error.code === 'invalid_grant'
            || error.code === 'invalid_token'
            || error.code === 'unauthorized_client'
            || error.code === 'invalid_client'
          ))
        if (isTerminal) {
          clear()
          throw error
        }
        if ((error.statusCode >= 500 || error.statusCode === 429) && current())
          return current()
      }
      throw error
    }).finally(() => {
      pending = undefined
    })
    return pending
  }

  return { getAccessToken, clear }
}
