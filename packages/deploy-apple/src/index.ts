import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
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
  stderr?: (line: string) => void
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
  teamId?: string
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
  if (input.teamId) {
    const teamId = input.teamId.trim()
    if (!/^[A-Z0-9]{10}$/.test(teamId))
      throw new Error(`Invalid Apple DEVELOPMENT_TEAM: ${input.teamId}`)
    args.push(`DEVELOPMENT_TEAM=${teamId}`)
  }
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

function parseJsonSafe(raw: string, label: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    throw new Error(`Invalid JSON in ${label}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error(`Invalid JSON object in ${label}`)
  return parsed as Record<string, unknown>
}

function writePrivateFileAtomic(targetPath: string, content: string): void {
  const parent = dirname(targetPath)
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const tmpPath = join(parent, `.tmp-${randomUUID()}`)
  try {
    writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o600 })
    chmodSync(tmpPath, 0o600)
    renameSync(tmpPath, targetPath)
  }
  catch (error) {
    rmSync(tmpPath, { force: true })
    throw error
  }
}

function writeSecretArgFile(dir: string, name: string, value: string): string {
  const filePath = join(dir, name)
  writeFileSync(filePath, value, { flag: 'wx', mode: 0o600 })
  chmodSync(filePath, 0o600)
  return `@file:${filePath}`
}

interface FlagSpec {
  booleans: ReadonlySet<string>
  values: ReadonlySet<string>
}

const COMMAND_SPECS: Record<string, FlagSpec> = {
  'status': {
    booleans: new Set(['help', 'h']),
    values: new Set(['app']),
  },
  'validate': {
    booleans: new Set(['help', 'h']),
    values: new Set(['app', 'version-id']),
  },
  'testflight': {
    booleans: new Set(['skip-generate', 'dry-run', 'help', 'h']),
    values: new Set(['project', 'spec', 'scheme', 'team-id', 'xcconfig', 'archive-path', 'configuration', 'destination', 'app']),
  },
  'review-sync': {
    booleans: new Set(['save-contact', 'dry-run', 'help', 'h']),
    values: new Set(['to-version-id', 'from-version-id', 'contact-file', 'demo-file', 'notes-file']),
  },
}

function parseStrictFlags(args: string[], spec: FlagSpec): { booleans: Set<string>, values: Map<string, string> } {
  const booleans = new Set<string>()
  const values = new Map<string, string>()

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (token === '-h') {
      booleans.add('help')
      continue
    }
    if (!token.startsWith('--'))
      throw new Error(`Unexpected argument: ${token}`)

    const eqIndex = token.indexOf('=')
    const key = eqIndex > 2 ? token.slice(2, eqIndex) : token.slice(2)
    const inlineValue = eqIndex > 2 ? token.slice(eqIndex + 1) : undefined

    if (spec.booleans.has(key)) {
      if (inlineValue === undefined || inlineValue === 'true') {
        booleans.add(key === 'h' ? 'help' : key)
      }
      else if (inlineValue === 'false') {
        booleans.delete(key === 'h' ? 'help' : key)
      }
      else {
        throw new Error(`Invalid boolean value for --${key}`)
      }
      continue
    }

    if (spec.values.has(key)) {
      const value = inlineValue !== undefined ? inlineValue : args[++i]
      if (value === undefined || !value.trim() || (inlineValue === undefined && (value.startsWith('--') || value === '-h')))
        throw new Error(`Missing value for --${key}`)
      values.set(key, value.trim())
      continue
    }

    throw new Error(`Unknown flag: --${key}`)
  }

  return { booleans, values }
}

function requireJsonCommand(
  exec: NonNullable<CliDependencies['exec']>,
  args: string[],
  env: NodeJS.ProcessEnv,
  label: string,
): Record<string, unknown> {
  const result = exec({ command: 'asc', args, env, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`asc ${args[0] ?? ''} failed with exit code ${result.status}`)
  return parseJsonSafe(result.stdout, label)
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
  const stderr = deps.stderr ?? ((line: string) => console.error(line))
  const exec = deps.exec ?? defaultExec

  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') {
    stdout(HELP_TEXT.trimEnd())
    return 0
  }

  const spec = COMMAND_SPECS[command]
  if (!spec)
    throw new Error(`Unknown command: ${command}`)

  const { booleans, values } = parseStrictFlags(rest, spec)
  if (booleans.has('help')) {
    stdout(HELP_TEXT.trimEnd())
    return 0
  }

  const dryRun = booleans.has('dry-run')

  if (command === 'status') {
    const appId = values.get('app')
    if (!appId)
      throw new Error('Missing required --app <appId>')
    return exec({ command: 'asc', args: ['status', '--app', appId], env }).status
  }

  if (command === 'validate') {
    const appId = values.get('app')
    if (!appId)
      throw new Error('Missing required --app <appId>')
    const args = ['validate', '--app', appId]
    const versionId = values.get('version-id')
    if (versionId)
      args.push('--version-id', versionId)
    return exec({ command: 'asc', args, env }).status
  }

  if (command === 'testflight') {
    const project = values.get('project')
    const scheme = values.get('scheme')
    if (!project || !scheme)
      throw new Error('Missing required --project <path> and --scheme <name>')
    const specPathInput = values.get('spec')
    const skipGenerate = booleans.has('skip-generate')
    const xcconfig = resolve(cwd, values.get('xcconfig') ?? 'apps/ios/Config/Local.xcconfig')
    const teamId = values.get('team-id') ?? env.DEVELOPMENT_TEAM?.trim() ?? readDevelopmentTeam(xcconfig)
    if (!teamId)
      throw new Error(`Missing DEVELOPMENT_TEAM (pass --team-id or set it in ${xcconfig})`)

    const resolvedProject = resolve(cwd, project)
    const projectDir = dirname(resolvedProject)
    const archivePath = resolve(cwd, values.get('archive-path') ?? `apps/ios/build/${scheme}.xcarchive`)
    const exportPath = resolve(cwd, `apps/ios/build/TestFlight/export-${scheme}`)
    const plistContent = buildExportOptionsPlist({ teamId })
    const generateArgs = specPathInput && !skipGenerate
      ? ['generate', '--spec', resolve(cwd, specPathInput), '--project', projectDir]
      : undefined
    const archiveArgs = buildArchiveArgs({
      project: resolvedProject,
      scheme,
      archivePath,
      configuration: values.get('configuration'),
      destination: values.get('destination'),
      teamId,
    })
    const tempDir = dryRun ? '/tmp/deploy-apple-dry-run' : mkdtempSync(join(tmpdir(), 'deploy-apple-'))
    const exportOptionsPlist = join(tempDir, 'ExportOptions.plist')
    const exportArgs = buildExportArchiveArgs({ archivePath, exportPath, exportOptionsPlist })
    const appId = values.get('app')

    if (dryRun) {
      stdout(JSON.stringify({
        dryRun: true,
        teamId,
        generate: generateArgs ? { command: 'xcodegen', args: generateArgs } : null,
        archive: { command: 'xcodebuild', args: archiveArgs },
        exportArchive: { command: 'xcodebuild', args: exportArgs, path: APPLE_SYSTEM_PATH },
        postCheck: appId ? { command: 'asc', args: ['builds', 'list', '--app', appId, '--limit', '3', '--output', 'table'] } : null,
      }, null, 2))
      return 0
    }

    try {
      if (generateArgs) {
        const gen = exec({ command: 'xcodegen', args: generateArgs, env })
        if (gen.status !== 0)
          return gen.status
      }

      const archived = exec({ command: 'xcodebuild', args: archiveArgs, env })
      if (archived.status !== 0)
        return archived.status

      chmodSync(tempDir, 0o700)
      writeFileSync(exportOptionsPlist, plistContent, { flag: 'wx', mode: 0o600 })
      const exported = exec({
        command: 'xcodebuild',
        args: exportArgs,
        env: { ...env, PATH: APPLE_SYSTEM_PATH },
      })
      if (exported.status !== 0)
        return exported.status

      if (appId) {
        const check = exec({ command: 'asc', args: ['builds', 'list', '--app', appId, '--limit', '3', '--output', 'table'], env })
        if (check.status !== 0) {
          stderr(`Upload succeeded, but post-upload asc builds list failed with exit code ${check.status}. Do not retry upload blindly.`)
          return check.status
        }
      }
      return 0
    }
    finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }

  if (command === 'review-sync') {
    const toVersionId = values.get('to-version-id')
    if (!toVersionId)
      throw new Error('Missing required --to-version-id <id>')
    const fromVersionId = values.get('from-version-id')
    const contactFileInput = values.get('contact-file')
    const contactFile = contactFileInput ? resolve(cwd, contactFileInput) : resolveContactCachePath(homeDir)
    const demoFileInput = values.get('demo-file')
    const notesFileInput = values.get('notes-file')
    const saveContact = booleans.has('save-contact')

    let contact: { firstName: string, lastName: string, email: string, phone: string }
    if (fromVersionId) {
      const payload = requireJsonCommand(
        exec,
        ['review', 'details-for-version', '--version-id', fromVersionId, '--output', 'json'],
        env,
        'asc review details response',
      )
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
        writePrivateFileAtomic(contactFile, JSON.stringify({
          sourceVersionId: fromVersionId,
          updatedAt: new Date().toISOString(),
          contact,
        }, null, 2))
      }
    }
    else {
      const parsed = parseJsonSafe(readFileSync(contactFile, 'utf8'), 'contact cache file')
      const raw = (parsed.contact && typeof parsed.contact === 'object' ? parsed.contact : {}) as Record<string, unknown>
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
    if (demoFileInput) {
      const demoPath = resolve(cwd, demoFileInput)
      const raw = parseJsonSafe(readFileSync(demoPath, 'utf8'), 'demo credential file')
      const accounts = Array.isArray(raw.accounts) ? raw.accounts as Array<{ oidc?: { identifier?: string, password?: string } }> : []
      const oidc = accounts[0]?.oidc
      if (typeof oidc?.identifier !== 'string' || !oidc.identifier.trim() || typeof oidc?.password !== 'string' || !oidc.password)
        throw new Error(`Demo credential file is missing valid string oidc credentials: ${demoPath}`)
      const username = oidc.identifier.endsWith('@sim.auth.invalid')
        ? oidc.identifier.split('@')[0]!
        : oidc.identifier
      demoAccount = { username, password: oidc.password }
    }

    const notes = notesFileInput ? readFileSync(resolve(cwd, notesFileInput), 'utf8') : undefined

    if (dryRun) {
      stdout(JSON.stringify({
        dryRun: true,
        targetVersionId: toVersionId,
        mode: 'create-or-update',
        hasContact: true,
        hasDemoAccount: Boolean(demoAccount),
        notesLength: notes?.length ?? 0,
      }, null, 2))
      return 0
    }

    const secretDir = mkdtempSync(join(tmpdir(), 'deploy-apple-review-'))
    const cleanupSecretDir = () => rmSync(secretDir, { recursive: true, force: true })
    const onInterrupt = (signal: NodeJS.Signals) => {
      cleanupSecretDir()
      process.exitCode = signal === 'SIGINT' ? 130 : 143
      process.exit()
    }
    process.once('SIGINT', onInterrupt)
    process.once('SIGTERM', onInterrupt)
    try {
      chmodSync(secretDir, 0o700)
      const updateArgs = [
        'review',
        'details-create',
        '--version-id',
        toVersionId,
        '--if-exists',
        'update',
        '--contact-first-name',
        writeSecretArgFile(secretDir, 'first-name', contact.firstName),
        '--contact-last-name',
        writeSecretArgFile(secretDir, 'last-name', contact.lastName),
        '--contact-email',
        writeSecretArgFile(secretDir, 'email', contact.email),
        '--contact-phone',
        writeSecretArgFile(secretDir, 'phone', contact.phone),
      ]
      if (demoAccount) {
        updateArgs.push(
          '--demo-account-required=true',
          '--demo-account-name',
          writeSecretArgFile(secretDir, 'demo-name', demoAccount.username),
          '--demo-account-password',
          writeSecretArgFile(secretDir, 'demo-password', demoAccount.password),
        )
      }
      if (notes !== undefined)
        updateArgs.push('--notes', writeSecretArgFile(secretDir, 'notes', notes))
      updateArgs.push('--output', 'json')

      const updated = requireJsonCommand(exec, updateArgs, env, 'asc review details response')
      const attrs = (updated.data as { attributes?: Record<string, unknown> } | undefined)?.attributes ?? {}
      stdout(JSON.stringify({
        reviewDetailId: (updated.data as { id?: string } | undefined)?.id ?? null,
        hasContact: Boolean(attrs.contactFirstName && attrs.contactLastName && attrs.contactEmail && attrs.contactPhone),
        demoAccountRequired: Boolean(attrs.demoAccountRequired),
        hasDemoAccountPassword: Boolean(attrs.demoAccountPassword),
        notesLength: typeof attrs.notes === 'string' ? attrs.notes.length : 0,
      }, null, 2))
      return 0
    }
    finally {
      process.removeListener('SIGINT', onInterrupt)
      process.removeListener('SIGTERM', onInterrupt)
      cleanupSecretDir()
    }
  }

  throw new Error(`Unknown command: ${command}`)
}
