import type { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

export const registry = 'docker.cnb.cool'
export const digestPattern = /^sha256:[a-f0-9]{64}$/
export const hash = (body: Buffer) => createHash('sha256').update(body).digest('hex')

export function check(ok: unknown, reason: string): asserts ok {
  if (!ok)
    throw new Error(reason)
}

export function run(cmd: string, args: string[], cwd?: string, input?: string) {
  const result = spawnSync(cmd, args, { cwd, input, stdio: ['pipe', 'pipe', cmd === 'sh' ? 'inherit' : 'pipe'], encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  // Credential helpers and registry responses may contain secrets.
  check(result.status === 0, `${cmd} ${args[0]} 执行失败${result.error?.message ?? ''}`)
  return result.stdout.trim()
}

export const git = (...args: string[]) => run('git', args)

export function parseResponse(raw: string) {
  // CNB can return 19-digit numeric identifiers. Preserve the exact JSON token.
  const response = JSON.parse(raw, (_key, value, context?: { source?: string }) =>
    typeof value === 'number' && !Number.isSafeInteger(value) ? context?.source : value)
  check(response.status >= 200 && response.status < 300, 'CNB 请求失败')
  return response.data
}

export function api(...args: string[]) {
  return parseResponse(run('cnb', [...args, '-v']))
}
