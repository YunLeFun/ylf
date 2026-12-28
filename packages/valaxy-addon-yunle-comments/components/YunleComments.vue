<script setup lang="ts">
import type {
  CommentThreadClasses,
  CommentThreadMessages,
  CommentThreadPreset,
  CommentThreadTokens,
  CommentUserIdentity,
} from '@yunlefun/comments-vue'
import { CommentThread } from '@yunlefun/comments-vue'
import { computed } from 'vue'
import { useValaxyCommentLocale } from '../client/locale'
import { useAddonYunleComments } from '../client/options'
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
  poweredByHref?: string
  pageSize?: number
  preset?: CommentThreadPreset
  tokens?: CommentThreadTokens
  unstyled?: boolean
  classes?: CommentThreadClasses
  locale?: string
  messages?: Partial<CommentThreadMessages>
  currentUser?: CommentUserIdentity | null
  authLoading?: boolean
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>
}>(), {
  baseUrl: 'https://api.yunle.fun',
  readonly: false,
  showPoweredBy: true,
  pageSize: 20,
  preset: 'default',
  unstyled: false,
  authLoading: false,
})

const emit = defineEmits<{
  login: []
  logout: []
}>()

const addonRef = (() => {
  try {
    return useAddonYunleComments()
  }
  catch {
    return undefined
  }
})()

const normalizedThreadKey = computed(() => props.threadKey || '/')
const isUnstyled = computed(() => props.unstyled || props.preset === 'unstyled')
const resolvedLocale = useValaxyCommentLocale(() => props.locale ?? addonRef?.value?.options?.locale)
const resolvedMessages = computed(() => props.messages ?? addonRef?.value?.options?.messages)
</script>

<template>
  <div :class="isUnstyled ? undefined : 'ylc-valaxy-host'">
    <ClientOnly>
      <CommentThread
        :base-url="baseUrl"
        :space-key="spaceKey"
        :thread-key="normalizedThreadKey"
        :title="title"
        :page-url="pageUrl"
        :readonly="readonly"
        :show-powered-by="showPoweredBy"
        :powered-by-href="poweredByHref"
        :page-size="pageSize"
        :preset="preset"
        :tokens="tokens"
        :unstyled="isUnstyled"
        :classes="classes"
        :locale="resolvedLocale"
        :messages="resolvedMessages"
        :current-user="currentUser"
        :auth-loading="authLoading"
        :get-access-token="getAccessToken"
        @login="emit('login')"
        @logout="emit('logout')"
      >
        <template v-if="$slots.default" #default="ctx">
          <slot v-bind="ctx" />
        </template>
        <template v-if="$slots.header" #header="ctx">
          <slot name="header" v-bind="ctx" />
        </template>
        <template v-if="$slots.composer" #composer="ctx">
          <slot name="composer" v-bind="ctx" />
        </template>
        <template v-if="$slots.loading" #loading="ctx">
          <slot name="loading" v-bind="ctx" />
        </template>
        <template v-if="$slots.empty" #empty="ctx">
          <slot name="empty" v-bind="ctx" />
        </template>
        <template v-if="$slots.item" #item="ctx">
          <slot name="item" v-bind="ctx" />
        </template>
        <template v-if="$slots.child" #child="ctx">
          <slot name="child" v-bind="ctx" />
        </template>
        <template v-if="$slots.more" #more="ctx">
          <slot name="more" v-bind="ctx" />
        </template>
      </CommentThread>
    </ClientOnly>
  </div>
</template>
