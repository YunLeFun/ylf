import type { DokploySmokeSpec } from './config.ts'
import { readFileSync } from 'node:fs'
import { check } from './shared.ts'

/** Options for building a Node.js heredoc smoke verification specification. */
export interface NodeSmokeSpecOptions {
  /** Heredoc delimiter used in the smoke shell script (defaults to `'JS'`). */
  delimiter?: string
  /** Optional environment variables passed to the isolated smoke container. */
  env?: Record<string, string>
  /** Container memory limit (defaults to `'512m'`). */
  memory?: string
  /** Container CPU limit (defaults to `'0.5'`). */
  cpus?: string
  /** Smoke execution timeout in seconds (defaults to `60`). */
  timeoutSeconds?: number
}

function isNodeHeredocInvocation(openingLine: string): boolean {
  const segment = openingLine.split(/&&|\|\||;|\|/).at(-1)?.trim() ?? ''
  if (!segment || segment.includes('>'))
    return false
  return /(?:^|\s)(?:\S*\/)?node(?:\s+(?:-[\w-]+(?:=\S+)?|-))*$/.test(segment)
}

/**
 * Extract a Node.js heredoc block (e.g. `<<'JS' ... JS`) from a shell smoke script.
 *
 * @param scriptPath - Path to the shell script containing the heredoc block
 * @param delimiter - Heredoc delimiter name (defaults to `'JS'`)
 * @returns The extracted JavaScript module source
 */
export function extractNodeSmoke(scriptPath: string, delimiter = 'JS'): string {
  check(typeof scriptPath === 'string' && scriptPath.length > 0, 'smoke 脚本路径不能为空')
  check(/^\w+$/.test(delimiter), `非法 heredoc 分隔符: ${delimiter}`)
  const content = readFileSync(scriptPath, 'utf8')
  const pattern = new RegExp(`^([^\\r\\n]*)<<[ \\t]*'?${delimiter}'?[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n${delimiter}(?:\\r?\\n|$)`, 'gm')
  const matches = [...content.matchAll(pattern)]
  if (matches.length === 0)
    throw new Error(`Missing ${delimiter} smoke block in ${scriptPath}`)
  if (matches.length > 1)
    throw new Error(`Multiple ${delimiter} smoke blocks found in ${scriptPath}`)
  const [openingLine, body] = [matches[0][1] ?? '', matches[0][2] ?? '']
  if (!isNodeHeredocInvocation(openingLine))
    throw new Error(`Smoke block ${delimiter} in ${scriptPath} is not attached to a node invocation`)
  if (!body.trim())
    throw new Error(`Missing ${delimiter} smoke block in ${scriptPath}`)
  return body
}

/**
 * Build a `DokploySmokeSpec` that runs an extracted Node.js ESM smoke script in isolation.
 *
 * @param scriptPath - Path to the shell script containing the heredoc block
 * @param options - Optional delimiter, env, resource limits, and timeout overrides
 * @returns Validated-shape `exec` smoke specification for `dokploy.config.ts`
 */
export function createNodeSmokeSpec(
  scriptPath: string,
  options: NodeSmokeSpecOptions = {},
): DokploySmokeSpec {
  return {
    mode: 'exec',
    command: ['node', '--input-type=module', '-'],
    stdinScript: extractNodeSmoke(scriptPath, options.delimiter),
    ...(options.env ? { env: options.env } : {}),
    memory: options.memory ?? '512m',
    cpus: options.cpus ?? '0.5',
    timeoutSeconds: options.timeoutSeconds ?? 60,
  }
}
