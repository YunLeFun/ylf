import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'

/**
 * Isolated macOS system PATH for `xcodebuild -exportArchive`.
 * Prevents Homebrew GNU `rsync` from shadowing `/usr/bin/rsync`, which breaks
 * `IDEDistributionCreateIPAStep` with `--extended-attributes: unknown option`.
 */
export const APPLE_SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

export interface AppleAppConfig {
  /** Xcode project path relative to repo root (e.g. `apps/ios/YunBot.xcodeproj`). */
  project: string
  /** Optional XcodeGen spec path relative to repo root (e.g. `apps/ios/project.yml`). */
  spec?: string
  /** Xcode scheme name (e.g. `YunBot`). */
  scheme: string
  /** Optional App Store Connect numeric App ID (e.g. `6832057985`). */
  appId?: string
  /** Optional path to local ignored xcconfig declaring `DEVELOPMENT_TEAM`. */
  xcconfig?: string
  /** Optional explicit Apple Developer Team ID. */
  teamId?: string
  /** Archive destination directory or `.xcarchive` path. */
  archivePath?: string
  /** Build configuration (defaults to `Release`). */
  configuration?: string
  /** Archive destination (defaults to `generic/platform=iOS`). */
  destination?: string
}

export interface DeployAppleConfig {
  apps: Record<string, AppleAppConfig>
}

export interface ExportOptionsInput {
  teamId: string
  method?: 'app-store-connect' | 'ad-hoc' | 'development' | 'enterprise'
  signingStyle?: 'automatic' | 'manual'
  destination?: 'upload' | 'export'
}

export interface CommandInvocation {
  command: string
  args: string[]
  env?: NodeJS.ProcessEnv
  encoding?: 'utf8'
}

export interface CliDependencies {
  cwd?: string
  env?: NodeJS.ProcessEnv
  homeDir?: string
  stdout?: (line: string) => void
  exec?: (invocation: CommandInvocation) => { status: number, stdout: string, stderr: string }
}

/** Type-safe config helper for `apple.config.ts`. */
export function defineConfig<T extends DeployAppleConfig>(config: T): T {
  return config
}

/** Return the default private local cache path for reusable App Store review contact details. */
export function resolveContactCachePath(homeDir = homedir()): string {
  return join(homeDir, '.config/yunlefun/apple-review-contact.json')
}

/** Extract `DEVELOPMENT_TEAM` from an Xcode `.xcconfig` file. */
export function parseDevelopmentTeam(content: string): string | undefined {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, '').trim()
    const match = line.match(/^DEVELOPMENT_TEAM\s*=\s*([A-Z0-9]{10})$/)
    if (match?.[1])
      return match[1]
  }
  return undefined
}

/** Read `DEVELOPMENT_TEAM` from disk if the xcconfig file exists. */
export function readDevelopmentTeam(xcconfigPath: string): string | undefined {
  try {
    return parseDevelopmentTeam(readFileSync(xcconfigPath, 'utf8'))
  }
  catch {
    return undefined
  }
}

/** Generate an Apple `ExportOptions.plist` string for `xcodebuild -exportArchive`. */
export function buildExportOptionsPlist(input: ExportOptionsInput): string {
  const teamId = input.teamId.trim()
  if (!/^[A-Z0-9]{10}$/.test(teamId))
    throw new Error(`Invalid Apple DEVELOPMENT_TEAM: ${input.teamId}`)
  const method = input.method ?? 'app-store-connect'
  const signingStyle = input.signingStyle ?? 'automatic'
  const destination = input.destination ?? 'upload'
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '    <key>method</key>',
    `    <string>${method}</string>`,
    '    <key>signingStyle</key>',
    `    <string>${signingStyle}</string>`,
    '    <key>teamID</key>',
    `    <string>${teamId}</string>`,
    '    <key>destination</key>',
    `    <string>${destination}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

/** Build deterministic `xcodebuild archive` arguments. */
export function buildArchiveArgs(input: {
  project: string
  scheme: string
  archivePath: string
  configuration?: string
  destination?: string
  allowProvisioningUpdates?: boolean
}): string[] {
  const args = [
    'archive',
    '-project',
    input.project,
    '-scheme',
    input.scheme,
    '-configuration',
    input.configuration ?? 'Release',
    '-destination',
    input.destination ?? 'generic/platform=iOS',
    '-archivePath',
    input.archivePath,
  ]
  if (input.allowProvisioningUpdates !== false)
    args.push('-allowProvisioningUpdates')
  return args
}

/** Build deterministic `xcodebuild -exportArchive` arguments. */
export function buildExportArchiveArgs(input: {
  archivePath: string
  exportPath: string
  exportOptionsPlist: string
  allowProvisioningUpdates?: boolean
}): string[] {
  const args = [
    '-exportArchive',
    '-archivePath',
    input.archivePath,
    '-exportPath',
    input.exportPath,
    '-exportOptionsPlist',
    input.exportOptionsPlist,
  ]
  if (input.allowProvisioningUpdates !== false)
    args.push('-allowProvisioningUpdates')
  return args
}

function defaultExec(invocation: CommandInvocation): { status: number, stdout: string, stderr: string } {
  const result = spawnSync(invocation.command, invocation.args, {
    env: invocation.env,
    encoding: 'utf8',
    stdio: invocation.encoding ? 'pipe' : 'inherit',
  })
  return {
    status: result.status ?? 1,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
  }
}

function parseFlags(args: string[]): { positional: string[], flags: Map<string, string | boolean> } {
  const positional: string[] = []
  const flags = new Map<string, string | boolean>()
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (!token.startsWith('--')) {
      positional.push(token)
      continue
    }
    const eqIndex = token.indexOf('=')
    if (eqIndex > 2) {
      flags.set(token.slice(2, eqIndex), token.slice(eqIndex + 1))
      continue
    }
    const key = token.slice(2)
    const next = args[i + 1]
    if (next && !next.startsWith('--')) {
      flags.set(key, next)
      i++
    }
    else {
      flags.set(key, true)
    }
  }
  return { positional, flags }
}

function stringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const value = flags.get(name)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function requireJsonCommand(exec: NonNullable<CliDependencies['exec']>, args: string[], env: NodeJS.ProcessEnv): Record<string, unknown> {
  const result = exec({ command: 'asc', args, env, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`asc ${args[0] ?? ''} failed with exit code ${result.status}`)
  return JSON.parse(result.stdout) as Record<string, unknown>
}

const HELP_TEXT = `deploy-apple <command> [options]

Commands:
  testflight   Generate (optional), archive, and upload an iOS build with isolated Apple rsync PATH
  status       Show App Store Connect release status via asc
  validate     Validate App Store submission readiness via asc
  review-sync  Sync review contact (and optional demo account) via asc without printing secrets

Options (testflight):
  --project <path>       Xcode project path (e.g. apps/ios/YunBot.xcodeproj)
  --spec <path>          Optional XcodeGen spec path (e.g. apps/ios/project.yml)
  --scheme <name>        Xcode scheme name (required)
  --team-id <id>         10-character Apple Developer Team ID
  --xcconfig <path>      Local xcconfig containing DEVELOPMENT_TEAM (default: apps/ios/Config/Local.xcconfig)
  --archive-path <path>  Output .xcarchive path
  --app <appId>          Optional App Store Connect App ID to inspect after upload
  --skip-generate        Skip xcodegen step
  --dry-run              Print planned invocations without running them

Options (review-sync):
  --to-version-id <id>   Target App Store version ID (required)
  --from-version-id <id> Source App Store version ID to copy review contact from
  --contact-file <path>  Private JSON contact file (default: ~/.config/yunlefun/apple-review-contact.json)
  --save-contact         Cache contact copied from --from-version-id to --contact-file (mode 0600)
  --demo-file <path>     Optional simulated-login private JSON credential file (mode 0600)
  --notes-file <path>    Optional review notes text file
  --dry-run              Validate inputs and print non-sensitive summary only
`

/** Execute the `deploy-apple` CLI with injectable dependencies for tests. */
export async function runCli(argv: string[], deps: CliDependencies = {}): Promise<number> {
  const cwd = deps.cwd ?? process.cwd()
  const env = deps.env ?? process.env
  const homeDir = deps.homeDir ?? homedir()
  const stdout = deps.stdout ?? ((line: string) => console.log(line))
  const exec = deps.exec ?? defaultExec

  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') {
    stdout(HELP_TEXT.trimEnd())
    return 0
  }

  const { flags } = parseFlags(rest)
  const dryRun = flags.get('dry-run') === true

  if (command === 'status') {
    const appId = stringFlag(flags, 'app')
    if (!appId)
      throw new Error('Missing required --app <appId>')
    const result = exec({ command: 'asc', args: ['status', '--app', appId], env })
    return result.status
  }

  if (command === 'validate') {
    const appId = stringFlag(flags, 'app')
    if (!appId)
      throw new Error('Missing required --app <appId>')
    const args = ['validate', '--app', appId]
    const versionId = stringFlag(flags, 'version-id')
    if (versionId)
      args.push('--version-id', versionId)
    const result = exec({ command: 'asc', args, env })
    return result.status
  }

  if (command === 'testflight') {
    const project = stringFlag(flags, 'project')
    const scheme = stringFlag(flags, 'scheme')
    if (!project || !scheme)
      throw new Error('Missing required --project <path> and --scheme <name>')
    const spec = stringFlag(flags, 'spec')
    const skipGenerate = flags.get('skip-generate') === true
    const xcconfig = resolve(cwd, stringFlag(flags, 'xcconfig') ?? 'apps/ios/Config/Local.xcconfig')
    const teamId = stringFlag(flags, 'team-id') ?? env.DEVELOPMENT_TEAM?.trim() ?? readDevelopmentTeam(xcconfig)
    if (!teamId)
      throw new Error(`Missing DEVELOPMENT_TEAM (pass --team-id or set it in ${xcconfig})`)

    const resolvedProject = resolve(cwd, project)
    const archivePath = resolve(cwd, stringFlag(flags, 'archive-path') ?? `apps/ios/build/${scheme}.xcarchive`)
    const exportPath = resolve(cwd, `apps/ios/build/TestFlight/export-${scheme}`)
    const plistContent = buildExportOptionsPlist({ teamId })
    const archiveArgs = buildArchiveArgs({
      project: resolvedProject,
      scheme,
      archivePath,
      configuration: stringFlag(flags, 'configuration'),
      destination: stringFlag(flags, 'destination'),
    })
    const tempDir = dryRun ? '/tmp/deploy-apple-dry-run' : mkdtempSync(join(tmpdir(), 'deploy-apple-'))
    const exportOptionsPlist = join(tempDir, 'ExportOptions.plist')
    const exportArgs = buildExportArchiveArgs({ archivePath, exportPath, exportOptionsPlist })
    const appId = stringFlag(flags, 'app')

    if (dryRun) {
      stdout(JSON.stringify({
        dryRun: true,
        teamId,
        generate: spec && !skipGenerate ? { command: 'xcodegen', args: ['generate', '--spec', resolve(cwd, spec)] } : null,
        archive: { command: 'xcodebuild', args: archiveArgs },
        exportArchive: { command: 'xcodebuild', args: exportArgs, path: APPLE_SYSTEM_PATH },
        postCheck: appId ? { command: 'asc', args: ['builds', 'list', '--app', appId, '--limit', '3', '--output', 'table'] } : null,
      }, null, 2))
      return 0
    }

    try {
      if (spec && !skipGenerate) {
        const specPath = resolve(cwd, spec)
        const projectDir = resolve(specPath, '..')
        const gen = exec({ command: 'xcodegen', args: ['generate', '--spec', specPath, '--project', projectDir], env })
        if (gen.status !== 0)
          return gen.status
      }

      const archived = exec({ command: 'xcodebuild', args: archiveArgs, env })
      if (archived.status !== 0)
        return archived.status

      writeFileSync(exportOptionsPlist, plistContent, { mode: 0o600 })
      const exported = exec({
        command: 'xcodebuild',
        args: exportArgs,
        env: { ...env, PATH: APPLE_SYSTEM_PATH },
      })
      if (exported.status !== 0)
        return exported.status

      if (appId)
        exec({ command: 'asc', args: ['builds', 'list', '--app', appId, '--limit', '3', '--output', 'table'], env })
      return 0
    }
    finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }

  if (command === 'review-sync') {
    const toVersionId = stringFlag(flags, 'to-version-id')
    if (!toVersionId)
      throw new Error('Missing required --to-version-id <id>')
    const fromVersionId = stringFlag(flags, 'from-version-id')
    const contactFile = resolve(stringFlag(flags, 'contact-file') ?? resolveContactCachePath(homeDir))
    const demoFile = stringFlag(flags, 'demo-file')
    const notesFile = stringFlag(flags, 'notes-file')
    const saveContact = flags.get('save-contact') === true

    let contact: { firstName: string, lastName: string, email: string, phone: string }
    if (fromVersionId) {
      const payload = requireJsonCommand(exec, ['review', 'details-for-version', '--version-id', fromVersionId, '--output', 'json'], env)
      const attrs = (payload.data as { attributes?: Record<string, unknown> } | undefined)?.attributes ?? {}
      contact = {
        firstName: String(attrs.contactFirstName ?? ''),
        lastName: String(attrs.contactLastName ?? ''),
        email: String(attrs.contactEmail ?? ''),
        phone: String(attrs.contactPhone ?? ''),
      }
      if (!contact.firstName || !contact.lastName || !contact.email || !contact.phone)
        throw new Error('Source App Store version is missing required review contact fields')
      if (saveContact && !dryRun) {
        mkdirSync(resolve(contactFile, '..'), { recursive: true, mode: 0o700 })
        writeFileSync(contactFile, JSON.stringify({
          sourceVersionId: fromVersionId,
          updatedAt: new Date().toISOString(),
          contact,
        }, null, 2), { mode: 0o600 })
      }
    }
    else {
      const parsed = JSON.parse(readFileSync(contactFile, 'utf8')) as { contact?: Record<string, unknown> }
      const raw = parsed.contact ?? {}
      contact = {
        firstName: String(raw.firstName ?? ''),
        lastName: String(raw.lastName ?? ''),
        email: String(raw.email ?? ''),
        phone: String(raw.phone ?? ''),
      }
      if (!contact.firstName || !contact.lastName || !contact.email || !contact.phone)
        throw new Error(`Contact cache file is missing required fields: ${contactFile}`)
    }

    let demoAccount: { username: string, password: string } | undefined
    if (demoFile) {
      const raw = JSON.parse(readFileSync(resolve(demoFile), 'utf8')) as { accounts?: Array<{ oidc?: { identifier?: string, password?: string } }> }
      const oidc = raw.accounts?.[0]?.oidc
      if (!oidc?.identifier || !oidc.password)
        throw new Error(`Demo credential file is missing oidc credentials: ${demoFile}`)
      const username = oidc.identifier.endsWith('@sim.auth.invalid')
        ? oidc.identifier.split('@')[0]!
        : oidc.identifier
      demoAccount = { username, password: oidc.password }
    }

    const notes = notesFile ? readFileSync(resolve(notesFile), 'utf8') : undefined
    const targetPayload = requireJsonCommand(exec, ['review', 'details-for-version', '--version-id', toVersionId, '--output', 'json'], env)
    const detailId = (targetPayload.data as { id?: string } | undefined)?.id
    if (!detailId)
      throw new Error(`Could not find review detail ID for version ${toVersionId}`)

    if (dryRun) {
      stdout(JSON.stringify({
        dryRun: true,
        targetVersionId: toVersionId,
        reviewDetailId: detailId,
        hasContact: true,
        hasDemoAccount: Boolean(demoAccount),
        notesLength: notes?.length ?? 0,
      }, null, 2))
      return 0
    }

    const updateArgs = [
      'review',
      'details-update',
      '--id',
      detailId,
      '--contact-first-name',
      contact.firstName,
      '--contact-last-name',
      contact.lastName,
      '--contact-email',
      contact.email,
      '--contact-phone',
      contact.phone,
    ]
    if (demoAccount) {
      updateArgs.push(
        '--demo-account-required=true',
        '--demo-account-name',
        demoAccount.username,
        '--demo-account-password',
        demoAccount.password,
      )
    }
    if (notes !== undefined)
      updateArgs.push('--notes', notes)
    updateArgs.push('--output', 'json')

    const updated = requireJsonCommand(exec, updateArgs, env)
    const attrs = (updated.data as { attributes?: Record<string, unknown> } | undefined)?.attributes ?? {}
    stdout(JSON.stringify({
      reviewDetailId: (updated.data as { id?: string } | undefined)?.id ?? detailId,
      hasContact: Boolean(attrs.contactFirstName && attrs.contactLastName && attrs.contactEmail && attrs.contactPhone),
      demoAccountRequired: Boolean(attrs.demoAccountRequired),
      hasDemoAccountPassword: Boolean(attrs.demoAccountPassword),
      notesLength: typeof attrs.notes === 'string' ? attrs.notes.length : 0,
    }, null, 2))
    return 0
  }

  throw new Error(`Unknown command: ${command}`)
}
