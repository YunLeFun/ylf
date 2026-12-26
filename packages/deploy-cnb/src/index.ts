import type { CnbConfig } from './config.ts'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from './build.ts'
import { createPnpmMonorepoInputs, defineCnbConfig, PNPM_MONOREPO_BASE_INPUTS } from './config.ts'
import { candidate, pull } from './registry.ts'
import { api, check, digestPattern, git, registry } from './shared.ts'
import { context, snapshot, verifyRepo } from './snapshot.ts'

const actorPattern = /^[\w.:@/-]{1,64}$/

export { createPnpmMonorepoInputs, defineCnbConfig as defineConfig, PNPM_MONOREPO_BASE_INPUTS }
export type { CnbConfig, CnbRemote, CnbRemoteAction, CnbService, CnbStagePayload, CnbSwitchPayload, PnpmMonorepoInputsOptions } from './config.ts'

export async function runCnb(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'actor': { type: 'string' },
      'free-only': { type: 'boolean' },
      'repo-id': { type: 'string' },
      'confirm': { type: 'string' },
      'force-rebuild': { type: 'boolean' },
    },
  })
  const [action, name] = positionals
  check(positionals.length === 2, 'deploy-cnb <preview|prepare|status|promote|rollback> <service>')
  check(['preview', 'prepare', 'status', 'promote', 'rollback'].includes(action), '不支持此操作')
  const switching = action === 'promote' || action === 'rollback'
  check(action === 'prepare' || (!values['free-only'] && values['repo-id'] === undefined && !values['force-rebuild']), '构建参数仅允许用于 prepare')
  check(switching || values.confirm === undefined, '--confirm 仅允许用于 promote 或 rollback')
  check(!switching || digestPattern.test(values.confirm ?? ''), '请确认完整目标镜像 ID')
  check(['prepare', 'promote', 'rollback'].includes(action) || values.actor === undefined, '--actor 仅允许用于 prepare、promote 或 rollback')
  check(values.actor === undefined || actorPattern.test(values.actor), '非法 --actor')
  if (action === 'prepare')
    check(values['free-only'], '先核对 CNB 组织预算未绑定及免费用量，再传 --free-only')
  const config = await import(pathToFileURL(resolve('cnb.config.ts')).href)
  const { github, services } = defineCnbConfig<CnbConfig>(config.default)
  check(Object.hasOwn(services, name), '未知服务')
  const service = services[name]
  if (action !== 'preview' && action !== 'prepare') {
    check(service.remote && (action === 'status' || action === 'promote' || action === 'rollback'), '不支持此操作')
    await service.remote(action, {
      confirm: values.confirm,
      ...(values.actor !== undefined ? { actor: values.actor } : {}),
    })
    return
  }
  const id = service.repoId ?? values['repo-id'] ?? ''
  if (action === 'prepare') {
    check(/^\d+$/.test(id) && (!values['repo-id'] || values['repo-id'] === id), '请指定已核对的 CNB 私有仓库数字 ID')
  }
  const rev = git('rev-parse', 'HEAD')
  const parent = resolve(service.contextParent ?? tmpdir())
  mkdirSync(parent, { recursive: true })
  const tmp = mkdtempSync(join(parent, 'cnb-'))
  try {
    const ctx = context(service, rev, tmp)
    const { repo } = service
    if (action === 'preview') {
      const files = readdirSync(ctx, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
      console.log(repo, rev, service.dockerfile, files.length, 'files', files.reduce((n, f) => n + lstatSync(join(f.parentPath, f.name)).size, 0), 'bytes')
      return
    }
    const main = git('ls-remote', `https://github.com/YunLeFun/${github}.git`, 'refs/heads/main')
    check(main.split(/\s+/)[0] === rev, '本地提交与 GitHub main 不一致')
    verifyRepo(service, id, api('repositories', 'get-by-id', '--repo', repo))
    const { sha, dir } = snapshot(service, github, rev, ctx, tmp)
    console.log(github, rev, 'CNB', sha)
    const sn = await build(service, sha, rev, api, { forceRebuild: Boolean(values['force-rebuild']) })
    const result = api('registries', 'list-package-tags', '--slug', repo, '--type', 'docker', '--name', repo.split('/')[1], '--tag-name', `candidate-${rev}`)
    const digest = candidate(result.docker, rev, sha, sn)
    const verified = await pull(repo, id, dir, digest)
    await service.remote?.('stage', {
      registry,
      repo,
      remoteImage: `${registry}/${repo}`,
      revision: rev,
      snapshot: sha,
      build: sn,
      digest,
      ...verified,
      ...(values.actor !== undefined ? { actor: values.actor } : {}),
    })
    console.log(`${registry}/${repo}@${digest}`)
  }
  finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
