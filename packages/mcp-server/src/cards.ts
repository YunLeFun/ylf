import type { McpToolCallOutput } from './index'

/** Current wire version for declarative `structuredContent.yunleCard` payloads. */
export const YUNLE_CARD_SCHEMA_VERSION = 1

/** Supported semantic card templates aligned with Bot's `mcp-card-adapter`. */
export const YUNLE_CARD_TEMPLATES = [
  'summary',
  'metric',
  'list',
  'confirmation',
  'receipt',
  'form',
] as const

/** Supported semantic card tones. */
export const YUNLE_CARD_TONES = [
  'neutral',
  'info',
  'success',
  'warning',
  'accent',
] as const

/** Card template union type. */
export type YunleCardTemplate = (typeof YUNLE_CARD_TEMPLATES)[number]

/** Card tone union type. */
export type YunleCardTone = (typeof YUNLE_CARD_TONES)[number]

/** Structured row entry inside `list`, `summary`, `confirmation`, or `receipt` cards. */
export interface YunleCardListItem {
  text: string
  detail?: string
  badge?: string
}

/** KPI entry inside a `metric` card. */
export interface YunleCardMetricItem {
  label: string
  value: string
  tone?: YunleCardTone
}

/** Progress bar payload inside a `metric` card. */
export interface YunleCardProgress {
  label: string
  value: number
  valueLabel?: string
  tone?: YunleCardTone
}

/** Client-side link/copy/prompt button descriptor inside a `yunleCard`. */
export type YunleCardLinkAction
  = | { kind: 'url', label: string, url: string, style?: 'primary' | 'secondary' }
    | { kind: 'copy', label: string, text: string, style?: 'primary' | 'secondary' }
    | { kind: 'prompt', label: string, prompt: string, style?: 'primary' | 'secondary' }

/**
 * Unsigned follow-up MCP tool button request.
 * Bot verifies ownership against the plugin's allowed tools and signs the opaque `actionRef` server-side.
 */
export interface YunleCardServerActionRequest {
  actionId?: string
  label: string
  toolName: string
  args?: Record<string, unknown>
  style?: 'primary' | 'secondary'
  confirmText?: string
}

/** Lightweight declarative form field inside a `form` card. */
export interface YunleCardFormField {
  name: string
  label: string
  kind: 'text' | 'select' | 'toggle'
  placeholder?: string
  required?: boolean
  defaultValue?: string
  defaultChecked?: boolean
  options?: Array<{ label: string, value: string }>
}

/** Common fields shared across all `yunleCard` templates. */
export interface YunleCardBase {
  schemaVersion: typeof YUNLE_CARD_SCHEMA_VERSION
  template: YunleCardTemplate
  title: string
  subtitle?: string
  badge?: string
  tone?: YunleCardTone
  summary?: string
  fallbackText?: string
  actionUrl?: string
  actionLabel?: string
  links?: YunleCardLinkAction[]
  serverActions?: YunleCardServerActionRequest[]
}

/** Complete `yunleCard` payload emitted under `structuredContent.yunleCard`. */
export interface YunleCardPayload extends YunleCardBase {
  items?: YunleCardListItem[]
  metrics?: YunleCardMetricItem[]
  progress?: YunleCardProgress
  form?: {
    formId: string
    title?: string
    toolName: string
    fields: YunleCardFormField[]
    submitLabel?: string
    staticArgs?: Record<string, unknown>
  }
}

/** Common builder input options. */
export type YunleCardBaseInput = Omit<YunleCardBase, 'schemaVersion' | 'template'>

/** Validate that a card URL uses `https://` with a non-empty hostname. */
export function isSafeCardHttpsUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!/^https:\/\//i.test(trimmed))
    return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' && parsed.hostname.length > 0
  }
  catch {
    return false
  }
}

function clampString(value: string | undefined, maxLength: number): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  if (!trimmed)
    return undefined
  return Array.from(trimmed).slice(0, maxLength).join('')
}

const MAX_CARD_URL_LENGTH = 2000
const MAX_TOOL_NAME_LENGTH = 120
const MAX_ACTION_ID_LENGTH = 64
const MAX_FORM_ID_LENGTH = 64

function sanitizeIdentifier(value: string | undefined, maxLength: number): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength)
    return undefined
  return trimmed
}

function sanitizeSafeHttpsUrl(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_CARD_URL_LENGTH || !isSafeCardHttpsUrl(trimmed))
    return undefined
  return trimmed
}

function sanitizeLinks(links: readonly YunleCardLinkAction[] | undefined): YunleCardLinkAction[] | undefined {
  if (!links || links.length === 0)
    return undefined
  const safe: YunleCardLinkAction[] = []
  for (const link of links.slice(0, 4)) {
    const label = clampString(link.label, 40)
    if (!label)
      continue
    if (link.kind === 'url') {
      const safeUrl = sanitizeSafeHttpsUrl(link.url)
      if (safeUrl)
        safe.push({ kind: 'url', label, url: safeUrl, ...(link.style ? { style: link.style } : {}) })
    }
    else if (link.kind === 'copy') {
      const text = clampString(link.text, 1000)
      if (text)
        safe.push({ kind: 'copy', label, text, ...(link.style ? { style: link.style } : {}) })
    }
    else if (link.kind === 'prompt') {
      const prompt = clampString(link.prompt, 300)
      if (prompt)
        safe.push({ kind: 'prompt', label, prompt, ...(link.style ? { style: link.style } : {}) })
    }
  }
  return safe.length > 0 ? safe : undefined
}

function sanitizeServerActions(
  actions: readonly YunleCardServerActionRequest[] | undefined,
): YunleCardServerActionRequest[] | undefined {
  if (!actions || actions.length === 0)
    return undefined
  const safe: YunleCardServerActionRequest[] = []
  for (const action of actions.slice(0, 3)) {
    const label = clampString(action.label, 40)
    const toolName = sanitizeIdentifier(action.toolName, MAX_TOOL_NAME_LENGTH)
    if (!label || !toolName)
      continue
    const actionId = sanitizeIdentifier(action.actionId, MAX_ACTION_ID_LENGTH)
    safe.push({
      ...(actionId ? { actionId } : {}),
      label,
      toolName,
      ...(action.args ? { args: action.args } : {}),
      ...(action.style ? { style: action.style } : {}),
      ...(clampString(action.confirmText, 160) ? { confirmText: clampString(action.confirmText, 160) } : {}),
    })
  }
  return safe.length > 0 ? safe : undefined
}

function sanitizeItems(items: readonly YunleCardListItem[] | undefined): YunleCardListItem[] | undefined {
  if (!items || items.length === 0)
    return undefined
  const safe: YunleCardListItem[] = []
  for (const item of items.slice(0, 12)) {
    const text = clampString(item.text, 160)
    if (!text)
      continue
    safe.push({
      text,
      ...(clampString(item.detail, 120) ? { detail: clampString(item.detail, 120) } : {}),
      ...(clampString(item.badge, 32) ? { badge: clampString(item.badge, 32) } : {}),
    })
  }
  return safe.length > 0 ? safe : undefined
}

function buildBase(template: YunleCardTemplate, input: YunleCardBaseInput): YunleCardBase {
  const title = clampString(input.title, 120)
  if (!title)
    throw new Error('yunleCard title must be a non-empty string')
  const actionUrl = sanitizeSafeHttpsUrl(input.actionUrl)
  const links = sanitizeLinks(input.links)
  const serverActions = sanitizeServerActions(input.serverActions)
  return {
    schemaVersion: YUNLE_CARD_SCHEMA_VERSION,
    template,
    title,
    ...(clampString(input.subtitle, 160) ? { subtitle: clampString(input.subtitle, 160) } : {}),
    ...(clampString(input.badge, 32) ? { badge: clampString(input.badge, 32) } : {}),
    ...(input.tone ? { tone: input.tone } : {}),
    ...(clampString(input.summary, 300) ? { summary: clampString(input.summary, 300) } : {}),
    ...(clampString(input.fallbackText, 400) ? { fallbackText: clampString(input.fallbackText, 400) } : {}),
    ...(actionUrl ? { actionUrl } : {}),
    ...(actionUrl && clampString(input.actionLabel, 40) ? { actionLabel: clampString(input.actionLabel, 40) } : {}),
    ...(links ? { links } : {}),
    ...(serverActions ? { serverActions } : {}),
  }
}

/** Build a `summary` card payload. */
export function createSummaryYunleCard(
  input: YunleCardBaseInput & { items?: readonly YunleCardListItem[] },
): YunleCardPayload {
  const items = sanitizeItems(input.items)
  return {
    ...buildBase('summary', input),
    ...(items ? { items } : {}),
  }
}

/** Build a `metric` card payload with bounded KPIs and optional progress bar. */
export function createMetricYunleCard(
  input: YunleCardBaseInput & {
    metrics?: readonly YunleCardMetricItem[]
    progress?: YunleCardProgress
  },
): YunleCardPayload {
  const metrics = input.metrics?.slice(0, 8)
    .map(m => ({
      label: clampString(m.label, 40) ?? '',
      value: clampString(m.value, 60) ?? '',
      ...(m.tone ? { tone: m.tone } : {}),
    }))
    .filter(m => m.label && m.value)
  const progressLabel = clampString(input.progress?.label, 60)
  const progress = progressLabel && typeof input.progress?.value === 'number' && Number.isFinite(input.progress.value)
    ? {
        label: progressLabel,
        value: Math.min(100, Math.max(0, input.progress.value)),
        ...(clampString(input.progress.valueLabel, 40) ? { valueLabel: clampString(input.progress.valueLabel, 40) } : {}),
        ...(input.progress.tone ? { tone: input.progress.tone } : {}),
      }
    : undefined
  return {
    ...buildBase('metric', input),
    ...(metrics && metrics.length > 0 ? { metrics } : {}),
    ...(progress ? { progress } : {}),
  }
}

/** Build a `list` card payload with up to 12 structured rows. */
export function createListYunleCard(
  input: YunleCardBaseInput & { items: readonly YunleCardListItem[] },
): YunleCardPayload {
  const items = sanitizeItems(input.items)
  return {
    ...buildBase('list', input),
    items: items ?? [],
  }
}

/** Build a `confirmation` card payload (actions stay unsigned until Bot signs them). */
export function createConfirmationYunleCard(
  input: YunleCardBaseInput & { items?: readonly YunleCardListItem[] },
): YunleCardPayload {
  const items = sanitizeItems(input.items)
  return {
    ...buildBase('confirmation', input),
    ...(items ? { items } : {}),
  }
}

/** Build a `receipt` card payload. */
export function createReceiptYunleCard(
  input: YunleCardBaseInput & { items?: readonly YunleCardListItem[] },
): YunleCardPayload {
  const items = sanitizeItems(input.items)
  return {
    ...buildBase('receipt', input),
    ...(items ? { items } : {}),
  }
}

/** Build a `form` card payload with up to 6 lightweight fields. */
export function createFormYunleCard(
  input: YunleCardBaseInput & {
    form: {
      formId: string
      title?: string
      toolName: string
      fields: readonly YunleCardFormField[]
      submitLabel?: string
      staticArgs?: Record<string, unknown>
    }
  },
): YunleCardPayload {
  const formId = sanitizeIdentifier(input.form.formId, MAX_FORM_ID_LENGTH)
  const toolName = sanitizeIdentifier(input.form.toolName, MAX_TOOL_NAME_LENGTH)
  const fields = input.form.fields.slice(0, 6)
  if (!formId || !toolName || fields.length === 0)
    throw new Error('yunleCard form requires valid formId (<=64), toolName (<=120), and at least one field')
  return {
    ...buildBase('form', input),
    form: {
      formId,
      toolName,
      fields: [...fields],
      ...(clampString(input.form.title, 60) ? { title: clampString(input.form.title, 60) } : {}),
      ...(clampString(input.form.submitLabel, 32) ? { submitLabel: clampString(input.form.submitLabel, 32) } : {}),
      ...(input.form.staticArgs ? { staticArgs: input.form.staticArgs } : {}),
    },
  }
}

/** Wrap structured tool data and an optional `yunleCard` into a dual-format MCP tool output. */
export function wrapToolOutputWithCard(
  data: Record<string, unknown>,
  card: YunleCardPayload,
  summaryText?: string,
): McpToolCallOutput {
  return {
    text: summaryText ?? card.fallbackText ?? card.summary ?? card.title,
    structuredContent: {
      ...data,
      yunleCard: card,
    },
  }
}
