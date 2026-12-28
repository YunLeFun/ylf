import type {
  CommentThreadItem,
  CreatedCommentResponse,
  ReportReasonCode,
  ResolveThreadResponse,
  YunleCommentsClient,
} from '@yunlefun/comments'
import type { ReportOption, UseCommentThreadReturn } from './useCommentThread'

export type CommentThreadPart
  = | 'root'
    | 'header'
    | 'title'
    | 'count'
    | 'powered'
    | 'composer'
    | 'metaRow'
    | 'input'
    | 'replyBanner'
    | 'textarea'
    | 'actions'
    | 'hint'
    | 'button'
    | 'buttonGhost'
    | 'buttonSecondary'
    | 'buttonSmall'
    | 'notice'
    | 'noticeOk'
    | 'noticeErr'
    | 'empty'
    | 'list'
    | 'item'
    | 'itemMain'
    | 'avatar'
    | 'avatarFallback'
    | 'body'
    | 'itemMeta'
    | 'author'
    | 'badge'
    | 'time'
    | 'content'
    | 'itemActions'
    | 'reportBox'
    | 'select'
    | 'children'
    | 'child'
    | 'replyTo'
    | 'more'

export type CommentThreadClasses = Partial<Record<CommentThreadPart, string>>

export interface CommentThreadSlotContext {
  loading: boolean
  loadingMore: boolean
  submitting: boolean
  errorMessage: string
  noticeMessage: string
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
  replyTo: CommentThreadItem | null
  reportingId: string | null
  reportReason: ReportReasonCode
  reportDetail: string
  reportOptions: ReportOption[]
  fetchThread: UseCommentThreadReturn['fetchThread']
  refresh: UseCommentThreadReturn['refresh']
  loadMore: UseCommentThreadReturn['loadMore']
  submit: UseCommentThreadReturn['submit']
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
  setReportReason: (value: ReportReasonCode) => void
  setReportDetail: (value: string) => void
}
