<script setup lang="ts">
import type { SupportBrandIconDefinition, SupportBrandIconId } from '../catalog'
import { computed } from 'vue'
import { SUPPORT_BRAND_ICONS } from '../catalog'

const props = defineProps<{
  kind: SupportBrandIconId | 'website' | string
}>()

const brandIcon = computed<SupportBrandIconDefinition | null>(() => {
  if (Object.prototype.hasOwnProperty.call(SUPPORT_BRAND_ICONS, props.kind))
    return SUPPORT_BRAND_ICONS[props.kind as SupportBrandIconId]
  return null
})

const iconClass = computed(() => {
  if (brandIcon.value)
    return `yls-brand-icon yls-brand-icon--${props.kind}`
  return 'yls-brand-icon yls-brand-icon--website'
})
</script>

<template>
  <svg
    v-if="brandIcon"
    :viewBox="brandIcon.viewBox"
    fill="currentColor"
    :class="iconClass"
    aria-hidden="true"
  >
    <path :d="brandIcon.path" />
  </svg>
  <svg
    v-else
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    :class="iconClass"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="10" />
    <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
    <path d="M2 12h20" />
  </svg>
</template>
