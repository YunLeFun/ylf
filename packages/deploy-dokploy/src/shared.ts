import { spawnSync } from 'node:child_process'
import process from 'node:process'

export const digestPattern = /^sha256:[a-f0-9]{64}$/
export const revisionPattern = /^[a-f0-9]{40}$/
export const slugPattern = /^[a-z0-9-]+$/
export const actorPattern = /^[\w.:@/-]{1,64}$/
export const containerNamePattern = /^[\w.-]+$/
export const hostPattern = /^[\w.-]+$/
export const repoPattern = /^[a-z0-9.-]+\/[a-z0-9._-]+$/
export const remoteRepoPattern = /^[a-z0-9.-]+(?::\d+)?\/[a-z0-9._/-]+$/
export const tagRefPattern = /^[a-z0-9._/-]+:[\w.-]+$/

/** Assert that a condition is truthy, throwing an Error otherwise. */
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok)
    throw new Error(reason)
}

/** Validate a safe absolute path without traversal segments. */
export function isSafeAbsolutePath(value: string, prefix?: string): boolean {
  if (typeof value !== 'string' || !value.startsWith('/') || value.split('/').includes('..') || !/^\/[\w./-]+$/.test(value))
    return false
  return prefix ? value.startsWith(prefix) : true
}

/** Execute a subprocess synchronously and propagate failures cleanly. */
export function runCommand(cmd: string, args: string[], input?: string): string {
  const result = spawnSync(cmd, args, {
    input,
    stdio: ['pipe', 'inherit', 'inherit'],
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error)
    throw result.error
  if (result.status !== 0)
    process.exitCode = result.status ?? 1
  check(result.status === 0, `${cmd} ${args[0] ?? ''} 执行失败`.trim())
  return result.stdout ?? ''
}
