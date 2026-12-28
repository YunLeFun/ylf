<script setup lang="ts">
import type {
  CommentProvider,
  CommentStatus,
  InboxItem,
  InboxPage,
  ManagedSpaceSummary,
} from '@yunlefun/comments'
import { computed, onMounted, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  provider: CommentProvider
  spaceKey?: string
  threadKey?: string
  manageUrl?: string
  pageSize?: number
}>(), {
  pageSize: 20,
})

const emit = defineEmits<{
  updated: []
  error: [error: unknown]
}>()

const loading = ref(true)
const actingId = ref<string | null>(null)
const errorMessage = ref('')
const statusFilter = ref<CommentStatus | 'all'>('approved')
const keyword = ref('')
const currentPage = ref(1)
const selectedSpaceKey = ref(props.spaceKey ?? '')
const spaces = ref<ManagedSpaceSummary[]>([])
const inboxPage = ref<InboxPage>({
  items: [],
  page: 1,
  pageSize: props.pageSize,
  total: 0,
  totalPages: 1,
  waitingCount: 0,
  spamCount: 0,
  reportedCount: 0,
})

const selectedIds = ref<Set<string>>(new Set())
const replyOpenId = ref<string | null>(null)
const replyDraft = ref('')

const canSelectSpaces = computed(() => props.provider.capabilities.spaces && !props.spaceKey)
const canBatch = computed(() => props.provider.capabilities.batchModeration && Boolean(props.provider.batchUpdateComments))
const canPin = computed(() => props.provider.capabilities.pinning)

const statusTabs = computed<Array<{ value: CommentStatus | 'all', label: string, count?: number }>>(() => [
  { value: 'approved', label: '已通过' },
  { value: 'waiting', label: '待审核', count: inboxPage.value.waitingCount },
  { value: 'spam', label: '垃圾评论', count: inboxPage.value.spamCount },
  { value: 'all', label: '全部' },
])

function badgeClass(status: CommentStatus): string {
  if (status === 'approved')
    return 'ylc-badge ylc-badge--ok'
  if (status === 'waiting')
    return 'ylc-badge ylc-badge--warn'
  if (status === 'spam' || status === 'rejected' || status === 'deleted')
    return 'ylc-badge ylc-badge--danger'
  return 'ylc-badge'
}

function statusLabel(status: CommentStatus): string {
  const labels: Record<CommentStatus, string> = {
    approved: '已通过',
    waiting: '待审核',
    spam: '垃圾',
    rejected: '已拒绝',
    deleted: '已删除',
  }
  return labels[status]
}

async function fetchSpaces() {
  if (!canSelectSpaces.value || !props.provider.listManageSpaces)
    return
  try {
    spaces.value = await props.provider.listManageSpaces()
  }
  catch (err) {
    emit('error', err)
  }
}

async function fetchInbox() {
  loading.value = true
  errorMessage.value = ''
  try {
    const activeSpace = props.spaceKey ?? (selectedSpaceKey.value || undefined)
    inboxPage.value = await props.provider.listInbox({
      spaceKey: activeSpace,
      threadKey: props.threadKey,
      status: statusFilter.value,
      keyword: keyword.value.trim() || undefined,
      page: currentPage.value,
      pageSize: props.pageSize,
    })
    selectedIds.value = new Set()
  }
  catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '加载评论列表失败'
    emit('error', err)
  }
  finally {
    loading.value = false
  }
}

async function updateStatus(item: InboxItem, status: CommentStatus) {
  actingId.value = item.id
  errorMessage.value = ''
  try {
    await props.provider.updateComment(item.id, { status })
    emit('updated')
    await fetchInbox()
  }
  catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '更新状态失败'
    emit('error', err)
  }
  finally {
    actingId.value = null
  }
}

async function togglePin(item: InboxItem) {
  actingId.value = item.id
  errorMessage.value = ''
  try {
    await props.provider.updateComment(item.id, { isPinned: !item.isPinned })
    emit('updated')
    await fetchInbox()
  }
  catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '置顶操作失败'
    emit('error', err)
  }
  finally {
    actingId.value = null
  }
}

async function removeComment(item: InboxItem) {
  actingId.value = item.id
  errorMessage.value = ''
  try {
    await props.provider.deleteComment(item.id)
    emit('updated')
    await fetchInbox()
  }
  catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '删除失败'
    emit('error', err)
  }
  finally {
    actingId.value = null
  }
}

async function sendReply(item: InboxItem) {
  const text = replyDraft.value.trim()
  if (!text)
    return
  actingId.value = item.id
  errorMessage.value = ''
  try {
    await props.provider.replyComment(item.id, text, { threadKey: item.canonicalKey })
    replyOpenId.value = null
    replyDraft.value = ''
    emit('updated')
    await fetchInbox()
  }
  catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '回复失败'
    emit('error', err)
  }
  finally {
    actingId.value = null
  }
}

function toggleSelect(id: string) {
  const next = new Set(selectedIds.value)
  if (next.has(id))
    next.delete(id)
  else
    next.add(id)
  selectedIds.value = next
}

async function batchSetStatus(status: CommentStatus) {
  if (!props.provider.batchUpdateComments || selectedIds.value.size === 0)
    return
  errorMessage.value = ''
  try {
    await props.provider.batchUpdateComments(Array.from(selectedIds.value), { status })
    emit('updated')
    await fetchInbox()
  }
  catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '批量操作失败'
    emit('error', err)
  }
}

function selectStatus(status: CommentStatus | 'all') {
  statusFilter.value = status
  currentPage.value = 1
  void fetchInbox()
}

function goPage(page: number) {
  currentPage.value = page
  void fetchInbox()
}

onMounted(() => {
  void fetchSpaces()
  void fetchInbox()
})

watch(() => [props.provider, props.spaceKey, props.threadKey], () => {
  selectedSpaceKey.value = props.spaceKey ?? ''
  currentPage.value = 1
  void fetchSpaces()
  void fetchInbox()
})

watch(selectedSpaceKey, () => {
  currentPage.value = 1
  void fetchInbox()
})
</script>

<template>
  <section class="ylc-root" :data-provider-kind="provider.kind">
    <div class="ylc-admin-toolbar">
      <div class="ylc-admin-row">
        <div class="ylc-tabs" role="tablist">
          <button
            v-for="tab in statusTabs"
            :key="tab.value"
            type="button"
            role="tab"
            class="ylc-tab"
            :class="{ 'ylc-is-active': statusFilter === tab.value }"
            :aria-selected="statusFilter === tab.value"
            @click="selectStatus(tab.value)"
          >
            <span>{{ tab.label }}</span>
            <span v-if="typeof tab.count === 'number'">({{ tab.count }})</span>
          </button>
        </div>

        <a
          v-if="manageUrl"
          :href="manageUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="ylc-admin-link"
        >
          在 Kotodama 打开全局审核 ↗
        </a>
      </div>

      <div class="ylc-admin-row">
        <select
          v-if="canSelectSpaces"
          v-model="selectedSpaceKey"
          class="ylc-select"
          data-testid="ylc-space-select"
          style="max-width: 240px;"
        >
          <option value="">
            全部空间
          </option>
          <option v-for="space in spaces" :key="space.id" :value="space.spaceKey">
            {{ space.name }} ({{ space.spaceKey }})
          </option>
        </select>

        <form class="ylc-admin-row" style="flex: 1;" @submit.prevent="currentPage = 1; fetchInbox()">
          <input
            v-model="keyword"
            type="search"
            class="ylc-input"
            placeholder="搜索评论内容、作者或路径..."
          >
          <button type="submit" class="ylc-btn ylc-btn--secondary ylc-btn--sm">
            筛选
          </button>
        </form>
      </div>

      <div v-if="canBatch && selectedIds.size > 0" class="ylc-admin-row" data-testid="ylc-batch-bar">
        <span class="ylc-hint">已选 {{ selectedIds.size }} 条</span>
        <div class="ylc-item-actions" style="margin-top: 0;">
          <button type="button" class="ylc-btn ylc-btn--sm" @click="batchSetStatus('approved')">
            批量通过
          </button>
          <button type="button" class="ylc-btn ylc-btn--secondary ylc-btn--sm" @click="batchSetStatus('spam')">
            标为垃圾
          </button>
          <button type="button" class="ylc-btn ylc-btn--danger ylc-btn--sm" @click="batchSetStatus('deleted')">
            批量删除
          </button>
        </div>
      </div>
    </div>

    <p v-if="errorMessage" class="ylc-notice ylc-notice--err" role="alert">
      {{ errorMessage }}
    </p>

    <div v-if="loading" class="ylc-empty">
      正在加载评论...
    </div>
    <div v-else-if="inboxPage.items.length === 0" class="ylc-empty">
      当前筛选下没有评论。
    </div>

    <ul v-else class="ylc-list">
      <li v-for="item in inboxPage.items" :key="item.id" class="ylc-admin-card" :data-comment-id="item.id">
        <div class="ylc-item-meta">
          <input
            v-if="canBatch"
            type="checkbox"
            :checked="selectedIds.has(item.id)"
            :aria-label="`选择 ${item.authorDisplay} 的评论`"
            @change="toggleSelect(item.id)"
          >
          <span class="ylc-author">{{ item.authorDisplay }}</span>
          <span :class="badgeClass(item.status)">{{ statusLabel(item.status) }}</span>
          <span v-if="item.isPinned" class="ylc-badge">置顶</span>
          <span v-if="item.reportCount > 0" class="ylc-badge ylc-badge--danger">举报 {{ item.reportCount }}</span>
          <span class="ylc-admin-path">{{ item.spaceKey }} · {{ item.canonicalKey }}</span>
        </div>

        <div class="ylc-content" v-html="item.contentHtml" />

        <div class="ylc-item-actions">
          <button
            v-if="item.status !== 'approved'"
            type="button"
            class="ylc-btn ylc-btn--sm"
            :disabled="actingId === item.id"
            @click="updateStatus(item, 'approved')"
          >
            通过
          </button>
          <button
            v-if="item.status !== 'waiting'"
            type="button"
            class="ylc-btn ylc-btn--secondary ylc-btn--sm"
            :disabled="actingId === item.id"
            @click="updateStatus(item, 'waiting')"
          >
            待审
          </button>
          <button
            v-if="item.status !== 'spam'"
            type="button"
            class="ylc-btn ylc-btn--secondary ylc-btn--sm"
            :disabled="actingId === item.id"
            @click="updateStatus(item, 'spam')"
          >
            垃圾
          </button>
          <button
            v-if="canPin"
            type="button"
            class="ylc-btn ylc-btn--secondary ylc-btn--sm"
            :disabled="actingId === item.id"
            @click="togglePin(item)"
          >
            {{ item.isPinned ? '取消置顶' : '置顶' }}
          </button>
          <button
            type="button"
            class="ylc-btn ylc-btn--secondary ylc-btn--sm"
            @click="replyOpenId = replyOpenId === item.id ? null : item.id; replyDraft = ''"
          >
            回复
          </button>
          <button
            v-if="item.status !== 'deleted'"
            type="button"
            class="ylc-btn ylc-btn--danger ylc-btn--sm"
            :disabled="actingId === item.id"
            @click="removeComment(item)"
          >
            删除
          </button>
        </div>

        <div v-if="replyOpenId === item.id" class="ylc-admin-reply-box">
          <textarea
            v-model="replyDraft"
            class="ylc-textarea"
            rows="3"
            placeholder="输入回复内容（支持 Markdown）..."
          />
          <div class="ylc-actions">
            <span class="ylc-hint">回复将自动过审</span>
            <div class="ylc-item-actions" style="margin-top: 0;">
              <button type="button" class="ylc-btn ylc-btn--secondary ylc-btn--sm" @click="replyOpenId = null">
                取消
              </button>
              <button
                type="button"
                class="ylc-btn ylc-btn--sm"
                :disabled="actingId === item.id || !replyDraft.trim()"
                @click="sendReply(item)"
              >
                发送回复
              </button>
            </div>
          </div>
        </div>
      </li>
    </ul>

    <div v-if="inboxPage.totalPages > 1" class="ylc-admin-pager">
      <span>第 {{ inboxPage.page }} / {{ inboxPage.totalPages }} 页（共 {{ inboxPage.total }} 条）</span>
      <div class="ylc-item-actions" style="margin-top: 0;">
        <button
          type="button"
          class="ylc-btn ylc-btn--secondary ylc-btn--sm"
          :disabled="inboxPage.page <= 1"
          @click="goPage(inboxPage.page - 1)"
        >
          上一页
        </button>
        <button
          type="button"
          class="ylc-btn ylc-btn--secondary ylc-btn--sm"
          :disabled="inboxPage.page >= inboxPage.totalPages"
          @click="goPage(inboxPage.page + 1)"
        >
          下一页
        </button>
      </div>
    </div>
  </section>
</template>
