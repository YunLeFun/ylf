#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  buildSupportUrl,
  DEFAULT_SUPPORT_ORIGIN,
  parseSupportUrl,
  SUPPORT_INTENTS,
  SUPPORT_PRODUCTS,
} from './index'

export interface CliIO {
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly randomId?: () => string
}

function parseFlags(argv: readonly string[]): { positionals: string[], flags: Map<string, string | true> } {
  const positionals: string[] = []
  const flags = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }
    const eqIdx = arg.indexOf('=')
    if (eqIdx > 0) {
      flags.set(arg.slice(0, eqIdx), arg.slice(eqIdx + 1))
      continue
    }
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      flags.set(arg, next)
      i++
    }
    else {
      flags.set(arg, true)
    }
  }
  return { positionals, flags }
}

function flagString(flags: Map<string, string | true>, name: string): string | undefined {
  const val = flags.get(name)
  return typeof val === 'string' && val.trim() ? val.trim() : undefined
}

function renderSnippet(product: string, platform: string, appName: string, source?: string): string {
  const effectiveSource = source || `${product}-${platform}`
  if (platform === 'web') {
    return [
      `import { buildSupportUrl } from '@yunlefun/support-client'`,
      ``,
      `export const supportUrl = buildSupportUrl({`,
      `  product: '${product}',`,
      `  intent: 'ticket',`,
      `  source: '${effectiveSource}',`,
      `  context: { version: appVersion },`,
      `})`,
    ].join('\n')
  }
  if (platform === 'server') {
    return [
      `import { createSupportServerClient } from '@yunlefun/support-client/server'`,
      ``,
      `const support = createSupportServerClient({`,
      `  clientId: '${product}-server',`,
      `  keyId: process.env.SUPPORT_KEY_ID!,`,
      `  privateKey: process.env.SUPPORT_PRIVATE_KEY!,`,
      `  userId: verifiedSession.userId,`,
      `})`,
      ``,
      `const receipt = await support.submitFeedback({`,
      `  productId: '${product}',`,
      `  category: 'problem',`,
      `  description,`,
      `  contact,`,
      `  context: { source: '${effectiveSource}', version: appVersion },`,
      `}, idempotencyKey)`,
    ].join('\n')
  }
  if (platform === 'apple') {
    return [
      `import YunleFeedback`,
      ``,
      `// Option A: Drop-in SwiftUI form (no duplicate HTTP client needed)`,
      `YunleFeedbackView(YunleSupport.configure(product: "${product}", appName: "${appName}")!)`,
      ``,
      `// Option B: Custom sheet with optional contact & schema v2 redacted diagnostics JSON`,
      `let client = SupportFeedbackClient()`,
      `let access = try await client.connectGuest()`,
      `let submission = SupportFeedbackSubmission(`,
      `    product: "${product}",`,
      `    category: "problem",`,
      `    description: description,`,
      `    contact: contact,`,
      `    context: .init(source: "${effectiveSource}", version: appVersion)`,
      `)`,
      `let receipt = try await client.submit(submission, key: UUID().uuidString, access: access)`,
      `if let ticketId = receipt.ticketId {`,
      `    try await client.attachDiagnosticsJSON(diagnosticsData, ticketID: ticketId, access: access)`,
      `}`,
      `let ticketURL = SupportFeedbackClient.ticketURL(receipt, requiringGuestAccess: true)`,
    ].join('\n')
  }
  if (platform === 'windows') {
    return [
      `using Yunle.Support;`,
      ``,
      `var client = new SupportFeedbackClient();`,
      `var session = await client.ConnectGuestAsync();`,
      `var submission = new SupportFeedbackSubmission(`,
      `    "${product}",`,
      `    "problem",`,
      `    description,`,
      `    contact,`,
      `    new SupportFeedbackContext("${effectiveSource}", appVersion));`,
      `var receipt = await client.SubmitPrivateFeedbackAsync(session, submission, Guid.NewGuid().ToString("D"));`,
      `if (receipt.TicketId is not null && !string.IsNullOrWhiteSpace(diagnosticsJson))`,
      `{`,
      `    await client.AttachDiagnosticsJsonAsync(session, receipt.TicketId, diagnosticsJson);`,
      `}`,
      `bool safe = SupportFeedbackClient.IsSafeTicketUrl(receipt.TicketUrl, receipt.TicketId, requiringGuestAccess: true);`,
    ].join('\n')
  }
  throw new Error(`Unsupported platform: ${platform} (expected web|server|apple|windows)`)
}

function extractGuestCookie(response: Response): string | null {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] }
  const values = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [response.headers.get('set-cookie') || '']
  for (const header of values) {
    const match = header.match(/__Host-ylf-support-guest=([^;]+)/)
    if (match)
      return `__Host-ylf-support-guest=${match[1]}`
  }
  return null
}

function validateSafeTicketUrl(raw: unknown, origin: string, expectedTicketId: string): boolean {
  if (typeof raw !== 'string')
    return false
  try {
    const url = new URL(raw)
    return url.origin === origin
      && url.pathname === `/tickets/${expectedTicketId}`
      && !url.username
      && !url.password
      && !url.search
  }
  catch {
    return false
  }
}

async function runVerify(
  flags: Map<string, string | true>,
  io: CliIO,
): Promise<number> {
  const product = flagString(flags, '--product')
  if (!product || !(SUPPORT_PRODUCTS as readonly string[]).includes(product)) {
    io.stderr('Missing or unknown --product\n')
    return 2
  }
  const origin = new URL(flagString(flags, '--origin') ?? DEFAULT_SUPPORT_ORIGIN).origin
  const source = flagString(flags, '--source') ?? `${product}-cli-verify`
  const version = flagString(flags, '--version') ?? '0.0.1'
  const diagMode = flagString(flags, '--diagnostics') ?? 'v2'
  if (diagMode !== 'none' && diagMode !== 'v1' && diagMode !== 'v2') {
    io.stderr('Invalid --diagnostics mode (expected none|v1|v2)\n')
    return 2
  }

  const fetchImpl = io.fetch ?? globalThis.fetch
  const now = io.now?.() ?? Date.now()
  const key = io.randomId?.() ?? randomUUID()

  const guestRes = await fetchImpl(`${origin}/api/v1/feedback/guest`, {
    method: 'POST',
    headers: { 'Origin': origin, 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!guestRes.ok) {
    io.stderr(`Guest handshake failed (${guestRes.status})\n`)
    return 1
  }
  const guestCookie = extractGuestCookie(guestRes)
  const guestData = await guestRes.json() as { kind?: string, csrfToken?: string }
  if (!guestCookie || guestData.kind !== 'guest' || !guestData.csrfToken) {
    io.stderr('Guest handshake returned invalid session shape\n')
    return 1
  }

  const submitRes = await fetchImpl(`${origin}/api/v1/private-feedback`, {
    method: 'POST',
    headers: {
      'Origin': origin,
      'Content-Type': 'application/json',
      'Cookie': guestCookie,
      'x-csrf-token': guestData.csrfToken,
      'Idempotency-Key': key,
    },
    body: JSON.stringify({
      productId: product,
      category: 'problem',
      description: `[Synthetic verification] Support CLI check for ${product} (${diagMode}).`,
      context: { source, version },
    }),
  })
  if (!submitRes.ok) {
    io.stderr(`Private feedback submission failed (${submitRes.status})\n`)
    return 1
  }
  const submitData = await submitRes.json() as { receipt?: { id?: string, productId?: string, ticketId?: string, ticketUrl?: string } }
  const receipt = submitData.receipt
  if (!receipt?.id || !receipt.ticketId || receipt.productId !== product) {
    io.stderr('Submission returned invalid receipt\n')
    return 1
  }

  let diagnosticsAttached = false
  let diagnosticsSchema: number | null = null
  if (diagMode !== 'none') {
    const payload = diagMode === 'v1'
      ? { schema: 1, version, build: '1', events: [{ code: 'app.started', time: now }] }
      : {
          schema: 2,
          version,
          build: '1',
          platform: 'cli-verify',
          environment: { samplePath: 'C:\\Users\\TestUser\\sample.txt' },
          logs: [{ time: now, level: 'info', source: 'yunle-support-cli', message: 'Synthetic check with Bearer fake_token' }],
        }
    const diagRes = await fetchImpl(`${origin}/api/v1/tickets/${encodeURIComponent(receipt.ticketId)}/diagnostics`, {
      method: 'POST',
      headers: {
        'Origin': origin,
        'Content-Type': 'application/json',
        'Cookie': guestCookie,
        'x-csrf-token': guestData.csrfToken,
      },
      body: JSON.stringify(payload),
    })
    if (!diagRes.ok) {
      io.stderr(`Diagnostics upload failed (${diagRes.status})\n`)
      return 1
    }
    const diagAck = await diagRes.json() as { ok?: boolean }
    if (diagAck?.ok !== true) {
      io.stderr('Diagnostics upload did not return { ok: true }\n')
      return 1
    }
    diagnosticsAttached = true
    diagnosticsSchema = diagMode === 'v1' ? 1 : 2
  }

  // Never output cookies, CSRF tokens, or #access=... URLs.
  io.stdout(`${JSON.stringify({
    ok: true,
    productId: receipt.productId,
    feedbackId: receipt.id,
    ticketId: receipt.ticketId,
    ticketUrlValid: validateSafeTicketUrl(receipt.ticketUrl, origin, receipt.ticketId),
    diagnosticsAttached,
    diagnosticsSchema,
  }, null, 2)}\n`)
  return 0
}

function usage(): string {
  return [
    'Usage: yunle-support <command> [options]',
    '',
    'Commands:',
    '  products [--json]',
    '  url --product <id> --intent <intent> [--source <src>] [--version <v>] [--error-code <c>] [--page-url <u>] [--request-id <r>] [--origin <url>]',
    '  parse <url> [--origin <url>]',
    '  snippet --product <id> --platform <web|server|apple|windows> [--app-name <name>] [--source <src>]',
    '  verify --product <id> [--origin <url>] [--source <src>] [--version <v>] [--diagnostics none|v1|v2]',
  ].join('\n')
}

export async function runCli(argv: readonly string[], io: CliIO): Promise<number> {
  const { positionals, flags } = parseFlags(argv)
  const command = positionals[0]
  if (!command || flags.has('--help') || command === 'help') {
    io.stdout(`${usage()}\n`)
    return command ? 0 : 2
  }

  try {
    if (command === 'products') {
      if (flags.has('--json')) {
        io.stdout(`${JSON.stringify({ products: SUPPORT_PRODUCTS, intents: SUPPORT_INTENTS }, null, 2)}\n`)
      }
      else {
        io.stdout(`Products: ${SUPPORT_PRODUCTS.join(', ')}\nIntents: ${SUPPORT_INTENTS.join(', ')}\n`)
      }
      return 0
    }
    if (command === 'url') {
      const url = buildSupportUrl({
        product: flagString(flags, '--product'),
        intent: flagString(flags, '--intent'),
        source: flagString(flags, '--source'),
        context: {
          version: flagString(flags, '--version'),
          errorCode: flagString(flags, '--error-code'),
          pageUrl: flagString(flags, '--page-url'),
          requestId: flagString(flags, '--request-id'),
        },
      }, { origin: flagString(flags, '--origin') })
      io.stdout(`${url}\n`)
      return 0
    }
    if (command === 'parse') {
      const target = positionals[1]
      if (!target) {
        io.stderr('Missing URL argument\n')
        return 2
      }
      const parsed = parseSupportUrl(target, { origin: flagString(flags, '--origin') })
      io.stdout(`${JSON.stringify(parsed, null, 2)}\n`)
      return 0
    }
    if (command === 'snippet') {
      const product = flagString(flags, '--product')
      const platform = flagString(flags, '--platform')
      if (!product || !(SUPPORT_PRODUCTS as readonly string[]).includes(product)) {
        io.stderr('Missing or unknown --product\n')
        return 2
      }
      if (!platform) {
        io.stderr('Missing --platform (web|server|apple|windows)\n')
        return 2
      }
      io.stdout(`${renderSnippet(product, platform, flagString(flags, '--app-name') ?? product, flagString(flags, '--source'))}\n`)
      return 0
    }
    if (command === 'verify') {
      return await runVerify(flags, io)
    }
    io.stderr(`Unknown command: ${command}\n${usage()}\n`)
    return 2
  }
  catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2), {
    stdout: text => process.stdout.write(text),
    stderr: text => process.stderr.write(text),
  }).then((code) => {
    process.exitCode = code
  })
}
