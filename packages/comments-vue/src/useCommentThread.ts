import type {
  CommentThreadItem,
  CreatedCommentResponse,
  ReportReasonCode,
  ResolveThreadResponse,
} from '@yunlefun/comments'
import type { ComputedRef, MaybeRefOrGetter, Ref } from 'vue'
import type { CommentThreadLocale, CommentThreadMessages } from './i18n'
import { YunleCommentsClient, YunleCommentsError } from '@yunlefun/comments'
import { computed, onMounted, ref, toValue, watch } from 'vue'
import { mergeCommentMessages, resolveCommentLocale } from './i18n'

export interface ReportOption {
  value: ReportReasonCode
  label: string
}

export interface UseCommentThreadOptions {
  client?: MaybeRefOrGetter<YunleCommentsClient | undefined>
  baseUrl?: MaybeRefOrGetter<string | undefined>
  spaceKey: MaybeRefOrGetter<string>
  threadKey: MaybeRefOrGetter<string>
  title?: MaybeRefOrGetter<string | undefined>
  pageUrl?: MaybeRefOrGetter<string | undefined>
  readonly?: MaybeRefOrGetter<boolean | undefined>
  pageSize?: MaybeRefOrGetter<number | undefined>
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>
  locale?: MaybeRefOrGetter<string | undefined>
  messages?: MaybeRefOrGetter<Partial<CommentThreadMessages> | undefined>
  autoLoad?: boolean
  storageKey?: string
  onLoaded?: (payload: ResolveThreadResponse) => void
  onSubmitted?: (payload: CreatedCommentResponse) => void
  onError?: (error: unknown) => void
}

export interface UseCommentThreadReturn {
  loading: Ref<boolean>
  loadingMore: Ref<boolean>
  submitting: Ref<boolean>
  errorMessage: Ref<string>
  noticeMessage: Ref<string>
  serverReadonly: Ref<boolean>
  isReadonly: ComputedRef<boolean>
  thread: Ref<ResolveThreadResponse['thread']>
  approvedCount: Ref<number>
  comments: Ref<CommentThreadItem[]>
  nextCursor: Ref<string | null>
  likedIds: Ref<Set<string>>
  nick: Ref<string>
  email: Ref<string>
  website: Ref<string>
  contentMd: Ref<string>
  replyTo: Ref<CommentThreadItem | null>
  reportingId: Ref<string | null>
  reportReason: Ref<ReportReasonCode>
  reportDetail: Ref<string>
  reportOptions: ComputedRef<ReportOption[]>
  locale: ComputedRef<CommentThreadLocale>
  messages: ComputedRef<CommentThreadMessages>
  fetchThread: (append?: boolean) => Promise<void>
  refresh: () => Promise<void>
  loadMore: () => Promise<void>
  submit: () => Promise<void>
  toggleLike: (item: CommentThreadItem) => Promise<void>
  hasLiked: (id: string) => boolean
  startReply: (item: CommentThreadItem) => void
  cancelReply: () => void
  toggleReport: (id: string) => void
  submitReport: (item: CommentThreadItem) => Promise<void>
  formatTime: (iso: string) => string
}

export const DEFAULT_REPORT_OPTIONS: ReportOption[] = [
  { value: 'spam', label: '垃圾广告' },
  { value: 'harassment', label: '骚扰/人身攻击' },
  { value: 'illegal', label: '违法违规' },
  { value: 'nsfw', label: '不当内容' },
  { value: 'other', label: '其他' },
]

const REPORT_REASON_ORDER: ReportReasonCode[] = ['spam', 'harassment', 'illegal', 'nsfw', 'other']

export function useCommentThread(options: UseCommentThreadOptions): UseCommentThreadReturn {
  const storageKey = options.storageKey ?? 'yunle-comments-guest-profile'
  const locale = computed(() => resolveCommentLocale(toValue(options.locale)))
  const messages = computed(() => mergeCommentMessages(locale.value, toValue(options.messages)))
  const reportOptions = computed<ReportOption[]>(() =>
    REPORT_REASON_ORDER.map(value => ({ value, label: messages.value.reportReasons[value] })),
  )

  const resolvedClient = computed(() => toValue(options.client) ?? new YunleCommentsClient({
    baseUrl: toValue(options.baseUrl) ?? 'https://api.yunle.fun',
    getAccessToken: options.getAccessToken,
  }))

  const loading = ref(true)
  const loadingMore = ref(false)
  const submitting = ref(false)
  const errorMessage = ref('')
  const noticeMessage = ref('')
  const serverReadonly = ref(false)
  const thread = ref<ResolveThreadResponse['thread']>(null)
  const approvedCount = ref(0)
  const comments = ref<CommentThreadItem[]>([])
  const nextCursor = ref<string | null>(null)
  const likedIds = ref<Set<string>>(new Set())

  const nick = ref('')
  const email = ref('')
  const website = ref('')
  const contentMd = ref('')
  const replyTo = ref<CommentThreadItem | null>(null)
  const reportingId = ref<string | null>(null)
  const reportReason = ref<ReportReasonCode>('spam')
  const reportDetail = ref('')

  const isReadonly = computed(() => Boolean(toValue(options.readonly)) || serverReadonly.value)

  function loadProfile() {
    if (typeof window === 'undefined')
      return
    try {
      const saved = JSON.parse(window.localStorage.getItem(storageKey) || '{}') as Record<string, string>
      nick.value = saved.nick || ''
      email.value = saved.email || ''
      website.value = saved.website || ''
    }
    catch {
      // Ignore storage errors
    }
  }

  function saveProfile() {
    if (typeof window === 'undefined')
      return
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({
        nick: nick.value.trim(),
        email: email.value.trim(),
        website: website.value.trim(),
      }))
    }
    catch {
      // Ignore storage errors
    }
  }

  function formatTime(iso: string): string {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime()))
      return iso
    return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  }

  async function fetchThread(append = false) {
    if (append)
      loadingMore.value = true
    else
      loading.value = true
    errorMessage.value = ''

    try {
      const res = await resolvedClient.value.resolveThread(
        toValue(options.spaceKey),
        toValue(options.threadKey),
        {
          cursor: append ? nextCursor.value : null,
          limit: toValue(options.pageSize) ?? 20,
        },
      )
      serverReadonly.value = res.readonlyMode
      thread.value = res.thread
      approvedCount.value = res.thread?.approvedCount ?? 0
      nextCursor.value = res.nextCursor
      comments.value = append ? [...comments.value, ...res.comments] : res.comments
      const nextLiked = new Set(append ? likedIds.value : [])
      for (const [id, rx] of Object.entries(res.myReactions.comments)) {
        if (rx.includes('like'))
          nextLiked.add(id)
      }
      likedIds.value = nextLiked
      options.onLoaded?.(res)
    }
    catch (err) {
      errorMessage.value = err instanceof YunleCommentsError
        ? `${messages.value.loadErrorPrefix}${err.message}`
        : messages.value.loadErrorFallback
      options.onError?.(err)
    }
    finally {
      loading.value = false
      loadingMore.value = false
    }
  }

  async function refresh() {
    await fetchThread(false)
  }

  async function loadMore() {
    if (!nextCursor.value || loadingMore.value)
      return
    await fetchThread(true)
  }

  async function submit() {
    const text = contentMd.value.trim()
    if (!text || submitting.value || isReadonly.value)
      return
    submitting.value = true
    errorMessage.value = ''
    noticeMessage.value = ''
    saveProfile()

    try {
      const pageUrl = toValue(options.pageUrl) ?? (typeof window !== 'undefined' ? window.location.href : undefined)
      const res = await resolvedClient.value.createComment(toValue(options.spaceKey), {
        threadKey: toValue(options.threadKey),
        title: toValue(options.title),
        pageUrl,
        parentId: replyTo.value?.id ?? null,
        nick: nick.value.trim() || undefined,
        email: email.value.trim() || undefined,
        website: website.value.trim() || undefined,
        contentMd: text,
      })
      contentMd.value = ''
      replyTo.value = null
      options.onSubmitted?.(res)
      if (res.comment.status === 'waiting') {
        noticeMessage.value = messages.value.submittedWaiting
      }
      else {
        noticeMessage.value = messages.value.submittedSuccess
        await fetchThread(false)
      }
    }
    catch (err) {
      errorMessage.value = err instanceof YunleCommentsError
        ? `${messages.value.submitErrorPrefix}${err.message}`
        : messages.value.submitErrorFallback
      options.onError?.(err)
    }
    finally {
      submitting.value = false
    }
  }

  async function toggleLike(item: CommentThreadItem) {
    try {
      const res = await resolvedClient.value.toggleReaction(toValue(options.spaceKey), {
        targetType: 'comment',
        targetId: item.id,
        reactionKey: 'like',
      })
      item.likeCount = res.count
      const next = new Set(likedIds.value)
      if (res.active)
        next.add(item.id)
      else
        next.delete(item.id)
      likedIds.value = next
    }
    catch (err) {
      errorMessage.value = err instanceof YunleCommentsError
        ? `${messages.value.likeErrorPrefix}${err.message}`
        : messages.value.likeErrorFallback
      options.onError?.(err)
    }
  }

  function hasLiked(id: string): boolean {
    return likedIds.value.has(id)
  }

  function startReply(item: CommentThreadItem) {
    replyTo.value = item
    noticeMessage.value = ''
  }

  function cancelReply() {
    replyTo.value = null
  }

  function toggleReport(id: string) {
    reportingId.value = reportingId.value === id ? null : id
  }

  async function submitReport(item: CommentThreadItem) {
    try {
      await resolvedClient.value.createReport(toValue(options.spaceKey), {
        commentId: item.id,
        reasonCode: reportReason.value,
        detail: reportDetail.value.trim() || undefined,
      })
      reportingId.value = null
      reportDetail.value = ''
      noticeMessage.value = messages.value.reportSuccess
    }
    catch (err) {
      errorMessage.value = err instanceof YunleCommentsError
        ? `${messages.value.reportErrorPrefix}${err.message}`
        : messages.value.reportErrorFallback
      options.onError?.(err)
    }
  }

  if (options.autoLoad !== false) {
    onMounted(() => {
      loadProfile()
      void fetchThread(false)
    })

    watch(() => [toValue(options.spaceKey), toValue(options.threadKey)], () => {
      replyTo.value = null
      reportingId.value = null
      void fetchThread(false)
    })
  }

  return {
    loading,
    loadingMore,
    submitting,
    errorMessage,
    noticeMessage,
    serverReadonly,
    isReadonly,
    thread,
    approvedCount,
    comments,
    nextCursor,
    likedIds,
    nick,
    email,
    website,
    contentMd,
    replyTo,
    reportingId,
    reportReason,
    reportDetail,
    reportOptions,
    locale,
    messages,
    fetchThread,
    refresh,
    loadMore,
    submit,
    toggleLike,
    hasLiked,
    startReply,
    cancelReply,
    toggleReport,
    submitReport,
    formatTime,
  }
}
