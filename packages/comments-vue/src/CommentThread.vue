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
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId, useSlots } from 'vue'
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
  pageSize?: number
  preset?: CommentThreadPreset
  tokens?: CommentThreadTokens
  unstyled?: boolean
  classes?: CommentThreadClasses
  locale?: string
  messages?: Partial<CommentThreadMessages>
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>
}>(), {
  baseUrl: 'https://api.yunle.fun',
  readonly: false,
  showPoweredBy: true,
  pageSize: 20,
  preset: 'default',
  unstyled: false,
})

const emit = defineEmits<{
  loaded: [payload: ResolveThreadResponse]
  submitted: [payload: CreatedCommentResponse]
  error: [error: unknown]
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
  locale: () => props.locale,
  messages: () => props.messages,
  getAccessToken: props.getAccessToken,
  onLoaded: payload => emit('loaded', payload),
  onSubmitted: payload => emit('submitted', payload),
  onError: error => emit('error', error),
})

const {
  loading,
  loadingMore,
  submitting,
  errorMessage,
  noticeMessage,
  isReadonly,
  approvedCount,
  comments,
  nextCursor,
  nick,
  email,
  website,
  contentMd,
  replyTo,
  reportingId,
  reportReason,
  reportDetail,
  reportOptions,
  locale: resolvedLocale,
  messages,
  fetchThread,
  submit,
  toggleLike,
  hasLiked,
  startReply,
  cancelReply,
  toggleReport,
  submitReport,
  formatTime,
} = state

const mdTipId = useId()
const mdTipRef = ref<HTMLElement | null>(null)
const mdTipOpen = ref(false)
const mdTipPinned = ref(false)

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
</script>

<template>
  <slot v-if="slots.default" v-bind="slotCtx" />
  <section
    v-else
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
          <span>{{ messages.poweredByPrefix }}</span>{{ ' ' }}<strong>{{ messages.poweredByName }}</strong><template v-if="messages.poweredBySuffix">{{ ' ' }}<span>{{ messages.poweredBySuffix }}</span></template>
        </span>
      </header>
    </slot>

    <slot name="composer" v-bind="slotCtx">
      <form v-if="!isReadonly" :class="partClass('composer')" data-ylc-part="composer" @submit.prevent="submit">
        <div :class="partClass('metaRow')" data-ylc-part="meta-row">
          <input v-model="nick" type="text" :class="partClass('input')" data-ylc-part="input" :placeholder="messages.nickPlaceholder" maxlength="50" autocomplete="nickname">
          <input v-model="email" type="email" :class="partClass('input')" data-ylc-part="input" :placeholder="messages.emailPlaceholder" maxlength="200" autocomplete="email">
          <input v-model="website" type="url" :class="partClass('input')" data-ylc-part="input" :placeholder="messages.websitePlaceholder" maxlength="200" autocomplete="url">
        </div>

        <div v-if="replyTo" :class="partClass('replyBanner')" data-ylc-part="reply-banner">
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
            {{ submitting ? messages.submitting : (replyTo ? messages.submitReply : messages.submit) }}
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
    <p v-if="errorMessage" :class="noticeClass('err')" data-ylc-part="notice-err" role="alert">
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
              v-if="item.avatarUrl"
              :src="item.avatarUrl"
              :alt="item.authorDisplay"
              :class="partClass('avatar')"
              data-ylc-part="avatar"
              loading="lazy"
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
                  :class="partClass('buttonGhost', hasLiked(item.id))"
                  data-ylc-part="button-ghost"
                  data-action="like"
                  :aria-label="`${messages.likeAction} (${item.likeCount})`"
                  :aria-pressed="hasLiked(item.id) ? 'true' : 'false'"
                  :data-active="hasLiked(item.id) ? 'true' : 'false'"
                  @click="toggleLike(item)"
                >
                  👍 {{ item.likeCount }}
                </button>
                <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" data-action="reply" @click="startReply(item)">
                  {{ messages.replyAction }}
                </button>
                <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" data-action="report" @click="toggleReport(item.id)">
                  {{ messages.reportAction }}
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

              <ul v-if="item.children.length > 0" :class="partClass('children')" data-ylc-part="children">
                <li v-for="child in item.children" :key="child.id" :class="partClass('child')" data-ylc-part="child" :data-comment-id="child.id">
                  <slot name="child" v-bind="{ ...slotCtx, child, parent: item }">
                    <div :class="partClass('itemMeta')" data-ylc-part="item-meta">
                      <span :class="partClass('author')" data-ylc-part="author">{{ child.authorDisplay }}</span>
                      <span v-if="child.replyToSnapshot" :class="partClass('replyTo')" data-ylc-part="reply-to">{{ messages.replyToPrefix }} @{{ child.replyToSnapshot.authorDisplay }}</span>
                      <time :class="partClass('time')" data-ylc-part="time">{{ formatTime(child.createdAt) }}</time>
                    </div>
                    <div :class="partClass('content')" data-ylc-part="content" v-html="child.contentHtml" />
                    <div v-if="child.status !== 'deleted'" :class="partClass('itemActions')" data-ylc-part="item-actions">
                      <button
                        type="button"
                        :class="partClass('buttonGhost', hasLiked(child.id))"
                        data-ylc-part="button-ghost"
                        data-action="like"
                        :aria-label="`${messages.likeAction} (${child.likeCount})`"
                        :aria-pressed="hasLiked(child.id) ? 'true' : 'false'"
                        :data-active="hasLiked(child.id) ? 'true' : 'false'"
                        @click="toggleLike(child)"
                      >
                        👍 {{ child.likeCount }}
                      </button>
                      <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" data-action="reply" @click="startReply(child)">
                        {{ messages.replyAction }}
                      </button>
                    </div>
                  </slot>
                </li>
              </ul>
            </div>
          </div>
        </slot>
      </li>
    </ul>

    <div v-if="nextCursor" :class="partClass('more')" data-ylc-part="more">
      <slot name="more" v-bind="slotCtx">
        <button type="button" :class="partClass('buttonSecondary')" data-ylc-part="button-secondary" :disabled="loadingMore" @click="fetchThread(true)">
          {{ loadingMore ? messages.loadingMore : messages.loadMore }}
        </button>
      </slot>
    </div>
  </section>
</template>
