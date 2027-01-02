export {
  canUseWebsiteLogin,
  matchesWebsiteAccount,
  receiveWebsiteLogin,
  requestWebsiteLogin,
  startWebsiteLogin,
} from './host-pkce'
export type { WebsiteLoginResult } from './host-pkce'

/** Native login supplies a site cookie. Only a fresh server session check proves success. */
export interface HostLoginOptions {
  verifySession: () => Promise<boolean>
  /** Return false after page disposal or a change of identity. */
  isCurrent?: () => boolean
  /** Optional bridge resolver for custom browser environments and tests. */
  resolveHost?: () => unknown
}

export type HostLoginResult
  = | 'ok' | 'unsupported' | 'unavailable' | 'cancelled' | 'failed'
    | 'account_mismatch' | 'not_allowed' | 'phone_verification_required'

function browserHost(): unknown {
  return (globalThis as typeof globalThis & { ylf?: unknown }).ylf
}

function hasBridge(value: unknown): value is {
  canIUse?: (method: string) => Promise<boolean>
  authorizeWebsite: () => Promise<unknown>
} {
  return typeof value === 'object' && value !== null
    && 'authorizeWebsite' in value && typeof value.authorizeWebsite === 'function'
}

/**
 * One instance per site login surface. Only 'unsupported' permits automatic
 * browser fallback. Neither native credentials nor arbitrary errors are exposed.
 */
export function createHostLogin(options: HostLoginOptions) {
  const resolve = options.resolveHost ?? browserHost
  let pending: Promise<HostLoginResult> | undefined

  async function isAvailable(): Promise<boolean> {
    try {
      const host = resolve()
      return hasBridge(host) && (!host.canIUse || await host.canIUse('authorizeWebsite') === true)
    }
    catch {
      return false
    }
  }

  async function request(): Promise<HostLoginResult> {
    try {
      const source = globalThis.location?.href
      const current = () => source === globalThis.location?.href && (options.isCurrent?.() ?? true)
      if (!current())
        return 'cancelled'
      const host = resolve()
      if (!hasBridge(host))
        return 'unsupported'

      const status = await host.authorizeWebsite()
      if (!current())
        return 'cancelled'
      switch (status) {
        case 'ok': {
          const verified = await options.verifySession()
          if (!current())
            return 'cancelled'
          return verified === true ? 'ok' : 'failed'
        }
        case 'unsupported':
        case 'cancelled':
        case 'unavailable':
        case 'not_allowed':
        case 'phone_verification_required':
        case 'account_mismatch':
          return status
        default:
          return 'failed'
      }
    }
    catch {
      return 'failed'
    }
  }

  function login(): Promise<HostLoginResult> {
    pending ??= request().finally(() => {
      pending = undefined
    })
    return pending
  }

  return { isAvailable, login }
}
