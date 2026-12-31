import {
  buildStructuredToolErrorPayload,
  McpToolDomainError,
  normalizeMutationId,
} from './mutations'

export * from './mutations'

/** MCP Streamable HTTP specification version supporting JSON-RPC batching. */
export const MCP_PROTOCOL_VERSION_2025_03_26 = '2025-03-26'

/** MCP Streamable HTTP specification version removing JSON-RPC batching. */
export const MCP_PROTOCOL_VERSION_2025_06_18 = '2025-06-18'

/** Protocol versions negotiated and accepted by {@link createMcpHttpHandler}. */
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  MCP_PROTOCOL_VERSION_2025_03_26,
  MCP_PROTOCOL_VERSION_2025_06_18,
] as const

/** Supported MCP protocol version union type. */
export type SupportedMcpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number]

/** Optional MCP tool behavior annotations exposed in `tools/list`. */
export interface McpToolAnnotations {
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

/** Structured result returned from an MCP tool handler. */
export interface McpToolCallOutput {
  /** Human-readable summary placed in `content[0].text` when `text` is omitted. */
  text?: string
  /** Structured JSON payload returned under `structuredContent`. */
  structuredContent?: Record<string, unknown>
  /** Explicit MCP content blocks override (defaults to a single text block). */
  content?: Array<{ type: 'text', text: string }>
  /** Mark tool execution as a domain error without failing the JSON-RPC envelope. */
  isError?: boolean
}

/** Execution context supplied to each registered MCP tool handler. */
export interface McpToolContext<TPrincipal = unknown> {
  request: Request
  principal: TPrincipal
  scopes: readonly string[]
}

/** Declarative tool definition accepted by {@link createMcpHttpHandler}. */
export interface McpToolDefinition<TPrincipal = unknown> {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  annotations?: McpToolAnnotations
  /** Optional OAuth scopes required to discover and execute this tool. */
  requiredScopes?: readonly string[]
  /** Opt in to cross-checking an HTTP `Idempotency-Key` header against `arguments.mutationId`. */
  supportsMutationId?: boolean
  /**
   * Opt in to returning HTTP 403 with an RFC 6750 `WWW-Authenticate: Bearer error="insufficient_scope"`
   * challenge when an authenticated caller invokes this tool without `requiredScopes`.
   */
  stepUpOnInsufficientScope?: boolean
  handler: (
    args: Record<string, unknown>,
    context: McpToolContext<TPrincipal>,
  ) => Promise<McpToolCallOutput> | McpToolCallOutput
}

/** Result returned by an optional request authenticator before JSON-RPC dispatch. */
export type McpAuthOutcome<TPrincipal = unknown>
  = | {
    ok: true
    principal: TPrincipal
    scopes?: readonly string[]
  }
  | {
    ok: false
    status: 401 | 403 | 503
    error: string
    message: string
    wwwAuthenticate?: string
  }

/** Configuration options for {@link createMcpHttpHandler}. */
export interface McpHttpHandlerOptions<TPrincipal = unknown> {
  serverName: string
  serverVersion: string
  tools: readonly McpToolDefinition<TPrincipal>[]
  /** Optional allowlist of browser `Origin` headers; disallowed origins receive HTTP 403. */
  allowedOrigins?: readonly string[]
  /** Maximum accepted HTTP request body size in bytes (defaults to 65,536). */
  maxBodyBytes?: number
  /** Default protocol version returned during `initialize` negotiation. */
  defaultProtocolVersion?: SupportedMcpProtocolVersion
  /** Allow JSON-RPC batch arrays when `MCP-Protocol-Version` is not `2025-06-18` (defaults to `true`). */
  allowBatch?: boolean
  /** Optional request authentication hook executed prior to any MCP method dispatch. */
  authenticate?: (request: Request) => Promise<McpAuthOutcome<TPrincipal>> | McpAuthOutcome<TPrincipal>
  /** Optional sanitizer for unexpected exceptions thrown by tool handlers. */
  formatToolError?: (error: unknown, toolName: string) => string
  /** Optional builder for RFC 6750 `insufficient_scope` HTTP 403 challenges on opted-in tools. */
  formatInsufficientScopeChallenge?: (input: {
    toolName: string
    requiredScopes: readonly string[]
    grantedScopes: readonly string[]
  }) => { message?: string, wwwAuthenticate: string } | null
}

interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: Record<string, unknown>
}

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: {
    code: number
    message: string
    data?: unknown
  }
}

const DEFAULT_MAX_BODY_BYTES = 65_536
const DEFAULT_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}
const textDecoder = new TextDecoder('utf-8')

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function acceptsJsonResponse(acceptHeader: string | null): boolean {
  if (!acceptHeader || !acceptHeader.trim())
    return true
  let bestSpecificity = -1
  let bestQ = 0
  for (const rawEntry of acceptHeader.split(',')) {
    const [rawMedia, ...params] = rawEntry.split(';')
    const media = rawMedia?.trim().toLowerCase() ?? ''
    let specificity = -1
    if (media === 'application/json')
      specificity = 3
    else if (media === 'application/*')
      specificity = 2
    else if (media === '*/*')
      specificity = 1
    if (specificity < 0)
      continue

    let q = 1
    let validQ = true
    for (const param of params) {
      const [key, value] = param.split('=', 2)
      if (key?.trim().toLowerCase() === 'q') {
        const parsed = Number(value?.trim())
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1)
          validQ = false
        else
          q = parsed
      }
    }
    if (!validQ)
      continue

    if (specificity > bestSpecificity || (specificity === bestSpecificity && q > bestQ)) {
      bestSpecificity = specificity
      bestQ = q
    }
  }
  return bestSpecificity >= 0 && bestQ > 0
}

function buildCorsHeaders(origin: string | null): Record<string, string> {
  if (!origin)
    return {}
  return {
    'access-control-allow-origin': origin,
    'vary': 'Origin',
  }
}

function sendJson(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(body, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  })
}

function concatBytes(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

type BoundedBodyResult
  = | { ok: true, bytes: Uint8Array }
    | { ok: false, reason: 'too_large' | 'read_error' }

async function readBoundedBody(request: Request, maxBytes: number): Promise<BoundedBodyResult> {
  const rawLength = request.headers.get('content-length')
  if (rawLength !== null) {
    const parsedLength = Number(rawLength)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes)
      return { ok: false, reason: 'too_large' }
  }
  if (!request.body)
    return { ok: true, bytes: new Uint8Array(0) }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      total += value.byteLength
      if (total > maxBytes) {
        // Do not await cancellation: teed/cloned Request streams stay pending until sibling branches drain.
        void reader.cancel().catch(() => {})
        return { ok: false, reason: 'too_large' }
      }
      chunks.push(value)
    }
  }
  catch {
    return { ok: false, reason: 'read_error' }
  }
  return { ok: true, bytes: concatBytes(chunks, total) }
}

function hasRequiredScopes(
  granted: readonly string[] | undefined,
  required: readonly string[] | undefined,
): boolean {
  if (!required || required.length === 0)
    return true
  if (!granted || granted.length === 0)
    return false
  const grantedSet = new Set(granted)
  return required.every(scope => grantedSet.has(scope))
}

function matchesJsonType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'object':
      return isPlainObject(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return true
  }
}

const SUPPORTED_JSON_SCHEMA_KEYWORDS = new Set([
  '$schema',
  'title',
  'description',
  'default',
  'examples',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'enum',
  'const',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'items',
  'minItems',
  'maxItems',
])

function assertSupportedJsonSchema(schema: Record<string, unknown>, path: string): void {
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_JSON_SCHEMA_KEYWORDS.has(key))
      throw new Error(`Unsupported JSON Schema keyword "${key}" at ${path}`)
  }
  if (typeof schema.pattern === 'string') {
    // Fail loudly at registration time if a tool advertises an invalid regex pattern.
    void new RegExp(schema.pattern)
  }
  if (isPlainObject(schema.properties)) {
    for (const [propKey, propSchema] of Object.entries(schema.properties)) {
      if (isPlainObject(propSchema))
        assertSupportedJsonSchema(propSchema, `${path}.properties.${propKey}`)
    }
  }
  if (isPlainObject(schema.items))
    assertSupportedJsonSchema(schema.items, `${path}.items`)
  if (isPlainObject(schema.additionalProperties))
    assertSupportedJsonSchema(schema.additionalProperties, `${path}.additionalProperties`)
}

function jsonValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right))
    return true
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length)
      return false
    for (let i = 0; i < left.length; i += 1) {
      if (!jsonValuesEqual(left[i], right[i]))
        return false
    }
    return true
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length)
      return false
    for (const key of leftKeys) {
      if (!Object.hasOwn(right, key) || !jsonValuesEqual(left[key], right[key]))
        return false
    }
    return true
  }
  return false
}

function codePointLength(value: string): number {
  let count = 0
  for (const _ of value)
    count += 1
  return count
}

function validateAgainstJsonSchema(value: unknown, schema: Record<string, unknown>, path: string): string | null {
  if (Object.hasOwn(schema, 'const') && !jsonValuesEqual(value, schema.const))
    return `${path} does not match constant value`

  if (Array.isArray(schema.enum) && !schema.enum.some(entry => jsonValuesEqual(value, entry)))
    return `${path} must be one of the allowed enum values`

  if (typeof schema.type === 'string') {
    if (!matchesJsonType(value, schema.type))
      return `${path} must be of type ${schema.type}`
  }
  else if (Array.isArray(schema.type)) {
    const types = schema.type.filter((t): t is string => typeof t === 'string')
    if (types.length > 0 && !types.some(t => matchesJsonType(value, t)))
      return `${path} must match one of types ${types.join('|')}`
  }

  if (typeof value === 'string') {
    const length = codePointLength(value)
    if (typeof schema.minLength === 'number' && length < schema.minLength)
      return `${path} length must be >= ${schema.minLength}`
    if (typeof schema.maxLength === 'number' && length > schema.maxLength)
      return `${path} length must be <= ${schema.maxLength}`
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value))
      return `${path} does not match pattern ${schema.pattern}`
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof schema.minimum === 'number' && value < schema.minimum)
      return `${path} must be >= ${schema.minimum}`
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum)
      return `${path} must be > ${schema.exclusiveMinimum}`
    if (typeof schema.maximum === 'number' && value > schema.maximum)
      return `${path} must be <= ${schema.maximum}`
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum)
      return `${path} must be < ${schema.exclusiveMaximum}`
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems)
      return `${path} must have at least ${schema.minItems} items`
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems)
      return `${path} must have at most ${schema.maxItems} items`
    if (isPlainObject(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        const err = validateAgainstJsonSchema(value[i], schema.items, `${path}[${i}]`)
        if (err)
          return err
      }
    }
  }

  if (isPlainObject(value)) {
    const props = isPlainObject(schema.properties) ? schema.properties : undefined
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === 'string' && !Object.hasOwn(value, reqKey))
          return `${path}.${reqKey} is required`
      }
    }
    if (props) {
      for (const [key, propSchema] of Object.entries(props)) {
        if (Object.hasOwn(value, key) && isPlainObject(propSchema)) {
          const err = validateAgainstJsonSchema(value[key], propSchema, `${path}.${key}`)
          if (err)
            return err
        }
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!props || !Object.hasOwn(props, key))
          return `${path}.${key} is not allowed`
      }
    }
    else if (isPlainObject(schema.additionalProperties)) {
      for (const key of Object.keys(value)) {
        if (!props || !Object.hasOwn(props, key)) {
          const err = validateAgainstJsonSchema(value[key], schema.additionalProperties, `${path}.${key}`)
          if (err)
            return err
        }
      }
    }
  }

  return null
}

function serializeToolDescriptor<TPrincipal>(tool: McpToolDefinition<TPrincipal>) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema ?? DEFAULT_INPUT_SCHEMA,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  }
}

function normalizeJsonRpcId(raw: unknown): { valid: true, hasId: boolean, id: string | number | null } | { valid: false } {
  if (raw === undefined)
    return { valid: true, hasId: false, id: null }
  if (typeof raw === 'string' || (typeof raw === 'number' && Number.isSafeInteger(raw)))
    return { valid: true, hasId: true, id: raw }
  return { valid: false }
}

function rpcError(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message },
  }
}

function defaultFormatToolError(error: unknown, toolName: string): string {
  if (error instanceof Error && error.message.trim())
    return error.message.trim().slice(0, 300)
  return `Tool "${toolName}" failed.`
}

/**
 * Create a framework-agnostic stateless Streamable HTTP MCP handler operating strictly on
 * Web Standard `Request` / `Response` objects (zero Node.js built-in imports).
 *
 * Compatible with MCP `2025-03-26` (batching permitted unless `allowBatch: false`) and
 * `2025-06-18` (single JSON-RPC message only, structured content output).
 */
export function createMcpHttpHandler(
  options: Omit<McpHttpHandlerOptions<undefined>, 'authenticate'> & { authenticate?: undefined },
): (request: Request) => Promise<Response>
export function createMcpHttpHandler<TPrincipal>(
  options: McpHttpHandlerOptions<TPrincipal> & {
    authenticate: (request: Request) => Promise<McpAuthOutcome<TPrincipal>> | McpAuthOutcome<TPrincipal>
  },
): (request: Request) => Promise<Response>
export function createMcpHttpHandler<TPrincipal = unknown>(
  options: McpHttpHandlerOptions<TPrincipal>,
): (request: Request) => Promise<Response> {
  const allowedOriginSet = new Set(options.allowedOrigins ?? [])
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const defaultProtocolVersion = options.defaultProtocolVersion ?? MCP_PROTOCOL_VERSION_2025_03_26
  const allowBatch = options.allowBatch ?? true
  const formatToolError = options.formatToolError ?? defaultFormatToolError
  const toolsByName = new Map<string, McpToolDefinition<TPrincipal>>()
  for (const tool of options.tools) {
    if (toolsByName.has(tool.name))
      throw new Error(`Duplicate MCP tool name: ${tool.name}`)
    if (tool.inputSchema)
      assertSupportedJsonSchema(tool.inputSchema, `${tool.name}.inputSchema`)
    if (tool.outputSchema)
      assertSupportedJsonSchema(tool.outputSchema, `${tool.name}.outputSchema`)
    toolsByName.set(tool.name, tool)
  }

  async function dispatchSingle(
    rawMessage: unknown,
    request: Request,
    principal: TPrincipal,
    scopes: readonly string[] | undefined,
    isAuthenticated: boolean,
    isBatch: boolean,
    corsHeaders: Record<string, string>,
    corsOrigin: string | null,
  ): Promise<{ kind: 'none' } | { kind: 'rpc', response: JsonRpcResponse } | { kind: 'http', response: Response }> {
    const rpc = (response: JsonRpcResponse) => ({ kind: 'rpc' as const, response })
    if (
      isPlainObject(rawMessage)
      && rawMessage.jsonrpc === '2.0'
      && !Object.hasOwn(rawMessage, 'method')
      && Object.hasOwn(rawMessage, 'id')
      && (Object.hasOwn(rawMessage, 'result') !== Object.hasOwn(rawMessage, 'error'))
    ) {
      // Accept valid incoming JSON-RPC responses with HTTP 202 empty body per Streamable HTTP.
      return { kind: 'none' }
    }
    if (!isPlainObject(rawMessage) || rawMessage.jsonrpc !== '2.0' || typeof rawMessage.method !== 'string' || !rawMessage.method) {
      const idCheck = isPlainObject(rawMessage) ? normalizeJsonRpcId(rawMessage.id) : { valid: false as const }
      return rpc(rpcError(idCheck.valid ? idCheck.id : null, -32600, 'Invalid Request'))
    }
    const idCheck = normalizeJsonRpcId(rawMessage.id)
    if (!idCheck.valid)
      return rpc(rpcError(null, -32600, 'Invalid Request: id must be a string or integer'))

    const msg = rawMessage as unknown as JsonRpcRequest
    const isNotification = !idCheck.hasId
    if (msg.params !== undefined && !isPlainObject(msg.params))
      return isNotification ? { kind: 'none' } : rpc(rpcError(idCheck.id, -32602, 'Invalid params'))

    const params = msg.params ?? {}

    if (isNotification && msg.method.startsWith('notifications/'))
      return { kind: 'none' }

    switch (msg.method) {
      case 'initialize': {
        if (isNotification)
          return { kind: 'none' }
        const requestedVersion = typeof params.protocolVersion === 'string'
          ? params.protocolVersion
          : undefined
        const protocolVersion = requestedVersion && (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requestedVersion)
          ? requestedVersion
          : defaultProtocolVersion
        return rpc({
          jsonrpc: '2.0',
          id: idCheck.id,
          result: {
            protocolVersion,
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: options.serverName,
              version: options.serverVersion,
            },
          },
        })
      }
      case 'ping':
        return isNotification ? { kind: 'none' } : rpc({ jsonrpc: '2.0', id: idCheck.id, result: {} })
      case 'tools/list': {
        if (isNotification)
          return { kind: 'none' }
        const visible = options.tools.filter(tool => hasRequiredScopes(scopes, tool.requiredScopes))
        return rpc({
          jsonrpc: '2.0',
          id: idCheck.id,
          result: {
            tools: visible.map(serializeToolDescriptor),
          },
        })
      }
      case 'tools/call': {
        if (isNotification)
          return { kind: 'none' }
        const name = typeof params.name === 'string' ? params.name.trim() : ''
        if (!name)
          return rpc(rpcError(idCheck.id, -32602, 'Missing tool name'))
        if (params.arguments !== undefined && !isPlainObject(params.arguments))
          return rpc(rpcError(idCheck.id, -32602, 'Tool arguments must be an object'))
        const tool = toolsByName.get(name)
        if (!tool)
          return rpc(rpcError(idCheck.id, -32602, `Unknown or unauthorized tool: ${name}`))
        if (!hasRequiredScopes(scopes, tool.requiredScopes)) {
          if (
            !isBatch
            && isAuthenticated
            && tool.stepUpOnInsufficientScope === true
            && options.formatInsufficientScopeChallenge
          ) {
            const challenge = options.formatInsufficientScopeChallenge({
              toolName: tool.name,
              requiredScopes: tool.requiredScopes ?? [],
              grantedScopes: scopes ?? [],
            })
            if (challenge) {
              const extraHeaders: Record<string, string> = {
                ...corsHeaders,
                'www-authenticate': challenge.wwwAuthenticate,
              }
              if (corsOrigin)
                extraHeaders['access-control-expose-headers'] = 'WWW-Authenticate'
              return {
                kind: 'http',
                response: sendJson(403, {
                  error: 'insufficient_scope',
                  message: challenge.message ?? 'Insufficient scope to execute this tool.',
                }, extraHeaders),
              }
            }
          }
          return rpc(rpcError(idCheck.id, -32602, `Unknown or unauthorized tool: ${name}`))
        }
        const args = (params.arguments as Record<string, unknown> | undefined) ?? {}
        const effectiveInputSchema = tool.inputSchema ?? DEFAULT_INPUT_SCHEMA
        const inputError = validateAgainstJsonSchema(args, effectiveInputSchema, 'arguments')
        if (inputError)
          return rpc(rpcError(idCheck.id, -32602, `Invalid tool arguments: ${inputError}`))
        if (tool.supportsMutationId) {
          const headerKey = request.headers.get('idempotency-key')
          if (headerKey !== null) {
            const normalizedHeader = normalizeMutationId(headerKey)
            const normalizedArg = normalizeMutationId(args.mutationId)
            if (!normalizedHeader || !normalizedArg || normalizedHeader !== normalizedArg)
              return rpc(rpcError(idCheck.id, -32602, 'Invalid tool arguments: Idempotency-Key header does not match arguments.mutationId'))
          }
        }
        try {
          const output = await tool.handler(args, {
            request,
            principal,
            scopes: scopes ?? [],
          })
          const content = output.content && output.content.length > 0
            ? output.content
            : [{
                type: 'text' as const,
                text: output.text ?? (output.structuredContent ? JSON.stringify(output.structuredContent) : ''),
              }]
          const resultPayload = {
            content,
            ...(output.structuredContent !== undefined ? { structuredContent: output.structuredContent } : {}),
            ...(output.isError ? { isError: true } : {}),
          }
          // Normalize to wire JSON inside the tool boundary before validating structuredContent against outputSchema.
          const serializedResult = JSON.parse(JSON.stringify(resultPayload)) as typeof resultPayload
          if (!output.isError && tool.outputSchema) {
            if (!isPlainObject(serializedResult.structuredContent))
              throw new Error(`Tool "${name}" did not return structuredContent matching its declared outputSchema.`)
            const outputError = validateAgainstJsonSchema(serializedResult.structuredContent, tool.outputSchema, 'structuredContent')
            if (outputError)
              throw new Error(`Tool "${name}" returned invalid structuredContent: ${outputError}`)
          }
          return rpc({
            jsonrpc: '2.0',
            id: idCheck.id,
            result: serializedResult,
          })
        }
        catch (error) {
          if (error instanceof McpToolDomainError) {
            const structured = buildStructuredToolErrorPayload(error)
            const serializedError = JSON.parse(JSON.stringify(structured)) as Record<string, unknown>
            return rpc({
              jsonrpc: '2.0',
              id: idCheck.id,
              result: {
                content: [
                  { type: 'text', text: error.message },
                  { type: 'text', text: JSON.stringify(serializedError) },
                ],
                structuredContent: serializedError,
                isError: true,
              },
            })
          }
          return rpc({
            jsonrpc: '2.0',
            id: idCheck.id,
            result: {
              content: [{ type: 'text', text: formatToolError(error, name) }],
              isError: true,
            },
          })
        }
      }
      default:
        return isNotification ? { kind: 'none' } : rpc(rpcError(idCheck.id, -32601, `Method not found: ${msg.method}`))
    }
  }

  return async (request: Request): Promise<Response> => {
    const originHeader = request.headers.get('origin')
    const corsOrigin = originHeader && allowedOriginSet.has(originHeader) ? originHeader : null
    if (originHeader && !corsOrigin)
      return sendJson(403, { error: 'Origin not allowed' }, { vary: 'Origin' })
    const corsHeaders = buildCorsHeaders(corsOrigin)

    if (request.method === 'OPTIONS') {
      if (!corsOrigin)
        return sendJson(405, { error: 'Method not allowed' }, { allow: 'POST' })
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders,
          'cache-control': 'no-store',
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Idempotency-Key',
          'access-control-expose-headers': 'WWW-Authenticate',
          'access-control-max-age': '600',
        },
      })
    }

    if (request.method !== 'POST')
      return sendJson(405, { error: 'MCP endpoint requires POST' }, { ...corsHeaders, allow: 'POST' })

    const rawContentType = request.headers.get('content-type')
    const mediaType = rawContentType?.split(';', 1)[0]?.trim().toLowerCase()
    if (mediaType !== 'application/json')
      return sendJson(415, { error: 'Content-Type must be application/json' }, corsHeaders)

    const acceptHeader = request.headers.get('accept')
    if (!acceptsJsonResponse(acceptHeader))
      return sendJson(406, { error: 'Accept header must permit application/json' }, corsHeaders)

    const protocolVersionHeader = request.headers.get('mcp-protocol-version')?.trim()
    if (protocolVersionHeader && !(SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(protocolVersionHeader))
      return sendJson(400, { error: `Unsupported MCP-Protocol-Version: ${protocolVersionHeader}` }, corsHeaders)

    const rawBodyResult = await readBoundedBody(request, maxBodyBytes)
    if (!rawBodyResult.ok) {
      return rawBodyResult.reason === 'too_large'
        ? sendJson(413, { error: 'Request body too large' }, corsHeaders)
        : sendJson(400, { error: 'Failed to read request body' }, corsHeaders)
    }
    const rawBody = rawBodyResult.bytes

    const authRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: new Uint8Array(rawBody),
    })

    let principal: TPrincipal = undefined as TPrincipal
    let scopes: readonly string[] | undefined
    if (options.authenticate) {
      const auth = await options.authenticate(authRequest)
      if (!auth.ok) {
        const extraHeaders: Record<string, string> = { ...corsHeaders }
        if (auth.wwwAuthenticate) {
          extraHeaders['www-authenticate'] = auth.wwwAuthenticate
          if (corsOrigin)
            extraHeaders['access-control-expose-headers'] = 'WWW-Authenticate'
        }
        return sendJson(auth.status, { error: auth.error, message: auth.message }, extraHeaders)
      }
      principal = auth.principal
      scopes = auth.scopes
    }

    let payload: unknown
    try {
      payload = JSON.parse(textDecoder.decode(rawBody))
    }
    catch {
      return sendJson(400, rpcError(null, -32700, 'Parse error'), corsHeaders)
    }

    if (Array.isArray(payload)) {
      if (!allowBatch || protocolVersionHeader === MCP_PROTOCOL_VERSION_2025_06_18)
        return sendJson(400, rpcError(null, -32600, 'Batch requests are not supported'), corsHeaders)
      if (payload.length === 0)
        return sendJson(400, rpcError(null, -32600, 'Empty batch request'), corsHeaders)

      const hasIdempotencyHeader = request.headers.get('idempotency-key') !== null
      let toolCallCount = 0
      const seenIds = new Set<string>()
      for (const item of payload) {
        if (!isPlainObject(item))
          continue
        if (item.method === 'initialize')
          return sendJson(400, rpcError(null, -32600, 'initialize cannot be sent in a batch'), corsHeaders)
        if (item.method === 'tools/call') {
          toolCallCount += 1
          const callName = isPlainObject(item.params) && typeof item.params.name === 'string'
            ? item.params.name.trim()
            : ''
          const targetTool = callName ? toolsByName.get(callName) : undefined
          if (hasIdempotencyHeader && (targetTool?.supportsMutationId || toolCallCount > 1))
            return sendJson(400, rpcError(null, -32600, 'Idempotency-Key cannot be used with batched mutation or multiple tool calls'), corsHeaders)
        }
        const idCheck = normalizeJsonRpcId(item.id)
        if (idCheck.valid && idCheck.hasId && idCheck.id !== null) {
          const typedKey = `${typeof idCheck.id}:${String(idCheck.id)}`
          if (seenIds.has(typedKey))
            return sendJson(400, rpcError(null, -32600, 'Duplicate id in batch request'), corsHeaders)
          seenIds.add(typedKey)
        }
      }

      const responses: JsonRpcResponse[] = []
      for (const item of payload) {
        const dispatched = await dispatchSingle(item, request, principal, scopes, Boolean(options.authenticate), true, corsHeaders, corsOrigin)
        if (dispatched.kind === 'rpc')
          responses.push(dispatched.response)
      }
      if (responses.length === 0)
        return new Response(null, { status: 202, headers: { 'cache-control': 'no-store', ...corsHeaders } })
      return sendJson(200, responses, corsHeaders)
    }

    const single = await dispatchSingle(payload, request, principal, scopes, Boolean(options.authenticate), false, corsHeaders, corsOrigin)
    if (single.kind === 'http')
      return single.response
    if (single.kind === 'none')
      return new Response(null, { status: 202, headers: { 'cache-control': 'no-store', ...corsHeaders } })
    return sendJson(200, single.response, corsHeaders)
  }
}
