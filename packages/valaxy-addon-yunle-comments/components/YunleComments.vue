<script setup lang="ts">
import { CommentThread } from '@yunlefun/comments-vue'
import { computed } from 'vue'
import '@yunlefun/comments-vue/style.css'
import '../style.css'

const props = withDefaults(defineProps<{
  spaceKey: string
  threadKey: string
  baseUrl?: string
  title?: string
  pageUrl?: string
  readonly?: boolean
  showPoweredBy?: boolean
  pageSize?: number
}>(), {
  baseUrl: 'https://api.yunle.fun',
  readonly: false,
  showPoweredBy: true,
  pageSize: 20,
})

const normalizedThreadKey = computed(() => props.threadKey || '/')
</script>

<template>
  <div class="ylc-valaxy-host">
    <ClientOnly>
      <CommentThread
        :base-url="baseUrl"
        :space-key="spaceKey"
        :thread-key="normalizedThreadKey"
        :title="title"
        :page-url="pageUrl"
        :readonly="readonly"
        :show-powered-by="showPoweredBy"
        :page-size="pageSize"
      />
    </ClientOnly>
  </div>
</template>
