import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

const KEYCHAIN_SERVICE = 'fun.yunle.ylf-cli'
type Account = 'default' | 'apps'

export interface StoredAuthSession {
  version: 1
  apiBaseUrl: string
  accessToken: string
  accessExpiresAt: number
  refreshToken: string
  refreshExpiresAt: number
}

export interface AuthTokenStore {
  kind: 'keychain' | 'file'
  location: string
  load: () => Promise<StoredAuthSession | null>
  save: (session: StoredAuthSession) => Promise<void>
  clear: () => Promise<void>
}

export function parseStoredAuthSession(value: unknown): StoredAuthSession | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return null
  const record = value as Record<string, unknown>
  if (record.version !== 1
    || typeof record.apiBaseUrl !== 'string'
    || typeof record.accessToken !== 'string'
    || typeof record.accessExpiresAt !== 'number'
    || typeof record.refreshToken !== 'string'
    || typeof record.refreshExpiresAt !== 'number') {
    return null
  }
  return record as unknown as StoredAuthSession
}

export class FileAuthTokenStore implements AuthTokenStore {
  readonly kind = 'file' as const
  readonly location: string

  constructor(filePath = defaultAuthFile()) {
    this.location = filePath
  }

  async load(): Promise<StoredAuthSession | null> {
    try {
      return parseStoredAuthSession(JSON.parse(await readFile(this.location, 'utf8')))
    }
    catch (error) {
      if (isMissing(error) || error instanceof SyntaxError)
        return null
      throw error
    }
  }

  async save(session: StoredAuthSession): Promise<void> {
    const directory = path.dirname(this.location)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await chmod(directory, 0o700)
    const temporary = `${this.location}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(session)}\n`, { encoding: 'utf8', mode: 0o600 })
    await chmod(temporary, 0o600)
    await rename(temporary, this.location)
    await chmod(this.location, 0o600)
  }

  async clear(): Promise<void> {
    await rm(this.location, { force: true })
  }
}

class MacOsKeychainTokenStore implements AuthTokenStore {
  constructor(private readonly account: Account) {}

  readonly kind = 'keychain' as const
  readonly location = 'macOS Keychain'

  async load(): Promise<StoredAuthSession | null> {
    const result = await runCommand('security', [
      'find-generic-password',
      '-a',
      this.account,
      '-s',
      KEYCHAIN_SERVICE,
      '-w',
    ], undefined, true)
    if (result.code !== 0)
      return null
    try {
      return parseStoredAuthSession(JSON.parse(result.stdout.trim()))
    }
    catch {
      return null
    }
  }

  async save(session: StoredAuthSession): Promise<void> {
    const serialized = JSON.stringify(session)
    const result = await runCommand('security', [
      'add-generic-password',
      '-U',
      '-a',
      this.account,
      '-s',
      KEYCHAIN_SERVICE,
      '-w',
      serialized,
    ])
    if (result.code !== 0)
      throw new Error('无法写入 macOS Keychain')
  }

  async clear(): Promise<void> {
    await runCommand('security', [
      'delete-generic-password',
      '-a',
      this.account,
      '-s',
      KEYCHAIN_SERVICE,
    ], undefined, true)
  }
}

class LinuxSecretServiceTokenStore implements AuthTokenStore {
  constructor(private readonly account: Account) {}

  readonly kind = 'keychain' as const
  readonly location = 'Secret Service'

  async load(): Promise<StoredAuthSession | null> {
    const result = await runCommand('secret-tool', [
      'lookup',
      'service',
      KEYCHAIN_SERVICE,
      'account',
      this.account,
    ], undefined, true)
    if (result.code !== 0 || !result.stdout.trim())
      return null
    try {
      return parseStoredAuthSession(JSON.parse(result.stdout.trim()))
    }
    catch {
      return null
    }
  }

  async save(session: StoredAuthSession): Promise<void> {
    const result = await runCommand('secret-tool', [
      'store',
      '--label=YunLeFun CLI',
      'service',
      KEYCHAIN_SERVICE,
      'account',
      this.account,
    ], JSON.stringify(session))
    if (result.code !== 0)
      throw new Error('无法写入 Secret Service')
  }

  async clear(): Promise<void> {
    await runCommand('secret-tool', [
      'clear',
      'service',
      KEYCHAIN_SERVICE,
      'account',
      this.account,
    ], undefined, true)
  }
}

export async function createAuthTokenStore(options: {
  account?: Account
  platform?: NodeJS.Platform
  filePath?: string
} = {}): Promise<AuthTokenStore> {
  const account = options.account ?? 'default'
  const platform = options.platform ?? process.platform
  if (platform === 'darwin' && await commandAvailable('security'))
    return new MacOsKeychainTokenStore(account)
  if (platform === 'linux' && await commandAvailable('secret-tool'))
    return new LinuxSecretServiceTokenStore(account)
  return new FileAuthTokenStore(options.filePath ?? defaultAuthFile(account))
}

function defaultAuthFile(account: Account = 'default'): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config')
  return path.join(base, 'ylf', account === 'apps' ? 'apps-auth.json' : 'auth.json')
}

async function commandAvailable(command: string): Promise<boolean> {
  const result = await runCommand(command, ['--help'], undefined, true)
  // `security --help` 在 macOS 会以 2 退出，但命令本身完全可用。这里只应把
  // spawn 的 ENOENT（映射为 127）视为“未安装”，不能假设各工具的帮助命令
  // 都遵循 0/1 退出码。
  return result.code !== 127
}

function runCommand(
  command: string,
  args: string[],
  input?: string,
  allowFailure = false,
): Promise<{ code: number, stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    const chunks: Buffer[] = []
    child.stdout.on('data', chunk => chunks.push(Buffer.from(chunk)))
    child.on('error', (error) => {
      if (allowFailure && (error as NodeJS.ErrnoException).code === 'ENOENT')
        resolve({ code: 127, stdout: '' })
      else
        reject(error)
    })
    child.on('close', code => resolve({ code: code ?? 1, stdout: Buffer.concat(chunks).toString('utf8') }))
    if (input)
      child.stdin.end(input)
    else
      child.stdin.end()
  })
}

function isMissing(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}
