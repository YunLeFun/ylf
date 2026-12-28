<script setup lang="ts">
import type {
  CommentThreadItem,
  CreatedCommentResponse,
  ReportReasonCode,
  ResolveThreadResponse,
} from '@yunlefun/comments'
import { YunleCommentsClient, YunleCommentsError } from '@yunlefun/comments'
import { computed, onMounted, ref, watch } from 'vue'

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
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>
}>(), {
  baseUrl: 'https://api.yunle.fun',
  readonly: false,
  showPoweredBy: true,
  pageSize: 20,
})

const emit = defineEmits<{
  loaded: [payload: ResolveThreadResponse]
  submitted: [payload: CreatedCommentResponse]
  error: [error: unknown]
}>()

const STORAGE_KEY = 'yunle-comments-guest-profile'

const resolvedClient = computed(() => props.client ?? new YunleCommentsClient({
  baseUrl: props.baseUrl,
  getAccessToken: props.getAccessToken,
}))

const loading = ref(true)
const loadingMore = ref(false)
const submitting = ref(false)
const errorMessage = ref('')
const noticeMessage = ref('')
const serverReadonly = ref(false)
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

const isReadonly = computed(() => props.readonly || serverReadonly.value)

const reportOptions: Array<{ value: ReportReasonCode, label: string }> = [
  { value: 'spam', label: '垃圾广告' },
  { value: 'harassment', label: '骚扰/人身攻击' },
  { value: 'illegal', label: '违法违规' },
  { value: 'nsfw', label: '不当内容' },
  { value: 'other', label: '其他' },
]

function loadProfile() {
  if (typeof window === 'undefined')
    return
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as Record<string, string>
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
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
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
  return new Intl.DateTimeFormat('zh-CN', {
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
    const res = await resolvedClient.value.resolveThread(props.spaceKey, props.threadKey, {
      cursor: append ? nextCursor.value : null,
      limit: props.pageSize,
    })
    serverReadonly.value = res.readonlyMode
    approvedCount.value = res.thread?.approvedCount ?? 0
    nextCursor.value = res.nextCursor
    comments.value = append ? [...comments.value, ...res.comments] : res.comments
    const nextLiked = new Set(append ? likedIds.value : [])
    for (const [id, rx] of Object.entries(res.myReactions.comments)) {
      if (rx.includes('like'))
        nextLiked.add(id)
    }
    likedIds.value = nextLiked
    emit('loaded', res)
  }
  catch (err) {
    errorMessage.value = err instanceof YunleCommentsError
      ? `评论加载失败：${err.message}`
      : '评论服务暂时不可用，请稍后重试。'
    emit('error', err)
  }
  finally {
    loading.value = false
    loadingMore.value = false
  }
}

async function submitComment() {
  const text = contentMd.value.trim()
  if (!text || submitting.value || isReadonly.value)
    return
  submitting.value = true
  errorMessage.value = ''
  noticeMessage.value = ''
  saveProfile()

  try {
    const pageUrl = props.pageUrl ?? (typeof window !== 'undefined' ? window.location.href : undefined)
    const res = await resolvedClient.value.createComment(props.spaceKey, {
      threadKey: props.threadKey,
      title: props.title,
      pageUrl,
      parentId: replyTo.value?.id ?? null,
      nick: nick.value.trim() || undefined,
      email: email.value.trim() || undefined,
      website: website.value.trim() || undefined,
      contentMd: text,
    })
    contentMd.value = ''
    replyTo.value = null
    emit('submitted', res)
    if (res.comment.status === 'waiting') {
      noticeMessage.value = '评论已提交，正在等待审核通过后展示。'
    }
    else {
      noticeMessage.value = '评论发布成功！'
      await fetchThread(false)
    }
  }
  catch (err) {
    errorMessage.value = err instanceof YunleCommentsError
      ? `发布失败：${err.message}`
      : '发布失败，请稍后重试。'
    emit('error', err)
  }
  finally {
    submitting.value = false
  }
}

async function toggleLike(item: CommentThreadItem) {
  try {
    const res = await resolvedClient.value.toggleReaction(props.spaceKey, {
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
      ? `操作失败：${err.message}`
      : '点赞失败，请稍后重试。'
    emit('error', err)
  }
}

async function submitReport(item: CommentThreadItem) {
  try {
    await resolvedClient.value.createReport(props.spaceKey, {
      commentId: item.id,
      reasonCode: reportReason.value,
      detail: reportDetail.value.trim() || undefined,
    })
    reportingId.value = null
    reportDetail.value = ''
    noticeMessage.value = '已收到你的举报，感谢共同维护讨论环境。'
  }
  catch (err) {
    errorMessage.value = err instanceof YunleCommentsError
      ? `举报失败：${err.message}`
      : '举报失败，请稍后重试。'
    emit('error', err)
  }
}

function startReply(item: CommentThreadItem) {
  replyTo.value = item
  noticeMessage.value = ''
}

onMounted(() => {
  loadProfile()
  void fetchThread(false)
})

watch(() => [props.spaceKey, props.threadKey], () => {
  replyTo.value = null
  reportingId.value = null
  void fetchThread(false)
})
</script>

<template>
  <section
    class="ylc-root"
    :data-comment-ready="!loading ? 'true' : 'false'"
    :data-space-key="spaceKey"
  >
    <header class="ylc-header">
      <h3 class="ylc-title">
        评论
        <span class="ylc-count" data-testid="yunle-comment-count">{{ approvedCount }}</span>
      </h3>
      <span v-if="showPoweredBy" class="ylc-powered">
        由 <strong>云言</strong> 提供支持
      </span>
    </header>

    <form v-if="!isReadonly" class="ylc-composer" @submit.prevent="submitComment">
      <div class="ylc-meta-row">
        <input v-model="nick" type="text" class="ylc-input" placeholder="昵称（选填）" maxlength="50" autocomplete="nickname">
        <input v-model="email" type="email" class="ylc-input" placeholder="邮箱（选填，用于头像和回复通知）" maxlength="200" autocomplete="email">
        <input v-model="website" type="url" class="ylc-input" placeholder="网站（选填）" maxlength="200" autocomplete="url">
      </div>

      <div v-if="replyTo" class="ylc-reply-banner">
        <span>正在回复 <strong>@{{ replyTo.authorDisplay }}</strong></span>
        <button type="button" class="ylc-btn ylc-btn--ghost" @click="replyTo = null">
          取消
        </button>
      </div>

      <textarea
        v-model="contentMd"
        class="ylc-textarea"
        rows="4"
        placeholder="写下你的想法，支持 Markdown 语法..."
        required
      />

      <div class="ylc-actions">
        <span class="ylc-hint">支持 **粗体**、*斜体*、`代码`、引用与链接</span>
        <button type="submit" class="ylc-btn" :disabled="submitting || !contentMd.trim()">
          {{ submitting ? '发送中...' : (replyTo ? '发送回复' : '发表评论') }}
        </button>
      </div>
    </form>
    <p v-else class="ylc-notice">
      当前空间处于只读模式，暂不开放新评论。
    </p>

    <p v-if="noticeMessage" class="ylc-notice ylc-notice--ok" role="status">
      {{ noticeMessage }}
    </p>
    <p v-if="errorMessage" class="ylc-notice ylc-notice--err" role="alert">
      {{ errorMessage }}
    </p>

    <div v-if="loading" class="ylc-empty">
      正在加载评论...
    </div>
    <div v-else-if="comments.length === 0" class="ylc-empty">
      还没有评论，来说第一句吧。
    </div>

    <ul v-else class="ylc-list">
      <li v-for="item in comments" :key="item.id" class="ylc-item" :data-comment-id="item.id">
        <div class="ylc-item-main">
          <img
            v-if="item.avatarUrl"
            :src="item.avatarUrl"
            :alt="item.authorDisplay"
            class="ylc-avatar"
            loading="lazy"
          >
          <div v-else class="ylc-avatar ylc-avatar--fallback">
            {{ item.authorDisplay.slice(0, 1) }}
          </div>
          <div class="ylc-body">
            <div class="ylc-item-meta">
              <span class="ylc-author">{{ item.authorDisplay }}</span>
              <span v-if="item.badge" class="ylc-badge">{{ item.badge }}</span>
              <span v-if="item.isPinned" class="ylc-badge">置顶</span>
              <time class="ylc-time">{{ formatTime(item.createdAt) }}</time>
            </div>
            <div class="ylc-content" v-html="item.contentHtml" />
            <div v-if="item.status !== 'deleted'" class="ylc-item-actions">
              <button
                type="button"
                class="ylc-btn ylc-btn--ghost"
                :class="{ 'ylc-is-active': likedIds.has(item.id) }"
                @click="toggleLike(item)"
              >
                👍 {{ item.likeCount }}
              </button>
              <button type="button" class="ylc-btn ylc-btn--ghost" @click="startReply(item)">
                回复
              </button>
              <button type="button" class="ylc-btn ylc-btn--ghost" @click="reportingId = reportingId === item.id ? null : item.id">
                举报
              </button>
            </div>

            <div v-if="reportingId === item.id" class="ylc-report-box">
              <select v-model="reportReason" class="ylc-select">
                <option v-for="opt in reportOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
              <input v-model="reportDetail" type="text" class="ylc-input" placeholder="补充说明（选填）" maxlength="300">
              <button type="button" class="ylc-btn ylc-btn--sm" @click="submitReport(item)">
                提交举报
              </button>
            </div>

            <ul v-if="item.children.length > 0" class="ylc-children">
              <li v-for="child in item.children" :key="child.id" :data-comment-id="child.id">
                <div class="ylc-item-meta">
                  <span class="ylc-author">{{ child.authorDisplay }}</span>
                  <span v-if="child.replyToSnapshot" class="ylc-reply-to">回复 @{{ child.replyToSnapshot.authorDisplay }}</span>
                  <time class="ylc-time">{{ formatTime(child.createdAt) }}</time>
                </div>
                <div class="ylc-content" v-html="child.contentHtml" />
                <div v-if="child.status !== 'deleted'" class="ylc-item-actions">
                  <button
                    type="button"
                    class="ylc-btn ylc-btn--ghost"
                    :class="{ 'ylc-is-active': likedIds.has(child.id) }"
                    @click="toggleLike(child)"
                  >
                    👍 {{ child.likeCount }}
                  </button>
                  <button type="button" class="ylc-btn ylc-btn--ghost" @click="startReply(child)">
                    回复
                  </button>
                </div>
              </li>
            </ul>
          </div>
        </div>
      </li>
    </ul>

    <div v-if="nextCursor" class="ylc-more">
      <button type="button" class="ylc-btn ylc-btn--secondary" :disabled="loadingMore" @click="fetchThread(true)">
        {{ loadingMore ? '加载中...' : '加载更多评论' }}
      </button>
    </div>
  </section>
</template>
