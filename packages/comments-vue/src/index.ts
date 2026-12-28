import './styles.css'

export {
  COMMENT_THREAD_PARTS,
  COMMENT_THREAD_PRESETS,
  COMMENT_THREAD_TOKENS,
} from './comment-thread-types'
export type {
  CommentThreadClasses,
  CommentThreadPart,
  CommentThreadPreset,
  CommentThreadSlotContext,
  CommentThreadToken,
  CommentThreadTokens,
} from './comment-thread-types'
export { default as CommentThread } from './CommentThread.vue'
export {
  COMMENT_THREAD_MESSAGES,
  mergeCommentMessages,
  resolveCommentLocale,
} from './i18n'
export type {
  CommentThreadLocale,
  CommentThreadMessages,
  MarkdownTipItem,
} from './i18n'
export { DEFAULT_REPORT_OPTIONS, useCommentThread } from './useCommentThread'
export type {
  CommentBeforeSubmitContext,
  CommentBeforeSubmitResult,
  CommentReplyTarget,
  CommentSubmitUnauthorizedContext,
  CommentSubmitUnauthorizedResult,
  CommentUserIdentity,
  ReportOption,
  UseCommentThreadOptions,
  UseCommentThreadReturn,
} from './useCommentThread'
export type {
  AuthPolicy,
  CommentThreadItem,
  CreateCommentPayload,
  CreatedCommentResponse,
  ReportReasonCode,
  ResolveThreadResponse,
} from '@yunlefun/comments'
