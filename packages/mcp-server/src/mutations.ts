/** Standard machine-readable error codes for idempotent MCP mutation tools. */
export const MCP_MUTATION_ERROR_CODES = [
  'invalid_mutation_id',
  'mutation_reused',
  'version_conflict',
  'file_not_found',
  'file_already_deleted',
  'unsupported_file_kind',
  'invalid_file_name',
  'service_unavailable',
  'insufficient_scope',
] as const

/** Union of standard MCP mutation error codes. */
export type McpMutationErrorCode = (typeof MCP_MUTATION_ERROR_CODES)[number]

/**
 * JSON Schema `pattern` matching canonical UUIDv1–UUIDv8 strings (case-insensitive, RFC 9562 variant bits).
 * Use this pattern instead of `format: "uuid"` because {@link createMcpHttpHandler} intentionally restricts
 * its built-in JSON Schema subset.
 */
export const MUTATION_ID_PATTERN
  = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'

const MUTATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const NIL_UUID = '00000000-0000-0000-0000-000000000000'
const textEncoder = new TextEncoder()

/** Structured input passed to {@link computeMutationRequestHash}. */
export interface MutationRequestHashInput {
  protocolVersion: 'v1'
  toolName: string
  clientId: string
  argsWithoutMutationId: Record<string, unknown>
}

/** Options accepted by {@link McpToolDomainError}. */
export interface McpToolDomainErrorOptions {
  code: McpMutationErrorCode | string
  message: string
  retryable: boolean
  retryAfterMs?: number
  mutationId?: string
  details?: Record<string, unknown>
}

/** Structured domain error payload emitted inside `structuredContent` when `isError` is `true`. */
export interface StructuredToolErrorPayload {
  ok: false
  error: {
    code: string
    message: string
    retryable: boolean
    retryAfterMs?: number
    mutationId?: string
    [key: string]: unknown
  }
}

/**
 * Typed domain error thrown by MCP tool handlers when a structured machine-readable
 * failure envelope must be preserved across {@link createMcpHttpHandler}.
 */
export class McpToolDomainError extends Error {
  readonly code: McpMutationErrorCode | string
  readonly retryable: boolean
  readonly retryAfterMs?: number
  readonly mutationId?: string
  readonly details?: Record<string, unknown>

  constructor(options: McpToolDomainErrorOptions) {
    super(options.message)
    this.name = 'McpToolDomainError'
    this.code = options.code
    this.retryable = options.retryable
    if (options.retryAfterMs !== undefined)
      this.retryAfterMs = options.retryAfterMs
    if (options.mutationId !== undefined)
      this.mutationId = options.mutationId
    if (options.details !== undefined)
      this.details = options.details
  }
}

/**
 * Build the canonical `structuredContent` error payload for a {@link McpToolDomainError}.
 */
export function buildStructuredToolErrorPayload(error: McpToolDomainError): StructuredToolErrorPayload {
  return {
    ok: false,
    error: {
      ...(error.details ?? {}),
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      ...(error.mutationId !== undefined ? { mutationId: error.mutationId } : {}),
    },
  }
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertWellFormedUnicode(value: string, path: string): void {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next < 0xDC00 || next > 0xDFFF)
        throw new Error(`Invalid lone high surrogate at ${path}`)
      i += 1
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      throw new Error(`Invalid lone low surrogate at ${path}`)
    }
  }
}

function compareUtf16CodeUnits(left: string, right: string): number {
  if (left < right)
    return -1
  if (left > right)
    return 1
  return 0
}

function canonicalizeValue(value: unknown, path: string): string {
  if (value === null)
    return 'null'

  const type = typeof value
  if (type === 'boolean')
    return value ? 'true' : 'false'

  if (type === 'number') {
    if (!Number.isFinite(value))
      throw new Error(`Non-finite number is not allowed at ${path}`)
    // Stricter than RFC 8785: reject -0 explicitly to avoid JS/PostgreSQL numeric round-trip ambiguity.
    if (Object.is(value, -0))
      throw new Error(`Negative zero (-0) is not allowed at ${path}`)
    return JSON.stringify(value)
  }

  if (typeof value === 'string') {
    assertWellFormedUnicode(value, path)
    return JSON.stringify(value)
  }

  if (Array.isArray(value)) {
    const parts: string[] = []
    for (let i = 0; i < value.length; i += 1)
      parts.push(canonicalizeValue(value[i], `${path}[${i}]`))
    return `[${parts.join(',')}]`
  }

  if (isPlainJsonObject(value)) {
    const keys = Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort(compareUtf16CodeUnits)
    const parts: string[] = []
    for (const key of keys) {
      assertWellFormedUnicode(key, `${path}<key>`)
      parts.push(`${JSON.stringify(key)}:${canonicalizeValue(value[key], `${path}.${key}`)}`)
    }
    return `{${parts.join(',')}}`
  }

  throw new Error(`Unsupported value type "${type}" at ${path}`)
}

/**
 * Serialize a JSON value deterministically with UTF-16 code-unit sorted object keys.
 *
 * Omits `undefined` object properties, rejects non-finite numbers, rejects lone UTF-16 surrogates,
 * and rejects `-0` (stricter than RFC 8785 JCS to prevent cross-runtime numeric ambiguity).
 */
export function canonicalizeJson(value: unknown): string {
  return canonicalizeValue(value, '$')
}

/**
 * Validate and normalize a client- or server-supplied `mutationId` to lowercase UUID format.
 * Rejects the all-zero Nil UUID and non-UUID strings.
 */
export function normalizeMutationId(raw: unknown): string | null {
  if (typeof raw !== 'string')
    return null
  const trimmed = raw.trim()
  if (!MUTATION_ID_RE.test(trimmed))
    return null
  const lower = trimmed.toLowerCase()
  if (lower === NIL_UUID)
    return null
  return lower
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (let i = 0; i < bytes.length; i += 1)
    hex += bytes[i]!.toString(16).padStart(2, '0')
  return hex
}

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(input))
  return new Uint8Array(digest)
}

/**
 * Derive a deterministic lowercase RFC 9562 §5.5 UUIDv8 from a namespace and key using SHA-256.
 */
export async function deriveDeterministicMutationId(namespace: string, key: string): Promise<string> {
  assertWellFormedUnicode(namespace, 'namespace')
  assertWellFormedUnicode(key, 'key')
  const bytes = await sha256Bytes(`${namespace}:${key}`)
  // Stamp RFC 9562 UUIDv8 version (0b1000) and RFC variant (0b10xx).
  bytes[6] = (bytes[6]! & 0x0F) | 0x80
  bytes[8] = (bytes[8]! & 0x3F) | 0x80
  const hex = bytesToHex(bytes.subarray(0, 16))
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Compute the lowercase SHA-256 hex digest of a canonicalized v1 MCP mutation request envelope.
 */
export async function computeMutationRequestHash(input: MutationRequestHashInput): Promise<string> {
  const canonical = canonicalizeJson({
    protocolVersion: input.protocolVersion,
    toolName: input.toolName,
    clientId: input.clientId,
    argsWithoutMutationId: input.argsWithoutMutationId,
  })
  const digest = await sha256Bytes(canonical)
  return bytesToHex(digest)
}
