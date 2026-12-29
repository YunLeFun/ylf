<script setup lang="ts">
import type {
  CommentThreadItem,
  CreatedCommentResponse,
  ResolveThreadResponse,
  YunleCommentsClient,
} from '@yunlefun/comments'
import type {
  CommentThreadClasses,
  CommentThreadPart,
  CommentThreadPreset,
  CommentThreadSlotContext,
  CommentThreadTokens,
} from './comment-thread-types'
import type { CommentThreadMessages } from './i18n'
import type { CommentReplyTarget, CommentUserIdentity, UseCommentThreadOptions } from './useCommentThread'
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId, useSlots, watch } from 'vue'
import InlineReplyComposer from './InlineReplyComposer.vue'
import { useKeyboardAvoidance } from './keyboard-avoidance'
import { useCommentThread } from './useCommentThread'

const props = withDefaults(defineProps<{
  client?: YunleCommentsClient
  baseUrl?: string
  spaceKey: string
  threadKey: string
  title?: string
  pageUrl?: string
  readonly?: boolean
  showPoweredBy?: boolean
  poweredByHref?: string
  pageSize?: number
  scrollOffsetTop?: number
  preset?: CommentThreadPreset
  tokens?: CommentThreadTokens
  unstyled?: boolean
  classes?: CommentThreadClasses
  locale?: string
  messages?: Partial<CommentThreadMessages>
  currentUser?: CommentUserIdentity | null
  authLoading?: boolean
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>
  beforeSubmit?: UseCommentThreadOptions['beforeSubmit']
  onResolveUnauthorized?: UseCommentThreadOptions['onResolveUnauthorized']
  onSubmitUnauthorized?: UseCommentThreadOptions['onSubmitUnauthorized']
}>(), {
  baseUrl: 'https://api.yunle.fun',
  readonly: false,
  showPoweredBy: true,
  pageSize: 20,
  scrollOffsetTop: 72,
  preset: 'default',
  unstyled: false,
  authLoading: false,
})

const emit = defineEmits<{
  loaded: [payload: ResolveThreadResponse]
  submitted: [payload: CreatedCommentResponse]
  error: [error: unknown]
  login: []
  logout: []
  authRequired: []
}>()

defineSlots<{
  default?: (ctx: CommentThreadSlotContext) => unknown
  header?: (ctx: CommentThreadSlotContext) => unknown
  composer?: (ctx: CommentThreadSlotContext) => unknown
  loading?: (ctx: CommentThreadSlotContext) => unknown
  empty?: (ctx: CommentThreadSlotContext) => unknown
  item?: (ctx: CommentThreadSlotContext & { item: CommentThreadItem }) => unknown
  child?: (ctx: CommentThreadSlotContext & { child: CommentThreadItem, parent: CommentThreadItem }) => unknown
  more?: (ctx: CommentThreadSlotContext) => unknown
}>()

const slots = useSlots()

const isUnstyled = computed(() => props.unstyled || props.preset === 'unstyled')
const resolvedPreset = computed<CommentThreadPreset>(() => (isUnstyled.value ? 'unstyled' : props.preset))

const state = useCommentThread({
  client: () => props.client,
  baseUrl: () => props.baseUrl,
  spaceKey: () => props.spaceKey,
  threadKey: () => props.threadKey,
  title: () => props.title,
  pageUrl: () => props.pageUrl,
  readonly: () => props.readonly,
  pageSize: () => props.pageSize,
  currentUser: () => props.currentUser,
  authLoading: () => props.authLoading,
  locale: () => props.locale,
  messages: () => props.messages,
  getAccessToken: props.getAccessToken,
  beforeSubmit: props.beforeSubmit,
  onResolveUnauthorized: props.onResolveUnauthorized,
  onSubmitUnauthorized: props.onSubmitUnauthorized,
  onLoaded: payload => emit('loaded', payload),
  onSubmitted: payload => emit('submitted', payload),
  onAuthRequired: () => emit('authRequired'),
  onError: error => emit('error', error),
})

const {
  loading,
  loadingMore,
  submitting,
  errorMessage,
  noticeMessage,
  currentUser,
  requiresLogin,
  isReadonly,
  approvedCount,
  comments,
  nextCursor,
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
  locale: resolvedLocale,
  messages,
  fetchThread,
  submit,
  submitReply,
  toggleLike,
  hasLiked,
  startReply,
  cancelReply,
  toggleReport,
  submitReport,
  formatTime,
} = state

const mdTipId = useId()
const markBubbleId = useId()
const markMaskId = useId()
const rootRef = ref<HTMLElement | null>(null)
const pendingFocusReplyId = ref<string | null>(null)
const pendingRevealReplyId = ref<string | null>(null)
const {
  spacerHeight,
  spacerTarget,
  release: releaseKeyboardAvoidance,
  reset: resetKeyboardAvoidance,
} = useKeyboardAvoidance({
  rootRef,
  scrollOffsetTop: () => props.scrollOffsetTop,
})
const replyOpenedInlineId = ref<string | null>(null)
const mdTipRef = ref<HTMLElement | null>(null)
const mdTipOpen = ref(false)
const mdTipPinned = ref(false)
const failedAvatarUrls = ref<Set<string>>(new Set())
const poppingLikeIds = ref<Set<string>>(new Set())
const likePopTimers = new Map<string, ReturnType<typeof setTimeout>>()

function clearLikePop(id: string) {
  const timer = likePopTimers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    likePopTimers.delete(id)
  }
  if (!poppingLikeIds.value.has(id))
    return
  const next = new Set(poppingLikeIds.value)
  next.delete(id)
  poppingLikeIds.value = next
}

function triggerLikePop(id: string) {
  clearLikePop(id)
  const next = new Set(poppingLikeIds.value)
  next.add(id)
  poppingLikeIds.value = next
  likePopTimers.set(id, setTimeout(() => {
    clearLikePop(id)
  }, 400))
}

async function handleToggleLike(item: CommentThreadItem) {
  const wasLiked = hasLiked(item.id)
  await toggleLike(item)
  if (!wasLiked && hasLiked(item.id))
    triggerLikePop(item.id)
}

const hasMountedReplyTarget = computed(() => {
  const targetId = replyTo.value?.id
  if (!targetId)
    return false
  return comments.value.some(
    item => item.id === targetId || item.children.some(child => child.id === targetId),
  )
})

const showTopReplyBanner = computed(() => Boolean(
  replyTo.value
  && !hasMountedReplyTarget.value
  && replyOpenedInlineId.value !== replyTo.value.id,
))

function measureInlineReplyLayoutHeight(): number {
  const inlineEl = rootRef.value?.querySelector('[data-ylc-inline-reply="true"]')
  if (!(inlineEl instanceof HTMLElement))
    return 0
  const style = typeof window !== 'undefined' ? window.getComputedStyle(inlineEl) : null
  const marginTop = style ? Number.parseFloat(style.marginTop || '0') || 0 : 0
  const marginBottom = style ? Number.parseFloat(style.marginBottom || '0') || 0 : 0
  return Math.ceil(inlineEl.getBoundingClientRect().height + marginTop + marginBottom)
}

function handleCancelReply() {
  releaseKeyboardAvoidance({ collapsedHeight: measureInlineReplyLayoutHeight() })
  cancelReply()
}

function handleStartReply(item: CommentThreadItem) {
  if (isReadonly.value)
    return
  if (replyTo.value?.id === item.id) {
    pendingFocusReplyId.value = null
    pendingRevealReplyId.value = null
    replyOpenedInlineId.value = null
    releaseKeyboardAvoidance({ collapsedHeight: measureInlineReplyLayoutHeight() })
    cancelReply()
    return
  }
  replyOpenedInlineId.value = item.id
  pendingRevealReplyId.value = item.id
  pendingFocusReplyId.value = requiresLogin.value ? null : item.id
  startReply(item)
}

watch(
  () => loading.value,
  (nextLoading, prevLoading) => {
    if (!nextLoading || prevLoading || !replyTo.value || !rootRef.value || typeof document === 'undefined')
      return
    const activeEl = document.activeElement
    if (
      activeEl instanceof HTMLElement
      && rootRef.value.contains(activeEl)
      && activeEl.closest('[data-ylc-inline-reply="true"]')
      && (activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement)
    ) {
      pendingFocusReplyId.value = replyTo.value.id
    }
  },
  { flush: 'sync' },
)

watch(
  () => [replyTo.value?.id, isReadonly.value, state.authRequiredByServer.value, props.spaceKey, props.threadKey] as const,
  ([nextReplyId, nextReadonly, nextAuthRequired, nextSpace, nextThread], prev) => {
    if (!nextReplyId || (replyOpenedInlineId.value && replyOpenedInlineId.value !== nextReplyId))
      replyOpenedInlineId.value = null
    if (pendingFocusReplyId.value && pendingFocusReplyId.value !== nextReplyId)
      pendingFocusReplyId.value = null
    if (pendingRevealReplyId.value && pendingRevealReplyId.value !== nextReplyId)
      pendingRevealReplyId.value = null
    if (!prev)
      return
    const [, prevReadonly, prevAuthRequired, prevSpace, prevThread] = prev
    if (
      (nextReadonly && !prevReadonly)
      || (nextAuthRequired && !prevAuthRequired)
      || nextSpace !== prevSpace
      || nextThread !== prevThread
    ) {
      resetKeyboardAvoidance()
    }
  },
)

function handleTopSubmit() {
  void submit({ asRoot: !showTopReplyBanner.value })
}

function handleTopTextareaKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    if (!submitting.value && contentMd.value.trim())
      handleTopSubmit()
  }
}

function hasValidAvatar(url: string | null | undefined): url is string {
  return Boolean(url && !failedAvatarUrls.value.has(url))
}

function markAvatarFailed(url: string | null | undefined) {
  if (!url || failedAvatarUrls.value.has(url))
    return
  const next = new Set(failedAvatarUrls.value)
  next.add(url)
  failedAvatarUrls.value = next
}

function openMdTipOnHover() {
  if (!mdTipPinned.value)
    mdTipOpen.value = true
}

function closeMdTipOnLeave() {
  if (!mdTipPinned.value)
    mdTipOpen.value = false
}

function toggleMdTip() {
  mdTipPinned.value = !mdTipPinned.value
  mdTipOpen.value = mdTipPinned.value
}

function closeMdTip() {
  mdTipPinned.value = false
  mdTipOpen.value = false
}

function handleDocumentPointerDown(event: Event) {
  if (!mdTipOpen.value || !mdTipRef.value)
    return
  if (event.target instanceof Node && !mdTipRef.value.contains(event.target))
    closeMdTip()
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (mdTipOpen.value && event.key === 'Escape')
    closeMdTip()
}

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', handleDocumentPointerDown)
    document.addEventListener('keydown', handleDocumentKeydown)
  }
})

onBeforeUnmount(() => {
  failedAvatarUrls.value = new Set()
  for (const timer of likePopTimers.values())
    clearTimeout(timer)
  likePopTimers.clear()
  poppingLikeIds.value = new Set()
  if (typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', handleDocumentPointerDown)
    document.removeEventListener('keydown', handleDocumentKeydown)
  }
})

const slotCtx = reactive({
  loading: state.loading,
  loadingMore: state.loadingMore,
  submitting: state.submitting,
  errorMessage: state.errorMessage,
  noticeMessage: state.noticeMessage,
  authPolicy: state.authPolicy,
  currentUser: state.currentUser,
  requiresLogin: state.requiresLogin,
  serverReadonly: state.serverReadonly,
  isReadonly: state.isReadonly,
  thread: state.thread,
  approvedCount: state.approvedCount,
  comments: state.comments,
  nextCursor: state.nextCursor,
  likedIds: state.likedIds,
  nick: state.nick,
  email: state.email,
  website: state.website,
  contentMd: state.contentMd,
  replyContentMd: state.replyContentMd,
  replyTo: state.replyTo,
  reportingId: state.reportingId,
  reportReason: state.reportReason,
  reportDetail: state.reportDetail,
  reportOptions: state.reportOptions,
  locale: resolvedLocale,
  messages,
  fetchThread: state.fetchThread,
  refresh: state.refresh,
  loadMore: state.loadMore,
  submit: state.submit,
  submitReply: state.submitReply,
  toggleLike: state.toggleLike,
  hasLiked: state.hasLiked,
  startReply: state.startReply,
  cancelReply: state.cancelReply,
  toggleReport: state.toggleReport,
  submitReport: state.submitReport,
  formatTime: state.formatTime,
  spaceKey: props.spaceKey,
  threadKey: props.threadKey,
  setNick: (value: string) => { state.nick.value = value },
  setEmail: (value: string) => { state.email.value = value },
  setWebsite: (value: string) => { state.website.value = value },
  setContentMd: (value: string) => { state.contentMd.value = value },
  setReplyContentMd: (value: string) => { state.replyContentMd.value = value },
  setReportReason: (value: typeof state.reportReason.value) => { state.reportReason.value = value },
  setReportDetail: (value: string) => { state.reportDetail.value = value },
}) as unknown as CommentThreadSlotContext

const DEFAULT_CLASSES: Record<CommentThreadPart, string> = {
  root: 'ylc-root',
  header: 'ylc-header',
  title: 'ylc-title',
  count: 'ylc-count',
  powered: 'ylc-powered',
  composer: 'ylc-composer',
  metaRow: 'ylc-meta-row',
  input: 'ylc-input',
  replyBanner: 'ylc-reply-banner',
  textarea: 'ylc-textarea',
  actions: 'ylc-actions',
  hint: 'ylc-hint',
  button: 'ylc-btn',
  buttonGhost: 'ylc-btn ylc-btn--ghost',
  buttonSecondary: 'ylc-btn ylc-btn--secondary',
  buttonSmall: 'ylc-btn ylc-btn--sm',
  notice: 'ylc-notice',
  noticeOk: 'ylc-notice--ok',
  noticeErr: 'ylc-notice--err',
  empty: 'ylc-empty',
  list: 'ylc-list',
  item: 'ylc-item',
  itemMain: 'ylc-item-main',
  avatar: 'ylc-avatar',
  avatarFallback: 'ylc-avatar ylc-avatar--fallback',
  body: 'ylc-body',
  itemMeta: 'ylc-item-meta',
  author: 'ylc-author',
  badge: 'ylc-badge',
  time: 'ylc-time',
  content: 'ylc-content',
  itemActions: 'ylc-item-actions',
  reportBox: 'ylc-report-box',
  select: 'ylc-select',
  children: 'ylc-children',
  child: 'ylc-child',
  replyTo: 'ylc-reply-to',
  more: 'ylc-more',
}

function partClass(part: CommentThreadPart, extraActive = false): string | undefined {
  const tokens: string[] = []
  if (!isUnstyled.value && DEFAULT_CLASSES[part])
    tokens.push(DEFAULT_CLASSES[part])
  const custom = props.classes?.[part]
  if (custom)
    tokens.push(custom)
  if (!isUnstyled.value && extraActive)
    tokens.push('ylc-is-active')
  return tokens.length > 0 ? tokens.join(' ') : undefined
}

function noticeClass(kind: 'ok' | 'err'): string | undefined {
  const base = partClass('notice')
  const mod = partClass(kind === 'ok' ? 'noticeOk' : 'noticeErr')
  const combined = [base, mod].filter(Boolean).join(' ')
  return combined || undefined
}

defineExpose({
  contentMd,
  replyContentMd,
  replyTo,
  authRequiredByServer: state.authRequiredByServer,
  errorMessage,
  noticeMessage,
  setContentMd: (value: string) => { contentMd.value = value },
  setReplyContentMd: (value: string) => { replyContentMd.value = value },
  setReplyTo: (value: CommentReplyTarget | null) => { replyTo.value = value },
  setAuthRequired: (value: boolean) => { state.authRequiredByServer.value = value },
  setErrorMessage: (value: string) => { errorMessage.value = value },
  refresh: state.refresh,
})
</script>

<template>
  <slot v-if="slots.default" v-bind="slotCtx" />
  <section
    v-else
    ref="rootRef"
    :class="partClass('root')"
    :style="tokens"
    data-ylc-part="root"
    :data-ylc-preset="resolvedPreset"
    :data-comment-ready="!loading ? 'true' : 'false'"
    :data-readonly="isReadonly ? 'true' : 'false'"
    :data-space-key="spaceKey"
  >
    <slot name="header" v-bind="slotCtx">
      <header :class="partClass('header')" data-ylc-part="header">
        <h3 :class="partClass('title')" data-ylc-part="title">
          {{ messages.title }}
          <span :class="partClass('count')" data-ylc-part="count" data-testid="yunle-comment-count">{{ approvedCount }}</span>
        </h3>
        <span v-if="showPoweredBy" :class="partClass('powered')" data-ylc-part="powered">
          <span>{{ messages.poweredByPrefix }}</span>{{ ' ' }}<component
            :is="poweredByHref ? 'a' : 'span'"
            :class="isUnstyled ? undefined : 'ylc-powered-brand'"
            :href="poweredByHref || undefined"
            :target="poweredByHref ? '_blank' : undefined"
            :rel="poweredByHref ? 'noopener noreferrer' : undefined"
          >
            <svg
              :class="isUnstyled ? undefined : 'ylc-powered-mark'"
              width="16"
              height="16"
              viewBox="0 0 48 48"
              fill="none"
              aria-hidden="true"
            >
              <defs>
                <path :id="markBubbleId" d="M6 35.6c0-4.8 3.2-8.4 7.6-8.8 1.2-4 4.6-6.4 8.4-5.8 2.4-3.4 6.1-4.6 9.8-3.8 4.6 1 7.8 4.8 8.2 9.6 2.9 1.4 4.8 4.4 4.8 8 0 5.5-4.5 9.4-10.6 9.4H20.4c-2.2 3.2-5.9 5.6-8.8 6-1.4.2-2.1-.8-1.3-2.2 1-1.7 1.8-3.4 1.9-5.2-3.8-1.1-6.2-3.8-6.2-7.2Z" />
                <mask :id="markMaskId">
                  <rect width="48" height="48" fill="#fff" />
                  <use :href="`#${markBubbleId}`" fill="#000" stroke="#000" stroke-width="5.6" stroke-linejoin="round" transform="matrix(.8 0 0 .8 -2.62 .95)" />
                </mask>
              </defs>
              <g fill="currentColor">
                <g :mask="`url(#${markMaskId})`">
                  <use :href="`#${markBubbleId}`" transform="matrix(-.648 0 0 .648 49.7 -2.73)" />
                </g>
                <use :href="`#${markBubbleId}`" transform="matrix(.8 0 0 .8 -2.62 .95)" />
              </g>
            </svg>
            <strong>{{ messages.poweredByName }}</strong>
          </component><template v-if="messages.poweredBySuffix">{{ ' ' }}<span>{{ messages.poweredBySuffix }}</span></template>
        </span>
      </header>
    </slot>

    <slot name="composer" v-bind="slotCtx">
      <div
        v-if="!isReadonly && requiresLogin"
        :class="[partClass('composer'), isUnstyled ? undefined : 'ylc-auth-gate-box'].filter(Boolean).join(' ') || undefined"
        data-ylc-part="composer"
        data-ylc-auth-gate="true"
      >
        <div
          v-if="replyTo && showTopReplyBanner"
          :class="[partClass('replyBanner'), isUnstyled ? undefined : 'ylc-reply-banner--gate'].filter(Boolean).join(' ') || undefined"
          data-ylc-part="reply-banner"
        >
          <span>{{ messages.replyingToPrefix }} <strong>@{{ replyTo.authorDisplay }}</strong><template v-if="messages.replyingToSuffix"> {{ messages.replyingToSuffix }}</template></span>
          <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" @click="cancelReply">
            {{ messages.cancel }}
          </button>
        </div>
        <div :class="isUnstyled ? undefined : 'ylc-auth-gate'">
          <p :class="isUnstyled ? undefined : 'ylc-auth-gate-text'">
            {{ messages.loginRequiredPrompt }}
          </p>
          <button
            type="button"
            :class="[partClass('button'), isUnstyled ? undefined : 'ylc-login-btn'].filter(Boolean).join(' ') || undefined"
            data-ylc-part="button"
            data-testid="yunle-login-btn"
            :disabled="authLoading"
            @click="emit('login')"
          >
            <svg
              :class="isUnstyled ? undefined : 'ylc-login-mark'"
              width="16"
              height="11"
              viewBox="0 0 100 70"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M44 35 27.5 44.526V25.474L44 35Z" />
              <path d="M74 35a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
              <path fill-rule="evenodd" d="M85 0H15v15H0v40h15v15h70V55h15V15H85V0Zm0 15H15v40h70V15Z" clip-rule="evenodd" />
            </svg>
            <span>{{ authLoading ? messages.loggingIn : messages.loginAction }}</span>
          </button>
        </div>
      </div>
      <div v-else-if="!isReadonly && loading && !currentUser" :class="partClass('empty')" data-ylc-part="loading">
        {{ messages.loading }}
      </div>
      <form v-else-if="!isReadonly" :class="partClass('composer')" data-ylc-part="composer" @submit.prevent="handleTopSubmit">
        <div v-if="currentUser" :class="isUnstyled ? undefined : 'ylc-user-bar'" data-testid="yunle-user-bar">
          <div :class="isUnstyled ? undefined : 'ylc-user-info'">
            <img
              v-if="hasValidAvatar(currentUser.avatarUrl)"
              :src="currentUser.avatarUrl"
              :alt="currentUser.displayName"
              :class="isUnstyled ? undefined : 'ylc-user-avatar'"
              referrerpolicy="no-referrer"
              @error="markAvatarFailed(currentUser.avatarUrl)"
            >
            <div v-else :class="isUnstyled ? undefined : 'ylc-user-avatar ylc-user-avatar--fallback'">
              {{ currentUser.displayName.slice(0, 1) }}
            </div>
            <span>{{ messages.commentingAsPrefix }}<strong>{{ currentUser.displayName }}</strong></span>
          </div>
          <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" data-testid="yunle-logout-btn" @click="emit('logout')">
            {{ messages.logoutAction }}
          </button>
        </div>
        <div v-else :class="partClass('metaRow')" data-ylc-part="meta-row">
          <input v-model="nick" type="text" :class="partClass('input')" data-ylc-part="input" :placeholder="messages.nickPlaceholder" maxlength="50" autocomplete="nickname">
          <input v-model="email" type="email" :class="partClass('input')" data-ylc-part="input" :placeholder="messages.emailPlaceholder" maxlength="200" autocomplete="email">
          <input v-model="website" type="url" :class="partClass('input')" data-ylc-part="input" :placeholder="messages.websitePlaceholder" maxlength="200" autocomplete="url">
        </div>

        <div v-if="replyTo && showTopReplyBanner" :class="partClass('replyBanner')" data-ylc-part="reply-banner">
          <span>{{ messages.replyingToPrefix }} <strong>@{{ replyTo.authorDisplay }}</strong><template v-if="messages.replyingToSuffix"> {{ messages.replyingToSuffix }}</template></span>
          <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" @click="cancelReply">
            {{ messages.cancel }}
          </button>
        </div>

        <textarea
          v-model="contentMd"
          :class="partClass('textarea')"
          data-ylc-part="textarea"
          rows="4"
          :placeholder="messages.contentPlaceholder"
          required
          @keydown="handleTopTextareaKeydown"
        />

        <div :class="partClass('actions')" data-ylc-part="actions">
          <div
            ref="mdTipRef"
            :class="partClass('hint')"
            data-ylc-part="hint"
            :data-open="mdTipOpen ? 'true' : 'false'"
            @mouseenter="openMdTipOnHover"
            @mouseleave="closeMdTipOnLeave"
          >
            <button
              type="button"
              :class="isUnstyled ? undefined : 'ylc-md-tip-trigger'"
              :aria-expanded="mdTipOpen ? 'true' : 'false'"
              :aria-controls="mdTipOpen ? mdTipId : undefined"
              :title="messages.markdownTipTitle"
              @click="toggleMdTip"
            >
              <span :class="isUnstyled ? undefined : 'ylc-md-tip-icon'" aria-hidden="true">?</span>
              <span>{{ messages.markdownTipLabel }}</span>
            </button>
            <div
              v-if="mdTipOpen"
              :id="mdTipId"
              role="tooltip"
              :class="isUnstyled ? undefined : 'ylc-md-tip-popover'"
            >
              <strong :class="isUnstyled ? undefined : 'ylc-md-tip-title'">{{ messages.markdownTipTitle }}</strong>
              <ul :class="isUnstyled ? undefined : 'ylc-md-tip-list'">
                <li v-for="tip in messages.markdownTipItems" :key="tip.syntax">
                  <code>{{ tip.syntax }}</code>
                  <span>{{ tip.label }}</span>
                </li>
              </ul>
            </div>
          </div>
          <button type="submit" :class="partClass('button')" data-ylc-part="button" :disabled="submitting || !contentMd.trim()">
            {{ submitting ? messages.submitting : (showTopReplyBanner ? messages.submitReply : messages.submit) }}
          </button>
        </div>
      </form>
      <p v-else :class="partClass('notice')" data-ylc-part="notice">
        {{ messages.readonlyNotice }}
      </p>
    </slot>

    <p v-if="noticeMessage" :class="noticeClass('ok')" data-ylc-part="notice-ok" role="status">
      {{ noticeMessage }}
    </p>
    <p v-if="errorMessage && !hasMountedReplyTarget" :class="noticeClass('err')" data-ylc-part="notice-err" role="alert">
      {{ errorMessage }}
    </p>

    <slot v-if="loading" name="loading" v-bind="slotCtx">
      <div :class="partClass('empty')" data-ylc-part="loading">
        {{ messages.loading }}
      </div>
    </slot>
    <slot v-else-if="comments.length === 0" name="empty" v-bind="slotCtx">
      <div :class="partClass('empty')" data-ylc-part="empty">
        {{ messages.empty }}
      </div>
    </slot>

    <ul v-else :class="partClass('list')" data-ylc-part="list">
      <li
        v-for="item in comments"
        :key="item.id"
        :class="partClass('item')"
        data-ylc-part="item"
        :data-comment-id="item.id"
        :data-pinned="item.isPinned ? 'true' : 'false'"
        :data-deleted="item.status === 'deleted' ? 'true' : 'false'"
        :data-has-replies="item.children.length > 0 ? 'true' : 'false'"
      >
        <slot name="item" v-bind="{ ...slotCtx, item }">
          <div :class="partClass('itemMain')" data-ylc-part="item-main">
            <img
              v-if="hasValidAvatar(item.avatarUrl)"
              :src="item.avatarUrl"
              :alt="item.authorDisplay"
              :class="partClass('avatar')"
              data-ylc-part="avatar"
              loading="lazy"
              referrerpolicy="no-referrer"
              @error="markAvatarFailed(item.avatarUrl)"
            >
            <div v-else :class="partClass('avatarFallback')" data-ylc-part="avatar-fallback">
              {{ item.authorDisplay.slice(0, 1) }}
            </div>
            <div :class="partClass('body')" data-ylc-part="body">
              <div :class="partClass('itemMeta')" data-ylc-part="item-meta">
                <span :class="partClass('author')" data-ylc-part="author">{{ item.authorDisplay }}</span>
                <span v-if="item.badge" :class="partClass('badge')" data-ylc-part="badge" data-badge-kind="author">{{ item.badge }}</span>
                <span v-if="item.isPinned" :class="partClass('badge')" data-ylc-part="badge" data-badge-kind="pinned">{{ messages.pinnedBadge }}</span>
                <time :class="partClass('time')" data-ylc-part="time">{{ formatTime(item.createdAt) }}</time>
              </div>
              <div :class="partClass('content')" data-ylc-part="content" v-html="item.contentHtml" />
              <div v-if="item.status !== 'deleted'" :class="partClass('itemActions')" data-ylc-part="item-actions">
                <button
                  type="button"
                  :class="[partClass('buttonGhost', hasLiked(item.id)), isUnstyled ? undefined : 'ylc-action-btn'].filter(Boolean).join(' ') || undefined"
                  data-ylc-part="button-ghost"
                  data-action="like"
                  :aria-label="`${messages.likeAction} (${item.likeCount})`"
                  :aria-pressed="hasLiked(item.id) ? 'true' : 'false'"
                  :data-active="hasLiked(item.id) ? 'true' : 'false'"
                  @click="handleToggleLike(item)"
                >
                  <svg
                    :class="isUnstyled ? undefined : ['ylc-action-icon', 'ylc-like-icon', { 'is-popping': poppingLikeIds.has(item.id) }]"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.75"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                    @animationend="clearLikePop(item.id)"
                  >
                    <path d="M7 10v12" />
                    <path
                      d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"
                      :fill="hasLiked(item.id) ? 'currentColor' : 'none'"
                    />
                  </svg>
                  <span v-if="item.likeCount > 0" :class="isUnstyled ? undefined : 'ylc-like-count'">{{ item.likeCount }}</span>
                </button>
                <button
                  type="button"
                  :class="[partClass('buttonGhost', replyTo?.id === item.id), isUnstyled ? undefined : 'ylc-action-btn'].filter(Boolean).join(' ') || undefined"
                  data-ylc-part="button-ghost"
                  data-action="reply"
                  :data-active="replyTo?.id === item.id ? 'true' : 'false'"
                  :aria-expanded="replyTo?.id === item.id ? 'true' : 'false'"
                  @click="handleStartReply(item)"
                >
                  <svg
                    :class="isUnstyled ? undefined : 'ylc-action-icon'"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.75"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
                  </svg>
                  <span>{{ messages.replyAction }}</span>
                </button>
                <button
                  type="button"
                  :class="[partClass('buttonGhost'), isUnstyled ? undefined : 'ylc-action-btn ylc-action-report'].filter(Boolean).join(' ') || undefined"
                  data-ylc-part="button-ghost"
                  data-action="report"
                  :aria-label="messages.reportAction"
                  :title="messages.reportAction"
                  @click="toggleReport(item.id)"
                >
                  <svg
                    :class="isUnstyled ? undefined : 'ylc-action-icon'"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.75"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                    <line x1="4" x2="4" y1="22" y2="15" />
                  </svg>
                </button>
              </div>

              <div v-if="reportingId === item.id" :class="partClass('reportBox')" data-ylc-part="report-box">
                <select v-model="reportReason" :class="partClass('select')" data-ylc-part="select">
                  <option v-for="opt in reportOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
                <input v-model="reportDetail" type="text" :class="partClass('input')" data-ylc-part="input" :placeholder="messages.reportDetailPlaceholder" maxlength="300">
                <button type="button" :class="partClass('buttonSmall')" data-ylc-part="button-small" @click="submitReport(item)">
                  {{ messages.submitReport }}
                </button>
              </div>

              <InlineReplyComposer
                v-if="!isReadonly && replyTo?.id === item.id"
                :reply-to="replyTo"
                :requires-login="requiresLogin"
                :current-user="currentUser"
                :auth-loading="authLoading"
                :submitting="submitting"
                :model-value="replyContentMd"
                :nick="nick"
                :email="email"
                :website="website"
                :messages="messages"
                :error-message="errorMessage"
                :auto-focus="pendingFocusReplyId === item.id"
                :auto-reveal="pendingRevealReplyId === item.id"
                :is-unstyled="isUnstyled"
                :part-class="partClass"
                :notice-class="noticeClass"
                @update:model-value="replyContentMd = $event"
                @update:nick="nick = $event"
                @update:email="email = $event"
                @update:website="website = $event"
                @focus-consumed="pendingFocusReplyId = null"
                @reveal-consumed="pendingRevealReplyId = null"
                @submit="submitReply"
                @cancel="handleCancelReply"
                @login="emit('login')"
              />

              <ul v-if="item.children.length > 0" :class="partClass('children')" data-ylc-part="children">
                <li v-for="child in item.children" :key="child.id" :class="partClass('child')" data-ylc-part="child" :data-comment-id="child.id">
                  <slot name="child" v-bind="{ ...slotCtx, child, parent: item }">
                    <div :class="isUnstyled ? undefined : 'ylc-child-main'">
                      <img
                        v-if="hasValidAvatar(child.avatarUrl)"
                        :src="child.avatarUrl"
                        :alt="child.authorDisplay"
                        :class="isUnstyled ? undefined : 'ylc-avatar ylc-avatar--sm'"
                        data-ylc-part="avatar"
                        loading="lazy"
                        referrerpolicy="no-referrer"
                        @error="markAvatarFailed(child.avatarUrl)"
                      >
                      <div v-else :class="isUnstyled ? undefined : 'ylc-avatar ylc-avatar--sm ylc-avatar--fallback'" data-ylc-part="avatar-fallback">
                        {{ child.authorDisplay.slice(0, 1) }}
                      </div>
                      <div :class="partClass('body')" data-ylc-part="body">
                        <div :class="partClass('itemMeta')" data-ylc-part="item-meta">
                          <span :class="partClass('author')" data-ylc-part="author">{{ child.authorDisplay }}</span>
                          <span v-if="child.badge" :class="partClass('badge')" data-ylc-part="badge" data-badge-kind="author">{{ child.badge }}</span>
                          <span v-if="child.replyToSnapshot" :class="partClass('replyTo')" data-ylc-part="reply-to">{{ messages.replyToPrefix }} @{{ child.replyToSnapshot.authorDisplay }}</span>
                          <time :class="partClass('time')" data-ylc-part="time">{{ formatTime(child.createdAt) }}</time>
                        </div>
                        <div :class="partClass('content')" data-ylc-part="content" v-html="child.contentHtml" />
                        <div v-if="child.status !== 'deleted'" :class="partClass('itemActions')" data-ylc-part="item-actions">
                          <button
                            type="button"
                            :class="[partClass('buttonGhost', hasLiked(child.id)), isUnstyled ? undefined : 'ylc-action-btn'].filter(Boolean).join(' ') || undefined"
                            data-ylc-part="button-ghost"
                            data-action="like"
                            :aria-label="`${messages.likeAction} (${child.likeCount})`"
                            :aria-pressed="hasLiked(child.id) ? 'true' : 'false'"
                            :data-active="hasLiked(child.id) ? 'true' : 'false'"
                            @click="handleToggleLike(child)"
                          >
                            <svg
                              :class="isUnstyled ? undefined : ['ylc-action-icon', 'ylc-like-icon', { 'is-popping': poppingLikeIds.has(child.id) }]"
                              width="16"
                              height="16"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.75"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                              @animationend="clearLikePop(child.id)"
                            >
                              <path d="M7 10v12" />
                              <path
                                d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"
                                :fill="hasLiked(child.id) ? 'currentColor' : 'none'"
                              />
                            </svg>
                            <span v-if="child.likeCount > 0" :class="isUnstyled ? undefined : 'ylc-like-count'">{{ child.likeCount }}</span>
                          </button>
                          <button
                            type="button"
                            :class="[partClass('buttonGhost', replyTo?.id === child.id), isUnstyled ? undefined : 'ylc-action-btn'].filter(Boolean).join(' ') || undefined"
                            data-ylc-part="button-ghost"
                            data-action="reply"
                            :data-active="replyTo?.id === child.id ? 'true' : 'false'"
                            :aria-expanded="replyTo?.id === child.id ? 'true' : 'false'"
                            @click="handleStartReply(child)"
                          >
                            <svg
                              :class="isUnstyled ? undefined : 'ylc-action-icon'"
                              width="14"
                              height="14"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.75"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
                            </svg>
                            <span>{{ messages.replyAction }}</span>
                          </button>
                        </div>
                        <InlineReplyComposer
                          v-if="!isReadonly && replyTo?.id === child.id"
                          :reply-to="replyTo"
                          :requires-login="requiresLogin"
                          :current-user="currentUser"
                          :auth-loading="authLoading"
                          :submitting="submitting"
                          :model-value="replyContentMd"
                          :nick="nick"
                          :email="email"
                          :website="website"
                          :messages="messages"
                          :error-message="errorMessage"
                          :auto-focus="pendingFocusReplyId === child.id"
                          :auto-reveal="pendingRevealReplyId === child.id"
                          :is-unstyled="isUnstyled"
                          :part-class="partClass"
                          :notice-class="noticeClass"
                          @update:model-value="replyContentMd = $event"
                          @update:nick="nick = $event"
                          @update:email="email = $event"
                          @update:website="website = $event"
                          @focus-consumed="pendingFocusReplyId = null"
                          @reveal-consumed="pendingRevealReplyId = null"
                          @submit="submitReply"
                          @cancel="handleCancelReply"
                          @login="emit('login')"
                        />
                      </div>
                    </div>
                  </slot>
                </li>
              </ul>
            </div>
          </div>
        </slot>
      </li>
      <li
        v-if="spacerHeight > 0 && spacerTarget === 'list'"
        aria-hidden="true"
        data-ylc-keyboard-spacer="true"
        :style="{ height: `${spacerHeight}px`, listStyle: 'none', flexShrink: 0 }"
      />
    </ul>

    <div v-if="nextCursor" :class="partClass('more')" data-ylc-part="more">
      <slot name="more" v-bind="slotCtx">
        <button type="button" :class="partClass('buttonSecondary')" data-ylc-part="button-secondary" :disabled="loadingMore" @click="fetchThread(true)">
          {{ loadingMore ? messages.loadingMore : messages.loadMore }}
        </button>
      </slot>
    </div>

    <div
      v-if="spacerHeight > 0 && spacerTarget === 'root'"
      aria-hidden="true"
      data-ylc-keyboard-spacer="true"
      :style="{ height: `${spacerHeight}px`, flexShrink: 0 }"
    />
  </section>
</template>
