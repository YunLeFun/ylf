import type { ReportReasonCode } from '@yunlefun/comments'

export type CommentThreadLocale = 'zh-CN' | 'en'

export interface MarkdownTipItem {
  syntax: string
  label: string
}

export interface CommentThreadMessages {
  title: string
  poweredByPrefix: string
  poweredByName: string
  poweredBySuffix: string
  nickPlaceholder: string
  emailPlaceholder: string
  websitePlaceholder: string
  replyingToPrefix: string
  replyingToSuffix: string
  cancel: string
  contentPlaceholder: string
  markdownTipLabel: string
  markdownTipTitle: string
  markdownTipItems: MarkdownTipItem[]
  submit: string
  submitReply: string
  submitting: string
  readonlyNotice: string
  loginRequiredPrompt: string
  loginAction: string
  loggingIn: string
  logoutAction: string
  commentingAsPrefix: string
  authRequiredError: string
  loading: string
  empty: string
  pinnedBadge: string
  likeAction: string
  replyAction: string
  reportAction: string
  replyToPrefix: string
  reportDetailPlaceholder: string
  submitReport: string
  loadMore: string
  loadingMore: string
  submittedWaiting: string
  submittedSuccess: string
  reportSuccess: string
  loadErrorPrefix: string
  loadErrorFallback: string
  submitErrorPrefix: string
  submitErrorFallback: string
  likeErrorPrefix: string
  likeErrorFallback: string
  reportErrorPrefix: string
  reportErrorFallback: string
  reportReasons: Record<ReportReasonCode, string>
}

export const COMMENT_THREAD_MESSAGES: Record<CommentThreadLocale, CommentThreadMessages> = {
  'zh-CN': {
    title: '评论',
    poweredByPrefix: '由',
    poweredByName: '云言',
    poweredBySuffix: '提供支持',
    nickPlaceholder: '昵称（选填）',
    emailPlaceholder: '邮箱（选填，用于头像和回复通知）',
    websitePlaceholder: '网站（选填）',
    replyingToPrefix: '正在回复',
    replyingToSuffix: '',
    cancel: '取消',
    contentPlaceholder: '写下你的想法，支持 Markdown 语法...',
    markdownTipLabel: 'Markdown',
    markdownTipTitle: 'Markdown 语法',
    markdownTipItems: [
      { syntax: '**粗体**', label: '粗体' },
      { syntax: '*斜体*', label: '斜体' },
      { syntax: '`代码`', label: '行内代码' },
      { syntax: '> 引用', label: '引用' },
      { syntax: '[文字](URL)', label: '链接' },
    ],
    submit: '发表',
    submitReply: '回复',
    submitting: '发送中...',
    readonlyNotice: '当前空间处于只读模式，暂不开放新评论。',
    loginRequiredPrompt: '登录云乐坊账号后即可发表评论或回复（点赞和举报免登录）。',
    loginAction: '使用云乐坊账号登录',
    loggingIn: '跳转登录中...',
    logoutAction: '退出登录',
    commentingAsPrefix: '当前账号：',
    authRequiredError: '请先登录云乐坊账号后再发表评论。',
    loading: '正在加载评论...',
    empty: '还没有评论，来说第一句吧。',
    pinnedBadge: '置顶',
    likeAction: '点赞',
    replyAction: '回复',
    reportAction: '举报',
    replyToPrefix: '回复',
    reportDetailPlaceholder: '补充说明（选填）',
    submitReport: '提交举报',
    loadMore: '加载更多评论',
    loadingMore: '加载中...',
    submittedWaiting: '评论已提交，正在等待审核通过后展示。',
    submittedSuccess: '评论发布成功！',
    reportSuccess: '已收到你的举报，感谢共同维护讨论环境。',
    loadErrorPrefix: '评论加载失败：',
    loadErrorFallback: '评论服务暂时不可用，请稍后重试。',
    submitErrorPrefix: '发布失败：',
    submitErrorFallback: '发布失败，请稍后重试。',
    likeErrorPrefix: '操作失败：',
    likeErrorFallback: '点赞失败，请稍后重试。',
    reportErrorPrefix: '举报失败：',
    reportErrorFallback: '举报失败，请稍后重试。',
    reportReasons: {
      spam: '垃圾广告',
      harassment: '骚扰/人身攻击',
      illegal: '违法违规',
      nsfw: '不当内容',
      other: '其他',
    },
  },
  'en': {
    title: 'Comments',
    poweredByPrefix: 'Powered by',
    poweredByName: 'Yunle Comments',
    poweredBySuffix: '',
    nickPlaceholder: 'Nickname (optional)',
    emailPlaceholder: 'Email (optional, for avatar & reply alerts)',
    websitePlaceholder: 'Website (optional)',
    replyingToPrefix: 'Replying to',
    replyingToSuffix: '',
    cancel: 'Cancel',
    contentPlaceholder: 'Write a comment (Markdown supported)...',
    markdownTipLabel: 'Markdown',
    markdownTipTitle: 'Markdown syntax',
    markdownTipItems: [
      { syntax: '**bold**', label: 'Bold' },
      { syntax: '*italic*', label: 'Italic' },
      { syntax: '`code`', label: 'Inline code' },
      { syntax: '> quote', label: 'Quote' },
      { syntax: '[text](URL)', label: 'Link' },
    ],
    submit: 'Post',
    submitReply: 'Reply',
    submitting: 'Posting...',
    readonlyNotice: 'Comments are currently read-only for this space.',
    loginRequiredPrompt: 'Sign in with your YunLeFun account to post or reply (likes and reports work without signing in).',
    loginAction: 'Sign in with YunLeFun',
    loggingIn: 'Redirecting...',
    logoutAction: 'Sign out',
    commentingAsPrefix: 'Signed in as ',
    authRequiredError: 'Please sign in with your YunLeFun account before posting.',
    loading: 'Loading comments...',
    empty: 'No comments yet. Be the first to say hi.',
    pinnedBadge: 'Pinned',
    likeAction: 'Like',
    replyAction: 'Reply',
    reportAction: 'Report',
    replyToPrefix: 'Reply to',
    reportDetailPlaceholder: 'Additional details (optional)',
    submitReport: 'Submit report',
    loadMore: 'Load more comments',
    loadingMore: 'Loading...',
    submittedWaiting: 'Comment submitted and pending moderation.',
    submittedSuccess: 'Comment posted!',
    reportSuccess: 'Report received. Thank you for helping keep the discussion healthy.',
    loadErrorPrefix: 'Failed to load comments: ',
    loadErrorFallback: 'Comment service is temporarily unavailable. Please try again later.',
    submitErrorPrefix: 'Failed to post: ',
    submitErrorFallback: 'Failed to post comment. Please try again later.',
    likeErrorPrefix: 'Action failed: ',
    likeErrorFallback: 'Failed to update reaction. Please try again later.',
    reportErrorPrefix: 'Report failed: ',
    reportErrorFallback: 'Failed to submit report. Please try again later.',
    reportReasons: {
      spam: 'Spam',
      harassment: 'Harassment / abuse',
      illegal: 'Illegal content',
      nsfw: 'Inappropriate content',
      other: 'Other',
    },
  },
}

export function resolveCommentLocale(locale?: string): CommentThreadLocale {
  if (!locale)
    return 'zh-CN'
  return locale.trim().toLowerCase().startsWith('en') ? 'en' : 'zh-CN'
}

export function mergeCommentMessages(
  locale?: string,
  overrides?: Partial<CommentThreadMessages>,
): CommentThreadMessages {
  const base = COMMENT_THREAD_MESSAGES[resolveCommentLocale(locale)]
  return {
    ...base,
    ...(overrides ?? {}),
    markdownTipItems: (overrides?.markdownTipItems ?? base.markdownTipItems).map(item => ({ ...item })),
    reportReasons: {
      ...base.reportReasons,
      ...(overrides?.reportReasons ?? {}),
    },
  }
}
