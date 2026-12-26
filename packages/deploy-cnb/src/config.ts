import { check } from './shared.ts'

type Source = { inputs: string[], context?: never, contextParent?: never }
  | { inputs?: never, context: string, contextParent?: string }

export type CnbRemoteAction = 'stage' | 'status' | 'promote' | 'rollback'

/** Payload passed when staging a verified CNB candidate on a remote host. */
export interface CnbStagePayload {
  /** OCI registry hostname, e.g. `docker.cnb.cool`. */
  registry: string
  /** CNB repository slug, e.g. `yunlefun/main-api`. */
  repo: string
  /** Full registry repository reference without digest or tag. */
  remoteImage: string
  /** Source Git commit SHA-1 from the business repository. */
  revision: string
  /** Synced CNB snapshot Git commit SHA-1. */
  snapshot: string
  /** CNB build serial number. */
  build: string
  /** Verified linux/amd64 OCI manifest digest. */
  digest: string
  /** Verified OCI config digest from the manifest. */
  imageId: string
  /** Short-lived read-only registry pull token. */
  ticket: string
  /** Optional actor identifier recorded in host release history. */
  actor?: string
}

/** Payload passed when running `status`, `promote`, or `rollback` on a remote host. */
export interface CnbSwitchPayload {
  /** Full target image ID required by `promote` and `rollback`. */
  confirm?: string
  /** Optional actor identifier recorded in host release history. */
  actor?: string
}

/** Callback invoked by `deploy-cnb` to interact with a host deployment layer. */
export type CnbRemote = (action: CnbRemoteAction, data: Record<string, unknown>) => void | Promise<void>

/** Single service build and verification definition in `cnb.config.ts`. */
export type CnbService = Source & {
  repo: string
  dockerfile: string
  smoke: string
  event?: string
  legacyMarker?: string
  exampleSha256?: string
  repoId?: string
  remote?: CnbRemote
}

/** Root configuration schema for `cnb.config.ts`. */
export interface CnbConfig {
  github: string
  services: Record<string, CnbService>
}

/** Base tracked manifest files shared by pnpm monorepo CNB build contexts. */
export const PNPM_MONOREPO_BASE_INPUTS = ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'] as const

/** Options for composing a validated pnpm monorepo CNB `inputs` whitelist. */
export interface PnpmMonorepoInputsOptions {
  /** Include committed root `.npmrc` (defaults to `false`). */
  npmrc?: boolean
  /** Include committed root `.dockerignore` (defaults to `false`). */
  dockerignore?: boolean
  /** Include committed root `.node-version` (defaults to `false`). */
  nodeVersion?: boolean
  /** Optional root tsconfig path(s) such as `'tsconfig.base.json'` or `'tsconfig.json'`. */
  tsconfig?: string | string[]
  /** Service-specific tracked files, globs, or directories. */
  extra?: string[]
}

const validPath = (path: string) => typeof path === 'string' && path.length > 0 && !path.startsWith('/') && !path.split('/').includes('..')

/**
 * Build a deduplicated, validated CNB `inputs` whitelist for a pnpm monorepo service.
 *
 * @param options - Optional root config files and service-specific input paths
 * @returns Ordered, unique list of relative repository paths
 */
export function createPnpmMonorepoInputs(options: PnpmMonorepoInputsOptions = {}): string[] {
  const tsconfigPaths = options.tsconfig === undefined
    ? []
    : (Array.isArray(options.tsconfig) ? options.tsconfig : [options.tsconfig])

  const candidates = [
    ...PNPM_MONOREPO_BASE_INPUTS,
    ...(options.npmrc ? ['.npmrc'] : []),
    ...(options.dockerignore ? ['.dockerignore'] : []),
    ...(options.nodeVersion ? ['.node-version'] : []),
    ...tsconfigPaths,
    ...(options.extra ?? []),
  ]

  const result: string[] = []
  const seen = new Set<string>()
  for (const path of candidates) {
    check(validPath(path), `非法构建白名单路径: ${path}`)
    if (!seen.has(path)) {
      seen.add(path)
      result.push(path)
    }
  }
  return result
}

/**
 * Validate and return a typed `cnb.config.ts` configuration object.
 *
 * @param config - CNB configuration for a service repository
 * @returns The validated configuration object
 */
export function defineCnbConfig<T extends CnbConfig>(config: T): T {
  check(/^[a-z0-9-]+$/.test(config?.github ?? '') && config.services && Object.keys(config.services).length, '缺少 GitHub 项目名或服务表')
  for (const [name, service] of Object.entries(config.services)) {
    check(/^[a-z0-9-]+$/.test(name) && /^yunlefun\/[a-z0-9-]+$/.test(service.repo), '非法服务名或 CNB 仓库')
    check(service.repoId === undefined || (typeof service.repoId === 'string' && /^\d+$/.test(service.repoId)), '仓库 ID 必须使用数字字符串')
    check(service.remote === undefined || typeof service.remote === 'function', '主机操作回调必须为函数')
    check(service.legacyMarker === undefined || validPath(service.legacyMarker), '非法旧仓库标识路径')
    check(service.event === undefined || /^api_trigger_[a-z0-9_]+$/.test(service.event), '非法触发事件')
    check(validPath(service.dockerfile) && validPath(service.smoke), '缺少有效的 Dockerfile 或检查脚本')
    if (service.context !== undefined)
      check(validPath(service.context) && service.inputs === undefined && (!service.contextParent || validPath(service.contextParent)), '自定义构建目录与 inputs 不能同时使用')
    else
      check(Array.isArray(service.inputs) && service.inputs.length && service.inputs.every(validPath) && !service.contextParent, '缺少有效的构建白名单')
  }
  return config
}
