import type { CnbService as Service } from './config.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { candidate } from './registry.ts'
import { api, check } from './shared.ts'

interface Build {
  sha: string
  event: string
  sn: string
  status: string
}

/** Options controlling CNB build reuse behavior. */
export interface BuildOptions {
  /** Skip reusing an existing completed build and trigger a fresh CNB build. */
  forceRebuild?: boolean
}

function hasExistingCandidate(service: Service, sha: string, rev: string, sn: string, request = api): boolean {
  const { repo } = service
  const tags = request('registries', 'list-package-tags', '--slug', repo, '--type', 'docker', '--name', repo.split('/')[1], '--tag-name', `candidate-${rev}`)
  try {
    candidate(Array.isArray(tags?.docker) ? tags.docker : [], rev, sha, sn)
    return true
  }
  catch {
    return false
  }
}

export async function build(service: Service, sha: string, rev: string, request = api, options: BuildOptions = {}): Promise<string> {
  const { repo, event = 'api_trigger_candidate' } = service
  const logs = (): Build[] => request('build', 'get-build-logs', '--repo', repo, '--sha', sha, '--event', event)
    .data
    .filter((b: Build) => b.sha === sha && b.event === event)
  const active = ['pending', 'prepare', 'waiting', 'running']
  const current = logs()[0]
  const canReuse = Boolean(
    current
    && (active.includes(current.status)
      || (!options.forceRebuild && current.status === 'success' && hasExistingCandidate(service, sha, rev, current.sn, request))),
  )
  const job = canReuse
    ? current
    : request('build', 'start-build', '--repo', repo, '--branch', 'main', '--sha', sha, '--event', event, '--title', `candidate ${rev.slice(0, 12)}`, '--sync', 'false')
  const sn = job.sn
  check(typeof sn === 'string' && sn.length, '构建号缺失')
  console.log(`https://cnb.cool/${repo}/-/build/logs/${sn}`)
  for (let i = 0; i < 120; i++) {
    const { status } = request('build', 'get-build-status', '--repo', repo, '--sn', sn)
    if (status === 'success') {
      check(logs().some(b => b.sn === sn && b.status === 'success'), '构建来源不匹配')
      return sn
    }
    check(active.includes(status), '构建未通过')
    await sleep(10000)
  }
  throw new Error('等待超时，请检查同一任务，避免重复提交')
}
