import type {
  CommentModerationPatch,
  CreateCommentPayload,
  CreatedCommentResponse,
  CreateReportPayload,
  CreateReportResponse,
  InboxPage,
  InboxQuery,
  ManagedSpaceSummary,
  RegisterAliasPayload,
  ReportPage,
  ReportStatus,
  ResolveThreadResponse,
  ThreadSummaryResponse,
  ToggleReactionPayload,
  ToggleReactionResponse,
  WalineImportRequest,
  WalineImportResponse,
} from './types.js'

export class YunleCommentsError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message)
    this.name = 'YunleCommentsError'
  }
}

export interface YunleCommentsClientOptions {
  /** Root API origin (e.g. `https://api.yunle.fun`), without trailing `/v1`. */
  baseUrl?: string
  /** Optional async token provider returning an OIDC access token. */
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>
  fetchImpl?: typeof fetch
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function')
    return globalThis.crypto.randomUUID()
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

export class YunleCommentsClient {
  private readonly baseUrl: string
  private readonly getAccessToken?: YunleCommentsClientOptions['getAccessToken']
  private readonly fetchImpl?: typeof fetch

  constructor(options: YunleCommentsClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://api.yunle.fun').replace(/\/+$/, '')
    this.getAccessToken = options.getAccessToken
    this.fetchImpl = options.fetchImpl
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
    accessTokenOverride?: string | null,
  ): Promise<T> {
    const headers = new Headers(init.headers)
    if (init.body && !headers.has('Content-Type'))
      headers.set('Content-Type', 'application/json')

    const token = accessTokenOverride !== undefined
      ? accessTokenOverride
      : await this.getAccessToken?.()
    if (token && !headers.has('Authorization'))
      headers.set('Authorization', `Bearer ${token}`)

    const fetchImpl = this.fetchImpl
    const requestInit: RequestInit = {
      ...init,
      headers,
      signal: signal ?? init.signal,
    }
    const res = fetchImpl
      ? await fetchImpl(`${this.baseUrl}${path}`, requestInit)
      : await globalThis.fetch(`${this.baseUrl}${path}`, requestInit)

    const text = await res.text()
    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      }
      catch {
        data = null
      }
    }

    if (!res.ok) {
      const code = (data && typeof data === 'object' && 'error' in data)
        ? String((data as { error: unknown }).error)
        : undefined
      const msg = (data && typeof data === 'object' && 'message' in data)
        ? String((data as { message: unknown }).message)
        : (code ?? `HTTP ${res.status}`)
      throw new YunleCommentsError(msg, res.status, code)
    }

    return data as T
  }

  getThreadSummaries(spaceKey: string, keys: string[], signal?: AbortSignal): Promise<ThreadSummaryResponse> {
    const params = new URLSearchParams({ keys: keys.join(',') })
    return this.request<ThreadSummaryResponse>(
      `/v1/comments/spaces/${encodeURIComponent(spaceKey)}/threads/summary?${params.toString()}`,
      { method: 'GET' },
      signal,
    )
  }

  resolveThread(
    spaceKey: string,
    key: string,
    options: { cursor?: string | null, limit?: number, accessToken?: string | null } = {},
    signal?: AbortSignal,
  ): Promise<ResolveThreadResponse> {
    const params = new URLSearchParams({ key })
    if (options.cursor)
      params.set('cursor', options.cursor)
    if (typeof options.limit === 'number')
      params.set('limit', String(options.limit))
    return this.request<ResolveThreadResponse>(
      `/v1/comments/spaces/${encodeURIComponent(spaceKey)}/threads/resolve?${params.toString()}`,
      { method: 'GET' },
      signal,
      options.accessToken,
    )
  }

  createComment(
    spaceKey: string,
    payload: CreateCommentPayload,
    options: { accessToken?: string | null } = {},
  ): Promise<CreatedCommentResponse> {
    const { idempotencyKey, ...body } = payload
    return this.request<CreatedCommentResponse>(
      `/v1/comments/spaces/${encodeURIComponent(spaceKey)}/comments`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey ?? generateIdempotencyKey() },
        body: JSON.stringify(body),
      },
      undefined,
      options.accessToken,
    )
  }

  toggleReaction(spaceKey: string, payload: ToggleReactionPayload): Promise<ToggleReactionResponse> {
    return this.request<ToggleReactionResponse>(
      `/v1/comments/spaces/${encodeURIComponent(spaceKey)}/reactions`,
      { method: 'POST', body: JSON.stringify(payload) },
    )
  }

  createReport(spaceKey: string, payload: CreateReportPayload): Promise<CreateReportResponse> {
    return this.request<CreateReportResponse>(
      `/v1/comments/spaces/${encodeURIComponent(spaceKey)}/reports`,
      { method: 'POST', body: JSON.stringify(payload) },
    )
  }

  setUserBlock(spaceKey: string, blockedUserId: string, blocked = true): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/v1/comments/spaces/${encodeURIComponent(spaceKey)}/blocks`,
      { method: 'POST', body: JSON.stringify({ blockedUserId, blocked }) },
    )
  }

  updateOwnComment(commentId: string, contentMd: string): Promise<CreatedCommentResponse> {
    return this.request<CreatedCommentResponse>(
      `/v1/comments/me/${encodeURIComponent(commentId)}`,
      { method: 'PATCH', body: JSON.stringify({ contentMd }) },
    )
  }

  deleteOwnComment(commentId: string): Promise<{ ok: boolean, id: string, status: string }> {
    return this.request<{ ok: boolean, id: string, status: string }>(
      `/v1/comments/me/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' },
    )
  }

  confirmUnsubscribe(token: string): Promise<{ ok: boolean, scope: string }> {
    return this.request<{ ok: boolean, scope: string }>(
      '/v1/comments/unsubscribes/confirm',
      { method: 'POST', body: JSON.stringify({ token }) },
    )
  }

  async listManageSpaces(signal?: AbortSignal): Promise<ManagedSpaceSummary[]> {
    const res = await this.request<{ spaces: ManagedSpaceSummary[] }>('/v1/comments/manage/spaces', { method: 'GET' }, signal)
    return res.spaces
  }

  async listInbox(query: InboxQuery = {}, signal?: AbortSignal): Promise<InboxPage> {
    const params = new URLSearchParams()
    if (query.spaceKey)
      params.set('spaceKey', query.spaceKey)
    if (query.threadKey)
      params.set('threadKey', query.threadKey)
    if (query.status)
      params.set('status', query.status)
    if (query.keyword)
      params.set('keyword', query.keyword)
    if (query.page)
      params.set('page', String(query.page))
    if (query.pageSize)
      params.set('pageSize', String(query.pageSize))
    const raw = await this.request<{
      items: Array<{
        comment: {
          id: string
          guestNick?: string | null
          contentMd: string
          contentHtml: string
          status: InboxPage['items'][number]['status']
          isPinned: boolean
          createdAt: string
          parentId?: string | null
          rootId?: string | null
        }
        spaceKey: string
        canonicalKey: string
        threadTitle?: string | null
        reportCount: number
      }>
      page: number
      pageSize: number
      total: number
      totalPages: number
      waitingCount: number
      spamCount: number
      reportedCount: number
    }>(`/v1/comments/manage/inbox?${params.toString()}`, { method: 'GET' }, signal)

    return {
      ...raw,
      items: raw.items.map(row => ({
        id: row.comment.id,
        spaceKey: row.spaceKey,
        canonicalKey: row.canonicalKey,
        threadTitle: row.threadTitle ?? null,
        authorDisplay: row.comment.guestNick ?? '匿名',
        contentMd: row.comment.contentMd,
        contentHtml: row.comment.contentHtml,
        status: row.comment.status,
        isPinned: row.comment.isPinned,
        createdAt: row.comment.createdAt,
        reportCount: row.reportCount,
        parentId: row.comment.parentId ?? null,
        rootId: row.comment.rootId ?? null,
      })),
    }
  }

  async moderateComment(commentId: string, patch: CommentModerationPatch): Promise<void> {
    await this.request(
      `/v1/comments/manage/comments/${encodeURIComponent(commentId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    )
  }

  async batchModerateComments(ids: string[], patch: CommentModerationPatch): Promise<{ ok: boolean, updatedCount: number }> {
    return this.request<{ ok: boolean, updatedCount: number }>(
      '/v1/comments/manage/comments/batch',
      { method: 'POST', body: JSON.stringify({ ids, ...patch }) },
    )
  }

  replyComment(commentId: string, contentMd: string): Promise<CreatedCommentResponse> {
    return this.request<CreatedCommentResponse>(
      `/v1/comments/manage/comments/${encodeURIComponent(commentId)}/reply`,
      { method: 'POST', body: JSON.stringify({ contentMd }) },
    )
  }

  listReports(status: ReportStatus | 'all' = 'open', page = 1, pageSize = 20): Promise<ReportPage> {
    const params = new URLSearchParams({ status, page: String(page), pageSize: String(pageSize) })
    return this.request<ReportPage>(`/v1/comments/manage/reports?${params.toString()}`, { method: 'GET' })
  }

  async resolveReport(
    reportId: string,
    status: Exclude<ReportStatus, 'open'>,
    action: 'delete' | 'spam' | 'none' = 'none',
  ): Promise<void> {
    await this.request(
      `/v1/comments/manage/reports/${encodeURIComponent(reportId)}`,
      { method: 'PATCH', body: JSON.stringify({ status, action }) },
    )
  }

  registerAlias(spaceKey: string, payload: RegisterAliasPayload): Promise<{ created: boolean }> {
    return this.request<{ created: boolean }>(
      `/v1/comments/manage/spaces/${encodeURIComponent(spaceKey)}/aliases`,
      { method: 'POST', body: JSON.stringify(payload) },
    )
  }

  importWalineDump(spaceKey: string, payload: WalineImportRequest): Promise<WalineImportResponse> {
    return this.request<WalineImportResponse>(
      `/v1/comments/manage/spaces/${encodeURIComponent(spaceKey)}/import`,
      { method: 'POST', body: JSON.stringify(payload) },
    )
  }

  exportSpace(spaceKey: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/v1/comments/manage/spaces/${encodeURIComponent(spaceKey)}/export`,
      { method: 'GET' },
    )
  }
}
