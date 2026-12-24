/** 多端客户端下载配置（Web / 移动端 / 桌面端 / 开源发行版） */
export interface AppClientDownloads {
  /** R2 统一多端自动分发标识（仅官方第一方应用，对应 dl.yunle.fun/<prefix>/clients-latest.json） */
  releasePrefix?: string
  web?: false | {
    description?: string
    badgeLabel?: string
    actionLabel?: string
  }
  ios?: {
    appStoreUrl?: string
    testFlightUrl?: string
    minimumVersion?: string
    statusLabel?: string
    description?: string
  }
  android?: {
    apkUrl?: string
    minimumVersion?: string
    statusLabel?: string
    description?: string
  }
  macos?: {
    appStoreUrl?: string
    dmgUrl?: string
    minimumVersion?: string
    statusLabel?: string
    description?: string
    actionLabel?: string
  }
  windows?: {
    storeUrl?: string
    installerUrl?: string
    arm64Url?: string
    minimumVersion?: string
    statusLabel?: string
    description?: string
    actionLabel?: string
  }
  linux?: {
    packageUrl?: string
    minimumVersion?: string
    statusLabel?: string
    description?: string
    actionLabel?: string
  }
  githubReleasesUrl?: string
  releasesDescription?: string
}

export type ReleasePlatform = 'macos' | 'windows' | 'android' | 'linux'
export type ReleaseArch = 'universal' | 'arm64' | 'x64' | 'x86'
export type ReleaseAssetKind
  = | 'dmg' | 'pkg' | 'zip'
    | 'installer' | 'portable' | 'msix'
    | 'apk'
    | 'appimage' | 'deb' | 'rpm' | 'tar.gz'

export interface ClientReleaseAsset {
  id: string
  kind: ReleaseAssetKind
  arch: ReleaseArch
  label: string
  fileName: string
  url: string
  size: number
  sha256: string
}

export interface ClientPlatformRelease {
  version: string
  tag: string
  versionCode?: number
  publishedAt: string
  prerelease: false
  minimumVersion?: string
  releaseUrl?: string
  checksumsUrl: string
  assets: ClientReleaseAsset[]
}

export interface ClientReleaseManifest {
  schemaVersion: 1
  product: string
  updatedAt: string
  platforms: Partial<Record<ReleasePlatform, ClientPlatformRelease>>
}

export const CLIENT_RELEASE_BASE_URL = 'https://dl.yunle.fun'
export const RELEASE_PREFIX_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
const SUPPORTED_PLATFORMS: readonly ReleasePlatform[] = ['macos', 'windows', 'android', 'linux']
const SUPPORTED_ARCHES = new Set<string>(['universal', 'arm64', 'x64', 'x86'])
const PLATFORM_KINDS: Record<ReleasePlatform, ReadonlySet<string>> = {
  macos: new Set(['dmg', 'pkg', 'zip']),
  windows: new Set(['installer', 'portable', 'msix', 'zip']),
  android: new Set(['apk']),
  linux: new Set(['appimage', 'deb', 'rpm', 'tar.gz']),
}
const PLATFORM_TAG_RE: Record<ReleasePlatform, RegExp> = {
  macos: /^macos-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
  windows: /^windows-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
  android: /^android-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
  linux: /^linux-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
}
const ASSET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const FILE_NAME_RE = /^[a-z0-9][\w.-]{0,127}$/i
const SHA256_RE = /^[0-9a-f]{64}$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_ASSET_BYTES = 4 * 1024 * 1024 * 1024

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function isValidReleasePrefix(prefix?: unknown): prefix is string {
  return typeof prefix === 'string' && RELEASE_PREFIX_PATTERN.test(prefix)
}

function parsePlatformRelease(
  value: unknown,
  product: string,
  platform: ReleasePlatform,
): ClientPlatformRelease | null {
  if (!isPlainRecord(value))
    return null
  const tag = typeof value.tag === 'string' ? value.tag : ''
  const tagMatch = PLATFORM_TAG_RE[platform].exec(tag)
  if (!tagMatch)
    return null
  const expectedVersion = `${tagMatch[1]}.${tagMatch[2]}.${tagMatch[3]}`
  if (value.version !== expectedVersion || value.prerelease !== false)
    return null
  if (typeof value.publishedAt !== 'string' || !ISO_DATE_RE.test(value.publishedAt) || !Number.isFinite(Date.parse(value.publishedAt)))
    return null

  let versionCode: number | undefined
  if (platform === 'android') {
    if (typeof value.versionCode !== 'number' || !Number.isSafeInteger(value.versionCode) || value.versionCode <= 0)
      return null
    versionCode = value.versionCode
  }
  else if (value.versionCode !== undefined) {
    if (typeof value.versionCode !== 'number' || !Number.isSafeInteger(value.versionCode) || value.versionCode <= 0)
      return null
    versionCode = value.versionCode
  }

  let minimumVersion: string | undefined
  if (value.minimumVersion !== undefined) {
    if (typeof value.minimumVersion !== 'string' || value.minimumVersion.length > 64)
      return null
    minimumVersion = value.minimumVersion.trim() || undefined
  }

  let releaseUrl: string | undefined
  if (value.releaseUrl !== undefined) {
    const releaseUrlRe = new RegExp(`^https://github\\.com/(?:YunLeFun|YunYouJun)/[A-Za-z0-9._-]+/releases/tag/${escapeRegExp(tag)}$`)
    if (typeof value.releaseUrl !== 'string' || !releaseUrlRe.test(value.releaseUrl))
      return null
    releaseUrl = value.releaseUrl
  }

  const basePrefix = `${CLIENT_RELEASE_BASE_URL}/${product}/${tag}`
  if (value.checksumsUrl !== `${basePrefix}/SHA256SUMS.txt`)
    return null

  if (!Array.isArray(value.assets) || value.assets.length < 1 || value.assets.length > 16)
    return null

  const seenIds = new Set<string>()
  const seenFiles = new Set<string>()
  const assets: ClientReleaseAsset[] = []
  for (const raw of value.assets) {
    if (!isPlainRecord(raw))
      return null
    if (typeof raw.id !== 'string' || !ASSET_ID_RE.test(raw.id) || seenIds.has(raw.id))
      return null
    seenIds.add(raw.id)
    if (typeof raw.kind !== 'string' || !PLATFORM_KINDS[platform].has(raw.kind))
      return null
    if (typeof raw.arch !== 'string' || !SUPPORTED_ARCHES.has(raw.arch))
      return null
    if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.length > 64)
      return null
    if (typeof raw.fileName !== 'string' || !FILE_NAME_RE.test(raw.fileName) || raw.fileName.includes('..') || raw.fileName.includes('%'))
      return null
    if (seenFiles.has(raw.fileName))
      return null
    seenFiles.add(raw.fileName)
    if (raw.url !== `${basePrefix}/${raw.fileName}`)
      return null
    if (typeof raw.size !== 'number' || !Number.isSafeInteger(raw.size) || raw.size < 1 || raw.size > MAX_ASSET_BYTES)
      return null
    if (typeof raw.sha256 !== 'string' || !SHA256_RE.test(raw.sha256))
      return null

    assets.push({
      id: raw.id,
      kind: raw.kind as ReleaseAssetKind,
      arch: raw.arch as ReleaseArch,
      label: raw.label.trim(),
      fileName: raw.fileName,
      url: raw.url,
      size: raw.size,
      sha256: raw.sha256,
    })
  }

  return {
    version: expectedVersion,
    tag,
    ...(versionCode !== undefined ? { versionCode } : {}),
    publishedAt: value.publishedAt,
    prerelease: false,
    ...(minimumVersion ? { minimumVersion } : {}),
    ...(releaseUrl ? { releaseUrl } : {}),
    checksumsUrl: value.checksumsUrl,
    assets,
  }
}

export function parseClientReleaseManifest(
  value: unknown,
  expectedProduct: string,
): ClientReleaseManifest | null {
  if (!isValidReleasePrefix(expectedProduct) || !isPlainRecord(value))
    return null
  if (value.schemaVersion !== 1 || value.product !== expectedProduct)
    return null
  if (typeof value.updatedAt !== 'string' || !ISO_DATE_RE.test(value.updatedAt) || !Number.isFinite(Date.parse(value.updatedAt)))
    return null
  if (!isPlainRecord(value.platforms))
    return null

  const platforms: Partial<Record<ReleasePlatform, ClientPlatformRelease>> = {}
  for (const [key, rawRelease] of Object.entries(value.platforms)) {
    if (!SUPPORTED_PLATFORMS.includes(key as ReleasePlatform))
      return null
    const parsed = parsePlatformRelease(rawRelease, expectedProduct, key as ReleasePlatform)
    if (!parsed)
      return null
    platforms[key as ReleasePlatform] = parsed
  }

  return {
    schemaVersion: 1,
    product: expectedProduct,
    updatedAt: value.updatedAt,
    platforms,
  }
}
