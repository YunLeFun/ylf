import type { DokployService } from './config.ts'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { validateDokployService } from './config.ts'
import { actorPattern, check, runCommand } from './shared.ts'

/** Lifecycle actions handled by the Dokploy host runner. */
export type DokployAction = 'stage' | 'status' | 'promote' | 'rollback'

/** Optional defaults inherited from the root `DokployConfig`. */
export interface DokployHostDefaults {
  host?: string
  hostRunnerPath?: string
}

function resolveActor(explicit: unknown): string | undefined {
  if (explicit !== undefined) {
    check(typeof explicit === 'string' && actorPattern.test(explicit), '非法 --actor')
    return explicit
  }
  const fromEnv = process.env.DEPLOY_ACTOR
  if (fromEnv !== undefined && fromEnv !== '') {
    check(actorPattern.test(fromEnv), '非法 DEPLOY_ACTOR')
    return fromEnv
  }
  return undefined
}

function buildHostConfig(service: DokployService): Record<string, unknown> {
  const entries = Object.entries({
    composeId: service.composeId,
    appName: service.appName,
    composeServices: service.composeServices,
    containers: service.containers,
    localRepo: service.localRepo,
    remoteRepo: service.remoteRepo,
    stateDir: service.stateDir,
    lockName: service.lockName,
    envFiles: service.envFiles,
    syncTags: service.syncTags,
    preserveContainers: service.preserveContainers,
    smoke: service.smoke,
    probes: service.probes,
    drain: service.drain,
  }).filter(([, value]) => value !== undefined)
  return Object.fromEntries(entries)
}

/**
 * Execute a Dokploy host action over SSH using stdin JSON transport.
 *
 * @param target - Target service configuration
 * @param action - Host action (`stage`, `status`, `promote`, or `rollback`)
 * @param data - Action-specific payload (e.g. pull ticket, digest, confirm ID)
 * @param defaults - Optional root defaults (`host`, `hostRunnerPath`)
 */
export function invokeDokployHost(
  target: DokployService,
  action: DokployAction,
  data: Record<string, unknown> = {},
  defaults?: DokployHostDefaults,
): void {
  validateDokployService(target)
  check(['stage', 'status', 'promote', 'rollback'].includes(action), `不支持的主机操作: ${action}`)

  const host = target.host ?? defaults?.host ?? 'yunlefun-prod'
  const hostRunnerPath = target.hostRunnerPath ?? defaults?.hostRunnerPath
  const config = buildHostConfig(target)
  const payload = { ...data }
  if (action !== 'status') {
    const actor = resolveActor(data.actor)
    if (actor !== undefined)
      payload.actor = actor
  }

  if (hostRunnerPath) {
    const command = `sudo -n python3 ${hostRunnerPath}`
    runCommand('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', host, command], JSON.stringify({ ...payload, config, action }))
    return
  }

  const runnerSource = readFileSync(new URL('../bin/dokploy-host.py', import.meta.url), 'utf8')
  const command = 'sudo -n python3 -c "import json,sys; d=json.load(sys.stdin); g={\'__name__\':\'dokploy_host\'}; exec(compile(d.pop(\'__runner_source__\'),\'dokploy-host.py\',\'exec\'),g); g[\'main\'](d)"'
  runCommand('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', host, command], JSON.stringify({ ...payload, config, action, __runner_source__: runnerSource }))
}

/**
 * Build a `@yunlefun/deploy-cnb` compatible `remote` callback bound to a Dokploy service.
 *
 * @param target - Target Dokploy service configuration
 * @param defaults - Optional root defaults (`host`, `hostRunnerPath`)
 * @returns Callback suitable for `cnb.config.ts` `services.<name>.remote`
 */
export function createDokployRemote(
  target: DokployService,
  defaults?: DokployHostDefaults,
): (action: DokployAction, data: Record<string, unknown>) => void {
  validateDokployService(target)
  return (action: DokployAction, data: Record<string, unknown> = {}) => {
    const payload = action === 'stage'
      ? { ...data, source: 'cnb', provenance: 'cnb-verified' }
      : data
    invokeDokployHost(target, action, payload, defaults)
  }
}
