<script setup lang="ts">
import type { SupportSocialLink } from '../catalog'
import { computed, onBeforeUnmount, ref } from 'vue'
import { DEFAULT_SOCIAL_LINKS } from '../catalog'
import SupportBrandIcon from './SupportBrandIcon.vue'

const props = withDefaults(defineProps<{
  title?: string | false
  items?: readonly SupportSocialLink[]
  showCopyNotice?: boolean
  copiedDurationMs?: number
  linkTarget?: string
  unstyled?: boolean
}>(), {
  title: '社交媒体',
  items: undefined,
  showCopyNotice: true,
  copiedDurationMs: 4000,
  linkTarget: '_blank',
  unstyled: false,
})

const emit = defineEmits<{
  copyOfficialAccount: [payload: { account: string, copied: boolean }]
  selectLink: [item: SupportSocialLink, event: MouseEvent]
}>()

const copiedAccount = ref<string | null>(null)
let copiedResetTimer: ReturnType<typeof setTimeout> | null = null

const visibleItems = computed(() => {
  const source = props.items ?? DEFAULT_SOCIAL_LINKS
  return source.filter((item) => {
    if (isCopyAction(item))
      return Boolean(item.value?.trim())
    return isSafeHttpsUrl(item.url)
  })
})

const linkRel = computed(() => (
  props.linkTarget === '_blank' ? 'noopener noreferrer' : undefined
))

function isCopyAction(item: SupportSocialLink): boolean {
  return item.id === 'wechat' || (!item.url && Boolean(item.value))
}

function isSafeHttpsUrl(raw?: string): boolean {
  if (!raw)
    return false
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
  }
  catch {
    return false
  }
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    }
    catch {
      // Fall through to execCommand fallback.
    }
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    try {
      return document.execCommand('copy')
    }
    catch {
      return false
    }
    finally {
      textarea.remove()
    }
  }
  return false
}

async function handleCopy(account: string): Promise<void> {
  const copied = await copyText(account)
  copiedAccount.value = copied ? account : null
  if (copiedResetTimer !== null)
    clearTimeout(copiedResetTimer)
  if (copied && props.copiedDurationMs > 0) {
    copiedResetTimer = setTimeout(() => {
      copiedAccount.value = null
      copiedResetTimer = null
    }, props.copiedDurationMs)
  }
  emit('copyOfficialAccount', { account, copied })
}

onBeforeUnmount(() => {
  if (copiedResetTimer !== null) {
    clearTimeout(copiedResetTimer)
    copiedResetTimer = null
  }
})
</script>

<template>
  <section
    v-if="visibleItems.length > 0"
    :class="unstyled ? undefined : 'yls-section'"
    data-yls-part="social-section"
  >
    <h3
      v-if="title !== false && title"
      :class="unstyled ? undefined : 'yls-section__title'"
      data-yls-part="section-title"
    >
      {{ title }}
    </h3>
    <div :class="unstyled ? undefined : 'yls-card'" data-yls-part="social-list">
      <template v-for="item in visibleItems" :key="item.id">
        <button
          v-if="isCopyAction(item) && item.value"
          type="button"
          :data-testid="item.id === 'wechat' ? 'support.wechat-official.copy' : `support.social.${item.id}`"
          :class="unstyled ? undefined : 'yls-row yls-row--button'"
          data-yls-part="social-row"
          @click="handleCopy(item.value)"
        >
          <SupportBrandIcon :kind="item.id" />
          <span :class="unstyled ? undefined : 'yls-row__label'">{{ item.title }}</span>
          <span :class="unstyled ? undefined : 'yls-row__value'">{{ item.value }}</span>
          <svg
            v-if="copiedAccount === item.value"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            :class="unstyled ? undefined : 'yls-row__trailing yls-row__trailing--copied'"
            aria-hidden="true"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
          <svg
            v-else
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            :class="unstyled ? undefined : 'yls-row__trailing'"
            aria-hidden="true"
          >
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </svg>
        </button>

        <a
          v-else-if="item.url"
          :href="item.url"
          :target="linkTarget"
          :rel="linkRel"
          referrerpolicy="no-referrer"
          :data-testid="`support.social.${item.id}`"
          :class="unstyled ? undefined : 'yls-row'"
          data-yls-part="social-row"
          @click="emit('selectLink', item, $event)"
        >
          <SupportBrandIcon :kind="item.id" />
          <span :class="unstyled ? undefined : 'yls-row__label'">{{ item.title }}</span>
          <span
            v-if="item.value"
            :class="unstyled ? undefined : 'yls-row__value'"
          >{{ item.value }}</span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            :class="unstyled ? undefined : 'yls-row__trailing'"
            aria-hidden="true"
          >
            <path d="M15 3h6v6" />
            <path d="M10 14 21 3" />
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          </svg>
        </a>
      </template>
    </div>

    <p
      v-if="showCopyNotice && copiedAccount"
      :class="unstyled ? undefined : 'yls-copy-notice'"
      data-yls-part="copy-notice"
    >
      已复制「{{ copiedAccount }}」，可在微信中搜索关注。
    </p>
  </section>
</template>
