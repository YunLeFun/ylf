import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli'

function makeIo(fetchImpl?: typeof fetch) {
  let out = ''
  let err = ''
  return {
    io: {
      stdout: (text: string) => { out += text },
      stderr: (text: string) => { err += text },
      fetch: fetchImpl,
      now: () => 1_700_000_000_000,
      randomId: () => 'idem-cli-test-1234',
    },
    getOut: () => out,
    getErr: () => err,
  }
}

describe('yunle-support cli', () => {
  it('lists registered products and intents', async () => {
    const ctx = makeIo()
    const code = await runCli(['products', '--json'], ctx.io)
    expect(code).toBe(0)
    const parsed = JSON.parse(ctx.getOut())
    expect(parsed.products).toContain('saier')
    expect(parsed.intents).toContain('ticket')
  })

  it('builds and parses sanitized support urls', async () => {
    const buildCtx = makeIo()
    const buildCode = await runCli([
      'url',
      '--product',
      'saier',
      '--intent',
      'ticket',
      '--source',
      'saier-windows',
      '--version',
      '0.4.0',
      '--page-url',
      'https://saier.yunle.fun/editor?secret=drop#frag',
    ], buildCtx.io)
    expect(buildCode).toBe(0)
    const url = buildCtx.getOut().trim()
    expect(url).toContain('product=saier')
    expect(url).not.toContain('secret=drop')

    const parseCtx = makeIo()
    const parseCode = await runCli(['parse', url], parseCtx.io)
    expect(parseCode).toBe(0)
    expect(JSON.parse(parseCtx.getOut()).source).toBe('saier-windows')
  })

  it('emits platform integration snippets', async () => {
    for (const [platform, needle] of [
      ['web', 'buildSupportUrl'],
      ['server', 'createSupportServerClient'],
      ['apple', 'SupportFeedbackClient'],
      ['windows', 'using Yunle.Support;'],
    ] as const) {
      const ctx = makeIo()
      const code = await runCli(['snippet', '--product', 'saier', '--platform', platform, '--app-name', '云绘'], ctx.io)
      expect(code).toBe(0)
      expect(ctx.getOut()).toContain(needle)
    }
  })

  it('runs synthetic verify without leaking cookies, csrf tokens, or access fragments', async () => {
    const calls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      calls.push(url)
      if (url.endsWith('/api/v1/feedback/guest')) {
        return new Response(JSON.stringify({ kind: 'guest', csrfToken: 'secret-csrf' }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': '__Host-ylf-support-guest=secret-cookie; Path=/; HttpOnly; Secure',
          },
        })
      }
      if (url.endsWith('/api/v1/private-feedback')) {
        return Response.json({
          receipt: {
            id: 'fb_syn',
            productId: 'saier',
            ticketId: 'fb_syn',
            ticketUrl: 'https://support.yunle.fun/tickets/fb_syn#access=secret-access-token',
          },
        })
      }
      if (url.endsWith('/api/v1/tickets/fb_syn/diagnostics')) {
        return Response.json({ ok: true })
      }
      return new Response('not found', { status: 404 })
    }

    const ctx = makeIo(mockFetch)
    const code = await runCli(['verify', '--product', 'saier', '--diagnostics', 'v2'], ctx.io)
    expect(code).toBe(0)
    expect(calls).toHaveLength(3)
    const out = ctx.getOut()
    expect(out).not.toContain('secret-csrf')
    expect(out).not.toContain('secret-cookie')
    expect(out).not.toContain('secret-access-token')
    expect(JSON.parse(out)).toMatchObject({
      ok: true,
      productId: 'saier',
      ticketId: 'fb_syn',
      ticketUrlValid: true,
      diagnosticsAttached: true,
      diagnosticsSchema: 2,
    })
  })
})
