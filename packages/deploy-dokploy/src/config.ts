import {
  check,
  containerNamePattern,
  hostPattern,
  isSafeAbsolutePath,
  remoteRepoPattern,
  repoPattern,
  slugPattern,
  tagRefPattern,
} from './shared.ts'

/** Container health verification strategy for a Dokploy Compose service. */
export interface DokployContainerSpec {
  /** Explicit Docker container name when `container_name` is set or customized. */
  name?: string
  /** Health mode: `'docker'` requires Docker healthcheck `healthy`; `'running'` checks running state only. */
  health?: 'docker' | 'running'
}

/** Isolated host-side container smoke check using `--network none`. */
export type DokploySmokeSpec
  = | {
    /** Poll the container's Docker HEALTHCHECK until healthy. */
    mode: 'healthcheck'
    env?: Record<string, string>
    memory?: string
    cpus?: string
    timeoutSeconds?: number
  }
  | {
    /** Execute a command (optionally piping `stdinScript`) inside an isolated container. */
    mode: 'exec'
    command: string[]
    stdinScript?: string
    env?: Record<string, string>
    memory?: string
    cpus?: string
    timeoutSeconds?: number
  }
  | {
    /** Skip isolated container smoke verification on the host. */
    mode: 'none'
  }

/** Live service verification probe executed after deployment or during status checks. */
export type DokployProbeSpec
  = | {
    type: 'http'
    url: string
    method?: 'GET' | 'POST' | 'HEAD'
    headers?: Record<string, string>
    body?: string
    expectedStatus?: number | number[]
    expectedHeaders?: Record<string, string>
    jsonAssert?: Record<string, string | number | boolean>
    timeoutSeconds?: number
  }
  | {
    type: 'docker-exec'
    container: string
    command: string[]
    timeoutSeconds?: number
  }

/** Admission drain configuration using a temporary Traefik dynamic route file. */
export interface DokployDrainSpec {
  /** Path under `/etc/dokploy/traefik/dynamic/` written temporarily while draining. */
  dynamicFile: string
  routerName: string
  rule: string
  probeUrl: string
  expectedProbeStatus?: number
  capacityUrl: string
  capacityOrigin?: string
  /** Dot-separated JSON paths in the capacity payload that must all equal `0`. */
  zeroFields: string[]
}

/** Deployment definition for a single Dokploy Compose application or service subset. */
export interface DokployService {
  /** SSH host alias or target (defaults to `'yunlefun-prod'`). */
  host?: string
  /** Optional path to a pre-installed host runner for restricted sudoers setups. */
  hostRunnerPath?: string
  /** Dokploy `composeId` from `/api/compose.one`. */
  composeId: string
  /** Dokploy `appName` (`com.docker.compose.project` label). */
  appName: string
  /** Target service keys inside `composeFile` whose `image:` lines are updated together. */
  composeServices: string[]
  /** Per-service container overrides keyed by service name from `composeServices`. */
  containers?: Record<string, DokployContainerSpec>
  /** Local Docker image repository without tag (e.g. `yunlefun/main-api`). */
  localRepo: string
  /** Optional expected remote registry repository without digest (e.g. `docker.cnb.cool/yunlefun/main-api`). */
  remoteRepo?: string
  /** Host state directory under `/etc/yunlefun/` for candidate, rollback, and backup files. */
  stateDir: string
  /** Lock identifier used for `/run/lock/yunlefun-<lockName>-release.lock`. */
  lockName: string
  /** Optional explicit `env_file` list; omitted to auto-detect from target Compose services. */
  envFiles?: string[]
  /** Extra local Docker tags kept synchronized with the active image (e.g. `yunlefun/main-api:current`). */
  syncTags?: string[]
  /** Sibling container names whose IDs must remain unchanged during rollout. */
  preserveContainers?: string[]
  /** Isolated host-side container smoke check run before staging or promotion. */
  smoke?: DokploySmokeSpec
  /** Post-deploy and status health probes. */
  probes?: DokployProbeSpec[]
  /** Optional Traefik admission drain and zero-traffic gate before container replacement. */
  drain?: DokployDrainSpec
}

/** Root configuration schema for `dokploy.config.ts`. */
export interface DokployConfig {
  /** Default SSH host alias for all services (defaults to `'yunlefun-prod'`). */
  host?: string
  /** Default pre-installed host runner path for all services. */
  hostRunnerPath?: string
  /** Map of service keys to Dokploy deployment specifications. */
  services: Record<string, DokployService>
}

function isHttpUrl(value: string): boolean {
  return typeof value === 'string' && /^https?:\/\/\S+$/.test(value)
}

function validateSmoke(smoke: DokploySmokeSpec): void {
  if (smoke.mode === 'none')
    return
  if (smoke.mode === 'exec') {
    check(Array.isArray(smoke.command) && smoke.command.length > 0 && smoke.command.every(arg => typeof arg === 'string' && arg.length > 0), 'smoke.command 必须为非空字符串数组')
    check(smoke.stdinScript === undefined || typeof smoke.stdinScript === 'string', 'smoke.stdinScript 必须为字符串')
  }
  else {
    check(smoke.mode === 'healthcheck', '不支持的 smoke.mode')
  }
  if (smoke.env !== undefined) {
    check(typeof smoke.env === 'object' && smoke.env !== null, 'smoke.env 必须为对象')
    for (const [k, v] of Object.entries(smoke.env))
      check(/^[A-Z_]\w*$/i.test(k) && typeof v === 'string', `非法 smoke.env 变量: ${k}`)
  }
  if (smoke.memory !== undefined)
    check(/^\d+[bkmg]$/i.test(smoke.memory), '非法 smoke.memory 格式')
  if (smoke.cpus !== undefined)
    check(/^\d+(?:\.\d+)?$/.test(smoke.cpus), '非法 smoke.cpus 格式')
  if (smoke.timeoutSeconds !== undefined)
    check(Number.isInteger(smoke.timeoutSeconds) && smoke.timeoutSeconds > 0 && smoke.timeoutSeconds <= 600, '非法 smoke.timeoutSeconds')
}

function validateProbe(probe: DokployProbeSpec): void {
  if (probe.type === 'http') {
    check(isHttpUrl(probe.url), 'HTTP 探针 url 非法')
    if (probe.method !== undefined)
      check(['GET', 'POST', 'HEAD'].includes(probe.method), 'HTTP 探针 method 仅支持 GET/POST/HEAD')
    if (probe.expectedStatus !== undefined) {
      const statuses = Array.isArray(probe.expectedStatus) ? probe.expectedStatus : [probe.expectedStatus]
      check(statuses.length > 0 && statuses.every(code => Number.isInteger(code) && code >= 100 && code < 600), 'HTTP 探针 expectedStatus 非法')
    }
    if (probe.timeoutSeconds !== undefined)
      check(Number.isInteger(probe.timeoutSeconds) && probe.timeoutSeconds > 0 && probe.timeoutSeconds <= 120, 'HTTP 探针 timeoutSeconds 非法')
    return
  }
  check(probe.type === 'docker-exec', '不支持的探针类型')
  check(containerNamePattern.test(probe.container), 'docker-exec 探针容器名非法')
  check(Array.isArray(probe.command) && probe.command.length > 0 && probe.command.every(arg => typeof arg === 'string' && arg.length > 0), 'docker-exec 探针 command 非法')
}

function validateDrain(drain: DokployDrainSpec): void {
  check(isSafeAbsolutePath(drain.dynamicFile, '/etc/dokploy/traefik/dynamic/') && /\.(?:yml|yaml)$/.test(drain.dynamicFile), 'drain.dynamicFile 必须位于 /etc/dokploy/traefik/dynamic/')
  check(slugPattern.test(drain.routerName), 'drain.routerName 非法')
  check(typeof drain.rule === 'string' && drain.rule.trim().length > 0, 'drain.rule 不能为空')
  check(isHttpUrl(drain.probeUrl) && isHttpUrl(drain.capacityUrl), 'drain probeUrl 或 capacityUrl 非法')
  if (drain.expectedProbeStatus !== undefined)
    check(Number.isInteger(drain.expectedProbeStatus) && drain.expectedProbeStatus >= 100 && drain.expectedProbeStatus < 600, 'drain.expectedProbeStatus 非法')
  check(Array.isArray(drain.zeroFields) && drain.zeroFields.length > 0 && drain.zeroFields.every(f => /^[\w.-]+$/.test(f)), 'drain.zeroFields 必须为非空字段路径列表')
}

/** Validate a single `DokployService` definition. */
export function validateDokployService(service: DokployService, name = 'service'): void {
  check(service && typeof service === 'object', `缺少服务配置: ${name}`)
  check(service.host === undefined || hostPattern.test(service.host), `非法 host: ${name}`)
  check(service.hostRunnerPath === undefined || isSafeAbsolutePath(service.hostRunnerPath), `非法 hostRunnerPath: ${name}`)
  check(typeof service.composeId === 'string' && /^[\w-]+$/.test(service.composeId), `非法 composeId: ${name}`)
  check(typeof service.appName === 'string' && slugPattern.test(service.appName), `非法 appName: ${name}`)
  check(Array.isArray(service.composeServices) && service.composeServices.length > 0 && service.composeServices.every(s => slugPattern.test(s)), `composeServices 必须为非空合法服务名列表: ${name}`)
  check(new Set(service.composeServices).size === service.composeServices.length, `composeServices 不能包含重复项: ${name}`)
  if (service.containers !== undefined) {
    for (const [svc, spec] of Object.entries(service.containers)) {
      check(service.composeServices.includes(svc), `containers 键 ${svc} 必须存在于 composeServices`)
      check(spec.name === undefined || containerNamePattern.test(spec.name), `非法容器名: ${svc}`)
      check(spec.health === undefined || spec.health === 'docker' || spec.health === 'running', `非法健康模式: ${svc}`)
    }
  }
  check(repoPattern.test(service.localRepo), `非法 localRepo: ${name}`)
  check(service.remoteRepo === undefined || remoteRepoPattern.test(service.remoteRepo), `非法 remoteRepo: ${name}`)
  check(isSafeAbsolutePath(service.stateDir, '/etc/yunlefun/'), `stateDir 必须位于 /etc/yunlefun/: ${name}`)
  check(slugPattern.test(service.lockName), `非法 lockName: ${name}`)
  if (service.envFiles !== undefined)
    check(Array.isArray(service.envFiles) && service.envFiles.every(p => isSafeAbsolutePath(p)), `非法 envFiles: ${name}`)
  if (service.syncTags !== undefined)
    check(Array.isArray(service.syncTags) && service.syncTags.every(tag => tagRefPattern.test(tag)), `非法 syncTags: ${name}`)
  if (service.preserveContainers !== undefined)
    check(Array.isArray(service.preserveContainers) && service.preserveContainers.every(c => containerNamePattern.test(c)), `非法 preserveContainers: ${name}`)
  if (service.smoke !== undefined)
    validateSmoke(service.smoke)
  if (service.probes !== undefined) {
    check(Array.isArray(service.probes), `probes 必须为数组: ${name}`)
    for (const probe of service.probes)
      validateProbe(probe)
  }
  if (service.drain !== undefined)
    validateDrain(service.drain)
}

/**
 * Validate and return a typed `dokploy.config.ts` configuration object.
 *
 * @param config - Dokploy deployment configuration for a service repository
 * @returns The validated configuration object
 */
export function defineDokployConfig<T extends DokployConfig>(config: T): T {
  check(config && typeof config === 'object', '缺少 Dokploy 配置')
  check(config.host === undefined || hostPattern.test(config.host), '非法默认 host')
  check(config.hostRunnerPath === undefined || isSafeAbsolutePath(config.hostRunnerPath), '非法默认 hostRunnerPath')
  check(config.services && typeof config.services === 'object' && Object.keys(config.services).length > 0, '缺少 services 配置表')
  for (const [name, service] of Object.entries(config.services)) {
    check(slugPattern.test(name), `非法服务键名: ${name}`)
    validateDokployService(service, name)
  }
  return config
}
