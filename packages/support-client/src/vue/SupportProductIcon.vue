<script setup lang="ts">
import type { SupportAppCatalogItem } from '../catalog'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { DEFAULT_RECOMMENDATIONS, isOfficialYunleUrl } from '../catalog'
import { getBundledProductArtwork } from './artwork'

const props = withDefaults(defineProps<{
  item: SupportAppCatalogItem
  preferRemoteIcon?: boolean
}>(), {
  preferRemoteIcon: false,
})

const remoteFailed = ref(false)
const loadedRemoteUrl = ref<string | null>(null)
let preloadToken = 0
let activePreload: HTMLImageElement | null = null

const bundledSrc = computed(() => getBundledProductArtwork(props.item.id))

const defaultRemoteUrl = computed(() => (
  DEFAULT_RECOMMENDATIONS.find(entry => entry.id === props.item.id)?.iconURL
))

const remoteUrl = computed(() => {
  const raw = props.item.iconURL
  if (!raw || !isOfficialYunleUrl(raw))
    return undefined
  return raw
})

const activeSrc = computed(() => {
  if (bundledSrc.value) {
    if (loadedRemoteUrl.value && loadedRemoteUrl.value === remoteUrl.value)
      return loadedRemoteUrl.value
    return bundledSrc.value
  }
  if (remoteUrl.value && !remoteFailed.value)
    return remoteUrl.value
  return undefined
})

const badgeGlyph = computed<'sparkles' | 'utensils' | 'star' | 'check' | 'globe'>(() => {
  const image = props.item.systemImage.toLowerCase()
  if (image.includes('sparkle'))
    return 'sparkles'
  if (image.includes('fork') || image.includes('knife'))
    return 'utensils'
  if (image.includes('star'))
    return 'star'
  if (image.includes('check'))
    return 'check'
  return 'globe'
})

function cancelPreload() {
  preloadToken++
  if (activePreload) {
    activePreload.onload = null
    activePreload.onerror = null
    activePreload = null
  }
}

watch(
  () => [props.item.id, props.item.iconURL, props.preferRemoteIcon] as const,
  () => {
    cancelPreload()
    remoteFailed.value = false
    loadedRemoteUrl.value = null

    const bundled = bundledSrc.value
    const target = remoteUrl.value
    if (!bundled || !target)
      return
    if (!props.preferRemoteIcon && target === defaultRemoteUrl.value)
      return
    if (typeof Image === 'undefined')
      return

    const token = preloadToken
    const img = new Image()
    img.referrerPolicy = 'no-referrer'
    activePreload = img
    img.onload = () => {
      if (token !== preloadToken)
        return
      if (img.naturalWidth > 0)
        loadedRemoteUrl.value = target
      activePreload = null
    }
    img.onerror = () => {
      if (token !== preloadToken)
        return
      activePreload = null
    }
    img.src = target
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  cancelPreload()
})

function handleImageError() {
  if (bundledSrc.value && loadedRemoteUrl.value) {
    loadedRemoteUrl.value = null
    return
  }
  remoteFailed.value = true
}
</script>

<template>
  <img
    v-if="activeSrc"
    :src="activeSrc"
    alt=""
    aria-hidden="true"
    referrerpolicy="no-referrer"
    class="yls-product-icon"
    @error="handleImageError"
  >
  <span
    v-else
    :class="`yls-product-badge yls-product-badge--${item.accentStyle}`"
    aria-hidden="true"
  >
    <svg
      v-if="badgeGlyph === 'sparkles'"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="yls-product-badge__glyph"
    >
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
      <path d="M20 3v4" />
      <path d="M22 5h-4" />
    </svg>
    <svg
      v-else-if="badgeGlyph === 'utensils'"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="yls-product-badge__glyph"
    >
      <path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" />
      <path d="M7 2v20" />
      <path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" />
    </svg>
    <svg
      v-else-if="badgeGlyph === 'star'"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="yls-product-badge__glyph"
    >
      <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" />
    </svg>
    <svg
      v-else-if="badgeGlyph === 'check'"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="yls-product-badge__glyph"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </svg>
    <svg
      v-else
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="yls-product-badge__glyph"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </svg>
  </span>
</template>
