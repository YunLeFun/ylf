import type { AuthTokenResponse } from './client'
import { decodeJwtExpMs } from './protocol'

export function computeExpiresAt(
  tokens: Pick<AuthTokenResponse, 'accessToken' | 'expiresIn'>,
  nowMs: number,
  defaultExpiresInSeconds: number,
): number {
  if (tokens.expiresIn !== undefined) {
    if (!Number.isFinite(tokens.expiresIn) || tokens.expiresIn <= 0)
      return nowMs
    return nowMs + tokens.expiresIn * 1000
  }
  return decodeJwtExpMs(tokens.accessToken) ?? (nowMs + defaultExpiresInSeconds * 1000)
}
