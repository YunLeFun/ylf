#!/usr/bin/env node
/**
 * Send an HMAC-SHA256 signed product release notification event from CI.
 * Zero external dependencies (compatible with Node 20/22/24 on Linux, macOS, and Windows).
 */

import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const PLATFORMS = new Set([
  'android',
  'ios',
  'macos',
  'windows',
  'web',
  'linux',
  'cli',
  'npm',
  'server',
])
const PRODUCT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/u
const EVENT_ID_RE = /^[\w.:+/-]{1,128}$/u
const PRERELEASE_RE = /-(?:alpha|beta|rc|dev|canary|preview)(?:[.\d-]|$)/iu
const DEFAULT_RETRY_DELAYS_MS = [2_000, 6_000, 15_000]
const MAX_NOTES_CHARS = 4_000

export function detectPrerelease(value, flag = 'auto') {
  const normalized = String(flag || 'auto').trim().toLowerCase()
  if (normalized === 'true')
    return true
  if (normalized === 'false')
    return false
  return PRERELEASE_RE.test(String(value || ''))
}

export function normalizeReleaseVersion(platform, version, tag) {
  const explicitVersion = String(version || '').trim()
  if (explicitVersion)
    return explicitVersion
  const rawTag = String(tag || '').trim()
  if (!rawTag)
    throw new Error('Either version or tag is required')
  const prefix = `${platform}-`
  return rawTag.toLowerCase().startsWith(prefix) ? rawTag.slice(prefix.length) : rawTag
}

export function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500
}

export function signReleasePayload(secret, timestampSec, rawBody) {
  const hex = createHmac('sha256', secret)
    .update(`${timestampSec}.`)
    .update(rawBody)
    .digest('hex')
  return `sha256=${hex}`
}

export function readNotes(notes, notesFile) {
  let content = ''
  if (notesFile && existsSync(notesFile))
    content = readFileSync(notesFile, 'utf8')
  else if (notes)
    content = String(notes)
  const normalized = content.replace(/\r\n?/gu, '\n').trim()
  if (!normalized)
    return undefined
  const chars = Array.from(normalized)
  return chars.length <= MAX_NOTES_CHARS ? normalized : chars.slice(0, MAX_NOTES_CHARS).join('')
}

export function buildReleaseEvent(input) {
  const product = String(input.product || '').trim().toLowerCase()
  if (!PRODUCT_RE.test(product))
    throw new Error(`Invalid product identifier: ${product}`)
  const platform = String(input.platform || '').trim().toLowerCase()
  if (!PLATFORMS.has(platform))
    throw new Error(`Unsupported platform: ${platform}`)

  const tag = String(input.tag || '').trim() || undefined
  const build = String(input.build || '').trim() || undefined
  const releaseVersion = normalizeReleaseVersion(platform, input.version, tag)
  const defaultEventId = `${product}:${platform}:${tag || (build ? `${releaseVersion}+${build}` : releaseVersion)}`
  const eventId = String(input.eventId || defaultEventId).trim()
  if (!EVENT_ID_RE.test(eventId))
    throw new Error('Invalid eventId')

  const downloadUrl = String(input.downloadUrl || '').trim() || undefined
  if (downloadUrl) {
    const parsed = new URL(downloadUrl)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
      throw new Error('downloadUrl must be an HTTPS URL without credentials')
  }

  const notes = readNotes(input.notes, input.notesFile)
  const event = {
    version: 1,
    eventId,
    product,
    platform,
    releaseVersion,
    channel: String(input.channel || 'stable').trim() || 'stable',
    prerelease: detectPrerelease(tag || releaseVersion, input.prerelease),
    publishedAt: input.publishedAt || new Date().toISOString(),
  }
  const productName = String(input.productName || '').trim()
  const repo = String(input.repo || '').trim()
  if (productName)
    event.productName = productName.slice(0, 64)
  if (tag)
    event.tag = tag.slice(0, 96)
  if (build)
    event.build = build.slice(0, 32)
  if (repo)
    event.repo = repo.slice(0, 128)
  if (notes)
    event.notes = notes
  if (downloadUrl)
    event.downloadUrl = downloadUrl
  return event
}

export function writeGithubOutput(outputPath, values) {
  if (!outputPath)
    return
  const lines = Object.entries(values).map(([key, value]) => `${key}=${String(value ?? '').replace(/\r?\n/gu, ' ')}`)
  appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8')
}

function appendSummary(summaryPath, lines) {
  if (!summaryPath)
    return
  appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8')
}

function validateWebhookUrl(rawUrl, allowHttpLoopback = false) {
  const parsed = new URL(rawUrl)
  if (parsed.username || parsed.password)
    throw new Error('Webhook URL must not contain embedded credentials')
  if (parsed.protocol === 'https:')
    return parsed.toString()
  if (allowHttpLoopback && parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname))
    return parsed.toString()
  throw new Error('Webhook URL must use HTTPS')
}

function safeEndpointLabel(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    return `${parsed.host}${parsed.pathname}`
  }
  catch {
    return '(invalid-url)'
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function sendReleaseNotification(options) {
  const {
    event,
    webhookUrl,
    webhookSecret,
    timeoutMs = 10_000,
    maxRetries = 3,
    dryRun = false,
    allowHttpLoopback = false,
    fetchImpl = fetch,
    now = Date.now,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  } = options

  if (dryRun) {
    return {
      ok: true,
      status: 'dry-run',
      eventId: event.eventId,
      message: `Dry run for ${event.product} ${event.platform} ${event.releaseVersion}`,
    }
  }

  if (!webhookUrl || !webhookSecret) {
    return {
      ok: false,
      skipped: true,
      status: 'skipped',
      eventId: event.eventId,
      message: 'RELEASE_NOTIFY_URL or RELEASE_NOTIFY_SECRET is not configured; skipping release notification.',
    }
  }

  const endpoint = validateWebhookUrl(webhookUrl, allowHttpLoopback)
  const endpointLabel = safeEndpointLabel(endpoint)
  const rawBody = Buffer.from(JSON.stringify(event), 'utf8')
  const attempts = Math.max(1, maxRetries + 1)

  let lastError = 'Unknown error'
  let lastHttpStatus
  for (let attempt = 0; attempt < attempts; attempt++) {
    const timestampSec = Math.floor(now() / 1000)
    const signature = signReleasePayload(webhookSecret, timestampSec, rawBody)
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          'x-release-timestamp': String(timestampSec),
          'x-release-signature-256': signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(timeoutMs),
      })
      lastHttpStatus = response.status
      let responseBody = null
      try {
        responseBody = await response.json()
      }
      catch {
        responseBody = null
      }
      if (response.ok) {
        const status = responseBody?.status === 'duplicate' || responseBody?.status === 'ignored'
          ? responseBody.status
          : 'sent'
        return {
          ok: true,
          status,
          httpStatus: response.status,
          eventId: event.eventId,
          message: `Release notification ${status} (${response.status}) to ${endpointLabel}`,
        }
      }
      lastError = `HTTP ${response.status} from ${endpointLabel}`
      if (!isRetryableStatus(response.status))
        break
    }
    catch (error) {
      lastError = error instanceof Error && error.name === 'TimeoutError'
        ? `Request timed out after ${timeoutMs}ms (${endpointLabel})`
        : `Network error sending to ${endpointLabel}`
    }

    if (attempt < attempts - 1) {
      const delay = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 1_000
      if (delay > 0)
        await sleep(delay)
    }
  }

  return {
    ok: false,
    skipped: false,
    status: 'failed',
    httpStatus: lastHttpStatus,
    eventId: event.eventId,
    message: lastError,
  }
}

export async function main(env = process.env, deps = {}) {
  const failOnError = String(env.INPUT_FAIL_ON_ERROR || 'false').toLowerCase() === 'true'
  const dryRun = String(env.INPUT_DRY_RUN || 'false').toLowerCase() === 'true'
  const webhookUrl = String(env.INPUT_WEBHOOK_URL || env.RELEASE_NOTIFY_URL || '').trim()
  const webhookSecret = String(env.INPUT_WEBHOOK_SECRET || env.RELEASE_NOTIFY_SECRET || '').trim()
  const timeoutMs = Number(env.INPUT_TIMEOUT_MS || 10_000)
  const maxRetries = Number(env.INPUT_MAX_RETRIES || 3)
  const log = deps.log ?? (msg => console.log(msg))
  const warn = deps.warn ?? (msg => console.warn(msg))

  let event
  try {
    event = buildReleaseEvent({
      product: env.INPUT_PRODUCT,
      productName: env.INPUT_PRODUCT_NAME,
      platform: env.INPUT_PLATFORM,
      version: env.INPUT_VERSION,
      tag: env.INPUT_TAG,
      build: env.INPUT_BUILD,
      repo: env.INPUT_REPO,
      channel: env.INPUT_CHANNEL,
      prerelease: env.INPUT_PRERELEASE,
      notes: env.INPUT_NOTES,
      notesFile: env.INPUT_NOTES_FILE,
      downloadUrl: env.INPUT_DOWNLOAD_URL,
      eventId: env.INPUT_EVENT_ID,
    })
  }
  catch (error) {
    const reason = error instanceof Error ? error.message : 'Invalid release notification inputs'
    writeGithubOutput(env.GITHUB_OUTPUT, { status: 'failed', event_id: '' })
    appendSummary(env.GITHUB_STEP_SUMMARY, [`> Release notification failed: ${reason}`])
    warn(`::warning::Release notification skipped due to invalid inputs: ${reason}`)
    return failOnError ? 1 : 0
  }

  let result
  try {
    result = await sendReleaseNotification({
      event,
      webhookUrl,
      webhookSecret,
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10_000,
      maxRetries: Number.isInteger(maxRetries) && maxRetries >= 0 && maxRetries <= 5 ? maxRetries : 3,
      dryRun,
      ...deps,
    })
  }
  catch (error) {
    const reason = error instanceof Error ? error.message : 'Release notification error'
    result = { ok: false, skipped: false, status: 'failed', eventId: event.eventId, message: reason }
  }

  writeGithubOutput(env.GITHUB_OUTPUT, {
    status: result.status,
    event_id: result.eventId,
  })

  if (result.ok) {
    log(result.message)
    appendSummary(env.GITHUB_STEP_SUMMARY, [
      `### Release Notification`,
      `- **Status**: \`${result.status}\``,
      `- **Event**: \`${result.eventId}\``,
    ])
    return 0
  }

  if (result.skipped) {
    warn(`::notice::${result.message}`)
    appendSummary(env.GITHUB_STEP_SUMMARY, [
      `### Release Notification`,
      `- **Status**: \`skipped\` (missing webhook secret/URL)`,
      `- **Event**: \`${result.eventId}\``,
    ])
    return failOnError ? 1 : 0
  }

  warn(`::warning::Release notification failed (${result.eventId}): ${result.message}`)
  appendSummary(env.GITHUB_STEP_SUMMARY, [
    `### Release Notification`,
    `- **Status**: \`failed\` (${result.message})`,
    `- **Event**: \`${result.eventId}\``,
  ])
  return failOnError ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => {
    process.exitCode = code
  }).catch(() => {
    console.warn('::warning::Release notification failed unexpectedly.')
    process.exitCode = String(process.env.INPUT_FAIL_ON_ERROR || 'false').toLowerCase() === 'true' ? 1 : 0
  })
}
