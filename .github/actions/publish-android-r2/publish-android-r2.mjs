#!/usr/bin/env node
/**
 * Publish immutable signed Android APK artifacts, SHA256SUMS.txt, per-tag
 * `android-latest.json` snapshot, and monotonically promoted floating
 * `<app-prefix>/android-latest.json` pointer to Cloudflare R2 (`https://dl.yunle.fun`).
 *
 * Follows `YunLeFun/infra/docs/release-distribution.md` invariants:
 * - Conditional create-only (`If-None-Match: *`) for immutable version paths
 * - Public HEAD verification (`Accept-Encoding: identity`) before pointer promotion
 * - Strictly monotonic SemVer + `versionCode` promotion with `If-Match` / `If-None-Match`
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
export const POINTER_FILE_NAME = 'android-latest.json'
export const ARCHIVE_MANIFEST_FILE_NAME = 'android-update.json'
export const CHECKSUMS_FILE_NAME = 'SHA256SUMS.txt'
export const REQUIRED_R2_SECRETS = [
  'RELEASE_S3_ENDPOINT',
  'RELEASE_S3_BUCKET',
  'RELEASE_S3_ACCESS_KEY_ID',
  'RELEASE_S3_SECRET_ACCESS_KEY',
]

const TAG_RE = /^v(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/
const SHA256_RE = /^[0-9a-f]{64}$/
const MD5_ETAG_RE = /^[0-9a-f]{32}$/i
const NOT_FOUND_RE = /\b404\b|Not Found|NoSuchKey|NotFound/i
const PRECONDITION_FAILED_RE = /\b412\b|PreconditionFailed|ConditionalRequestConflict/i
const VERSION_CODE_RE = /versionCode\s*=\s*(\d+)/
const VERSION_NAME_RE = /versionName\s*=\s*"([^"]+)"/
const CHECKSUM_LINE_RE = /^([0-9a-f]{64}) {2}([^\r\n]+)$/
const APP_PREFIX_RE = /^[a-z0-9][\w/-]*$/i
const APK_PREFIX_RE = /^[a-z0-9][\w.-]*$/i

export class ImmutabilityError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ImmutabilityError'
  }
}

export function normalizeAppPrefix(rawAppPrefix) {
  const normalized = String(rawAppPrefix ?? '').trim().replace(/^\/+|\/+$/g, '')
  if (!normalized)
    throw new Error('appPrefix is required')
  if (!APP_PREFIX_RE.test(normalized) || normalized.includes('..') || normalized.includes('//'))
    throw new Error(`Invalid appPrefix: '${rawAppPrefix}'`)
  return normalized
}

export function resolveApkPrefix(rawApkPrefix, normalizedAppPrefix) {
  const fallbackSegment = normalizedAppPrefix.replace(/\//g, '-')
  const value = String(rawApkPrefix ?? '').trim() || `yunle-${fallbackSegment}`
  if (!APK_PREFIX_RE.test(value) || value.includes('..'))
    throw new Error(`Invalid apkPrefix: '${value}'`)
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
  if (parsed.protocol !== 'https:')
    throw new Error(`${label} must use https:// (got '${parsed.protocol}')`)
  if (parsed.username || parsed.password)
    throw new Error(`${label} must not contain credentials`)
  return parsed.toString()
}

export function parseSemVer(raw) {
  const value = String(raw || '').trim()
  const match = TAG_RE.exec(value.startsWith('v')
    ? value
    : `v${value}`)
  if (!match)
    throw new Error(`Invalid semantic version / Android release tag: '${raw}'`)
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ]
}

export function compareSemVer(a, b) {
  const pa = parseSemVer(a)
  const pb = parseSemVer(b)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) {
      return pa[i] < pb[i]
        ? -1
        : 1
    }
  }
  return 0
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
  if (fileName.endsWith('.apk'))
    return 'application/vnd.android.package-archive'
  if (fileName.endsWith('.json'))
    return 'application/json; charset=utf-8'
  if (fileName.endsWith('.txt'))
    return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

/**
 * @param {object} options
 * @param {string} options.tag
 * @param {Record<string, string | undefined>} [options.env]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.publicBaseUrl]
 * @param {string} [options.appPrefix]
 * @param {string} [options.githubOutputPath]
 */
export async function validateR2Config({
  tag,
  env = process.env,
  fetchImpl,
  publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
  appPrefix,
  githubOutputPath,
}) {
  if (!tag || !TAG_RE.test(tag))
    throw new Error(`Invalid Android release tag: '${String(tag)}'`)

  const normalizedPrefix = normalizeAppPrefix(appPrefix)

  const present = REQUIRED_R2_SECRETS.filter(name => Boolean(env[name]?.trim()))
  const missing = REQUIRED_R2_SECRETS.filter(name => !env[name]?.trim())

  if (present.length > 0 && missing.length > 0)
    throw new Error(`Incomplete R2/S3 release secrets; missing: ${missing.join(', ')}`)

  let r2Enabled = false
  if (present.length === 0) {
    const requireR2 = env.REQUIRE_R2 !== undefined
      ? env.REQUIRE_R2
      : env.RELEASE_REQUIRE_R2
    if (requireR2 === 'true')
      throw new Error('RELEASE_REQUIRE_R2=true but none of the RELEASE_S3_* secrets are configured.')

    const normalizedBaseUrl = String(publicBaseUrl).replace(/\/+$/, '')
    assertSafeHttpsUrl(normalizedBaseUrl, 'publicBaseUrl')
    const probeUrl = `${normalizedBaseUrl}/${normalizedPrefix}/${POINTER_FILE_NAME}`

    const fetcher = fetchImpl ?? (typeof fetch === 'function'
      ? fetch
      : null)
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
      console.log(
        `::notice::R2 channel probe (${probeUrl}) did not respond (${error instanceof Error
          ? error.message
          : String(error)}); proceeding with GitHub-only fallback.`,
      )
    }

    if (probeStatus === 200) {
      throw new Error(
        `R2 release channel (${probeUrl}) is already live (HTTP 200), but RELEASE_S3_* secrets are missing. Refusing silent GitHub-only fallback.`,
      )
    }
    console.log(
      `::notice::RELEASE_S3_* secrets not configured and R2 pointer returned ${probeStatus ?? 'no response'}; continuing with GitHub-only Android release.`,
    )
  }
  else {
    assertSafeHttpsUrl(env.RELEASE_S3_ENDPOINT.trim(), 'RELEASE_S3_ENDPOINT')
    r2Enabled = true
  }

  if (githubOutputPath)
    await appendFile(githubOutputPath, `r2_enabled=${r2Enabled ? 'true' : 'false'}\n`, 'utf8')

  return { r2Enabled }
}

/**
 * @param {object} options
 * @param {string} [options.gradlePath]
 * @param {string} options.assetsDir
 * @param {string} options.tag
 * @param {string} options.repo
 * @param {string} [options.r2MetaDir]
 * @param {string} [options.publicBaseUrl]
 * @param {string} [options.appPrefix]
 * @param {string} [options.apkPrefix]
 * @param {string} [options.publishedAt]
 * @param {string} [options.notes]
 */
export async function generateAndroidManifests({
  gradlePath = 'apps/android/app/build.gradle.kts',
  assetsDir,
  tag,
  repo,
  r2MetaDir,
  publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
  appPrefix,
  apkPrefix,
  publishedAt = new Date().toISOString(),
  notes = '',
}) {
  if (!assetsDir)
    throw new Error('assetsDir is required')
  if (!tag || !TAG_RE.test(tag))
    throw new Error(`Invalid Android release tag: '${String(tag)}'`)
  if (!repo || !repo.includes('/'))
    throw new Error(`Invalid GitHub repository slug: '${String(repo)}'`)

  const normalizedPrefix = normalizeAppPrefix(appPrefix)
  const effectiveApkPrefix = resolveApkPrefix(apkPrefix, normalizedPrefix)

  const gradleText = await readFile(gradlePath, 'utf8')
  const codeMatch = VERSION_CODE_RE.exec(gradleText)
  const nameMatch = VERSION_NAME_RE.exec(gradleText)
  if (!codeMatch || !nameMatch)
    throw new Error(`Failed to read versionCode / versionName from ${gradlePath}`)

  const versionCode = Number(codeMatch[1])
  const versionName = nameMatch[1]
  if (!Number.isInteger(versionCode) || versionCode <= 0)
    throw new Error(`Invalid versionCode in ${gradlePath}: ${codeMatch[1]}`)
  if (`v${versionName}` !== tag)
    throw new Error(`Release tag '${tag}' does not match Android versionName '${versionName}'`)

  const apkFileName = `${effectiveApkPrefix}-${tag}.apk`
  const apkPath = join(assetsDir, apkFileName)
  const [apkStat, apkSha256] = await Promise.all([
    stat(apkPath),
    sha256File(apkPath),
  ])

  const githubDownloadBase = `https://github.com/${repo}/releases/download/${tag}`
  const releaseUrl = `https://github.com/${repo}/releases/tag/${tag}`

  const githubManifest = {
    schemaVersion: 1,
    tag,
    versionName,
    versionCode,
    apkFileName,
    apkUrl: `${githubDownloadBase}/${apkFileName}`,
    fallbackUrl: `${githubDownloadBase}/${effectiveApkPrefix}.apk`,
    releaseUrl,
    sha256: apkSha256,
    publishedAt,
    notes,
  }
  await mkdir(assetsDir, { recursive: true })
  const archiveManifestPath = join(assetsDir, ARCHIVE_MANIFEST_FILE_NAME)
  await writeFile(archiveManifestPath, `${JSON.stringify(githubManifest, null, 2)}\n`, 'utf8')

  let r2Manifest = null
  let r2ManifestPath = null
  let r2ChecksumsPath = null
  if (r2MetaDir) {
    const normalizedBaseUrl = String(publicBaseUrl).replace(/\/+$/, '')
    assertSafeHttpsUrl(normalizedBaseUrl, 'publicBaseUrl')

    r2Manifest = {
      schemaVersion: 1,
      tag,
      versionName,
      versionCode,
      apkFileName,
      apkUrl: `${normalizedBaseUrl}/${normalizedPrefix}/${tag}/${apkFileName}`,
      fallbackUrl: `${githubDownloadBase}/${apkFileName}`,
      releaseUrl,
      sha256: apkSha256,
      publishedAt,
      notes,
    }
    await mkdir(r2MetaDir, { recursive: true })
    r2ManifestPath = join(r2MetaDir, POINTER_FILE_NAME)
    r2ChecksumsPath = join(r2MetaDir, CHECKSUMS_FILE_NAME)
    await writeFile(r2ManifestPath, `${JSON.stringify(r2Manifest, null, 2)}\n`, 'utf8')
    await writeFile(r2ChecksumsPath, `${apkSha256}  ${apkFileName}\n`, 'utf8')
  }

  return {
    versionCode,
    versionName,
    apkFileName,
    apkSize: apkStat.size,
    sha256: apkSha256,
    archiveManifestPath,
    r2ManifestPath,
    r2ChecksumsPath,
    githubManifest,
    r2Manifest,
  }
}

export function createAwsCliS3Adapter({
  bucket,
  endpoint,
  region,
  env = process.env,
}) {
  if (!bucket)
    throw new Error('S3 bucket is required')
  if (!endpoint)
    throw new Error('S3 endpoint is required')
  assertSafeHttpsUrl(endpoint, 'endpoint')
  const awsEnv = buildAwsCliEnv(env, region)

  const runAws = async (args) => {
    try {
      return await execFileAsync('aws', args, {
        env: awsEnv,
        maxBuffer: 10 * 1024 * 1024,
      })
    }
    catch (error) {
      const detail = error?.stderr || error?.stdout || error?.message || String(error)
      const wrapped = new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${detail}`)
      wrapped.cause = error
      wrapped.stderr = detail
      throw wrapped
    }
  }

  return {
    async headObject(key) {
      try {
        const { stdout } = await runAws([
          's3api',
          'head-object',
          '--endpoint-url',
          endpoint,
          '--bucket',
          bucket,
          '--key',
          key,
          '--output',
          'json',
        ])
        const parsed = JSON.parse(stdout)
        return {
          key,
          etag: parsed.ETag,
          contentLength: typeof parsed.ContentLength === 'number'
            ? parsed.ContentLength
            : undefined,
        }
      }
      catch (error) {
        const stderr = error?.stderr || ''
        if (NOT_FOUND_RE.test(stderr) || NOT_FOUND_RE.test(String(error)))
          return null
        throw error
      }
    },

    async getObjectSha256(key) {
      const tempDir = await mkdtemp(join(tmpdir(), 'android-r2-sha-'))
      const outFile = join(tempDir, 'object.bin')
      try {
        await runAws([
          's3api',
          'get-object',
          '--endpoint-url',
          endpoint,
          '--bucket',
          bucket,
          '--key',
          key,
          outFile,
        ])
        return await sha256File(outFile)
      }
      catch (error) {
        const stderr = error?.stderr || ''
        if (NOT_FOUND_RE.test(stderr) || NOT_FOUND_RE.test(String(error)))
          return null
        throw error
      }
      finally {
        await rm(tempDir, { recursive: true, force: true })
      }
    },

    async getObjectWithEtag(key) {
      const tempDir = await mkdtemp(join(tmpdir(), 'android-r2-get-'))
      const outFile = join(tempDir, 'object.json')
      try {
        const { stdout } = await runAws([
          's3api',
          'get-object',
          '--endpoint-url',
          endpoint,
          '--bucket',
          bucket,
          '--key',
          key,
          '--output',
          'json',
          outFile,
        ])
        const meta = JSON.parse(stdout)
        const body = await readFile(outFile, 'utf8')
        return {
          body,
          etag: meta.ETag,
        }
      }
      catch (error) {
        const stderr = error?.stderr || ''
        if (NOT_FOUND_RE.test(stderr) || NOT_FOUND_RE.test(String(error)))
          return null
        throw error
      }
      finally {
        await rm(tempDir, { recursive: true, force: true })
      }
    },

    async putObject({
      key,
      filePath,
      body,
      contentType,
      cacheControl,
      ifMatch,
      ifNoneMatch,
    }) {
      let tempDir = null
      let sourcePath = filePath
      try {
        if (!sourcePath) {
          if (body === undefined)
            throw new Error(`putObject('${key}') requires either filePath or body`)
          tempDir = await mkdtemp(join(tmpdir(), 'android-r2-put-'))
          sourcePath = join(tempDir, 'payload')
          await writeFile(sourcePath, body)
        }
        const args = [
          's3api',
          'put-object',
          '--endpoint-url',
          endpoint,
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
        if (ifNoneMatch !== undefined)
          args.push('--if-none-match', ifNoneMatch)
        if (ifMatch !== undefined)
          args.push('--if-match', ifMatch)

        try {
          await runAws(args)
        }
        catch (error) {
          const stderr = error?.stderr || ''
          if (PRECONDITION_FAILED_RE.test(stderr) || PRECONDITION_FAILED_RE.test(String(error)))
            throw new ImmutabilityError(`Precondition failed while writing S3 key '${key}': ${stderr}`)
          throw error
        }
      }
      finally {
        if (tempDir)
          await rm(tempDir, { recursive: true, force: true })
      }
    },
  }
}

function areManifestsEquivalent(a, b) {
  if (!a || !b)
    return false
  return a.schemaVersion === b.schemaVersion
    && a.tag === b.tag
    && a.versionName === b.versionName
    && a.versionCode === b.versionCode
    && a.apkFileName === b.apkFileName
    && a.apkUrl === b.apkUrl
    && a.fallbackUrl === b.fallbackUrl
    && a.releaseUrl === b.releaseUrl
    && String(a.sha256 || '').toLowerCase() === String(b.sha256 || '').toLowerCase()
}

async function assertRemoteArtifactMatches({ s3, key, existing, item }) {
  if (existing.contentLength !== undefined && existing.contentLength !== item.size) {
    throw new ImmutabilityError(
      `Immutable artifact '${key}' already exists with size ${existing.contentLength}, expected ${item.size}.`,
    )
  }

  if (typeof s3.getObjectSha256 === 'function') {
    const remoteSha256 = await s3.getObjectSha256(key)
    if (!remoteSha256 || remoteSha256.toLowerCase() !== item.sha256.toLowerCase()) {
      throw new ImmutabilityError(
        `Immutable artifact '${key}' already exists with sha256 '${String(remoteSha256)}', expected '${item.sha256}'.`,
      )
    }
    return
  }

  if (typeof existing.sha256 === 'string' && existing.sha256) {
    if (existing.sha256.toLowerCase() !== item.sha256.toLowerCase()) {
      throw new ImmutabilityError(
        `Immutable artifact '${key}' already exists with sha256 '${existing.sha256}', expected '${item.sha256}'.`,
      )
    }
    return
  }

  if (typeof existing.etag === 'string' && existing.etag) {
    const cleanEtag = existing.etag.replace(/^"+|"+$/g, '')
    if (MD5_ETAG_RE.test(cleanEtag)) {
      const localMd5 = await md5File(item.filePath)
      if (cleanEtag.toLowerCase() !== localMd5.toLowerCase()) {
        throw new ImmutabilityError(
          `Immutable artifact '${key}' already exists with ETag '${existing.etag}', expected MD5 '${localMd5}'.`,
        )
      }
      return
    }
  }

  if (existing.contentLength === item.size)
    return

  throw new ImmutabilityError(
    `Immutable artifact '${key}' already exists and cannot be verified as identical.`,
  )
}

function sleep(ms) {
  return new Promise(resolveSleep => setTimeout(resolveSleep, ms))
}

async function verifyPublicUrlWithRetry({ fetcher, url, expectedSize, maxAttempts, delayMs }) {
  let lastError = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetcher(url, {
        method: 'HEAD',
        headers: { 'accept-encoding': 'identity' },
      })
      if (response.status !== 200)
        throw new Error(`HEAD ${url} returned HTTP ${response.status} (expected 200)`)

      const contentLengthHeader = response.headers?.get?.('content-length')
      if (contentLengthHeader === null || contentLengthHeader === undefined || contentLengthHeader.trim() === '')
        throw new Error(`HEAD ${url} is missing required Content-Length header (expected ${expectedSize})`)

      const trimmedLength = contentLengthHeader.trim()
      if (!/^\d+$/.test(trimmedLength))
        throw new Error(`HEAD ${url} returned non-numeric Content-Length '${contentLengthHeader}' (expected ${expectedSize})`)

      const parsedLength = Number(trimmedLength)
      if (!Number.isSafeInteger(parsedLength) || parsedLength !== expectedSize)
        throw new Error(`HEAD ${url} Content-Length (${contentLengthHeader}) does not match expected size ${expectedSize}`)

      return
    }
    catch (error) {
      lastError = error
      if (attempt < maxAttempts && delayMs > 0)
        await sleep(delayMs * attempt)
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Public verification failed for ${url}: ${String(lastError)}`)
}

async function validateInputs({
  assetsDir,
  manifestPath,
  checksumsPath,
  tag,
  normalizedPrefix,
  normalizedBaseUrl,
}) {
  if (!assetsDir)
    throw new Error('assetsDir is required')
  if (!tag || !TAG_RE.test(tag))
    throw new Error(`Invalid Android release tag: '${String(tag)}'`)
  if (!normalizedPrefix)
    throw new Error('appPrefix is required')
  assertSafeHttpsUrl(normalizedBaseUrl, 'publicBaseUrl')

  const rawManifest = await readFile(manifestPath, 'utf8')
  const manifest = JSON.parse(rawManifest)
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
    throw new Error('Manifest must be a JSON object')
  if (manifest.schemaVersion !== 1)
    throw new Error(`Unsupported manifest schemaVersion: ${String(manifest.schemaVersion)}`)
  if (manifest.tag !== tag)
    throw new Error(`Manifest tag '${String(manifest.tag)}' does not match '${tag}'`)
  if (typeof manifest.versionName !== 'string' || `v${manifest.versionName}` !== tag)
    throw new Error(`Manifest versionName '${String(manifest.versionName)}' does not match '${tag}'`)
  if (!Number.isInteger(manifest.versionCode) || manifest.versionCode <= 0)
    throw new Error(`Manifest versionCode must be a positive integer (got '${String(manifest.versionCode)}')`)
  if (typeof manifest.apkFileName !== 'string' || !manifest.apkFileName.endsWith('.apk'))
    throw new Error(`Invalid manifest apkFileName: '${String(manifest.apkFileName)}'`)

  const expectedApkUrl = `${normalizedBaseUrl}/${normalizedPrefix}/${tag}/${manifest.apkFileName}`
  if (manifest.apkUrl !== expectedApkUrl)
    throw new Error(`Manifest apkUrl '${String(manifest.apkUrl)}' must equal '${expectedApkUrl}'`)
  if (typeof manifest.sha256 !== 'string' || !SHA256_RE.test(manifest.sha256))
    throw new Error(`Invalid manifest sha256: '${String(manifest.sha256)}'`)

  const apkPath = join(assetsDir, manifest.apkFileName)
  const [apkStat, apkSha256] = await Promise.all([
    stat(apkPath),
    sha256File(apkPath),
  ])
  if (apkSha256 !== manifest.sha256)
    throw new Error(`Local APK sha256 (${apkSha256}) differs from manifest (${manifest.sha256})`)

  const [checksumsStat, checksumsSha256, checksumsRaw] = await Promise.all([
    stat(checksumsPath),
    sha256File(checksumsPath),
    readFile(checksumsPath, 'utf8'),
  ])
  if (checksumsStat.size <= 0)
    throw new Error(`Checksums file '${checksumsPath}' must not be empty`)

  const lines = checksumsRaw.split(/\r?\n/).filter(Boolean)
  if (lines.length !== 1)
    throw new Error(`R2 SHA256SUMS.txt must contain exactly 1 APK entry (got ${lines.length})`)
  const match = CHECKSUM_LINE_RE.exec(lines[0])
  if (!match || match[1] !== manifest.sha256 || match[2] !== manifest.apkFileName) {
    throw new Error(
      `SHA256SUMS.txt entry '${lines[0]}' does not match '${manifest.sha256}  ${manifest.apkFileName}'`,
    )
  }

  return {
    manifest,
    rawManifest: rawManifest.endsWith('\n')
      ? rawManifest
      : `${rawManifest}\n`,
    uploadItems: [
      {
        fileName: manifest.apkFileName,
        filePath: apkPath,
        size: apkStat.size,
        sha256: apkSha256,
        contentType: guessContentType(manifest.apkFileName),
      },
      {
        fileName: CHECKSUMS_FILE_NAME,
        filePath: checksumsPath,
        size: checksumsStat.size,
        sha256: checksumsSha256,
        contentType: guessContentType(CHECKSUMS_FILE_NAME),
      },
    ],
  }
}

export async function publishAndroidReleaseToS3(options) {
  const {
    assetsDir,
    manifestPath,
    checksumsPath,
    tag,
    bucket,
    endpoint,
    region,
    appPrefix,
    publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
    s3: injectedS3,
    fetchImpl,
    verifyPublic = true,
    maxVerifyAttempts = 4,
    verifyDelayMs = 1500,
  } = options ?? {}

  const normalizedPrefix = normalizeAppPrefix(appPrefix)
  const normalizedBaseUrl = String(publicBaseUrl).replace(/\/+$/, '')

  const { manifest, rawManifest, uploadItems } = await validateInputs({
    assetsDir,
    manifestPath,
    checksumsPath,
    tag,
    normalizedPrefix,
    normalizedBaseUrl,
  })

  const s3 = injectedS3 ?? createAwsCliS3Adapter({ bucket, endpoint, region })
  const uploadedKeys = []
  const skippedKeys = []

  // 1. Upload immutable versioned APK + SHA256SUMS.txt (If-None-Match: *).
  for (const item of uploadItems) {
    const key = `${normalizedPrefix}/${tag}/${item.fileName}`
    const existing = await s3.headObject(key)
    if (existing) {
      await assertRemoteArtifactMatches({ s3, key, existing, item })
      console.log(`[skip] immutable artifact already exists with identical digest: ${key}`)
      skippedKeys.push(key)
    }
    else {
      await s3.putObject({
        key,
        filePath: item.filePath,
        contentType: item.contentType,
        cacheControl: IMMUTABLE_CACHE_CONTROL,
        ifNoneMatch: '*',
      })
      console.log(`[upload] immutable artifact: ${key}`)
      uploadedKeys.push(key)
    }
  }

  // 2. Upload (or reuse) immutable per-tag manifest snapshot: <app-prefix>/<tag>/android-latest.json.
  const versionManifestKey = `${normalizedPrefix}/${tag}/${POINTER_FILE_NAME}`
  let effectiveManifest = manifest
  let effectiveManifestJson = rawManifest

  const existingVersionManifest = await s3.getObjectWithEtag(versionManifestKey)
  if (existingVersionManifest) {
    const remoteManifest = JSON.parse(existingVersionManifest.body)
    if (!areManifestsEquivalent(remoteManifest, manifest)) {
      throw new ImmutabilityError(
        `Immutable tag manifest '${versionManifestKey}' already exists with different metadata or digest.`,
      )
    }
    effectiveManifest = remoteManifest
    effectiveManifestJson = existingVersionManifest.body
    console.log(`[skip] reusing existing immutable tag manifest: ${versionManifestKey}`)
    skippedKeys.push(versionManifestKey)
  }
  else {
    await s3.putObject({
      key: versionManifestKey,
      body: effectiveManifestJson,
      contentType: 'application/json; charset=utf-8',
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      ifNoneMatch: '*',
    })
    console.log(`[upload] immutable tag manifest: ${versionManifestKey}`)
    uploadedKeys.push(versionManifestKey)
  }

  // 3. Public HEAD verification (Accept-Encoding: identity) BEFORE promoting floating pointer.
  if (verifyPublic) {
    const fetcher = fetchImpl ?? (typeof fetch === 'function'
      ? fetch
      : null)
    if (!fetcher)
      throw new Error('fetch implementation is required when verifyPublic is enabled')

    const verifyTargets = [
      ...uploadItems.map(item => ({
        url: `${normalizedBaseUrl}/${normalizedPrefix}/${tag}/${item.fileName}`,
        expectedSize: item.size,
      })),
      {
        url: `${normalizedBaseUrl}/${normalizedPrefix}/${tag}/${POINTER_FILE_NAME}`,
        expectedSize: Buffer.byteLength(effectiveManifestJson, 'utf8'),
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

  // 4. Monotonically promote floating channel pointer: <app-prefix>/android-latest.json.
  const pointerKey = `${normalizedPrefix}/${POINTER_FILE_NAME}`
  const currentPointer = await s3.getObjectWithEtag(pointerKey)
  if (currentPointer) {
    const currentManifest = JSON.parse(currentPointer.body)
    const cmp = compareSemVer(effectiveManifest.versionName, currentManifest.versionName)
    const currentCode = Number.isInteger(currentManifest.versionCode)
      ? currentManifest.versionCode
      : null

    if (cmp < 0 || (cmp === 0 && currentCode !== null && effectiveManifest.versionCode < currentCode)) {
      console.log(
        `[skip] pointer '${pointerKey}' is already at newer version ${currentManifest.versionName} (${currentManifest.tag}); refusing downgrade to ${effectiveManifest.versionName} (${effectiveManifest.tag})`,
      )
      return {
        promoted: false,
        reason: 'stale-version',
        pointerKey,
        tag,
        versionName: effectiveManifest.versionName,
        versionCode: effectiveManifest.versionCode,
        currentTag: currentManifest.tag,
        currentVersionName: currentManifest.versionName,
        uploadedKeys,
        skippedKeys,
      }
    }

    if (cmp === 0) {
      if (currentManifest.tag === effectiveManifest.tag) {
        if (!areManifestsEquivalent(currentManifest, effectiveManifest)) {
          throw new ImmutabilityError(
            `Pointer '${pointerKey}' already references '${effectiveManifest.tag}' with different digest or metadata.`,
          )
        }
        console.log(`[skip] pointer '${pointerKey}' already points to ${effectiveManifest.tag}`)
        return {
          promoted: false,
          reason: 'already-current',
          pointerKey,
          tag,
          versionName: effectiveManifest.versionName,
          versionCode: effectiveManifest.versionCode,
          currentTag: currentManifest.tag,
          currentVersionName: currentManifest.versionName,
          uploadedKeys,
          skippedKeys,
        }
      }
      throw new ImmutabilityError(
        `Pointer '${pointerKey}' already holds version ${currentManifest.versionName} (${currentManifest.tag}); refusing to replace with ${effectiveManifest.tag}.`,
      )
    }

    if (currentCode !== null && effectiveManifest.versionCode <= currentCode) {
      throw new ImmutabilityError(
        `Pointer '${pointerKey}' versionCode (${currentCode}) must strictly increase (got ${effectiveManifest.versionCode}).`,
      )
    }

    await s3.putObject({
      key: pointerKey,
      body: effectiveManifestJson,
      contentType: 'application/json; charset=utf-8',
      cacheControl: POINTER_CACHE_CONTROL,
      ifMatch: currentPointer.etag,
    })
    console.log(`[promote] ${pointerKey}: ${currentManifest.tag} -> ${effectiveManifest.tag}`)
    return {
      promoted: true,
      reason: 'upgraded',
      pointerKey,
      tag,
      versionName: effectiveManifest.versionName,
      versionCode: effectiveManifest.versionCode,
      previousTag: currentManifest.tag,
      previousVersionName: currentManifest.versionName,
      uploadedKeys,
      skippedKeys,
    }
  }

  await s3.putObject({
    key: pointerKey,
    body: effectiveManifestJson,
    contentType: 'application/json; charset=utf-8',
    cacheControl: POINTER_CACHE_CONTROL,
    ifNoneMatch: '*',
  })
  console.log(`[promote] created ${pointerKey} -> ${effectiveManifest.tag}`)
  return {
    promoted: true,
    reason: 'created',
    pointerKey,
    tag,
    versionName: effectiveManifest.versionName,
    versionCode: effectiveManifest.versionCode,
    uploadedKeys,
    skippedKeys,
  }
}

function readFlagValue(argv, flag, index) {
  const value = argv[index]
  if (value === undefined)
    throw new Error(`Missing value for ${flag}`)
  return value
}

function printHelp() {
  console.log(`Usage: node publish-android-r2.mjs <command> [options]

Commands:
  validate-r2-config   Validate RELEASE_S3_* secrets and probe live dl.yunle.fun channel
    --tag <tag>                   Android release tag, e.g. v0.1.7 (required)
    --app-prefix <prefix>         Product path prefix under dl.yunle.fun, e.g. todo, cook (required)
    --github-output <path>        Append r2_enabled=true|false
    --public-base-url <url>       Default: https://dl.yunle.fun

  generate-manifests   Generate GitHub archive android-update.json and optional R2 metadata
    --gradle <path>               Default: apps/android/app/build.gradle.kts
    --assets-dir <dir>            Release assets directory containing <apk-prefix>-<tag>.apk (required)
    --tag <tag>                   Android release tag (required)
    --repo <owner/repo>           GitHub repository slug (required)
    --app-prefix <prefix>         Product path prefix under dl.yunle.fun (required)
    --apk-prefix <prefix>         APK filename prefix (default: yunle-<app-prefix>)
    --r2-meta-dir <dir>           Output dir for R2 android-latest.json + SHA256SUMS.txt
    --public-base-url <url>       Default: https://dl.yunle.fun
    --notes <text>                Optional release notes

  publish-r2           Upload immutable artifacts + snapshot, verify HEAD, promote pointer
    --assets-dir <dir>            Release assets directory (required)
    --manifest <path>             R2 android-latest.json path (required)
    --checksums <path>            R2 SHA256SUMS.txt path (required)
    --tag <tag>                   Android release tag (required)
    --app-prefix <prefix>         Product path prefix under dl.yunle.fun (required)
    --bucket <name>               S3/R2 bucket (or env RELEASE_S3_BUCKET)
    --endpoint <url>              S3/R2 endpoint (or env RELEASE_S3_ENDPOINT)
    --region <region>             Default: AWS_DEFAULT_REGION or 'auto'
    --public-base-url <url>       Default: https://dl.yunle.fun
    --skip-verify-public          Skip public HEAD verification`)
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length === 0 || argv.includes('-h') || argv.includes('--help')) {
    printHelp()
    return 0
  }

  const command = argv[0]
  const opts = {
    publicBaseUrl: DEFAULT_PUBLIC_BASE_URL,
    gradlePath: 'apps/android/app/build.gradle.kts',
    verifyPublic: true,
    notes: '',
  }

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    switch (arg) {
      case '--tag':
        opts.tag = readFlagValue(argv, arg, ++i)
        break
      case '--github-output':
        opts.githubOutputPath = readFlagValue(argv, arg, ++i)
        break
      case '--public-base-url':
        opts.publicBaseUrl = readFlagValue(argv, arg, ++i)
        break
      case '--app-prefix':
        opts.appPrefix = readFlagValue(argv, arg, ++i)
        break
      case '--apk-prefix':
        opts.apkPrefix = readFlagValue(argv, arg, ++i)
        break
      case '--gradle':
        opts.gradlePath = readFlagValue(argv, arg, ++i)
        break
      case '--assets-dir':
        opts.assetsDir = readFlagValue(argv, arg, ++i)
        break
      case '--repo':
        opts.repo = readFlagValue(argv, arg, ++i)
        break
      case '--r2-meta-dir':
        opts.r2MetaDir = readFlagValue(argv, arg, ++i)
        break
      case '--notes':
        opts.notes = readFlagValue(argv, arg, ++i)
        break
      case '--manifest':
        opts.manifestPath = readFlagValue(argv, arg, ++i)
        break
      case '--checksums':
        opts.checksumsPath = readFlagValue(argv, arg, ++i)
        break
      case '--bucket':
        opts.bucket = readFlagValue(argv, arg, ++i)
        break
      case '--endpoint':
        opts.endpoint = readFlagValue(argv, arg, ++i)
        break
      case '--region':
        opts.region = readFlagValue(argv, arg, ++i)
        break
      case '--skip-verify-public':
        opts.verifyPublic = false
        break
      default:
        throw new Error(`Unknown flag: ${arg}`)
    }
  }

  if (command === 'validate-r2-config') {
    const res = await validateR2Config({
      tag: opts.tag,
      publicBaseUrl: opts.publicBaseUrl,
      appPrefix: opts.appPrefix,
      githubOutputPath: opts.githubOutputPath,
    })
    console.log(JSON.stringify(res, null, 2))
    return 0
  }

  if (command === 'generate-manifests') {
    const res = await generateAndroidManifests({
      gradlePath: opts.gradlePath,
      assetsDir: opts.assetsDir,
      tag: opts.tag,
      repo: opts.repo,
      r2MetaDir: opts.r2MetaDir,
      publicBaseUrl: opts.publicBaseUrl,
      appPrefix: opts.appPrefix,
      apkPrefix: opts.apkPrefix,
      notes: opts.notes,
    })
    console.log(JSON.stringify({
      versionCode: res.versionCode,
      versionName: res.versionName,
      sha256: res.sha256,
      archiveManifestPath: res.archiveManifestPath,
      r2ManifestPath: res.r2ManifestPath,
    }, null, 2))
    return 0
  }

  if (command === 'publish-r2') {
    const res = await publishAndroidReleaseToS3({
      assetsDir: opts.assetsDir,
      manifestPath: opts.manifestPath,
      checksumsPath: opts.checksumsPath,
      tag: opts.tag,
      bucket: opts.bucket || process.env.RELEASE_S3_BUCKET,
      endpoint: opts.endpoint || process.env.RELEASE_S3_ENDPOINT,
      region: opts.region,
      publicBaseUrl: opts.publicBaseUrl,
      appPrefix: opts.appPrefix,
      verifyPublic: opts.verifyPublic,
    })
    console.log(JSON.stringify(res, null, 2))
    return 0
  }

  throw new Error(`Unknown command: ${command}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => {
    process.exitCode = code
  }).catch((error) => {
    console.error(error instanceof Error
      ? error.message
      : String(error))
    process.exitCode = 1
  })
}
