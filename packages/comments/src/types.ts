export type CommentStatus = 'approved' | 'waiting' | 'spam' | 'rejected' | 'deleted'

export type AuthorType = 'yunlefun_user' | 'guest' | 'legacy_user'

export type ReportReasonCode = 'spam' | 'harassment' | 'illegal' | 'nsfw' | 'other'

export type ReportStatus = 'open' | 'resolved' | 'dismissed'

export type AuthPolicy = 'guest_or_user' | 'user_only' | 'read_only'

export interface ReplyToSnapshot {
  commentId: string
  authorDisplay: string
}

export interface CommentThreadItem {
  id: string
  rootId: string | null
  parentId: string | null
  replyToSnapshot?: ReplyToSnapshot | null
  authorType: AuthorType
  authorUserId?: string | null
  authorDisplay: string
  avatarUrl?: string | null
  badge?: string | null
  contentHtml: string
  status: CommentStatus
  isPinned: boolean
  likeCount: number
  createdAt: string
  children: CommentThreadItem[]
}

export interface ThreadSummaryItem {
  key: string
  canonicalKey: string
  threadId: string | null
  approvedCount: number
  viewCount: number
  reactionCounts: Record<string, number>
}

export interface ThreadSummaryResponse {
  spaceKey: string
  items: ThreadSummaryItem[]
}

export interface ResolvedThreadInfo {
  id: string
  canonicalKey: string
  title: string | null
  status: 'open' | 'locked' | 'archived'
  approvedCount: number
  viewCount: number
  reactionCounts: Record<string, number>
}

export interface ResolveThreadResponse {
  spaceKey: string
  canonicalKey: string
  resolvedFromAlias: boolean
  authPolicy?: AuthPolicy
  readonlyMode: boolean
  thread: ResolvedThreadInfo | null
  comments: CommentThreadItem[]
  nextCursor: string | null
  myReactions: {
    thread: string[]
    comments: Record<string, string[]>
  }
}

export interface CreateCommentPayload {
  threadKey: string
  title?: string
  pageUrl?: string
  parentId?: string | null
  nick?: string
  email?: string
  website?: string
  contentMd: string
  anchor?: string
  turnstileToken?: string
  idempotencyKey?: string
}

export interface CreatedCommentResponse {
  comment: {
    id: string
    threadId: string
    canonicalKey: string
    rootId: string | null
    parentId: string | null
    replyToSnapshot?: ReplyToSnapshot | null
    authorType: AuthorType
    authorUserId?: string | null
    authorDisplay: string
    contentHtml: string
    status: CommentStatus
    isPinned: boolean
    likeCount: number
    ipRegion?: string | null
    uaSummary?: string | null
    createdAt: string
  }
}

export interface ToggleReactionPayload {
  targetType: 'thread' | 'comment'
  targetId: string
  reactionKey: string
}

export interface ToggleReactionResponse {
  active: boolean
  count: number
  reactionCounts: Record<string, number>
}

export interface CreateReportPayload {
  commentId: string
  reasonCode: ReportReasonCode
  detail?: string
}

export interface CreateReportResponse {
  reportId: string
  status: ReportStatus
  created: boolean
}

export interface ManagedSpaceSummary {
  id: string
  spaceKey: string
  name: string
  kind: 'blog' | 'site' | 'app' | 'cms'
  role: 'owner' | 'moderator' | 'viewer'
  readonlyMode: boolean
  waitingCount: number
  spamCount: number
  reportedCount: number
}

export interface InboxQuery {
  spaceKey?: string
  threadKey?: string
  status?: CommentStatus | 'all'
  keyword?: string
  page?: number
  pageSize?: number
}

export interface InboxItem {
  id: string
  spaceKey: string
  canonicalKey: string
  threadTitle?: string | null
  authorDisplay: string
  contentMd: string
  contentHtml: string
  status: CommentStatus
  isPinned: boolean
  createdAt: string
  reportCount: number
  parentId?: string | null
  rootId?: string | null
}

export interface InboxPage {
  items: InboxItem[]
  page: number
  pageSize: number
  total: number
  totalPages: number
  waitingCount: number
  spamCount: number
  reportedCount: number
}

export interface CommentModerationPatch {
  status?: CommentStatus
  isPinned?: boolean
  contentMd?: string
  reason?: string
}

export interface ReportItem {
  id: string
  spaceId: string
  commentId: string
  reasonCode: ReportReasonCode
  detail: string | null
  status: ReportStatus
  createdAt: string
}

export interface ReportPage {
  items: ReportItem[]
  total: number
  page: number
  pageSize: number
}

export interface RegisterAliasPayload {
  aliasKey: string
  canonicalKey: string
  reason?: 'rename' | 'move' | 'normalize' | 'legacy'
}

export interface WalineImportRequest {
  dryRun?: boolean
  legacySource?: string
  dump: Record<string, unknown>
}

export interface WalineImportResponse {
  dryRun: boolean
  spaceKey: string
  legacySource: string
  threadsInserted: number
  threadsExisting: number
  aliasesInserted: number
  aliasesExisting: number
  commentsInserted: number
  commentsExisting: number
  stats: Record<string, number>
}

export interface CommentProviderCapabilities {
  spaces: boolean
  moderation: boolean
  batchModeration: boolean
  reports: boolean
  reactions: boolean
  threads: boolean
  pinning: boolean
  aliases: boolean
  importExport: boolean
}

export interface CommentProvider {
  kind: string
  readonly capabilities: CommentProviderCapabilities
  listManageSpaces?: () => Promise<ManagedSpaceSummary[]>
  listInbox: (query: InboxQuery, signal?: AbortSignal) => Promise<InboxPage>
  updateComment: (id: string, patch: CommentModerationPatch) => Promise<void>
  batchUpdateComments?: (ids: string[], patch: CommentModerationPatch) => Promise<void>
  replyComment: (id: string, contentMd: string, context?: { threadKey?: string }) => Promise<void>
  deleteComment: (id: string) => Promise<void>
  listReports?: (status?: ReportStatus | 'all', page?: number, pageSize?: number) => Promise<ReportPage>
  resolveReport?: (id: string, status: Exclude<ReportStatus, 'open'>, action?: 'delete' | 'spam' | 'none') => Promise<void>
}
