import { describe, expect, it } from 'vitest'
import { formatBearerChallenge } from '../src/auth'
import {
  buildStructuredToolErrorPayload,
  canonicalizeJson,
  computeMutationRequestHash,
  createMcpHttpHandler,
  deriveDeterministicMutationId,
  McpToolDomainError,
  MUTATION_ID_PATTERN,
  normalizeMutationId,
} from '../src/index'

function jsonRequest(body: unknown, headers: Record<string, string> = {}, method = 'POST') {
  return new Request('https://api.yunle.fun/v1/storage/mcp', {
    method,
    headers: {
      'content-type': 'application/json',
      'accept': 'application/json',
      ...headers,
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  })
}

describe('mutations helpers', () => {
  it('canonicalizes JSON deterministically using UTF-16 code-unit ordering and fixed vectors', () => {
    expect(canonicalizeJson({ b: 2, a: 1, c: undefined })).toBe('{"a":1,"b":2}')
    expect(canonicalizeJson({ '😀': 1, '\uE000': 2, 'z': 3 })).toBe('{"z":3,"😀":1,"\uE000":2}')
    expect(canonicalizeJson({ 中文: '测试 🎉', nested: [{ y: true, x: null }, 42] })).toBe(
      '{"nested":[{"x":null,"y":true},42],"中文":"测试 🎉"}',
    )
    expect(canonicalizeJson({ n: 0 })).toBe('{"n":0}')

    expect(() => canonicalizeJson(-0)).toThrow(/Negative zero/)
    expect(() => canonicalizeJson({ x: Number.NaN })).toThrow(/Non-finite/)
    expect(() => canonicalizeJson([Number.POSITIVE_INFINITY])).toThrow(/Non-finite/)
    expect(() => canonicalizeJson('\uD800')).toThrow(/lone high surrogate/)
    expect(() => canonicalizeJson({ '\uDC00': 1 })).toThrow(/lone low surrogate/)
    expect(() => canonicalizeJson([undefined])).toThrow(/Unsupported value type/)
  })

  it('normalizes valid UUIDs (v1-v8) and rejects nil or invalid variants', () => {
    expect(normalizeMutationId('550E8400-E29B-41D4-A716-446655440000')).toBe('550e8400-e29b-41d4-a716-446655440000')
    expect(normalizeMutationId('  550e8400-e29b-81d4-b716-446655440000  ')).toBe('550e8400-e29b-81d4-b716-446655440000')
    expect(normalizeMutationId('00000000-0000-0000-0000-000000000000')).toBeNull()
    expect(normalizeMutationId('550e8400-e29b-91d4-a716-446655440000')).toBeNull()
    expect(normalizeMutationId('550e8400-e29b-41d4-0716-446655440000')).toBeNull()
    expect(normalizeMutationId('not-a-uuid')).toBeNull()
    expect(normalizeMutationId(123)).toBeNull()
  })

  it('derives deterministic RFC 9562 UUIDv8 identifiers', async () => {
    const id1 = await deriveDeterministicMutationId('bot-mcp-approval-v1', 'apr_1:drive.rename_storage_file')
    const id2 = await deriveDeterministicMutationId('bot-mcp-approval-v1', 'apr_1:drive.rename_storage_file')
    const id3 = await deriveDeterministicMutationId('bot-mcp-approval-v1', 'apr_2:drive.rename_storage_file')
    expect(id1).toBe(id2)
    expect(id1).not.toBe(id3)
    expect(id1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('computes key-order-independent SHA-256 request hashes sensitive to tool, clientId, and args', async () => {
    const h1 = await computeMutationRequestHash({
      protocolVersion: 'v1',
      toolName: 'rename_storage_file',
      clientId: 'bot-storage-write',
      argsWithoutMutationId: { fileId: 'f1', newFileName: 'b.saier', expectedVersion: 1 },
    })
    const h2 = await computeMutationRequestHash({
      protocolVersion: 'v1',
      toolName: 'rename_storage_file',
      clientId: 'bot-storage-write',
      argsWithoutMutationId: { expectedVersion: 1, newFileName: 'b.saier', fileId: 'f1' },
    })
    const hDiffClient = await computeMutationRequestHash({
      protocolVersion: 'v1',
      toolName: 'rename_storage_file',
      clientId: 'other-client',
      argsWithoutMutationId: { fileId: 'f1', newFileName: 'b.saier', expectedVersion: 1 },
    })
    const hDiffTool = await computeMutationRequestHash({
      protocolVersion: 'v1',
      toolName: 'delete_storage_file',
      clientId: 'bot-storage-write',
      argsWithoutMutationId: { fileId: 'f1', newFileName: 'b.saier', expectedVersion: 1 },
    })
    expect(h1).toMatch(/^[a-f0-9]{64}$/)
    expect(h1).toBe(h2)
    expect(h1).not.toBe(hDiffClient)
    expect(h1).not.toBe(hDiffTool)
  })

  it('builds structured domain error payloads consistently', () => {
    const err = new McpToolDomainError({
      code: 'version_conflict',
      message: 'File changed',
      retryable: false,
      mutationId: '550e8400-e29b-41d4-a716-446655440000',
      details: { current: { id: 'f1', version: 3 } },
    })
    expect(buildStructuredToolErrorPayload(err)).toEqual({
      ok: false,
      error: {
        code: 'version_conflict',
        message: 'File changed',
        retryable: false,
        mutationId: '550e8400-e29b-41d4-a716-446655440000',
        current: { id: 'f1', version: 3 },
      },
    })
  })
})

describe('createMcpHttpHandler mutation & step-up extensions', () => {
  const validMutationId = '550e8400-e29b-41d4-a716-446655440000'
  const otherMutationId = '660e8400-e29b-41d4-a716-446655440001'

  const handler = createMcpHttpHandler({
    serverName: 'storage-mcp-test',
    serverVersion: '0.2.0',
    allowedOrigins: ['https://bot.yunle.fun'],
    formatInsufficientScopeChallenge: ({ requiredScopes }) => ({
      message: `Missing required scope: ${requiredScopes.join(' ')}`,
      wwwAuthenticate: formatBearerChallenge({
        resourceMetadataUrl: 'https://storage.yunle.fun/.well-known/oauth-protected-resource',
        error: 'insufficient_scope',
        scope: requiredScopes.join(' '),
      }),
    }),
    tools: [
      {
        name: 'rename_storage_file',
        description: 'Rename file',
        requiredScopes: ['storage:read', 'storage:write'],
        supportsMutationId: true,
        stepUpOnInsufficientScope: true,
        inputSchema: {
          type: 'object',
          properties: {
            mutationId: { type: 'string', pattern: MUTATION_ID_PATTERN },
            fileId: { type: 'string', minLength: 1 },
          },
          required: ['mutationId', 'fileId'],
          additionalProperties: false,
        },
        handler: (args) => {
          if (args.fileId === 'conflict') {
            throw new McpToolDomainError({
              code: 'version_conflict',
              message: 'Version mismatch',
              retryable: false,
              mutationId: String(args.mutationId),
              details: { current: { id: 'conflict', version: 2 } },
            })
          }
          return {
            text: 'renamed',
            structuredContent: { ok: true, mutationId: args.mutationId, replayed: false },
          }
        },
      },
      {
        name: 'hidden_admin_tool',
        description: 'No step-up challenge',
        requiredScopes: ['admin:write'],
        handler: () => ({ text: 'ok' }),
      },
    ],
    authenticate: (request) => {
      const auth = request.headers.get('authorization')
      if (auth === 'Bearer read')
        return { ok: true, principal: 'u1', scopes: ['storage:read'] }
      if (auth === 'Bearer write')
        return { ok: true, principal: 'u1', scopes: ['storage:read', 'storage:write'] }
      return { ok: false, status: 401, error: 'AUTH_REQUIRED', message: 'auth required' }
    },
  })

  it('allows Idempotency-Key in CORS preflight and validates against arguments.mutationId', async () => {
    const preflight = await handler(new Request('https://api.yunle.fun/v1/storage/mcp', {
      method: 'OPTIONS',
      headers: { origin: 'https://bot.yunle.fun' },
    }))
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Idempotency-Key')
    expect(preflight.headers.get('access-control-expose-headers')).toContain('WWW-Authenticate')

    const matchRes = await handler(jsonRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'rename_storage_file',
        arguments: { mutationId: validMutationId, fileId: 'f1' },
      },
    }, {
      'authorization': 'Bearer write',
      'idempotency-key': validMutationId.toUpperCase(),
    }))
    expect(await matchRes.json()).toMatchObject({
      result: { structuredContent: { ok: true, mutationId: validMutationId } },
    })

    const mismatchRes = await handler(jsonRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'rename_storage_file',
        arguments: { mutationId: validMutationId, fileId: 'f1' },
      },
    }, {
      'authorization': 'Bearer write',
      'idempotency-key': otherMutationId,
    }))
    expect(await mismatchRes.json()).toMatchObject({
      error: { code: -32602 },
    })
  })

  it('rejects batched mutation calls when Idempotency-Key header is present', async () => {
    const res = await handler(jsonRequest([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'rename_storage_file',
          arguments: { mutationId: validMutationId, fileId: 'f1' },
        },
      },
    ], {
      'authorization': 'Bearer write',
      'idempotency-key': validMutationId,
    }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: -32600 } })
  })

  it('preserves structuredContent when a handler throws McpToolDomainError', async () => {
    const res = await handler(jsonRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'rename_storage_file',
        arguments: { mutationId: validMutationId, fileId: 'conflict' },
      },
    }, { authorization: 'Bearer write' }))
    expect(await res.json()).toMatchObject({
      result: {
        isError: true,
        structuredContent: {
          ok: false,
          error: {
            code: 'version_conflict',
            message: 'Version mismatch',
            retryable: false,
            mutationId: validMutationId,
            current: { id: 'conflict', version: 2 },
          },
        },
      },
    })
  })

  it('returns HTTP 403 insufficient_scope only for opted-in tools and hides others as -32602', async () => {
    const stepUpRes = await handler(jsonRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'rename_storage_file',
        arguments: { mutationId: validMutationId, fileId: 'f1' },
      },
    }, {
      authorization: 'Bearer read',
      origin: 'https://bot.yunle.fun',
    }))
    expect(stepUpRes.status).toBe(403)
    expect(stepUpRes.headers.get('www-authenticate')).toContain('error="insufficient_scope"')
    expect(stepUpRes.headers.get('www-authenticate')).toContain('scope="storage:read storage:write"')
    expect(stepUpRes.headers.get('access-control-expose-headers')).toBe('WWW-Authenticate')

    const nonOptInRes = await handler(jsonRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'hidden_admin_tool', arguments: {} },
    }, { authorization: 'Bearer read' }))
    expect(nonOptInRes.status).toBe(200)
    expect(await nonOptInRes.json()).toMatchObject({ error: { code: -32602 } })

    const unknownRes = await handler(jsonRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'does_not_exist', arguments: {} },
    }, { authorization: 'Bearer read' }))
    expect(unknownRes.status).toBe(200)
    expect(await unknownRes.json()).toMatchObject({ error: { code: -32602 } })
  })
})
