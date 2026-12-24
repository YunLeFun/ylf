import { spawn } from 'node:child_process'
import process from 'node:process'

export type ReleaseBootstrapPlatform = 'macos' | 'windows' | 'android' | 'linux' | 'ios'

export interface EnvironmentPolicy {
  name: string
  type: 'branch' | 'tag'
}

export interface EnvironmentSpec {
  name: string
  customBranchPolicies: boolean
  policies: EnvironmentPolicy[]
}

export interface GhCommandResult {
  ok: boolean
  stdout: string
  stderr?: string
}

export type GhRunner = (args: string[], stdin?: string) => Promise<GhCommandResult>

export interface BootstrapReleaseOptions {
  repo: string
  platforms: readonly ReleaseBootstrapPlatform[]
  prefix?: string
  syncR2Env?: boolean
  requireR2?: boolean
  dryRun?: boolean
  env?: Record<string, string | undefined>
  ghRunner?: GhRunner
}

export interface BootstrapReleaseResult {
  plan: EnvironmentSpec[]
  createdPolicies: Array<{ environment: string, name: string, type: 'branch' | 'tag' }>
  skippedPolicies: Array<{ environment: string, name: string, type: 'branch' | 'tag' }>
  syncedSecrets: Array<{ environment: string, name: string }>
  setVariables: string[]
}

export const RELEASE_BOOTSTRAP_PLATFORMS: readonly ReleaseBootstrapPlatform[] = [
  'macos',
  'windows',
  'android',
  'linux',
  'ios',
]

export const REQUIRED_R2_SECRET_NAMES = [
  'RELEASE_S3_ENDPOINT',
  'RELEASE_S3_BUCKET',
  'RELEASE_S3_ACCESS_KEY_ID',
  'RELEASE_S3_SECRET_ACCESS_KEY',
] as const

const REPO_RE = /^[\w.-]+\/[\w.-]+$/
const PREFIX_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const PLATFORM_SET = new Set<string>(RELEASE_BOOTSTRAP_PLATFORMS)

function assertRepo(repo: string): string {
  const trimmed = repo.trim()
  if (!REPO_RE.test(trimmed))
    throw new Error(`Invalid GitHub repository slug: '${repo}' (expected owner/repo)`)
  return trimmed
}

function assertPrefix(prefix: string): string {
  const trimmed = prefix.trim()
  if (!PREFIX_RE.test(trimmed))
    throw new Error(`Invalid release prefix: '${prefix}' (must match ${PREFIX_RE})`)
  return trimmed
}

export function parseReleasePlatforms(input: string): ReleaseBootstrapPlatform[] {
  const items = input
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
  if (items.length === 0)
    throw new Error('At least one platform is required (macos, windows, android, linux, ios)')
  const seen = new Set<ReleaseBootstrapPlatform>()
  const result: ReleaseBootstrapPlatform[] = []
  for (const item of items) {
    if (!PLATFORM_SET.has(item))
      throw new Error(`Unsupported platform: '${item}' (expected one of: ${RELEASE_BOOTSTRAP_PLATFORMS.join(', ')})`)
    const platform = item as ReleaseBootstrapPlatform
    if (!seen.has(platform)) {
      seen.add(platform)
      result.push(platform)
    }
  }
  return result
}

export function buildReleaseEnvironmentPlan(platforms: readonly ReleaseBootstrapPlatform[]): EnvironmentSpec[] {
  if (platforms.length === 0)
    throw new Error('At least one platform is required')

  const seen = new Set<string>()
  const plan: EnvironmentSpec[] = []
  let needsAppleVerify = false

  const pushSpec = (spec: EnvironmentSpec) => {
    if (seen.has(spec.name))
      return
    seen.add(spec.name)
    plan.push(spec)
  }

  for (const rawPlatform of platforms) {
    if (!PLATFORM_SET.has(rawPlatform))
      throw new Error(`Unsupported platform: '${String(rawPlatform)}'`)

    if (rawPlatform === 'windows') {
      pushSpec({
        name: 'release-windows',
        customBranchPolicies: true,
        policies: [
          { name: 'main', type: 'branch' },
          { name: 'windows-v*', type: 'tag' },
        ],
      })
    }
    else if (rawPlatform === 'android') {
      pushSpec({
        name: 'release-android',
        customBranchPolicies: true,
        policies: [
          { name: 'main', type: 'branch' },
          { name: 'android-v*', type: 'tag' },
        ],
      })
    }
    else if (rawPlatform === 'linux') {
      pushSpec({
        name: 'release-linux',
        customBranchPolicies: true,
        policies: [
          { name: 'main', type: 'branch' },
          { name: 'linux-v*', type: 'tag' },
        ],
      })
    }
    else if (rawPlatform === 'macos') {
      pushSpec({
        name: 'apple-macos',
        customBranchPolicies: true,
        policies: [{ name: 'main', type: 'branch' }],
      })
      needsAppleVerify = true
    }
    else if (rawPlatform === 'ios') {
      pushSpec({
        name: 'apple-ios',
        customBranchPolicies: true,
        policies: [{ name: 'main', type: 'branch' }],
      })
      needsAppleVerify = true
    }
  }

  if (needsAppleVerify) {
    pushSpec({
      name: 'apple-verify',
      customBranchPolicies: false,
      policies: [],
    })
  }

  return plan
}

export function createGhCliRunner(): GhRunner {
  return (args: string[], stdin?: string) => new Promise<GhCommandResult>((resolve) => {
    const child = spawn('gh', args, {
      stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (error) => {
      resolve({ ok: false, stdout, stderr: error.message })
    })
    child.on('close', (code) => {
      resolve({ ok: code === 0, stdout, stderr: stderr.trim() })
    })
    if (stdin !== undefined && child.stdin) {
      child.stdin.write(stdin)
      child.stdin.end()
    }
  })
}

function readR2Secrets(env: Record<string, string | undefined>): Record<(typeof REQUIRED_R2_SECRET_NAMES)[number], string> {
  const missing = REQUIRED_R2_SECRET_NAMES.filter(name => !env[name]?.trim())
  if (missing.length > 0)
    throw new Error(`Missing required R2 environment variables for --sync-r2-env: ${missing.join(', ')}`)
  return {
    RELEASE_S3_ENDPOINT: env.RELEASE_S3_ENDPOINT!.trim(),
    RELEASE_S3_BUCKET: env.RELEASE_S3_BUCKET!.trim(),
    RELEASE_S3_ACCESS_KEY_ID: env.RELEASE_S3_ACCESS_KEY_ID!.trim(),
    RELEASE_S3_SECRET_ACCESS_KEY: env.RELEASE_S3_SECRET_ACCESS_KEY!.trim(),
  }
}

function parseExistingPolicies(rawJson: string): EnvironmentPolicy[] {
  const parsed = JSON.parse(rawJson || '{}') as { branch_policies?: Array<{ name?: unknown, type?: unknown }> }
  if (!Array.isArray(parsed.branch_policies))
    return []
  return parsed.branch_policies
    .filter((item): item is { name: string, type: 'branch' | 'tag' } =>
      typeof item?.name === 'string' && (item.type === 'branch' || item.type === 'tag'))
    .map(item => ({ name: item.name, type: item.type }))
}

export async function bootstrapReleaseEnvironments(
  options: BootstrapReleaseOptions,
): Promise<BootstrapReleaseResult> {
  const repo = assertRepo(options.repo)
  if (options.prefix !== undefined)
    assertPrefix(options.prefix)
  const plan = buildReleaseEnvironmentPlan(options.platforms)

  const env = options.env ?? process.env
  const r2Secrets = options.syncR2Env ? readR2Secrets(env) : null

  const result: BootstrapReleaseResult = {
    plan,
    createdPolicies: [],
    skippedPolicies: [],
    syncedSecrets: [],
    setVariables: [],
  }

  if (options.dryRun)
    return result

  const gh = options.ghRunner ?? createGhCliRunner()

  for (const envSpec of plan) {
    const body = envSpec.customBranchPolicies
      ? { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }
      : { deployment_branch_policy: null }
    const putRes = await gh(
      ['api', '-X', 'PUT', `repos/${repo}/environments/${envSpec.name}`, '--input', '-'],
      JSON.stringify(body),
    )
    if (!putRes.ok)
      throw new Error(`Failed to upsert environment '${envSpec.name}' on ${repo}: ${putRes.stderr || putRes.stdout}`)

    if (envSpec.policies.length > 0) {
      const listRes = await gh(['api', `repos/${repo}/environments/${envSpec.name}/deployment-branch-policies`])
      if (!listRes.ok)
        throw new Error(`Failed to list branch policies for '${envSpec.name}': ${listRes.stderr || listRes.stdout}`)
      const existing = parseExistingPolicies(listRes.stdout)
      for (const policy of envSpec.policies) {
        const alreadyExists = existing.some(item => item.name === policy.name && item.type === policy.type)
        if (alreadyExists) {
          result.skippedPolicies.push({ environment: envSpec.name, ...policy })
          continue
        }
        const postRes = await gh([
          'api',
          '-X',
          'POST',
          `repos/${repo}/environments/${envSpec.name}/deployment-branch-policies`,
          '-f',
          `name=${policy.name}`,
          '-f',
          `type=${policy.type}`,
        ])
        if (!postRes.ok)
          throw new Error(`Failed to add policy ${policy.type}=${policy.name} on '${envSpec.name}': ${postRes.stderr || postRes.stdout}`)
        result.createdPolicies.push({ environment: envSpec.name, ...policy })
      }
    }

    if (r2Secrets && envSpec.name !== 'apple-verify') {
      for (const name of REQUIRED_R2_SECRET_NAMES) {
        const secretRes = await gh(['secret', 'set', name, '-R', repo, '--env', envSpec.name], r2Secrets[name])
        if (!secretRes.ok)
          throw new Error(`Failed to set secret '${name}' on '${envSpec.name}': ${secretRes.stderr || secretRes.stdout}`)
        result.syncedSecrets.push({ environment: envSpec.name, name })
      }
    }
  }

  if (options.requireR2) {
    const varRes = await gh(['variable', 'set', 'RELEASE_REQUIRE_R2', '--body', 'true', '-R', repo])
    if (!varRes.ok)
      throw new Error(`Failed to set RELEASE_REQUIRE_R2 on ${repo}: ${varRes.stderr || varRes.stdout}`)
    result.setVariables.push('RELEASE_REQUIRE_R2')
  }

  return result
}
