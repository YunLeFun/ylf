#!/usr/bin/env node
/**
 * Publish immutable multi-platform release artifacts, SHA256SUMS.txt, per-tag
 * `clients-<platform>.json` snapshot, and monotonically promoted floating
 * `<product>/clients-latest.json` multi-platform pointer to Cloudflare R2
 * (`https://dl.yunle.fun`).
 *
 * Canonical contract v1 (mirrored across www.yunle.fun, admin, pad):
 * - Platform-exclusive tags (`<platform>-vX.Y.Z`) avoid cross-platform collisions
 * - Conditional create-only (`If-None-Match: *`) with 412 race reconciliation
 * - Public HEAD verification (`Accept-Encoding: identity`) before pointer promotion
 * - ETag CAS merge loop (max 5 total attempts) on `<product>/clients-latest.json`
 * - Zero npm dependencies (Node 24 + AWS CLI v2)
 */

import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable, no-transform'
export const POINTER_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=60'
export const DEFAULT_PUBLIC_BASE_URL = 'https://dl.yunle.fun'
export const POINTER_FILE_NAME = 'clients-latest.json'
export const CHECKSUMS_FILE_NAME = 'SHA256SUMS.txt'
export const MAX_CAS_ATTEMPTS = 5
export const MAX_ASSET_BYTES = 4 * 1024 * 1024 * 1024 // 4 GiB
export const REQUIRED_R2_SECRETS = [
  'RELEASE_S3_ENDPOINT',
  'RELEASE_S3_BUCKET',
  'RELEASE_S3_ACCESS_KEY_ID',
  'RELEASE_S3_SECRET_ACCESS_KEY',
]

export const SUPPORTED_PLATFORMS = ['macos', 'windows', 'android', 'linux']
export const SUPPORTED_ARCHES = ['universal', 'arm64', 'x64', 'x86']
export const PLATFORM_KINDS = {
  macos: ['dmg', 'pkg', 'zip'],
  windows: ['installer', 'portable', 'msix', 'zip'],
  android: ['apk'],
  linux: ['appimage', 'deb', 'rpm', 'tar.gz'],
}
export const APPROVED_GITHUB_ORGS = new Set(['YunLeFun', 'YunYouJun'])

const PRODUCT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const SEMVER_RE = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/
const PLATFORM_TAG_RE = {
  macos: /^macos-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
  windows: /^windows-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
  android: /^android-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
  linux: /^linux-v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/,
}
const ASSET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const FILE_NAME_RE = /^[A-Z0-9][\w.-]{0,127}$/i
const SHA256_RE = /^[0-9a-f]{64}$/
const MD5_ETAG_RE = /^[0-9a-f]{32}$/i
const REPO_RE = /^([\w.-]+)\/([\w.-]+)$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const NOT_FOUND_RE = /\b404\b|Not Found|NoSuchKey|NotFound/i
const PRECONDITION_FAILED_RE = /\b412\b|PreconditionFailed|ConditionalRequestConflict/i
const CHECKSUM_LINE_RE = /^([0-9a-f]{64}) {2}([^\r\n]+)$/

export class ImmutabilityError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ImmutabilityError'
  }
}

export class CasConflictError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CasConflictError'
  }
}

export function isPreconditionFailed(error) {
  if (!error)
    return false
  if (error instanceof CasConflictError)
    return true
  if (error?.code === 'PRECONDITION_FAILED' || error?.statusCode === 412)
    return true
  const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  return PRECONDITION_FAILED_RE.test(msg)
}

export function snapshotFileName(platform) {
  assertPlatform(platform)
  return `clients-${platform}.json`
}

export function assertProduct(product) {
  const value = String(product ?? '').trim()
  if (!PRODUCT_RE.test(value))
    throw new Error(`Invalid product prefix: '${String(product)}'`)
  return value
}

export function assertPlatform(platform) {
  const value = String(platform ?? '').trim()
  if (!SUPPORTED_PLATFORMS.includes(value))
    throw new Error(`Unsupported platform: '${String(platform)}'`)
  return value
}

export function assertSafeFileName(fileName) {
  const value = String(fileName ?? '')
  if (!FILE_NAME_RE.test(value) || value.includes('..') || value.includes('/') || value.includes('\\') || value.includes('%'))
    throw new Error(`Invalid fileName: '${String(fileName)}'`)
  return value
}

export function assertSafeHttpsUrl(rawUrl, label = 'url') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim())
    throw new Error(`${label} must be a non-empty HTTPS URL`)
  let parsed
  try {
    parsed = new URL(rawUrl.trim())
  }
  catch {
    throw new Error(`${label} is not a valid URL: '${rawUrl}'`)
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
    throw new Error(`${label} must use https:// without credentials`)
  return parsed.toString()
}

export function parseSemVer(raw) {
  const value = String(raw ?? '').trim()
  const match = SEMVER_RE.exec(value)
  if (!match)
    throw new Error(`Invalid semantic version: '${String(raw)}'`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function compareSemVer(a, b) {
  const pa = parseSemVer(a)
  const pb = parseSemVer(b)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i])
      return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

export function parsePlatformTag(platform, tag) {
  assertPlatform(platform)
  const value = String(tag ?? '').trim()
  const match = PLATFORM_TAG_RE[platform].exec(value)
  if (!match)
    throw new Error(`Invalid ${platform} release tag: '${String(tag)}' (expected ${platform}-vX.Y.Z)`)
  return { tag: value, version: `${match[1]}.${match[2]}.${match[3]}` }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function assertIsoTimestamp(value, label) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value) || !Number.isFinite(Date.parse(value)))
    throw new Error(`${label} must be a valid ISO-8601 timestamp`)
  return value
}

export function buildAwsCliEnv(baseEnv = process.env, regionOverride) {
  const region = (regionOverride && regionOverride.trim())
    || (baseEnv.AWS_DEFAULT_REGION && baseEnv.AWS_DEFAULT_REGION.trim())
    || 'auto'
  return {
    ...baseEnv,
    AWS_DEFAULT_REGION: region,
    AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
    AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
  }
}

export async function sha256File(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath))
    hash.update(chunk)
  return hash.digest('hex')
}

async function md5File(filePath) {
  const hash = createHash('md5')
  for await (const chunk of createReadStream(filePath))
    hash.update(chunk)
  return hash.digest('hex')
}

export function guessContentType(fileName) {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.dmg'))
    return 'application/x-apple-diskimage'
  if (lower.endsWith('.pkg'))
    return 'application/octet-stream'
  if (lower.endsWith('.apk'))
    return 'application/vnd.android.package-archive'
  if (lower.endsWith('.exe'))
    return 'application/vnd.microsoft.portable-executable'
  if (lower.endsWith('.msix'))
    return 'application/msix'
  if (lower.endsWith('.deb'))
    return 'application/vnd.debian.binary-package'
  if (lower.endsWith('.rpm'))
    return 'application/x-rpm'
  if (lower.endsWith('.zip'))
    return 'application/zip'
  if (lower.endsWith('.tar.gz'))
    return 'application/gzip'
  if (lower.endsWith('.json'))
    return 'application/json; charset=utf-8'
  if (lower.endsWith('.txt'))
    return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function validatePlatformRelease(release, options) {
  const {
    product,
    platform,
    source = 'r2',
    publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
    repo,
  } = options ?? {}
  assertProduct(product)
  assertPlatform(platform)
  if (!isPlainRecord(release))
    throw new Error(`Platform release for '${platform}' must be an object`)

  const { tag, version } = parsePlatformTag(platform, release.tag)
  if (release.version !== version)
    throw new Error(`Platform release version '${String(release.version)}' does not match tag '${tag}'`)
  if (release.prerelease !== false)
    throw new Error(`Platform release '${tag}' must have prerelease === false`)

  assertIsoTimestamp(release.publishedAt, 'publishedAt')

  if (platform === 'android') {
    if (!Number.isSafeInteger(release.versionCode) || release.versionCode <= 0)
      throw new Error(`Android release '${tag}' requires a positive integer versionCode`)
  }
  else if (release.versionCode !== undefined) {
    if (!Number.isSafeInteger(release.versionCode) || release.versionCode <= 0)
      throw new Error(`Invalid versionCode on ${platform} release '${tag}'`)
  }

  if (release.minimumVersion !== undefined) {
    if (typeof release.minimumVersion !== 'string' || release.minimumVersion.length > 64)
      throw new Error(`Invalid minimumVersion on '${tag}'`)
  }

  if (release.releaseUrl !== undefined) {
    const releaseUrlRe = new RegExp(`^https://github\\.com/(?:YunLeFun|YunYouJun)/[A-Za-z0-9._-]+/releases/tag/${escapeRegExp(tag)}$`)
    if (typeof release.releaseUrl !== 'string' || !releaseUrlRe.test(release.releaseUrl))
      throw new Error(`Invalid releaseUrl on '${tag}': '${String(release.releaseUrl)}'`)
  }

  const normalizedBaseUrl = String(publicBaseUrl).replace(/\/+$/, '')
  let expectedPrefix
  if (source === 'r2') {
    assertSafeHttpsUrl(normalizedBaseUrl, 'publicBaseUrl')
    expectedPrefix = `${normalizedBaseUrl}/${product}/${tag}`
  }
  else {
    const repoMatch = REPO_RE.exec(String(repo ?? ''))
    if (!repoMatch || !APPROVED_GITHUB_ORGS.has(repoMatch[1]))
      throw new Error(`Invalid approved GitHub repository slug: '${String(repo)}'`)
    expectedPrefix = `https://github.com/${repoMatch[1]}/${repoMatch[2]}/releases/download/${tag}`
  }

  const expectedChecksumsUrl = `${expectedPrefix}/${CHECKSUMS_FILE_NAME}`
  if (release.checksumsUrl !== expectedChecksumsUrl)
    throw new Error(`checksumsUrl mismatch: expected '${expectedChecksumsUrl}', got '${String(release.checksumsUrl)}'`)

  if (!Array.isArray(release.assets) || release.assets.length < 1 || release.assets.length > 16)
    throw new Error(`Release '${tag}' must declare between 1 and 16 assets`)

  const seenIds = new Set()
  const seenFiles = new Set()
  for (const asset of release.assets) {
    if (!isPlainRecord(asset))
      throw new Error(`Asset entry in '${tag}' must be an object`)
    if (typeof asset.id !== 'string' || !ASSET_ID_RE.test(asset.id))
      throw new Error(`Invalid asset id '${String(asset.id)}' in '${tag}'`)
    if (seenIds.has(asset.id))
      throw new Error(`Duplicate asset id '${asset.id}' in '${tag}'`)
    seenIds.add(asset.id)

    if (!PLATFORM_KINDS[platform].includes(asset.kind))
      throw new Error(`Unsupported kind '${String(asset.kind)}' for platform '${platform}'`)
    if (!SUPPORTED_ARCHES.includes(asset.arch))
      throw new Error(`Unsupported arch '${String(asset.arch)}' in '${tag}'`)
    if (typeof asset.label !== 'string' || !asset.label.trim() || asset.label.length > 64)
      throw new Error(`Invalid label for asset '${asset.id}'`)

    const fileName = assertSafeFileName(asset.fileName)
    if (seenFiles.has(fileName))
      throw new Error(`Duplicate asset fileName '${fileName}' in '${tag}'`)
    seenFiles.add(fileName)

    const expectedUrl = `${expectedPrefix}/${fileName}`
    if (asset.url !== expectedUrl)
      throw new Error(`Asset URL mismatch for '${asset.id}': expected '${expectedUrl}', got '${String(asset.url)}'`)

    if (!Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_ASSET_BYTES)
      throw new Error(`Invalid asset size for '${asset.id}': ${String(asset.size)}`)
    if (typeof asset.sha256 !== 'string' || !SHA256_RE.test(asset.sha256))
      throw new Error(`Invalid asset sha256 for '${asset.id}'`)
  }

  return release
}

export function validateClientsPointer(pointer, { product, publicBaseUrl = DEFAULT_PUBLIC_BASE_URL }) {
  assertProduct(product)
  if (!isPlainRecord(pointer))
    throw new Error('Existing clients-latest.json must be a JSON object')
  if (pointer.schemaVersion !== 1)
    throw new Error(`Unsupported schemaVersion: ${String(pointer.schemaVersion)}`)
  if (pointer.product !== product)
    throw new Error(`Pointer product mismatch: expected '${product}', got '${String(pointer.product)}'`)
  assertIsoTimestamp(pointer.updatedAt, 'updatedAt')
  if (!isPlainRecord(pointer.platforms))
    throw new Error('Pointer platforms must be an object')

  for (const [platform, release] of Object.entries(pointer.platforms)) {
    if (!SUPPORTED_PLATFORMS.includes(platform))
      throw new Error(`Unknown platform key '${platform}' in clients-latest.json`)
    validatePlatformRelease(release, {
      product,
      platform,
      source: 'r2',
      publicBaseUrl,
    })
  }
  return pointer
}

/** Timestamp-independent equivalence check for idempotent retries. */
export function arePlatformReleasesEquivalent(a, b) {
  if (!isPlainRecord(a) || !isPlainRecord(b))
    return false
  const normalize = r => ({
    version: r.version,
    tag: r.tag,
    versionCode: r.versionCode ?? null,
    prerelease: r.prerelease,
    minimumVersion: r.minimumVersion ?? null,
    releaseUrl: r.releaseUrl ?? null,
    checksumsUrl: r.checksumsUrl,
    assets: Array.isArray(r.assets)
      ? [...r.assets]
          .map(asset => ({
            id: asset.id,
            kind: asset.kind,
            arch: asset.arch,
            label: asset.label,
            fileName: asset.fileName,
            url: asset.url,
            size: asset.size,
            sha256: asset.sha256,
          }))
          .sort((x, y) => x.id.localeCompare(y.id))
      : [],
  })
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b))
}

export async function validateR2Config(options) {
  const {
    product,
    platform,
    tag,
    env = process.env,
    fetchImpl,
    publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
    githubOutputPath,
  } = options ?? {}
  const normalizedProduct = assertProduct(product)
  const normalizedPlatform = assertPlatform(platform)
  parsePlatformTag(normalizedPlatform, tag)

  const present = REQUIRED_R2_SECRETS.filter(name => Boolean(env[name]?.trim()))
  const missing = REQUIRED_R2_SECRETS.filter(name => !env[name]?.trim())

  if (present.length > 0 && missing.length > 0)
    throw new Error(`Incomplete R2/S3 release secrets; missing: ${missing.join(', ')}`)

  let r2Enabled = false
  if (present.length === 0) {
    if (env.RELEASE_REQUIRE_R2 === 'true')
      throw new Error('RELEASE_REQUIRE_R2=true but none of the RELEASE_S3_* secrets are configured.')

    const normalizedBaseUrl = String(publicBaseUrl).replace(/\/+$/, '')
    assertSafeHttpsUrl(normalizedBaseUrl, 'publicBaseUrl')
    const probeUrl = `${normalizedBaseUrl}/${normalizedProduct}/${POINTER_FILE_NAME}`
    const fetcher = fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
    if (!fetcher)
      throw new Error('fetch implementation is required to probe R2 release channel')

    let probeStatus = null
    try {
      const response = await fetcher(probeUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(5000),
      })
      probeStatus = response.status
    }
    catch (error) {
      console.log(`::notice::R2 channel probe (${probeUrl}) did not respond (${error instanceof Error ? error.message : String(error)}); proceeding with GitHub-only fallback.`)
    }
    if (probeStatus === 200)
      throw new Error(`R2 release channel (${probeUrl}) is already live (HTTP 200), but RELEASE_S3_* secrets are missing. Refusing silent GitHub-only fallback.`)
    console.log(`::notice::RELEASE_S3_* secrets not configured and R2 pointer returned ${probeStatus ?? 'no response'}; continuing with GitHub-only release.`)
  }
  else {
    assertSafeHttpsUrl(env.RELEASE_S3_ENDPOINT.trim(), 'RELEASE_S3_ENDPOINT')
    r2Enabled = true
  }

  if (githubOutputPath)
    await appendFile(githubOutputPath, `r2_enabled=${r2Enabled ? 'true' : 'false'}\n`, 'utf8')

  return { r2Enabled }
}

export async function loadAssetsSpec(assetsJsonArg) {
  if (!assetsJsonArg || typeof assetsJsonArg !== 'string')
    throw new Error('--assets-json is required')
  const trimmed = assetsJsonArg.trim()
  const rawText = trimmed.startsWith('@')
    ? await readFile(resolve(trimmed.slice(1)), 'utf8')
    : trimmed
  let parsed
  try {
    parsed = JSON.parse(rawText)
  }
  catch {
    throw new Error('--assets-json must be valid JSON')
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 16)
    throw new Error('--assets-json must be a JSON array with 1 to 16 entries')
  return parsed
}

export async function generateReleaseManifests(options) {
  const {
    product,
    platform,
    tag,
    version,
    versionCode,
    minimumVersion,
    repo,
    assetsDir,
    r2MetaDir,
    assetsSpec,
    publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
    publishedAt = new Date().toISOString(),
  } = options ?? {}
  const normalizedProduct = assertProduct(product)
  const normalizedPlatform = assertPlatform(platform)
  const parsedTag = parsePlatformTag(normalizedPlatform, tag)
  const effectiveVersion = version ? String(version).trim() : parsedTag.version
  if (effectiveVersion !== parsedTag.version)
    throw new Error(`Version '${effectiveVersion}' does not match tag '${parsedTag.tag}'`)
  if (!assetsDir)
    throw new Error('assetsDir is required')

  const repoMatch = REPO_RE.exec(String(repo ?? ''))
  if (!repoMatch || !APPROVED_GITHUB_ORGS.has(repoMatch[1]))
    throw new Error(`Invalid approved GitHub repository slug: '${String(repo)}'`)
  const normalizedRepo = `${repoMatch[1]}/${repoMatch[2]}`

  if (!Array.isArray(assetsSpec) || assetsSpec.length < 1 || assetsSpec.length > 16)
    throw new Error('assetsSpec must be a non-empty array (1..16)')

  const normalizedBaseUrl = String(publicBaseUrl).replace(/\/+$/, '')
  assertSafeHttpsUrl(normalizedBaseUrl, 'publicBaseUrl')
  const releaseUrl = `https://github.com/${normalizedRepo}/releases/tag/${parsedTag.tag}`

  const resolvedAssets = []
  const checksumLines = []
  for (const spec of assetsSpec) {
    if (!isPlainRecord(spec))
      throw new Error('Each asset spec must be an object')
    const fileName = assertSafeFileName(spec.fileName)
    const filePath = join(assetsDir, fileName)
    const [fileStat, digest] = await Promise.all([stat(filePath), sha256File(filePath)])
    if (!fileStat.isFile())
      throw new Error(`Asset is not a regular file: ${filePath}`)
    resolvedAssets.push({
      id: spec.id,
      kind: spec.kind,
      arch: spec.arch,
      label: spec.label,
      fileName,
      size: fileStat.size,
      sha256: digest,
    })
    checksumLines.push(`${digest}  ${fileName}`)
  }

  const parsedVersionCode = versionCode !== undefined && versionCode !== '' && versionCode !== null
    ? Number(versionCode)
    : undefined
  const trimmedMinVersion = minimumVersion !== undefined && String(minimumVersion).trim()
    ? String(minimumVersion).trim()
    : undefined

  const buildRelease = basePrefix => ({
    version: effectiveVersion,
    tag: parsedTag.tag,
    ...(parsedVersionCode !== undefined ? { versionCode: parsedVersionCode } : {}),
    publishedAt,
    prerelease: false,
    ...(trimmedMinVersion ? { minimumVersion: trimmedMinVersion } : {}),
    releaseUrl,
    checksumsUrl: `${basePrefix}/${CHECKSUMS_FILE_NAME}`,
    assets: resolvedAssets.map(asset => ({
      ...asset,
      url: `${basePrefix}/${asset.fileName}`,
    })),
  })

  const r2Base = `${normalizedBaseUrl}/${normalizedProduct}/${parsedTag.tag}`
  const githubBase = `https://github.com/${normalizedRepo}/releases/download/${parsedTag.tag}`

  const r2Release = validatePlatformRelease(buildRelease(r2Base), {
    product: normalizedProduct,
    platform: normalizedPlatform,
    source: 'r2',
    publicBaseUrl: normalizedBaseUrl,
  })
  const githubRelease = validatePlatformRelease(buildRelease(githubBase), {
    product: normalizedProduct,
    platform: normalizedPlatform,
    source: 'github',
    repo: normalizedRepo,
  })

  const r2Snapshot = {
    schemaVersion: 1,
    product: normalizedProduct,
    platform: normalizedPlatform,
    release: r2Release,
  }
  const githubManifest = {
    schemaVersion: 1,
    product: normalizedProduct,
    platform: normalizedPlatform,
    release: githubRelease,
  }

  const checksumsText = `${checksumLines.join('\n')}\n`
  const githubChecksumsPath = join(assetsDir, CHECKSUMS_FILE_NAME)
  const githubManifestFileName = `clients-${normalizedPlatform}-github.json`
  const githubManifestPath = join(assetsDir, githubManifestFileName)
  await writeFile(githubChecksumsPath, checksumsText, 'utf8')
  await writeFile(githubManifestPath, `${JSON.stringify(githubManifest, null, 2)}\n`, 'utf8')

  let r2SnapshotPath = null
  let r2ChecksumsPath = null
  if (r2MetaDir) {
    await mkdir(r2MetaDir, { recursive: true })
    r2ChecksumsPath = join(r2MetaDir, CHECKSUMS_FILE_NAME)
    r2SnapshotPath = join(r2MetaDir, snapshotFileName(normalizedPlatform))
    await writeFile(r2ChecksumsPath, checksumsText, 'utf8')
    await writeFile(r2SnapshotPath, `${JSON.stringify(r2Snapshot, null, 2)}\n`, 'utf8')
  }

  return {
    r2Snapshot,
    githubManifest,
    r2SnapshotPath,
    r2ChecksumsPath,
    githubManifestPath,
    githubChecksumsPath,
  }
}

function parseChecksums(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/).filter(Boolean)
  if (lines.length === 0)
    throw new Error(`${CHECKSUMS_FILE_NAME} is empty`)
  const map = new Map()
  for (const line of lines) {
    const match = CHECKSUM_LINE_RE.exec(line)
    if (!match)
      throw new Error(`Invalid line in ${CHECKSUMS_FILE_NAME}: '${line}'`)
    const fileName = assertSafeFileName(match[2])
    if (map.has(fileName))
      throw new Error(`Duplicate entry '${fileName}' in ${CHECKSUMS_FILE_NAME}`)
    map.set(fileName, match[1])
  }
  return map
}

function normalizeEtag(raw) {
  if (!raw)
    return null
  return String(raw).trim()
}

function stripQuotes(etag) {
  return String(etag ?? '').replace(/^"|"$/g, '')
}

async function assertRemoteArtifactMatches({ s3, key, existing, item }) {
  if (Number(existing.contentLength) !== item.size) {
    throw new ImmutabilityError(
      `Immutable artifact '${key}' already exists with different size (remote=${existing.contentLength}, local=${item.size})`,
    )
  }
  const remoteEtag = stripQuotes(existing.etag)
  if (MD5_ETAG_RE.test(remoteEtag)) {
    if (remoteEtag.toLowerCase() === item.md5.toLowerCase())
      return
    throw new ImmutabilityError(
      `Immutable artifact '${key}' already exists with different MD5 ETag (remote=${remoteEtag}, local=${item.md5})`,
    )
  }
  const remoteSha = await s3.getObjectSha256(key)
  if (!remoteSha || remoteSha !== item.sha256) {
    throw new ImmutabilityError(
      `Immutable artifact '${key}' already exists with different SHA-256 (remote=${remoteSha}, local=${item.sha256})`,
    )
  }
}

async function putImmutableFileWithRaceCheck({ s3, key, item }) {
  const existing = await s3.headObject(key)
  if (existing) {
    await assertRemoteArtifactMatches({ s3, key, existing, item })
    return { status: 'skipped' }
  }
  try {
    await s3.putObject({
      key,
      filePath: item.filePath,
      contentType: item.contentType,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      ifNoneMatch: '*',
    })
    return { status: 'uploaded' }
  }
  catch (error) {
    if (!isPreconditionFailed(error))
      throw error
    const raced = await s3.headObject(key)
    if (!raced)
      throw error
    await assertRemoteArtifactMatches({ s3, key, existing: raced, item })
    return { status: 'skipped' }
  }
}

async function verifyPublicUrlWithRetry({ fetcher, url, expectedSize, maxAttempts = 6, delayMs = 1500 }) {
  let lastError
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetcher(url, {
        method: 'HEAD',
        headers: { 'Accept-Encoding': 'identity' },
        signal: AbortSignal.timeout(10000),
      })
      if (response.status === 200) {
        const rawLength = response.headers.get('content-length')
        if (rawLength !== null && Number(rawLength) === expectedSize)
          return
        lastError = new Error(`HEAD ${url} Content-Length mismatch: expected ${expectedSize}, got ${rawLength}`)
      }
      else {
        lastError = new Error(`HEAD ${url} returned HTTP ${response.status}`)
      }
    }
    catch (error) {
      lastError = error
    }
    if (attempt < maxAttempts)
      await new Promise(resolveDelay => setTimeout(resolveDelay, delayMs))
  }
  throw lastError ?? new Error(`Public HEAD verification failed for ${url}`)
}

export function createAwsCliS3Adapter({ bucket, endpoint, region }) {
  if (!bucket || !endpoint)
    throw new Error('bucket and endpoint are required for S3 publishing')
  const env = buildAwsCliEnv(process.env, region)

  const runAws = async (args) => {
    try {
      const { stdout } = await execFileAsync('aws', [...args, '--endpoint-url', endpoint], {
        env,
        maxBuffer: 10 * 1024 * 1024,
      })
      return stdout
    }
    catch (error) {
      const stderr = error?.stderr ? String(error.stderr) : ''
      const message = error instanceof Error ? `${error.message}\n${stderr}` : String(error)
      if (NOT_FOUND_RE.test(message))
        return null
      if (PRECONDITION_FAILED_RE.test(message)) {
        const err = new CasConflictError(message.trim())
        err.code = 'PRECONDITION_FAILED'
        throw err
      }
      throw error
    }
  }

  return {
    async headObject(key) {
      const out = await runAws(['s3api', 'head-object', '--bucket', bucket, '--key', key])
      if (out === null)
        return null
      const parsed = JSON.parse(out)
      return {
        key,
        etag: normalizeEtag(parsed.ETag),
        contentLength: Number(parsed.ContentLength),
      }
    },
    async getObjectSha256(key) {
      const dir = await mkdtemp(join(tmpdir(), 'ylf-r2-sha-'))
      const outFile = join(dir, 'obj')
      try {
        const out = await runAws(['s3api', 'get-object', '--bucket', bucket, '--key', key, outFile])
        if (out === null)
          return null
        return await sha256File(outFile)
      }
      finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    async getObjectWithEtag(key) {
      const dir = await mkdtemp(join(tmpdir(), 'ylf-r2-get-'))
      const outFile = join(dir, 'obj')
      try {
        const out = await runAws(['s3api', 'get-object', '--bucket', bucket, '--key', key, outFile])
        if (out === null)
          return null
        const parsed = JSON.parse(out)
        const body = await readFile(outFile, 'utf8')
        return {
          body,
          etag: normalizeEtag(parsed.ETag),
        }
      }
      finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    async putObject({ key, filePath, body, contentType, cacheControl, ifMatch, ifNoneMatch }) {
      let tempDir = null
      let sourcePath = filePath
      try {
        if (!sourcePath) {
          tempDir = await mkdtemp(join(tmpdir(), 'ylf-r2-put-'))
          sourcePath = join(tempDir, 'payload')
          await writeFile(sourcePath, body ?? '', 'utf8')
        }
        const args = [
          's3api',
          'put-object',
          '--bucket',
          bucket,
          '--key',
          key,
          '--body',
          sourcePath,
          '--content-type',
          contentType,
          '--cache-control',
          cacheControl,
        ]
        if (ifMatch !== undefined)
          args.push('--if-match', ifMatch)
        if (ifNoneMatch !== undefined)
          args.push('--if-none-match', ifNoneMatch)

        const out = await runAws(args)
        if (out === null)
          throw new Error(`s3api put-object returned unexpected not-found for ${key}`)
      }
      finally {
        if (tempDir)
          await rm(tempDir, { recursive: true, force: true })
      }
    },
  }
}

export async function publishReleaseToS3(options) {
  const {
    product,
    platform,
    tag,
    assetsDir,
    manifestPath,
    checksumsPath,
    bucket,
    endpoint,
    region,
    publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
    verifyPublic = true,
    maxVerifyAttempts = 6,
    verifyDelayMs = 1500,
    maxCasAttempts = MAX_CAS_ATTEMPTS,
    s3: injectedS3,
    fetchImpl,
    now = () => new Date().toISOString(),
  } = options ?? {}
  const normalizedProduct = assertProduct(product)
  const normalizedPlatform = assertPlatform(platform)
  const parsedTag = parsePlatformTag(normalizedPlatform, tag)
  const normalizedBaseUrl = String(publicBaseUrl).replace(/\/+$/, '')
  assertSafeHttpsUrl(normalizedBaseUrl, 'publicBaseUrl')

  const rawManifest = await readFile(manifestPath, 'utf8')
  const snapshot = JSON.parse(rawManifest)
  if (!isPlainRecord(snapshot) || snapshot.schemaVersion !== 1 || snapshot.product !== normalizedProduct || snapshot.platform !== normalizedPlatform)
    throw new Error(`Snapshot manifest metadata mismatch for ${normalizedProduct}/${normalizedPlatform}`)
  const release = validatePlatformRelease(snapshot.release, {
    product: normalizedProduct,
    platform: normalizedPlatform,
    source: 'r2',
    publicBaseUrl: normalizedBaseUrl,
  })
  if (release.tag !== parsedTag.tag)
    throw new Error(`Snapshot tag '${release.tag}' does not match requested tag '${parsedTag.tag}'`)

  const checksumsText = await readFile(checksumsPath, 'utf8')
  const checksumMap = parseChecksums(checksumsText)
  const uploadItems = []
  for (const asset of release.assets) {
    const filePath = join(assetsDir, asset.fileName)
    const [fileStat, sha256, md5] = await Promise.all([stat(filePath), sha256File(filePath), md5File(filePath)])
    if (fileStat.size !== asset.size)
      throw new Error(`Asset size mismatch for ${asset.fileName}: manifest=${asset.size}, disk=${fileStat.size}`)
    if (sha256 !== asset.sha256)
      throw new Error(`Asset SHA-256 mismatch for ${asset.fileName}: manifest=${asset.sha256}, disk=${sha256}`)
    if (checksumMap.get(asset.fileName) !== sha256)
      throw new Error(`${CHECKSUMS_FILE_NAME} mismatch for ${asset.fileName}`)
    uploadItems.push({
      fileName: asset.fileName,
      filePath,
      size: fileStat.size,
      sha256,
      md5,
      contentType: guessContentType(asset.fileName),
    })
  }
  const [checksumsStat, checksumsSha, checksumsMd5] = await Promise.all([
    stat(checksumsPath),
    sha256File(checksumsPath),
    md5File(checksumsPath),
  ])
  uploadItems.push({
    fileName: CHECKSUMS_FILE_NAME,
    filePath: checksumsPath,
    size: checksumsStat.size,
    sha256: checksumsSha,
    md5: checksumsMd5,
    contentType: 'text/plain; charset=utf-8',
  })

  const s3 = injectedS3 ?? createAwsCliS3Adapter({ bucket, endpoint, region })
  const uploadedKeys = []
  const skippedKeys = []

  // 1. Upload immutable artifacts + SHA256SUMS.txt with race-safe If-None-Match: *
  for (const item of uploadItems) {
    const key = `${normalizedProduct}/${parsedTag.tag}/${item.fileName}`
    const outcome = await putImmutableFileWithRaceCheck({ s3, key, item })
    if (outcome.status === 'uploaded') {
      console.log(`[upload] immutable artifact: ${key}`)
      uploadedKeys.push(key)
    }
    else {
      console.log(`[skip] immutable artifact already exists with identical digest: ${key}`)
      skippedKeys.push(key)
    }
  }

  // 2. Upload (or reconcile) immutable per-platform snapshot
  const snapFile = snapshotFileName(normalizedPlatform)
  const versionSnapshotKey = `${normalizedProduct}/${parsedTag.tag}/${snapFile}`
  let effectiveRelease = release
  let effectiveSnapshotJson = rawManifest

  const reconcileSnapshot = (remoteBody) => {
    const remote = JSON.parse(remoteBody)
    if (!isPlainRecord(remote) || remote.schemaVersion !== 1 || remote.product !== normalizedProduct || remote.platform !== normalizedPlatform)
      throw new ImmutabilityError(`Immutable snapshot '${versionSnapshotKey}' has incompatible schema metadata.`)
    if (!arePlatformReleasesEquivalent(remote.release, release))
      throw new ImmutabilityError(`Immutable snapshot '${versionSnapshotKey}' already exists with different metadata or digest.`)
    effectiveRelease = remote.release
    effectiveSnapshotJson = remoteBody
  }

  const existingSnapshot = await s3.getObjectWithEtag(versionSnapshotKey)
  if (existingSnapshot) {
    reconcileSnapshot(existingSnapshot.body)
    console.log(`[skip] reusing existing immutable snapshot: ${versionSnapshotKey}`)
    skippedKeys.push(versionSnapshotKey)
  }
  else {
    try {
      await s3.putObject({
        key: versionSnapshotKey,
        body: effectiveSnapshotJson,
        contentType: 'application/json; charset=utf-8',
        cacheControl: IMMUTABLE_CACHE_CONTROL,
        ifNoneMatch: '*',
      })
      console.log(`[upload] immutable snapshot: ${versionSnapshotKey}`)
      uploadedKeys.push(versionSnapshotKey)
    }
    catch (error) {
      if (!isPreconditionFailed(error))
        throw error
      const raced = await s3.getObjectWithEtag(versionSnapshotKey)
      if (!raced)
        throw error
      reconcileSnapshot(raced.body)
      console.log(`[skip] reconciled concurrent immutable snapshot: ${versionSnapshotKey}`)
      skippedKeys.push(versionSnapshotKey)
    }
  }

  // 3. Public HEAD verification (Accept-Encoding: identity) BEFORE touching floating pointer
  if (verifyPublic) {
    const fetcher = fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
    if (!fetcher)
      throw new Error('fetch implementation is required when verifyPublic is enabled')

    const verifyTargets = [
      ...uploadItems.map(item => ({
        url: `${normalizedBaseUrl}/${normalizedProduct}/${parsedTag.tag}/${item.fileName}`,
        expectedSize: item.size,
      })),
      {
        url: `${normalizedBaseUrl}/${normalizedProduct}/${parsedTag.tag}/${snapFile}`,
        expectedSize: Buffer.byteLength(effectiveSnapshotJson, 'utf8'),
      },
    ]
    for (const target of verifyTargets) {
      await verifyPublicUrlWithRetry({
        fetcher,
        url: target.url,
        expectedSize: target.expectedSize,
        maxAttempts: maxVerifyAttempts,
        delayMs: verifyDelayMs,
      })
      console.log(`[verify] HEAD 200 OK (${target.expectedSize} bytes): ${target.url}`)
    }
  }

  // 4. CAS merge loop on <product>/clients-latest.json (max 5 total attempts)
  const pointerKey = `${normalizedProduct}/${POINTER_FILE_NAME}`
  for (let attempt = 1; attempt <= maxCasAttempts; attempt += 1) {
    const current = await s3.getObjectWithEtag(pointerKey)
    if (current) {
      if (!current.etag)
        throw new Error(`Missing ETag when reading existing pointer '${pointerKey}'`)
      let parsedPointer
      try {
        parsedPointer = JSON.parse(current.body)
      }
      catch {
        throw new Error(`Malformed JSON in existing pointer '${pointerKey}'`)
      }
      const validPointer = validateClientsPointer(parsedPointer, {
        product: normalizedProduct,
        publicBaseUrl: normalizedBaseUrl,
      })
      const existingPlatform = validPointer.platforms[normalizedPlatform]
      if (existingPlatform) {
        const cmp = compareSemVer(effectiveRelease.version, existingPlatform.version)
        const existingCode = Number.isSafeInteger(existingPlatform.versionCode) ? existingPlatform.versionCode : null
        const incomingCode = Number.isSafeInteger(effectiveRelease.versionCode) ? effectiveRelease.versionCode : null

        if (cmp < 0 || (cmp === 0 && existingCode !== null && incomingCode !== null && incomingCode < existingCode)) {
          console.log(`[skip] pointer '${pointerKey}' platform '${normalizedPlatform}' is newer (${existingPlatform.tag}); refusing downgrade to ${effectiveRelease.tag}`)
          return {
            promoted: false,
            reason: 'stale-version',
            pointerKey,
            platform: normalizedPlatform,
            tag: effectiveRelease.tag,
            version: effectiveRelease.version,
            currentTag: existingPlatform.tag,
            uploadedKeys,
            skippedKeys,
            attempts: attempt,
          }
        }
        if (cmp === 0) {
          if (existingPlatform.tag === effectiveRelease.tag) {
            if (!arePlatformReleasesEquivalent(existingPlatform, effectiveRelease))
              throw new ImmutabilityError(`Pointer '${pointerKey}' already holds '${effectiveRelease.tag}' with different metadata or digest.`)
            console.log(`[skip] pointer '${pointerKey}' platform '${normalizedPlatform}' already at ${effectiveRelease.tag}`)
            return {
              promoted: false,
              reason: 'already-current',
              pointerKey,
              platform: normalizedPlatform,
              tag: effectiveRelease.tag,
              version: effectiveRelease.version,
              currentTag: existingPlatform.tag,
              uploadedKeys,
              skippedKeys,
              attempts: attempt,
            }
          }
          throw new ImmutabilityError(`Pointer '${pointerKey}' already holds version ${existingPlatform.version} (${existingPlatform.tag}); refusing replacement with ${effectiveRelease.tag}.`)
        }
        if (normalizedPlatform === 'android' && existingCode !== null && incomingCode !== null && incomingCode <= existingCode)
          throw new ImmutabilityError(`Android versionCode must strictly increase (current=${existingCode}, incoming=${incomingCode}).`)
      }

      const nextPointer = {
        schemaVersion: 1,
        product: normalizedProduct,
        updatedAt: now(),
        platforms: {
          ...validPointer.platforms,
          [normalizedPlatform]: effectiveRelease,
        },
      }
      try {
        await s3.putObject({
          key: pointerKey,
          body: `${JSON.stringify(nextPointer, null, 2)}\n`,
          contentType: 'application/json; charset=utf-8',
          cacheControl: POINTER_CACHE_CONTROL,
          ifMatch: current.etag,
        })
        console.log(`[promote] ${pointerKey} [${normalizedPlatform}]: ${existingPlatform?.tag ?? '(none)'} -> ${effectiveRelease.tag}`)
        return {
          promoted: true,
          reason: existingPlatform ? 'upgraded' : 'added-platform',
          pointerKey,
          platform: normalizedPlatform,
          tag: effectiveRelease.tag,
          version: effectiveRelease.version,
          previousTag: existingPlatform?.tag ?? null,
          uploadedKeys,
          skippedKeys,
          attempts: attempt,
        }
      }
      catch (error) {
        if (!isPreconditionFailed(error))
          throw error
        console.log(`[retry] CAS conflict on '${pointerKey}' (attempt ${attempt}/${maxCasAttempts})`)
      }
    }
    else {
      const nextPointer = {
        schemaVersion: 1,
        product: normalizedProduct,
        updatedAt: now(),
        platforms: {
          [normalizedPlatform]: effectiveRelease,
        },
      }
      try {
        await s3.putObject({
          key: pointerKey,
          body: `${JSON.stringify(nextPointer, null, 2)}\n`,
          contentType: 'application/json; charset=utf-8',
          cacheControl: POINTER_CACHE_CONTROL,
          ifNoneMatch: '*',
        })
        console.log(`[promote] initialized ${pointerKey} [${normalizedPlatform}]: ${effectiveRelease.tag}`)
        return {
          promoted: true,
          reason: 'initialized',
          pointerKey,
          platform: normalizedPlatform,
          tag: effectiveRelease.tag,
          version: effectiveRelease.version,
          previousTag: null,
          uploadedKeys,
          skippedKeys,
          attempts: attempt,
        }
      }
      catch (error) {
        if (!isPreconditionFailed(error))
          throw error
        console.log(`[retry] concurrent initialization on '${pointerKey}' (attempt ${attempt}/${maxCasAttempts})`)
      }
    }
  }

  throw new CasConflictError(`Exhausted ${maxCasAttempts} CAS attempts updating '${pointerKey}' for '${normalizedPlatform}'`)
}

function createGhCliRunner() {
  return async (args) => {
    try {
      const { stdout } = await execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024 })
      return { ok: true, stdout }
    }
    catch (error) {
      const stderr = error?.stderr ? String(error.stderr) : ''
      const message = error instanceof Error ? `${error.message}\n${stderr}` : String(error)
      return { ok: false, message }
    }
  }
}

export async function publishGitHubRelease(options) {
  const {
    product,
    platform,
    tag,
    repo,
    title,
    notes,
    assetsDir,
    githubManifestPath,
    ghRunner = createGhCliRunner(),
  } = options ?? {}
  const normalizedProduct = assertProduct(product)
  const normalizedPlatform = assertPlatform(platform)
  const parsedTag = parsePlatformTag(normalizedPlatform, tag)
  const repoMatch = REPO_RE.exec(String(repo ?? ''))
  if (!repoMatch || !APPROVED_GITHUB_ORGS.has(repoMatch[1]))
    throw new Error(`Invalid approved GitHub repository slug: '${String(repo)}'`)
  const normalizedRepo = `${repoMatch[1]}/${repoMatch[2]}`
  if (!assetsDir || !githubManifestPath)
    throw new Error('assetsDir and githubManifestPath are required')

  const rawManifest = await readFile(githubManifestPath, 'utf8')
  const parsed = JSON.parse(rawManifest)
  if (!isPlainRecord(parsed) || parsed.schemaVersion !== 1 || parsed.product !== normalizedProduct || parsed.platform !== normalizedPlatform)
    throw new Error(`GitHub disaster-recovery manifest mismatch for ${normalizedProduct}/${normalizedPlatform}`)
  const release = validatePlatformRelease(parsed.release, {
    product: normalizedProduct,
    platform: normalizedPlatform,
    source: 'github',
    repo: normalizedRepo,
  })
  if (release.tag !== parsedTag.tag)
    throw new Error(`GitHub manifest tag '${release.tag}' does not match '${parsedTag.tag}'`)

  const checksumsPath = join(assetsDir, CHECKSUMS_FILE_NAME)
  const checksumMap = parseChecksums(await readFile(checksumsPath, 'utf8'))
  const localFiles = []

  for (const asset of release.assets) {
    const filePath = join(assetsDir, asset.fileName)
    const [fileStat, digest] = await Promise.all([stat(filePath), sha256File(filePath)])
    if (fileStat.size !== asset.size)
      throw new Error(`Asset size mismatch for ${asset.fileName}: manifest=${asset.size}, disk=${fileStat.size}`)
    if (digest !== asset.sha256)
      throw new Error(`Asset SHA-256 mismatch for ${asset.fileName}: manifest=${asset.sha256}, disk=${digest}`)
    if (checksumMap.get(asset.fileName) !== digest)
      throw new Error(`${CHECKSUMS_FILE_NAME} mismatch for ${asset.fileName}`)
    localFiles.push({ name: asset.fileName, path: filePath, size: fileStat.size })
  }
  const checksumsStat = await stat(checksumsPath)
  localFiles.push({ name: CHECKSUMS_FILE_NAME, path: checksumsPath, size: checksumsStat.size })
  const manifestFileName = `clients-${normalizedPlatform}-github.json`
  const manifestStat = await stat(githubManifestPath)
  localFiles.push({ name: manifestFileName, path: githubManifestPath, size: manifestStat.size })

  const viewRes = await ghRunner(['release', 'view', parsedTag.tag, '--repo', normalizedRepo, '--json', 'assets'])
  if (!viewRes.ok) {
    if (!/release not found|not found|HTTP 404/i.test(viewRes.message))
      throw new Error(`gh release view failed for ${parsedTag.tag}: ${viewRes.message}`)
    const createArgs = [
      'release',
      'create',
      parsedTag.tag,
      ...localFiles.map(file => file.path),
      '--repo',
      normalizedRepo,
      '--title',
      title || `${normalizedProduct} ${normalizedPlatform} v${parsedTag.version}`,
      '--notes',
      notes || `Release ${parsedTag.tag}`,
    ]
    const createRes = await ghRunner(createArgs)
    if (!createRes.ok)
      throw new Error(`gh release create failed for ${parsedTag.tag}: ${createRes.message}`)
    return {
      created: true,
      uploaded: localFiles.map(file => file.name),
      skipped: [],
    }
  }

  let remoteAssets = []
  try {
    const viewJson = JSON.parse(viewRes.stdout || '{}')
    remoteAssets = Array.isArray(viewJson.assets) ? viewJson.assets : []
  }
  catch {
    throw new Error(`Failed to parse gh release view JSON for ${parsedTag.tag}`)
  }

  const remoteByName = new Map(remoteAssets.map(asset => [String(asset.name), Number(asset.size)]))
  const toUpload = []
  const skipped = []
  for (const file of localFiles) {
    if (remoteByName.has(file.name)) {
      const remoteSize = remoteByName.get(file.name)
      if (remoteSize !== file.size) {
        throw new ImmutabilityError(
          `Refusing to overwrite existing GitHub Release asset '${file.name}' (remote=${remoteSize}, local=${file.size})`,
        )
      }
      skipped.push(file.name)
    }
    else {
      toUpload.push(file)
    }
  }

  if (toUpload.length > 0) {
    const uploadRes = await ghRunner([
      'release',
      'upload',
      parsedTag.tag,
      ...toUpload.map(file => file.path),
      '--repo',
      normalizedRepo,
    ])
    if (!uploadRes.ok)
      throw new Error(`gh release upload failed for ${parsedTag.tag}: ${uploadRes.message}`)
  }

  return {
    created: false,
    uploaded: toUpload.map(file => file.name),
    skipped,
  }
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv
  const flags = {}
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]
    if (!token.startsWith('--'))
      throw new Error(`Unexpected positional argument: ${token}`)
    const key = token.slice(2)
    if (key === 'skip-verify-public') {
      flags[key] = 'true'
      continue
    }
    const val = rest[i + 1]
    if (val === undefined)
      throw new Error(`Missing value for flag --${key}`)
    flags[key] = val
    i += 1
  }
  return { command, flags }
}

async function main() {
  const { command, flags } = parseCliArgs(process.argv.slice(2))
  if (command === 'validate-r2-config') {
    await validateR2Config({
      product: flags.product,
      platform: flags.platform,
      tag: flags.tag,
      publicBaseUrl: flags['public-base-url'] || DEFAULT_PUBLIC_BASE_URL,
      githubOutputPath: process.env.GITHUB_OUTPUT,
    })
  }
  else if (command === 'generate-manifests') {
    const assetsSpec = await loadAssetsSpec(flags['assets-json'])
    await generateReleaseManifests({
      product: flags.product,
      platform: flags.platform,
      tag: flags.tag,
      version: flags.version,
      versionCode: flags['version-code'],
      minimumVersion: flags['minimum-version'],
      repo: flags.repo,
      assetsDir: flags['assets-dir'],
      r2MetaDir: flags['r2-meta-dir'],
      assetsSpec,
      publicBaseUrl: flags['public-base-url'] || DEFAULT_PUBLIC_BASE_URL,
    })
  }
  else if (command === 'publish-r2') {
    await publishReleaseToS3({
      product: flags.product,
      platform: flags.platform,
      tag: flags.tag,
      assetsDir: flags['assets-dir'],
      manifestPath: flags.manifest,
      checksumsPath: flags.checksums,
      bucket: flags.bucket,
      endpoint: flags.endpoint,
      region: flags.region,
      publicBaseUrl: flags['public-base-url'] || DEFAULT_PUBLIC_BASE_URL,
      verifyPublic: flags['skip-verify-public'] !== 'true',
    })
  }
  else if (command === 'publish-github') {
    await publishGitHubRelease({
      product: flags.product,
      platform: flags.platform,
      tag: flags.tag,
      repo: flags.repo,
      title: flags.title,
      notes: flags.notes,
      assetsDir: flags['assets-dir'],
      githubManifestPath: flags['github-manifest'],
    })
  }
  else {
    throw new Error(`Unknown command: '${String(command)}' (expected validate-r2-config | generate-manifests | publish-github | publish-r2)`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
