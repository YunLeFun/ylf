import type { CnbService as Service } from './config.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { api, check } from './shared.ts'

interface Build {
  sha: string
  event: string
  sn: string
  status: string
}

export async function build(service: Service, sha: string, rev: string, request = api): Promise<string> {
  const { repo, event = 'api_trigger_candidate' } = service
  const logs = (): Build[] => request('build', 'get-build-logs', '--repo', repo, '--sha', sha, '--event', event)
    .data
    .filter((b: Build) => b.sha === sha && b.event === event)
  const active = ['pending', 'prepare', 'waiting', 'running']
  const current = logs()[0]
  const job = current && [...active, 'success'].includes(current.status)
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
