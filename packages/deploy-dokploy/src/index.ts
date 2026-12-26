import type { DokployConfig } from './config.ts'
import { resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { defineDokployConfig } from './config.ts'
import { invokeDokployHost } from './runner.ts'
import { actorPattern, check, digestPattern, remoteRepoPattern, revisionPattern, slugPattern, tagRefPattern } from './shared.ts'

export { defineDokployConfig as defineConfig, defineDokployConfig }
export type {
  DokployConfig,
  DokployContainerSpec,
  DokployDrainSpec,
  DokployProbeSpec,
  DokployService,
  DokploySmokeSpec,
} from './config.ts'
export { createDokployRemote, invokeDokployHost } from './runner.ts'
export type { DokployAction, DokployHostDefaults } from './runner.ts'
export { createNodeSmokeSpec, extractNodeSmoke } from './smoke.ts'
export type { NodeSmokeSpecOptions } from './smoke.ts'

/**
 * Run the `deploy-dokploy` CLI with the provided argv tail.
 *
 * @param args - Command-line arguments excluding `node` and script path
 */
export async function runDokploy(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'actor': { type: 'string' },
      'confirm': { type: 'string' },
      'digest': { type: 'string' },
      'image-id': { type: 'string' },
      'revision': { type: 'string' },
      'remote-image': { type: 'string' },
      'local-ref': { type: 'string' },
      'registry-token-env': { type: 'string' },
      'source': { type: 'string' },
      'build': { type: 'string' },
      'snapshot': { type: 'string' },
    },
  })

  const [action, name] = positionals
  check(positionals.length === 2, 'deploy-dokploy <status|stage|promote|rollback> <service>')
  check(['status', 'stage', 'promote', 'rollback'].includes(action), '不支持此操作')

  const switching = action === 'promote' || action === 'rollback'
  const staging = action === 'stage'
  const stageFlagUsed = values.digest !== undefined
    || values['image-id'] !== undefined
    || values.revision !== undefined
    || values['remote-image'] !== undefined
    || values['local-ref'] !== undefined
    || values['registry-token-env'] !== undefined
    || values.source !== undefined
    || values.build !== undefined
    || values.snapshot !== undefined

  check(switching || values.confirm === undefined, '--confirm 仅允许用于 promote 或 rollback')
  check(!switching || digestPattern.test(values.confirm ?? ''), '请确认完整目标镜像 ID')
  check(staging || !stageFlagUsed, '镜像参数仅允许用于 stage')
  check(action !== 'status' || values.actor === undefined, '--actor 仅允许用于 stage、promote 或 rollback')
  check(values.actor === undefined || actorPattern.test(values.actor), '非法 --actor')

  let stageData: Record<string, unknown> = {}
  if (staging) {
    check(digestPattern.test(values.digest ?? ''), '请提供完整 --digest sha256:<64位>')
    check(digestPattern.test(values['image-id'] ?? ''), '请提供完整 --image-id sha256:<64位>')
    check(revisionPattern.test(values.revision ?? ''), '请提供完整 40 位 --revision')
    check(!(values['remote-image'] && values['local-ref']), '--remote-image 与 --local-ref 不能同时指定')
    check(values['remote-image'] === undefined || remoteRepoPattern.test(values['remote-image']), '非法 --remote-image')
    check(values['local-ref'] === undefined || tagRefPattern.test(values['local-ref']), '非法 --local-ref')
    check(values.source === undefined || slugPattern.test(values.source), '非法 --source')
    check(values.source !== 'cnb', '手动 stage 不允许使用 --source cnb')

    let ticket: string | undefined
    if (values['registry-token-env'] !== undefined) {
      check(/^[A-Z_]\w*$/i.test(values['registry-token-env']), '非法 --registry-token-env 变量名')
      ticket = process.env[values['registry-token-env']]
      check(typeof ticket === 'string' && ticket.length > 0, `环境变量 ${values['registry-token-env']} 为空`)
    }

    stageData = Object.fromEntries(Object.entries({
      source: values.source ?? 'manual',
      provenance: values['local-ref'] ? 'manual-local' : 'manual-remote',
      digest: values.digest,
      imageId: values['image-id'],
      revision: values.revision,
      remoteImage: values['remote-image'],
      localRef: values['local-ref'],
      ticket,
      actor: values.actor,
      build: values.build,
      snapshot: values.snapshot,
    }).filter(([, v]) => v !== undefined))
  }

  const loaded = await import(pathToFileURL(resolve('dokploy.config.ts')).href)
  const config = defineDokployConfig<DokployConfig>(loaded.default)
  check(Object.hasOwn(config.services, name), '未知服务')

  const service = config.services[name]
  if (staging && !values['local-ref'])
    check(values['remote-image'] || service.remoteRepo, '缺少 --remote-image 或服务 remoteRepo')

  if (action === 'status') {
    invokeDokployHost(service, 'status', {}, config)
    return
  }
  if (switching) {
    invokeDokployHost(service, action, {
      confirm: values.confirm,
      ...(values.actor !== undefined ? { actor: values.actor } : {}),
    }, config)
    return
  }
  invokeDokployHost(service, 'stage', stageData, config)
}
