import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildReleaseEvent,
  detectPrerelease,
  main,
  normalizeReleaseVersion,
  sendReleaseNotification,
  signReleasePayload,
} from '../.github/actions/notify-release/notify-release.mjs'

const SECRET = 'test-release-webhook-secret-1234567890'
const tempDirs: string[] = []
const servers: Array<() => Promise<void>> = []

afterEach(async () => {
  while (servers.length > 0)
    await servers.pop()!()
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function startMockServer(handler: (req: {
  headers: Record<string, string | string[] | undefined>
  body: string
}) => { status: number, body: Record<string, unknown> }) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req)
      chunks.push(Buffer.from(chunk))
    const reply = handler({
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    })
    res.writeHead(reply.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(reply.body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  servers.push(() => new Promise(resolve => server.close(() => resolve())))
  const addr = server.address() as { port: number }
  return `http://127.0.0.1:${addr.port}/webhooks/el-bot/release`
}

describe('notify-release helpers', () => {
  it('derives version, eventId, prerelease flag, and prefers notes-file with 4000-char cap', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ylf-notify-'))
    tempDirs.push(dir)
    const notesFile = path.join(dir, 'notes.md')
    await writeFile(notesFile, `line1\r\n${'a'.repeat(4100)}`, 'utf8')

    expect(normalizeReleaseVersion('web', '', 'web-v0.1.14')).toBe('v0.1.14')
    expect(detectPrerelease('v0.2.0-beta.1')).toBe(true)
    expect(detectPrerelease('v0.2.0-rc.1')).toBe(true)
    expect(detectPrerelease('v0.2.0')).toBe(false)
    expect(detectPrerelease('v0.2.0-beta.1', 'false')).toBe(false)

    const event = buildReleaseEvent({
      product: 'todo',
      productName: '云待办',
      platform: 'android',
      tag: 'v0.1.14',
      repo: 'YunLeFun/todo',
      notes: 'inline fallback',
      notesFile,
      downloadUrl: 'https://www.yunle.fun/apps/todo',
      publishedAt: '2026-12-30T03:00:00.000Z',
    }) as { eventId: string, releaseVersion: string, prerelease: boolean, notes?: string }
    expect(event.eventId).toBe('todo:android:v0.1.14')
    expect(event.releaseVersion).toBe('v0.1.14')
    expect(event.prerelease).toBe(false)
    expect(Array.from(event.notes!).length).toBe(4000)
    expect(event.notes!.startsWith('line1\n')).toBe(true)

    const iosEvent = buildReleaseEvent({
      product: 'todo',
      platform: 'ios',
      version: '1.0',
      build: '29',
      channel: 'testflight',
    })
    expect(iosEvent.eventId).toBe('todo:ios:1.0+29')
  })
})

describe('sendReleaseNotification', () => {
  it('signs requests with HMAC-SHA256, retries 503 to 202, and does not retry 401', async () => {
    const received: Array<{ sig: string | undefined, ts: string | undefined, body: string }> = []
    let calls = 0
    const url = await startMockServer((req) => {
      calls++
      received.push({
        sig: String(req.headers['x-release-signature-256'] ?? ''),
        ts: String(req.headers['x-release-timestamp'] ?? ''),
        body: req.body,
      })
      if (calls === 1)
        return { status: 503, body: { ok: false } }
      return { status: 202, body: { ok: true, status: 'queued' } }
    })

    const event = buildReleaseEvent({
      product: 'todo',
      platform: 'web',
      tag: 'web-v0.1.14',
      publishedAt: '2026-12-30T03:00:00.000Z',
    })
    const res = await sendReleaseNotification({
      event,
      webhookUrl: url,
      webhookSecret: SECRET,
      allowHttpLoopback: true,
      retryDelaysMs: [0, 0],
    })
    expect(res).toMatchObject({ ok: true, status: 'sent', httpStatus: 202 })
    expect(calls).toBe(2)
    const expectedSig = signReleasePayload(SECRET, Number(received[1]!.ts), Buffer.from(received[1]!.body))
    expect(received[1]!.sig).toBe(expectedSig)
    const directSig = `sha256=${createHmac('sha256', SECRET).update(`${received[1]!.ts}.${received[1]!.body}`).digest('hex')}`
    expect(received[1]!.sig).toBe(directSig)

    calls = 0
    const unauthorizedUrl = await startMockServer(() => {
      calls++
      return { status: 401, body: { ok: false } }
    })
    const rejected = await sendReleaseNotification({
      event,
      webhookUrl: unauthorizedUrl,
      webhookSecret: SECRET,
      allowHttpLoopback: true,
      retryDelaysMs: [0, 0],
    })
    expect(rejected).toMatchObject({ ok: false, status: 'failed', httpStatus: 401 })
    expect(calls).toBe(1)
  })

  it('skips cleanly when secrets are missing, supports dry-run, and redacts secrets on failure', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ylf-notify-main-'))
    tempDirs.push(dir)
    const outputFile = path.join(dir, 'output.txt')
    const summaryFile = path.join(dir, 'summary.md')
    const logs: string[] = []
    const warn = vi.fn((msg: string) => logs.push(msg))
    const log = vi.fn((msg: string) => logs.push(msg))

    const envOf = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv
    const skipCode = await main(envOf({
      INPUT_PRODUCT: 'todo',
      INPUT_PLATFORM: 'android',
      INPUT_TAG: 'v0.1.14',
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    }), { log, warn })
    expect(skipCode).toBe(0)
    expect(await readFile(outputFile, 'utf8')).toContain('status=skipped')

    const dryCode = await main(envOf({
      INPUT_PRODUCT: 'todo',
      INPUT_PLATFORM: 'android',
      INPUT_TAG: 'v0.1.14',
      INPUT_DRY_RUN: 'true',
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    }), { log, warn })
    expect(dryCode).toBe(0)
    expect(await readFile(outputFile, 'utf8')).toContain('status=dry-run')

    const failUrl = await startMockServer(() => ({ status: 500, body: { ok: false } }))
    const softCode = await main(envOf({
      INPUT_PRODUCT: 'todo',
      INPUT_PLATFORM: 'android',
      INPUT_TAG: 'v0.1.14',
      INPUT_WEBHOOK_URL: failUrl,
      INPUT_WEBHOOK_SECRET: SECRET,
      INPUT_MAX_RETRIES: '0',
      INPUT_FAIL_ON_ERROR: 'false',
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    }), { log, warn, allowHttpLoopback: true, retryDelaysMs: [0] })
    expect(softCode).toBe(0)

    const hardCode = await main(envOf({
      INPUT_PRODUCT: 'todo',
      INPUT_PLATFORM: 'android',
      INPUT_TAG: 'v0.1.14',
      INPUT_WEBHOOK_URL: failUrl,
      INPUT_WEBHOOK_SECRET: SECRET,
      INPUT_MAX_RETRIES: '0',
      INPUT_FAIL_ON_ERROR: 'true',
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    }), { log, warn, allowHttpLoopback: true, retryDelaysMs: [0] })
    expect(hardCode).toBe(1)

    const summary = await readFile(summaryFile, 'utf8')
    expect(logs.join('\n')).not.toContain(SECRET)
    expect(summary).not.toContain(SECRET)
  })
})
