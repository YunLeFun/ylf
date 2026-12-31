<script setup lang="ts">
import type { SupportAppCatalogItem } from '../catalog'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  DEFAULT_RECOMMENDATIONS,
  fetchRecommendationsCatalog,
  filterRecommendations,
  isOfficialYunleUrl,
  readCachedRecommendations,
  writeCachedRecommendations,
} from '../catalog'
import SupportProductIcon from './SupportProductIcon.vue'

const props = withDefaults(defineProps<{
  currentProductId?: string | null
  title?: string | false
  items?: readonly SupportAppCatalogItem[]
  remoteRefresh?: boolean
  endpoint?: string
  preferRemoteIcon?: boolean
  linkTarget?: string
  unstyled?: boolean
}>(), {
  currentProductId: null,
  title: '云乐坊作品',
  items: undefined,
  remoteRefresh: false,
  endpoint: undefined,
  preferRemoteIcon: false,
  linkTarget: '_blank',
  unstyled: false,
})

const emit = defineEmits<{
  select: [item: SupportAppCatalogItem, event: MouseEvent]
}>()

const catalogItems = ref<readonly SupportAppCatalogItem[]>(DEFAULT_RECOMMENDATIONS)
let abortController: AbortController | null = null

const visibleItems = computed(() => {
  const source = props.items ?? catalogItems.value
  const filtered = filterRecommendations(source, props.currentProductId)
  return filtered.filter(item => isOfficialYunleUrl(item.websiteURL))
})

const linkRel = computed(() => (
  props.linkTarget === '_blank' ? 'noopener noreferrer' : undefined
))

onMounted(async () => {
  if (!props.remoteRefresh || props.items)
    return
  const cached = readCachedRecommendations()
  if (cached)
    catalogItems.value = cached.items
  if (cached?.fresh)
    return

  abortController = new AbortController()
  try {
    const fresh = await fetchRecommendationsCatalog({
      endpoint: props.endpoint,
      signal: abortController.signal,
    })
    if (abortController.signal.aborted)
      return
    catalogItems.value = fresh
    writeCachedRecommendations(fresh)
  }
  catch {
    // Keep bundled or previously cached recommendations on network or validation failure.
  }
})

onBeforeUnmount(() => {
  abortController?.abort()
  abortController = null
})
</script>

<template>
  <section
    v-if="visibleItems.length > 0"
    :class="unstyled ? undefined : 'yls-section'"
    data-yls-part="apps-section"
  >
    <h3
      v-if="title !== false && title"
      :class="unstyled ? undefined : 'yls-section__title'"
      data-yls-part="section-title"
    >
      {{ title }}
    </h3>
    <div :class="unstyled ? undefined : 'yls-card'" data-yls-part="apps-list">
      <a
        v-for="item in visibleItems"
        :key="item.id"
        :href="item.websiteURL"
        :target="linkTarget"
        :rel="linkRel"
        referrerpolicy="no-referrer"
        :data-testid="`support.apps.${item.id}`"
        :class="unstyled ? undefined : 'yls-row yls-row--app'"
        data-yls-part="app-row"
        @click="emit('select', item, $event)"
      >
        <SupportProductIcon
          :item="item"
          :prefer-remote-icon="preferRemoteIcon"
        />
        <span :class="unstyled ? undefined : 'yls-row__content'">
          <span :class="unstyled ? undefined : 'yls-row__title'">{{ item.name }}</span>
          <span
            v-if="item.subtitle"
            :class="unstyled ? undefined : 'yls-row__subtitle'"
          >{{ item.subtitle }}</span>
        </span>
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
    </div>
  </section>
</template>
