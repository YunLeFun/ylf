import type {
  AuthPolicy,
  CommentThreadItem,
  ReportReasonCode,
  ResolveThreadResponse,
} from '@yunlefun/comments'
import type { CommentThreadLocale, CommentThreadMessages } from './i18n'
import type { CommentReplyTarget, CommentUserIdentity, ReportOption, UseCommentThreadReturn } from './useCommentThread'

export const COMMENT_THREAD_PRESETS = [
  'default',
  'minimal',
  'card',
  'glass',
  'unstyled',
] as const

export type CommentThreadPreset = (typeof COMMENT_THREAD_PRESETS)[number]

export const COMMENT_THREAD_PARTS = [
  'root',
  'header',
  'title',
  'count',
  'powered',
  'composer',
  'metaRow',
  'input',
  'replyBanner',
  'textarea',
  'actions',
  'hint',
  'button',
  'buttonGhost',
  'buttonSecondary',
  'buttonSmall',
  'notice',
  'noticeOk',
  'noticeErr',
  'empty',
  'list',
  'item',
  'itemMain',
  'avatar',
  'avatarFallback',
  'body',
  'itemMeta',
  'author',
  'badge',
  'time',
  'content',
  'itemActions',
  'reportBox',
  'select',
  'children',
  'child',
  'replyTo',
  'more',
] as const

export type CommentThreadPart = (typeof COMMENT_THREAD_PARTS)[number]

export type CommentThreadClasses = Partial<Record<CommentThreadPart, string>>

export const COMMENT_THREAD_TOKENS = [
  '--ylc-brand',
  '--ylc-brand-fg',
  '--ylc-brand-text',
  '--ylc-brand-soft',
  '--ylc-text',
  '--ylc-text-muted',
  '--ylc-bg',
  '--ylc-bg-soft',
  '--ylc-bg-input',
  '--ylc-border',
  '--ylc-border-focus',
  '--ylc-danger',
  '--ylc-success',
  '--ylc-warning',
  '--ylc-radius',
  '--ylc-radius-sm',
  '--ylc-radius-pill',
  '--ylc-shadow',
  '--ylc-backdrop',
  '--ylc-border-width',
  '--ylc-font-family',
  '--ylc-font-mono',
  '--ylc-font-size',
  '--ylc-line-height',
  '--ylc-gap',
  '--ylc-composer-padding',
  '--ylc-avatar-size',
  '--ylc-avatar-radius',
] as const

export type CommentThreadToken = (typeof COMMENT_THREAD_TOKENS)[number]

export type CommentThreadTokens = Partial<Record<CommentThreadToken, string>>

export interface CommentThreadSlotContext {
  loading: boolean
  loadingMore: boolean
  submitting: boolean
  errorMessage: string
  noticeMessage: string
  authPolicy: AuthPolicy
  currentUser: CommentUserIdentity | null
  requiresLogin: boolean
  serverReadonly: boolean
  isReadonly: boolean
  thread: ResolveThreadResponse['thread']
  approvedCount: number
  comments: CommentThreadItem[]
  nextCursor: string | null
  likedIds: Set<string>
  nick: string
  email: string
  website: string
  contentMd: string
  replyContentMd: string
  replyTo: CommentReplyTarget | null
  reportingId: string | null
  reportReason: ReportReasonCode
  reportDetail: string
  reportOptions: ReportOption[]
  locale: CommentThreadLocale
  messages: CommentThreadMessages
  fetchThread: UseCommentThreadReturn['fetchThread']
  refresh: UseCommentThreadReturn['refresh']
  loadMore: UseCommentThreadReturn['loadMore']
  submit: UseCommentThreadReturn['submit']
  submitReply: UseCommentThreadReturn['submitReply']
  toggleLike: UseCommentThreadReturn['toggleLike']
  hasLiked: UseCommentThreadReturn['hasLiked']
  startReply: UseCommentThreadReturn['startReply']
  cancelReply: UseCommentThreadReturn['cancelReply']
  toggleReport: UseCommentThreadReturn['toggleReport']
  submitReport: UseCommentThreadReturn['submitReport']
  formatTime: UseCommentThreadReturn['formatTime']
  spaceKey: string
  threadKey: string
  setNick: (value: string) => void
  setEmail: (value: string) => void
  setWebsite: (value: string) => void
  setContentMd: (value: string) => void
  setReplyContentMd: (value: string) => void
  setReportReason: (value: ReportReasonCode) => void
  setReportDetail: (value: string) => void
}
