import type {
  AuthPolicy,
  CommentThreadItem,
  CreatedCommentResponse,
  ReportReasonCode,
  ResolveThreadResponse,
} from '@yunlefun/comments'
import type { ComputedRef, MaybeRefOrGetter, Ref } from 'vue'
import type { CommentThreadLocale, CommentThreadMessages } from './i18n'
import { YunleCommentsClient, YunleCommentsError } from '@yunlefun/comments'
import { computed, onMounted, reactive, ref, toValue, watch, watchEffect } from 'vue'
import { mergeCommentMessages, resolveCommentLocale } from './i18n'

export interface ReportOption {
  value: ReportReasonCode
  label: string
}

export interface CommentReplyTarget {
  id: string
  authorDisplay: string
}

export interface CommentUserIdentity {
  id?: string
  displayName: string
  avatarUrl?: string | null
}

export interface CommentBeforeSubmitContext {
  threadKey: string
  contentMd: string
  replyTo: CommentReplyTarget | null
  currentUser: CommentUserIdentity | null
}

export type CommentBeforeSubmitResult
  = | { ok: true, accessToken?: string | null }
    | { ok: false, errorMessage?: string, requireAuth?: boolean }

export interface CommentSubmitUnauthorizedContext {
  threadKey: string
  contentMd: string
  replyTo: CommentReplyTarget | null
  currentUser: CommentUserIdentity | null
  accessToken: string | null
}

export interface CommentSubmitUnauthorizedResult {
  handled?: boolean
  errorMessage?: string
  requireAuth?: boolean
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
  currentUser?: MaybeRefOrGetter<CommentUserIdentity | null | undefined>
  authLoading?: MaybeRefOrGetter<boolean | undefined>
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>
  beforeSubmit?: (ctx: CommentBeforeSubmitContext) => CommentBeforeSubmitResult | Promise<CommentBeforeSubmitResult>
  onResolveUnauthorized?: (usedToken: string) => void | Promise<void>
  onSubmitUnauthorized?: (ctx: CommentSubmitUnauthorizedContext) => void | CommentSubmitUnauthorizedResult | Promise<void | CommentSubmitUnauthorizedResult>
  locale?: MaybeRefOrGetter<string | undefined>
  messages?: MaybeRefOrGetter<Partial<CommentThreadMessages> | undefined>
  autoLoad?: boolean
  storageKey?: string
  onLoaded?: (payload: ResolveThreadResponse) => void
  onSubmitted?: (payload: CreatedCommentResponse) => void
  onAuthRequired?: () => void
  onError?: (error: unknown) => void
}

export interface SubmitCommentOptions {
  asRoot?: boolean
  useReplyDraft?: boolean
}

export interface UseCommentThreadReturn {
  loading: Ref<boolean>
  loadingMore: Ref<boolean>
  submitting: Ref<boolean>
  errorMessage: Ref<string>
  noticeMessage: Ref<string>
  authPolicy: Ref<AuthPolicy>
  authRequiredByServer: Ref<boolean>
  currentUser: ComputedRef<CommentUserIdentity | null>
  requiresLogin: ComputedRef<boolean>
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
  replyContentMd: Ref<string>
  replyTo: Ref<CommentReplyTarget | null>
  reportingId: Ref<string | null>
  reportReason: Ref<ReportReasonCode>
  reportDetail: Ref<string>
  reportOptions: ReportOption[]
  locale: ComputedRef<CommentThreadLocale>
  messages: ComputedRef<CommentThreadMessages>
  fetchThread: (append?: boolean) => Promise<void>
  refresh: () => Promise<void>
  loadMore: () => Promise<void>
  submit: (options?: SubmitCommentOptions) => Promise<void>
  submitReply: () => Promise<void>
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
  const reportOptions = reactive<ReportOption[]>(
    REPORT_REASON_ORDER.map(value => ({ value, label: messages.value.reportReasons[value] })),
  )
  watchEffect(() => {
    for (const option of reportOptions)
      option.label = messages.value.reportReasons[option.value]
  }, { flush: 'sync' })

  type NoticeKey = 'submittedWaiting' | 'submittedSuccess' | 'reportSuccess'
  type ErrorKind = 'load' | 'submit' | 'like' | 'report' | 'auth'
  const noticeState = ref<NoticeKey | { custom: string } | null>(null)
  const errorState = ref<{ kind: ErrorKind, detail?: string } | { custom: string } | null>(null)

  const noticeMessage = computed<string>({
    get: () => {
      const state = noticeState.value
      if (!state)
        return ''
      if (typeof state === 'object')
        return state.custom
      return messages.value[state]
    },
    set: (value: string) => {
      noticeState.value = value ? { custom: value } : null
    },
  })
  const errorMessage = computed<string>({
    get: () => {
      const state = errorState.value
      if (!state)
        return ''
      if ('custom' in state)
        return state.custom
      if (state.kind === 'auth')
        return messages.value.authRequiredError
      if (state.kind === 'load')
        return state.detail ? `${messages.value.loadErrorPrefix}${state.detail}` : messages.value.loadErrorFallback
      if (state.kind === 'submit')
        return state.detail ? `${messages.value.submitErrorPrefix}${state.detail}` : messages.value.submitErrorFallback
      if (state.kind === 'like')
        return state.detail ? `${messages.value.likeErrorPrefix}${state.detail}` : messages.value.likeErrorFallback
      return state.detail ? `${messages.value.reportErrorPrefix}${state.detail}` : messages.value.reportErrorFallback
    },
    set: (value: string) => {
      errorState.value = value ? { custom: value } : null
    },
  })

  const resolvedClient = computed(() => toValue(options.client) ?? new YunleCommentsClient({
    baseUrl: toValue(options.baseUrl) ?? 'https://api.yunle.fun',
    getAccessToken: options.getAccessToken,
  }))

  const loading = ref(true)
  const loadingMore = ref(false)
  const submitting = ref(false)
  const authPolicy = ref<AuthPolicy>('guest_or_user')
  const authRequiredByServer = ref(false)
  const policyResolved = ref(false)
  const hasResolvedToken = ref(false)
  const serverReadonly = ref(false)
  const thread = ref<ResolveThreadResponse['thread']>(null)
  const approvedCount = ref(0)
  const comments = ref<CommentThreadItem[]>([])
  const nextCursor = ref<string | null>(null)
  const likedIds = ref<Set<string>>(new Set())

  const currentUser = computed<CommentUserIdentity | null>(() => toValue(options.currentUser) ?? null)
  const requiresLogin = computed(() => {
    const explicit = toValue(options.currentUser)
    if (explicit)
      return false
    if (authRequiredByServer.value)
      return true
    if (authPolicy.value !== 'user_only')
      return false
    if (explicit === null)
      return true
    return !hasResolvedToken.value
  })

  const nick = ref('')
  const email = ref('')
  const website = ref('')
  const contentMd = ref('')
  const replyContentMd = ref('')
  const replyTo = ref<CommentReplyTarget | null>(null)
  const reportingId = ref<string | null>(null)
  const reportReason = ref<ReportReasonCode>('spam')
  const reportDetail = ref('')

  const isReadonly = computed(() => Boolean(toValue(options.readonly)) || serverReadonly.value || authPolicy.value === 'read_only')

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

  let fetchSeq = 0

  async function fetchThread(append = false) {
    const seq = ++fetchSeq
    const targetSpaceKey = toValue(options.spaceKey)
    const targetThreadKey = toValue(options.threadKey)
    const cursor = append ? nextCursor.value : null
    const limit = toValue(options.pageSize) ?? 20
    if (append)
      loadingMore.value = true
    else
      loading.value = true
    errorState.value = null

    try {
      let usedToken: string | null | undefined
      if (options.getAccessToken) {
        usedToken = (await options.getAccessToken()) ?? null
        if (seq !== fetchSeq)
          return
        hasResolvedToken.value = Boolean(usedToken)
      }
      else {
        hasResolvedToken.value = false
      }
      const resolveOpts: { cursor?: string | null, limit?: number, accessToken?: string | null } = {
        cursor,
        limit,
        ...(usedToken !== undefined ? { accessToken: usedToken } : {}),
      }
      let res: ResolveThreadResponse
      try {
        res = await resolvedClient.value.resolveThread(
          targetSpaceKey,
          targetThreadKey,
          resolveOpts,
        )
      }
      catch (err) {
        if (err instanceof YunleCommentsError && err.status === 401 && usedToken) {
          await options.onResolveUnauthorized?.(usedToken)
          if (seq !== fetchSeq)
            return
          hasResolvedToken.value = false
          res = await resolvedClient.value.resolveThread(
            targetSpaceKey,
            targetThreadKey,
            { cursor, limit, accessToken: null },
          )
        }
        else {
          throw err
        }
      }
      if (seq !== fetchSeq)
        return
      authPolicy.value = res.authPolicy ?? (res.readonlyMode ? 'read_only' : 'guest_or_user')
      policyResolved.value = true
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
      if (seq !== fetchSeq)
        return
      errorState.value = {
        kind: 'load',
        detail: err instanceof YunleCommentsError ? err.message : undefined,
      }
      options.onError?.(err)
    }
    finally {
      if (seq === fetchSeq) {
        loading.value = false
        loadingMore.value = false
      }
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

  async function submit(submitOptions?: SubmitCommentOptions) {
    const isInlineReply = Boolean(submitOptions?.useReplyDraft)
    const targetReplyTo = submitOptions?.asRoot
      ? null
      : (replyTo.value ? { ...replyTo.value } : null)
    if (isInlineReply && !targetReplyTo)
      return
    const sourceRef = isInlineReply ? replyContentMd : contentMd
    const text = sourceRef.value.trim()
    if (!text || submitting.value || isReadonly.value)
      return
    if (!policyResolved.value && !currentUser.value && !hasResolvedToken.value)
      return
    if (requiresLogin.value) {
      errorState.value = { kind: 'auth' }
      options.onAuthRequired?.()
      return
    }
    submitting.value = true
    errorState.value = null
    noticeState.value = null

    const targetSpaceKey = toValue(options.spaceKey)
    const targetThreadKey = toValue(options.threadKey)
    const submittedReplyId = targetReplyTo?.id ?? null
    const submittedText = text
    let overrideToken: string | null | undefined

    try {
      if (options.beforeSubmit) {
        const pre = await options.beforeSubmit({
          threadKey: targetThreadKey,
          contentMd: text,
          replyTo: targetReplyTo,
          currentUser: currentUser.value,
        })
        if (!pre.ok) {
          if (pre.requireAuth) {
            authRequiredByServer.value = true
            errorState.value = pre.errorMessage ? { custom: pre.errorMessage } : { kind: 'auth' }
          }
          else {
            errorState.value = pre.errorMessage ? { custom: pre.errorMessage } : { kind: 'submit' }
          }
          return
        }
        overrideToken = pre.accessToken
      }
      if (!currentUser.value)
        saveProfile()

      const pageUrl = toValue(options.pageUrl) ?? (typeof window !== 'undefined' ? window.location.href : undefined)
      const payload = {
        threadKey: targetThreadKey,
        title: toValue(options.title),
        pageUrl,
        parentId: targetReplyTo?.id ?? null,
        nick: currentUser.value ? undefined : (nick.value.trim() || undefined),
        email: currentUser.value ? undefined : (email.value.trim() || undefined),
        website: currentUser.value ? undefined : (website.value.trim() || undefined),
        contentMd: text,
      }
      const res = overrideToken !== undefined
        ? await resolvedClient.value.createComment(targetSpaceKey, payload, { accessToken: overrideToken })
        : await resolvedClient.value.createComment(targetSpaceKey, payload)
      const sameContext = toValue(options.spaceKey) === targetSpaceKey
        && toValue(options.threadKey) === targetThreadKey
      const sameReplyTarget = !isInlineReply || replyTo.value?.id === submittedReplyId
      const draftMatchesSubmitted = sourceRef.value.trim() === submittedText
      if (sameContext && sameReplyTarget && draftMatchesSubmitted) {
        sourceRef.value = ''
        if (!submitOptions?.asRoot)
          replyTo.value = null
      }
      options.onSubmitted?.(res)
      if (res.comment.status === 'waiting') {
        noticeState.value = 'submittedWaiting'
      }
      else {
        noticeState.value = 'submittedSuccess'
        await fetchThread(false)
      }
    }
    catch (err) {
      if (err instanceof YunleCommentsError && (err.status === 401 || err.code === 'AUTH_REQUIRED')) {
        const res = await options.onSubmitUnauthorized?.({
          threadKey: targetThreadKey,
          contentMd: text,
          replyTo: targetReplyTo,
          currentUser: currentUser.value,
          accessToken: overrideToken ?? null,
        })
        if (res?.handled) {
          authRequiredByServer.value = Boolean(res.requireAuth)
          errorState.value = res.errorMessage
            ? { custom: res.errorMessage }
            : (res.requireAuth ? { kind: 'auth' } : null)
        }
        else {
          authRequiredByServer.value = true
          errorState.value = { kind: 'auth' }
          options.onAuthRequired?.()
        }
      }
      else {
        errorState.value = {
          kind: 'submit',
          detail: err instanceof YunleCommentsError ? err.message : undefined,
        }
      }
      options.onError?.(err)
    }
    finally {
      submitting.value = false
    }
  }

  async function submitReply() {
    await submit({ useReplyDraft: true })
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
      errorState.value = {
        kind: 'like',
        detail: err instanceof YunleCommentsError ? err.message : undefined,
      }
      options.onError?.(err)
    }
  }

  function hasLiked(id: string): boolean {
    return likedIds.value.has(id)
  }

  function startReply(item: CommentThreadItem) {
    if (isReadonly.value)
      return
    replyTo.value = {
      id: item.id,
      authorDisplay: item.authorDisplay,
    }
    noticeState.value = null
    errorState.value = null
  }

  function cancelReply() {
    replyTo.value = null
    replyContentMd.value = ''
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
      noticeState.value = 'reportSuccess'
    }
    catch (err) {
      errorState.value = {
        kind: 'report',
        detail: err instanceof YunleCommentsError ? err.message : undefined,
      }
      options.onError?.(err)
    }
  }

  if (options.autoLoad !== false) {
    onMounted(() => {
      loadProfile()
      void fetchThread(false)
    })

    watch(() => toValue(options.spaceKey), () => {
      policyResolved.value = false
      authPolicy.value = 'guest_or_user'
    })

    watch(() => [toValue(options.spaceKey), toValue(options.threadKey)], () => {
      replyTo.value = null
      replyContentMd.value = ''
      reportingId.value = null
      authRequiredByServer.value = false
      void fetchThread(false)
    })

    watch(() => {
      const u = currentUser.value
      return u ? `${u.id ?? ''}\0${u.displayName}\0${u.avatarUrl ?? ''}` : null
    }, (next, prev) => {
      if (next !== prev) {
        if (currentUser.value)
          authRequiredByServer.value = false
        hasResolvedToken.value = false
        likedIds.value = new Set()
        void fetchThread(false)
      }
    })
  }

  return {
    loading,
    loadingMore,
    submitting,
    errorMessage,
    noticeMessage,
    authPolicy,
    authRequiredByServer,
    currentUser,
    requiresLogin,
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
    replyContentMd,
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
    submitReply,
    toggleLike,
    hasLiked,
    startReply,
    cancelReply,
    toggleReport,
    submitReport,
    formatTime,
  }
}
