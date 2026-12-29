<script setup lang="ts">
import type { CommentThreadPart } from './comment-thread-types'
import type { CommentThreadMessages } from './i18n'
import type { CommentReplyTarget, CommentUserIdentity } from './useCommentThread'
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { findScrollContainer } from './keyboard-avoidance'

const props = defineProps<{
  replyTo: CommentReplyTarget
  requiresLogin: boolean
  currentUser: CommentUserIdentity | null
  authLoading: boolean
  submitting: boolean
  modelValue: string
  nick: string
  email: string
  website: string
  messages: CommentThreadMessages
  errorMessage?: string
  autoFocus?: boolean
  autoReveal?: boolean
  isUnstyled: boolean
  partClass: (part: CommentThreadPart, extraActive?: boolean) => string | undefined
  noticeClass: (kind: 'ok' | 'err') => string | undefined
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:nick': [value: string]
  'update:email': [value: string]
  'update:website': [value: string]
  'focusConsumed': []
  'revealConsumed': []
  'submit': []
  'cancel': []
  'login': []
}>()

const mdTipId = useId()
const containerRef = ref<HTMLElement | null>(null)
const textareaRef = ref<HTMLTextAreaElement | null>(null)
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

function handleTextareaKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    if (mdTipOpen.value) {
      closeMdTip()
      return
    }
    emit('cancel')
    return
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    if (!props.submitting && props.modelValue.trim())
      emit('submit')
  }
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
  const prefersReducedMotion = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
  const isFinePointer = typeof window !== 'undefined'
    && window.matchMedia?.('(hover: hover) and (pointer: fine)')?.matches === true
  const isPinchZoomed = typeof window !== 'undefined'
    && (window.visualViewport?.scale ?? 1) > 1.05
  const nestedContainer = containerRef.value ? findScrollContainer(containerRef.value) : null
  const shouldCoordinateWithKeyboard = !isFinePointer
    && props.autoFocus
    && !props.requiresLogin
    && !isPinchZoomed
    && nestedContainer === null
  if (props.autoReveal) {
    emit('revealConsumed')
    if (!shouldCoordinateWithKeyboard) {
      containerRef.value?.scrollIntoView?.({
        behavior: prefersReducedMotion ? 'instant' : 'smooth',
        block: isFinePointer ? 'nearest' : 'center',
      })
    }
  }
  if (props.autoFocus && !props.requiresLogin) {
    emit('focusConsumed')
    textareaRef.value?.focus?.(isFinePointer || shouldCoordinateWithKeyboard ? { preventScroll: true } : undefined)
  }
})

onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', handleDocumentPointerDown)
    document.removeEventListener('keydown', handleDocumentKeydown)
  }
})
</script>

<template>
  <div
    v-if="requiresLogin"
    ref="containerRef"
    :class="[partClass('composer'), isUnstyled ? undefined : 'ylc-auth-gate-box ylc-inline-reply'].filter(Boolean).join(' ') || undefined"
    data-ylc-part="composer"
    data-ylc-auth-gate="true"
    data-ylc-inline-reply="true"
  >
    <div
      :class="[partClass('replyBanner'), isUnstyled ? undefined : 'ylc-reply-banner--gate'].filter(Boolean).join(' ') || undefined"
      data-ylc-part="reply-banner"
    >
      <span>{{ messages.replyingToPrefix }} <strong>@{{ replyTo.authorDisplay }}</strong><template v-if="messages.replyingToSuffix"> {{ messages.replyingToSuffix }}</template></span>
      <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" @click="emit('cancel')">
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
        data-testid="yunle-inline-login-btn"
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
    <p v-if="errorMessage" :class="noticeClass('err')" data-ylc-part="notice-err" role="alert">
      {{ errorMessage }}
    </p>
  </div>
  <form
    v-else
    ref="containerRef"
    :class="[partClass('composer'), isUnstyled ? undefined : 'ylc-inline-reply'].filter(Boolean).join(' ') || undefined"
    data-ylc-part="composer"
    data-ylc-inline-reply="true"
    @submit.prevent="emit('submit')"
  >
    <div :class="partClass('replyBanner')" data-ylc-part="reply-banner">
      <span>{{ messages.replyingToPrefix }} <strong>@{{ replyTo.authorDisplay }}</strong><template v-if="messages.replyingToSuffix"> {{ messages.replyingToSuffix }}</template></span>
      <button type="button" :class="partClass('buttonGhost')" data-ylc-part="button-ghost" @click="emit('cancel')">
        {{ messages.cancel }}
      </button>
    </div>

    <div v-if="!currentUser" :class="partClass('metaRow')" data-ylc-part="meta-row">
      <input
        :value="nick"
        type="text"
        :class="partClass('input')"
        data-ylc-part="input"
        :placeholder="messages.nickPlaceholder"
        maxlength="50"
        autocomplete="nickname"
        @input="emit('update:nick', ($event.target as HTMLInputElement).value)"
      >
      <input
        :value="email"
        type="email"
        :class="partClass('input')"
        data-ylc-part="input"
        :placeholder="messages.emailPlaceholder"
        maxlength="200"
        autocomplete="email"
        @input="emit('update:email', ($event.target as HTMLInputElement).value)"
      >
      <input
        :value="website"
        type="url"
        :class="partClass('input')"
        data-ylc-part="input"
        :placeholder="messages.websitePlaceholder"
        maxlength="200"
        autocomplete="url"
        @input="emit('update:website', ($event.target as HTMLInputElement).value)"
      >
    </div>

    <textarea
      ref="textareaRef"
      :value="modelValue"
      :class="[partClass('textarea'), isUnstyled ? undefined : 'ylc-textarea--inline'].filter(Boolean).join(' ') || undefined"
      data-ylc-part="textarea"
      rows="2"
      :placeholder="messages.contentPlaceholder"
      required
      @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
      @keydown="handleTextareaKeydown"
    />

    <p v-if="errorMessage" :class="noticeClass('err')" data-ylc-part="notice-err" role="alert">
      {{ errorMessage }}
    </p>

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
      <div :class="isUnstyled ? undefined : 'ylc-inline-reply-actions'">
        <button
          type="button"
          :class="partClass('buttonSecondary')"
          data-ylc-part="button-secondary"
          :disabled="submitting"
          @click="emit('cancel')"
        >
          {{ messages.cancel }}
        </button>
        <button
          type="submit"
          :class="partClass('button')"
          data-ylc-part="button"
          :disabled="submitting || !modelValue.trim()"
        >
          {{ submitting ? messages.submitting : messages.submitReply }}
        </button>
      </div>
    </div>
  </form>
</template>
