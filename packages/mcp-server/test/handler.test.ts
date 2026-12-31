import { describe, expect, it } from 'vitest'
import {
  createMcpHttpHandler,
  MCP_PROTOCOL_VERSION_2025_03_26,
  MCP_PROTOCOL_VERSION_2025_06_18,
} from '../src/index'

function jsonRequest(body: unknown, headers: Record<string, string> = {}, method = 'POST') {
  return new Request('https://storage.yunle.fun/v1/storage/mcp', {
    method,
    headers: {
      'content-type': 'application/json',
      'accept': 'application/json',
      ...headers,
    },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  })
}

describe('createMcpHttpHandler', () => {
  const baseHandler = createMcpHttpHandler({
    serverName: 'test-mcp',
    serverVersion: '1.0.0',
    allowedOrigins: ['https://bot.yunle.fun'],
    maxBodyBytes: 512,
    tools: [
      {
        name: 'get_quota',
        description: 'Read storage quota',
        annotations: { readOnlyHint: true, destructiveHint: false },
        requiredScopes: ['storage:read'],
        handler: () => ({
          text: 'Quota: 100 MB',
          structuredContent: { quotaBytes: 100 },
        }),
      },
      {
        name: 'delete_file',
        description: 'Delete a file',
        annotations: { readOnlyHint: false, destructiveHint: true },
        requiredScopes: ['storage:write'],
        handler: () => ({ text: 'deleted' }),
      },
      {
        name: 'boom',
        description: 'Throws error',
        handler: () => {
          throw new Error('upstream failed')
        },
      },
    ],
    authenticate: (request) => {
      const token = request.headers.get('authorization')
      if (token === 'Bearer read')
        return { ok: true, principal: { userId: 'u1' }, scopes: ['storage:read'] }
      if (token === 'Bearer write')
        return { ok: true, principal: { userId: 'u1' }, scopes: ['storage:read', 'storage:write'] }
      return {
        ok: false,
        status: 401,
        error: 'AUTH_REQUIRED',
        message: 'Token required',
        wwwAuthenticate: 'Bearer realm="mcp"',
      }
    },
  })

  it('enforces HTTP method, Origin allowlist, OPTIONS preflight, Content-Type, Accept, and body size cap', async () => {
    const getRes = await baseHandler(new Request('https://storage.yunle.fun/v1/storage/mcp', { method: 'GET' }))
    expect(getRes.status).toBe(405)
    expect(getRes.headers.get('allow')).toBe('POST')
    expect(getRes.headers.get('cache-control')).toBe('no-store')

    const badOrigin = await baseHandler(jsonRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' }))
    expect(badOrigin.status).toBe(403)

    const preflight = await baseHandler(new Request('https://storage.yunle.fun/v1/storage/mcp', {
      method: 'OPTIONS',
      headers: { origin: 'https://bot.yunle.fun' },
    }))
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://bot.yunle.fun')

    const wrongCt = await baseHandler(new Request('https://storage.yunle.fun/v1/storage/mcp', {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'authorization': 'Bearer read' },
      body: '{}',
    }))
    expect(wrongCt.status).toBe(415)

    const badAccept = await baseHandler(jsonRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, {
      authorization: 'Bearer read',
      accept: 'text/html',
    }))
    expect(badAccept.status).toBe(406)

    const qZeroAccept = await baseHandler(jsonRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, {
      authorization: 'Bearer read',
      accept: 'application/json;q=0',
    }))
    expect(qZeroAccept.status).toBe(406)

    const badVersion = await baseHandler(jsonRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, {
      'authorization': 'Bearer read',
      'mcp-protocol-version': '1999-01-01',
    }))
    expect(badVersion.status).toBe(400)

    const tooLarge = await baseHandler(jsonRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_quota', arguments: { pad: 'x'.repeat(600) } },
    }, { authorization: 'Bearer read' }))
    expect(tooLarge.status).toBe(413)
  })

  it('runs authenticate before JSON-RPC dispatch and forwards WWW-Authenticate', async () => {
    const res = await baseHandler(jsonRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }))
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="mcp"')
  })

  it('handles initialize, ping, notifications, scoped tools/list, and dual-format tools/call', async () => {
    const initRes = await baseHandler(jsonRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: MCP_PROTOCOL_VERSION_2025_06_18 },
    }, { authorization: 'Bearer read' }))
    expect(initRes.status).toBe(200)
    expect(await initRes.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION_2025_06_18,
        serverInfo: { name: 'test-mcp', version: '1.0.0' },
      },
    })

    const notifRes = await baseHandler(jsonRequest({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }, { authorization: 'Bearer read' }))
    expect(notifRes.status).toBe(202)
    expect(await notifRes.text()).toBe('')

    const listRes = await baseHandler(jsonRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    }, { authorization: 'Bearer read' }))
    const listBody = await listRes.json() as { result: { tools: Array<{ name: string }> } }
    expect(listBody.result.tools.map(t => t.name)).toEqual(['get_quota', 'boom'])

    const callDenied = await baseHandler(jsonRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'delete_file', arguments: {} },
    }, { authorization: 'Bearer read' }))
    expect(await callDenied.json()).toMatchObject({
      error: { code: -32602 },
    })

    const callOk = await baseHandler(jsonRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_quota', arguments: {} },
    }, { authorization: 'Bearer read' }))
    expect(await callOk.json()).toMatchObject({
      result: {
        content: [{ type: 'text', text: 'Quota: 100 MB' }],
        structuredContent: { quotaBytes: 100 },
      },
    })

    const callErr = await baseHandler(jsonRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'boom', arguments: {} },
    }, { authorization: 'Bearer read' }))
    expect(await callErr.json()).toMatchObject({
      result: {
        content: [{ type: 'text', text: 'upstream failed' }],
        isError: true,
      },
    })
  })

  it('validates JSON-RPC batches per protocol version 2025-03-26 vs 2025-06-18', async () => {
    const emptyBatch = await baseHandler(jsonRequest([], { authorization: 'Bearer read' }))
    expect(emptyBatch.status).toBe(400)

    const dupIds = await baseHandler(jsonRequest([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', id: 1, method: 'ping' },
    ], {
      'authorization': 'Bearer read',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_03_26,
    }))
    expect(dupIds.status).toBe(400)

    const initInBatch = await baseHandler(jsonRequest([
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
    ], { authorization: 'Bearer read' }))
    expect(initInBatch.status).toBe(400)

    const v06Batch = await baseHandler(jsonRequest([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
    ], {
      'authorization': 'Bearer read',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_06_18,
    }))
    expect(v06Batch.status).toBe(400)

    const okBatch = await baseHandler(jsonRequest([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ], {
      'authorization': 'Bearer read',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_03_26,
    }))
    expect(okBatch.status).toBe(200)
    expect(await okBatch.json()).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }])
  })

  it('enforces missing scope grants, input/output schemas, null/fractional IDs, Accept specificity, CORS expose headers, and serialization isolation', async () => {
    const strictHandler = createMcpHttpHandler({
      serverName: 'strict-mcp',
      serverVersion: '1.0.0',
      allowedOrigins: ['https://bot.yunle.fun'],
      tools: [
        {
          name: 'secret_tool',
          description: 'Needs scope',
          requiredScopes: ['storage:read'],
          handler: () => ({ text: 'ok' }),
        },
        {
          name: 'sum',
          description: 'Add integers',
          inputSchema: {
            type: 'object',
            properties: { a: { type: 'integer', minimum: 0 } },
            required: ['a'],
            additionalProperties: false,
          },
          outputSchema: {
            type: 'object',
            properties: { total: { type: 'integer' } },
            required: ['total'],
            additionalProperties: false,
          },
          handler: (args) => {
            if (args.a === 99)
              return { text: 'bad', structuredContent: { total: 10n as unknown as number } }
            if (args.a === 88)
              return { text: 'missing schema' }
            return { text: 'ok', structuredContent: { total: Number(args.a) + 1 } }
          },
        },
      ],
      authenticate: (request) => {
        if (request.headers.get('authorization') === 'Bearer no-scopes')
          return { ok: true, principal: { userId: 'u1' } }
        return {
          ok: false,
          status: 401,
          error: 'AUTH_REQUIRED',
          message: 'missing',
          wwwAuthenticate: 'Bearer realm="mcp"',
        }
      },
    })

    // Missing scope grants must fail closed
    const listNoScope = await strictHandler(jsonRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization: 'Bearer no-scopes' }))
    const listBody = await listNoScope.json() as { result: { tools: Array<{ name: string }> } }
    expect(listBody.result.tools.map(t => t.name)).toEqual(['sum'])

    const callNoScope = await strictHandler(jsonRequest({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'secret_tool' } }, { authorization: 'Bearer no-scopes' }))
    expect(await callNoScope.json()).toMatchObject({ error: { code: -32602 } })

    // CORS exposes WWW-Authenticate on allowed origins
    const unauthCors = await strictHandler(jsonRequest({ jsonrpc: '2.0', id: 3, method: 'ping' }, { origin: 'https://bot.yunle.fun' }))
    expect(unauthCors.status).toBe(401)
    expect(unauthCors.headers.get('access-control-expose-headers')).toBe('WWW-Authenticate')

    // Accept specificity rejects application/json;q=0 even with */*;q=0.5
    const rejectSpecific = await strictHandler(jsonRequest({ jsonrpc: '2.0', id: 4, method: 'ping' }, {
      authorization: 'Bearer no-scopes',
      accept: 'application/json;q=0, */*;q=0.5',
    }))
    expect(rejectSpecific.status).toBe(406)

    // Null and fractional IDs are rejected
    const nullId = await strictHandler(jsonRequest({ jsonrpc: '2.0', id: null, method: 'ping' }, { authorization: 'Bearer no-scopes' }))
    expect(await nullId.json()).toMatchObject({ error: { code: -32600 } })
    const floatId = await strictHandler(jsonRequest({ jsonrpc: '2.0', id: 1.5, method: 'ping' }, { authorization: 'Bearer no-scopes' }))
    expect(await floatId.json()).toMatchObject({ error: { code: -32600 } })

    // inputSchema validation
    const badArgs = await strictHandler(jsonRequest({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'sum', arguments: { a: 'x' } } }, { authorization: 'Bearer no-scopes' }))
    expect(await badArgs.json()).toMatchObject({ error: { code: -32602 } })

    // outputSchema & BigInt serialization isolation inside batch
    const batchRes = await strictHandler(jsonRequest([
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'sum', arguments: { a: 99 } } },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'sum', arguments: { a: 88 } } },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'sum', arguments: { a: 1 } } },
    ], {
      'authorization': 'Bearer no-scopes',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_03_26,
    }))
    expect(batchRes.status).toBe(200)
    const batchBody = await batchRes.json() as Array<{ id: number, result: { isError?: boolean, structuredContent?: { total: number } } }>
    expect(batchBody.find(r => r.id === 6)?.result.isError).toBe(true)
    expect(batchBody.find(r => r.id === 7)?.result.isError).toBe(true)
    expect(batchBody.find(r => r.id === 8)?.result.structuredContent).toEqual({ total: 2 })
  })

  it('enforces Codex R2 schema, stream, reconstructed-request, and JSON-RPC response invariants', async () => {
    expect(() => createMcpHttpHandler({
      serverName: 'bad-schema',
      serverVersion: '1.0.0',
      tools: [{
        name: 'ref_tool',
        description: 'Unsupported keyword',
        inputSchema: { type: 'object', properties: { x: { $ref: '#/defs/x' } } },
        handler: () => ({ text: 'nope' }),
      }],
    })).toThrow(/Unsupported JSON Schema keyword "\$ref"/)

    const r2Handler = createMcpHttpHandler({
      serverName: 'r2-mcp',
      serverVersion: '1.0.0',
      maxBodyBytes: 1024,
      tools: [
        {
          name: 'strict_fields',
          description: 'Checks exclusiveMinimum, pattern, structural enum, and code-point length',
          inputSchema: {
            type: 'object',
            properties: {
              n: { type: 'integer', exclusiveMinimum: 0 },
              code: { type: 'string', pattern: '^[a-z]+$' },
              pair: { enum: [[1, 2]] },
              emoji: { type: 'string', maxLength: 1 },
            },
            required: ['n', 'code', 'pair', 'emoji'],
            additionalProperties: false,
          },
          outputSchema: {
            type: 'object',
            properties: { a: {} },
            required: ['a'],
            additionalProperties: false,
          },
          handler: args => ({
            text: 'ok',
            structuredContent: args.n === 2
              ? { a: undefined }
              : { a: 1 },
          }),
        },
      ],
      authenticate: async (req) => {
        // Must be able to clone/read body cleanly even after handler bounded-read.
        const cloneText = await req.clone().text()
        if (!cloneText.includes('jsonrpc'))
          return { ok: false, status: 401, error: 'AUTH_REQUIRED', message: 'bad' }
        return { ok: true, principal: { userId: 'u1' }, scopes: [] }
      },
    })

    const badMin = await r2Handler(jsonRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'strict_fields', arguments: { n: 0, code: 'abc', pair: [1, 2], emoji: '🎉' } } }))
    expect(await badMin.json()).toMatchObject({ error: { code: -32602 } })

    const badPat = await r2Handler(jsonRequest({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'strict_fields', arguments: { n: 1, code: '123', pair: [1, 2], emoji: '🎉' } } }))
    expect(await badPat.json()).toMatchObject({ error: { code: -32602 } })

    const okCall = await r2Handler(jsonRequest({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'strict_fields', arguments: { n: 1, code: 'abc', pair: [1, 2], emoji: '🎉' } } }))
    expect(await okCall.json()).toMatchObject({ result: { structuredContent: { a: 1 } } })

    // Post-serialization output validation catches { a: undefined } stripped by JSON.stringify
    const strippedOutput = await r2Handler(jsonRequest({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'strict_fields', arguments: { n: 2, code: 'abc', pair: [1, 2], emoji: '🎉' } } }))
    expect(await strippedOutput.json()).toMatchObject({ result: { isError: true } })

    // Incoming JSON-RPC response returns HTTP 202 empty body
    const incomingResponse = await r2Handler(jsonRequest({ jsonrpc: '2.0', id: 1, result: {} }))
    expect(incomingResponse.status).toBe(202)
    expect(await incomingResponse.text()).toBe('')

    // Cloned oversized Request returns 413 without hanging on sibling branch
    const origOversized = new Request('https://storage.yunle.fun/v1/storage/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('x'.repeat(2048)))
        },
      }),
      duplex: 'half',
    } as RequestInit)
    const clonedOversized = origOversized.clone()
    const oversizedRes = await r2Handler(clonedOversized)
    expect(oversizedRes.status).toBe(413)

    // Failing request stream returns 400 (not 413)
    const brokenStream = new Request('https://storage.yunle.fun/v1/storage/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          controller.error(new Error('stream aborted'))
        },
      }),
      duplex: 'half',
    } as RequestInit)
    const brokenRes = await r2Handler(brokenStream)
    expect(brokenRes.status).toBe(400)
  })
})
