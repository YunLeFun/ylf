import type { MaybeRefOrGetter, Ref } from 'vue'
import { onBeforeUnmount, onMounted, readonly, ref, toValue, watch } from 'vue'

export interface RectBounds {
  top: number
  bottom: number
  height: number
}

export interface ViewportBounds {
  top: number
  bottom: number
}

export interface ScrollAdjustmentInput {
  viewport: ViewportBounds
  focusedField: RectBounds
  actionsRow?: RectBounds | null
  availableDownwardScroll: number
  thresholdPx?: number
}

export interface ScrollAdjustmentResult {
  scrollDelta: number
  requiredExtraBottomSpace: number
}

export interface UseKeyboardAvoidanceOptions {
  rootRef: Ref<HTMLElement | null>
  scrollOffsetTop?: MaybeRefOrGetter<number | undefined>
  bottomMargin?: number
}

const DEFAULT_SCROLL_OFFSET_TOP = 72
const DEFAULT_BOTTOM_MARGIN = 12
const DEFAULT_THRESHOLD_PX = 6
const MIN_VIEWPORT_RESIZE_DELTA = 48
const KEYBOARD_DISMISS_TOLERANCE = 60
const PINCH_ZOOM_SCALE_THRESHOLD = 1.05
const KEYBOARD_SETTLE_DELAY_MS = 320
const BLUR_RELEASE_DELAY_MS = 80
const POINTER_SAFETY_TIMEOUT_MS = 450
const POINTER_UP_RELEASE_DELAY_MS = 120
const ORIENTATION_SETTLE_DELAY_MS = 200
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

function measureAvailableDownwardScroll(scrollContainer: HTMLElement | null): number {
  if (scrollContainer)
    return scrollContainer.scrollHeight - scrollContainer.clientHeight - scrollContainer.scrollTop
  const docEl = document.documentElement
  const scrollTop = window.scrollY || docEl.scrollTop || 0
  return docEl.scrollHeight - (window.innerHeight || docEl.clientHeight || 0) - scrollTop
}

function applyInstantScroll(scrollContainer: HTMLElement | null, scrollDelta: number): void {
  if (scrollDelta === 0)
    return
  if (scrollContainer) {
    if (typeof scrollContainer.scrollBy === 'function')
      scrollContainer.scrollBy({ top: scrollDelta, behavior: 'instant' })
    else
      scrollContainer.scrollTop += scrollDelta
    return
  }
  if (typeof window.scrollBy === 'function')
    window.scrollBy({ top: scrollDelta, behavior: 'instant' })
}

export function computeComposerScrollAdjustment(input: ScrollAdjustmentInput): ScrollAdjustmentResult {
  const threshold = input.thresholdPx ?? DEFAULT_THRESHOLD_PX
  const availableHeight = Math.max(0, input.viewport.bottom - input.viewport.top)

  let targetTop = input.focusedField.top
  let targetBottom = input.focusedField.bottom

  if (input.actionsRow) {
    const unionTop = Math.min(targetTop, input.actionsRow.top)
    const unionBottom = Math.max(targetBottom, input.actionsRow.bottom)
    if (unionBottom - unionTop <= availableHeight) {
      targetTop = unionTop
      targetBottom = unionBottom
    }
  }

  let scrollDelta = 0
  if (targetTop < input.viewport.top - threshold) {
    scrollDelta = targetTop - input.viewport.top
  }
  else if (targetBottom > input.viewport.bottom + threshold) {
    const neededDown = targetBottom - input.viewport.bottom
    const maxSafeDown = Math.max(0, input.focusedField.top - input.viewport.top)
    const clamped = Math.min(neededDown, maxSafeDown)
    scrollDelta = clamped > threshold ? clamped : 0
  }

  // `availableDownwardScroll` may be negative on short pages where content does not fill the layout viewport.
  const requiredExtraBottomSpace = scrollDelta > 0 && scrollDelta > input.availableDownwardScroll
    ? Math.ceil(scrollDelta - input.availableDownwardScroll)
    : 0

  return {
    scrollDelta,
    requiredExtraBottomSpace,
  }
}

export function findScrollContainer(element: HTMLElement): HTMLElement | null {
  if (typeof window === 'undefined' || typeof document === 'undefined')
    return null

  let current: HTMLElement | null = element.parentElement
  while (current && current !== document.body && current !== document.documentElement) {
    const style = window.getComputedStyle(current)
    const overflowY = style.overflowY
    const isScrollableOverflow = overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
    const hasOverflow = current.scrollHeight > current.clientHeight + 1
    const hasConstrainedHeight = current.clientHeight > 0 && (
      (Boolean(style.maxHeight) && style.maxHeight !== 'none')
      || (Boolean(style.height) && style.height !== 'auto' && current.clientHeight < (window.innerHeight || Number.POSITIVE_INFINITY))
      || (current.getAttribute('data-ylc-part') === 'list' && current.clientHeight < (window.innerHeight || Number.POSITIVE_INFINITY))
    )
    if (isScrollableOverflow && (hasOverflow || hasConstrainedHeight))
      return current
    current = current.parentElement
  }
  return null
}

function isTextEntryControl(target: EventTarget | null): target is HTMLTextAreaElement | HTMLInputElement {
  if (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement)
    return true
  if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement)
    return !NON_TEXT_INPUT_TYPES.has((target.type || 'text').toLowerCase())
  return false
}

function findOwningComposer(root: HTMLElement, target: Element | null): HTMLElement | null {
  if (!target || !root.contains(target))
    return null
  const composer = target.closest('[data-ylc-part="composer"]')
  if (!composer || !root.contains(composer) || !(composer instanceof HTMLElement))
    return null
  return composer
}

function toRectBounds(rect: DOMRect): RectBounds {
  return {
    top: rect.top,
    bottom: rect.bottom,
    height: rect.height,
  }
}

function getCurrentViewportHeight(): number {
  if (typeof window === 'undefined')
    return 0
  return window.visualViewport?.height ?? window.innerHeight ?? 0
}

function computeVisibleViewportBounds(
  scrollContainer: HTMLElement | null,
  scrollOffsetTop: number,
  bottomMargin: number,
): ViewportBounds {
  const vv = window.visualViewport
  const vvTop = vv ? vv.offsetTop : 0
  const vvBottom = vv ? vv.offsetTop + vv.height : (window.innerHeight || 0)
  let top = vvTop + scrollOffsetTop
  let bottom = vvBottom - bottomMargin

  if (scrollContainer) {
    const rect = scrollContainer.getBoundingClientRect()
    top = Math.max(top, rect.top)
    bottom = Math.min(bottom, rect.bottom - bottomMargin)
  }

  return {
    top,
    bottom: Math.max(top, bottom),
  }
}

export function useKeyboardAvoidance(options: UseKeyboardAvoidanceOptions) {
  const spacerHeight = ref(0)
  const spacerTarget = ref<'root' | 'list'>('root')
  const bottomMargin = options.bottomMargin ?? DEFAULT_BOTTOM_MARGIN

  let boundRoot: HTMLElement | null = null
  let activeField: HTMLTextAreaElement | HTMLInputElement | null = null
  let activeComposer: HTMLElement | null = null
  let pendingPointerInComposer = false
  let pendingDismissAfterPointer = false
  let rotating = false
  let maxObservedVvHeight = 0
  let lastVvHeight = 0

  let adjustRafId: number | null = null
  let remeasureRafId: number | null = null
  let settleTimerId: ReturnType<typeof setTimeout> | null = null
  let blurTimerId: ReturnType<typeof setTimeout> | null = null
  let pointerTimerId: ReturnType<typeof setTimeout> | null = null
  let orientationTimerId: ReturnType<typeof setTimeout> | null = null

  function clearScheduledAdjustments() {
    if (adjustRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(adjustRafId)
      adjustRafId = null
    }
    if (remeasureRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(remeasureRafId)
      remeasureRafId = null
    }
    if (settleTimerId !== null) {
      clearTimeout(settleTimerId)
      settleTimerId = null
    }
  }

  function clearOrientationTimer() {
    if (orientationTimerId !== null) {
      clearTimeout(orientationTimerId)
      orientationTimerId = null
    }
    rotating = false
  }

  function clearPointerTimer() {
    if (pointerTimerId !== null) {
      clearTimeout(pointerTimerId)
      pointerTimerId = null
    }
  }

  function clearBlurTimer() {
    if (blurTimerId !== null) {
      clearTimeout(blurTimerId)
      blurTimerId = null
    }
  }

  function scheduleRaf(callback: () => void): number | null {
    if (typeof requestAnimationFrame === 'function')
      return requestAnimationFrame(callback)
    callback()
    return null
  }

  function reset(): void {
    clearScheduledAdjustments()
    clearOrientationTimer()
    clearPointerTimer()
    clearBlurTimer()
    pendingPointerInComposer = false
    pendingDismissAfterPointer = false
    activeField = null
    activeComposer = null
    spacerTarget.value = 'root'
    spacerHeight.value = 0
  }

  function measureAndCompute() {
    if (!activeField || !activeComposer || !boundRoot)
      return null
    if (!boundRoot.contains(activeField) || !boundRoot.contains(activeComposer))
      return null

    const scrollContainer = findScrollContainer(activeComposer)
    const rawOffset = toValue(options.scrollOffsetTop)
    const scrollOffsetTop = typeof rawOffset === 'number' && Number.isFinite(rawOffset)
      ? Math.max(0, rawOffset)
      : DEFAULT_SCROLL_OFFSET_TOP
    const viewport = computeVisibleViewportBounds(scrollContainer, scrollOffsetTop, bottomMargin)
    const focusedField = toRectBounds(activeField.getBoundingClientRect())
    const actionsEl = activeComposer.querySelector('[data-ylc-part="actions"]')
    const actionsRow = actionsEl instanceof HTMLElement ? toRectBounds(actionsEl.getBoundingClientRect()) : null
    const rawScrollRoom = measureAvailableDownwardScroll(scrollContainer)
    const target: 'root' | 'list' = scrollContainer && boundRoot.contains(scrollContainer) && scrollContainer.getAttribute('data-ylc-part') === 'list'
      ? 'list'
      : 'root'

    // In standards mode, `scrollHeight >= viewportHeight` even on short pages where content ends early.
    // Subtract empty viewport space below the content/spacer so the spacer actually creates scroll range.
    let effectiveScrollRoom = rawScrollRoom
    if (rawScrollRoom <= 1) {
      const containerRect = scrollContainer ? scrollContainer.getBoundingClientRect() : null
      const containerBottom = containerRect ? containerRect.bottom : (window.innerHeight || document.documentElement.clientHeight || 0)
      const spacerEl = boundRoot.querySelector('[data-ylc-keyboard-spacer="true"]')
      const anchorBottom = spacerEl instanceof HTMLElement
        ? spacerEl.getBoundingClientRect().bottom
        : (scrollContainer && target === 'list'
            ? (scrollContainer.lastElementChild?.getBoundingClientRect().bottom ?? scrollContainer.getBoundingClientRect().top)
            : boundRoot.getBoundingClientRect().bottom)
      const emptyAirBelow = anchorBottom > 0
        ? Math.max(0, Math.min(containerBottom, window.innerHeight || containerBottom) - anchorBottom)
        : 0
      if (emptyAirBelow > 0)
        effectiveScrollRoom = rawScrollRoom - emptyAirBelow
    }

    return {
      scrollContainer,
      target,
      rawScrollRoom: effectiveScrollRoom,
      adjustment: computeComposerScrollAdjustment({
        viewport,
        focusedField,
        actionsRow,
        availableDownwardScroll: effectiveScrollRoom,
      }),
    }
  }

  function runAdjustment(): void {
    if (typeof window !== 'undefined' && (window.visualViewport?.scale ?? 1) > PINCH_ZOOM_SCALE_THRESHOLD)
      return
    if (rotating)
      return
    const measured = measureAndCompute()
    if (!measured)
      return
    const { scrollContainer, target, rawScrollRoom, adjustment } = measured
    if (adjustment.requiredExtraBottomSpace > 0) {
      const cap = Math.max((window.innerHeight || 600) * 1.5, 900) + Math.max(0, -rawScrollRoom)
      const currentSpacer = spacerTarget.value === target ? spacerHeight.value : 0
      const nextSpacer = Math.min(cap, currentSpacer + adjustment.requiredExtraBottomSpace)
      if (spacerTarget.value !== target || nextSpacer > spacerHeight.value) {
        spacerTarget.value = target
        spacerHeight.value = nextSpacer
        if (remeasureRafId !== null && typeof cancelAnimationFrame === 'function')
          cancelAnimationFrame(remeasureRafId)
        remeasureRafId = scheduleRaf(() => {
          remeasureRafId = null
          if (typeof window !== 'undefined' && (window.visualViewport?.scale ?? 1) > PINCH_ZOOM_SCALE_THRESHOLD)
            return
          if (rotating)
            return
          const remeasured = measureAndCompute()
          if (remeasured && remeasured.adjustment.scrollDelta !== 0)
            applyInstantScroll(remeasured.scrollContainer, remeasured.adjustment.scrollDelta)
        })
        return
      }
    }
    if (adjustment.scrollDelta !== 0)
      applyInstantScroll(scrollContainer, adjustment.scrollDelta)
  }

  function scheduleAdjustment(withSettle = false): void {
    if (adjustRafId !== null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(adjustRafId)
    adjustRafId = scheduleRaf(() => {
      adjustRafId = null
      runAdjustment()
    })
    if (withSettle) {
      if (settleTimerId !== null)
        clearTimeout(settleTimerId)
      settleTimerId = setTimeout(() => {
        settleTimerId = null
        runAdjustment()
      }, KEYBOARD_SETTLE_DELAY_MS)
    }
  }

  function maybeReleaseAfterBlur(): void {
    if (pendingPointerInComposer || !boundRoot)
      return
    if (pendingDismissAfterPointer) {
      pendingDismissAfterPointer = false
      clearScheduledAdjustments()
      spacerHeight.value = 0
    }
    const currentFocused = typeof document !== 'undefined' ? document.activeElement : null
    if (currentFocused && isTextEntryControl(currentFocused) && findOwningComposer(boundRoot, currentFocused))
      return
    clearScheduledAdjustments()
    activeField = null
    activeComposer = null
    spacerTarget.value = 'root'
    spacerHeight.value = 0
  }

  function handleFocusIn(event: FocusEvent): void {
    if (!boundRoot || !isTextEntryControl(event.target))
      return
    const composer = findOwningComposer(boundRoot, event.target)
    if (!composer)
      return

    clearBlurTimer()
    activeField = event.target
    activeComposer = composer

    const currentHeight = getCurrentViewportHeight()
    if (currentHeight > 0) {
      maxObservedVvHeight = Math.max(maxObservedVvHeight, currentHeight)
      lastVvHeight = currentHeight
    }
    scheduleAdjustment(true)
  }

  function handleFocusOut(): void {
    clearBlurTimer()
    blurTimerId = setTimeout(() => {
      blurTimerId = null
      maybeReleaseAfterBlur()
    }, BLUR_RELEASE_DELAY_MS)
  }

  function handlePointerDown(event: PointerEvent): void {
    if (!boundRoot || !activeComposer)
      return
    const target = event.target instanceof Element ? event.target : null
    if (!target || !activeComposer.contains(target))
      return
    if (!target.closest('button, [role="button"], a, summary'))
      return
    pendingPointerInComposer = true
    clearPointerTimer()
    pointerTimerId = setTimeout(() => {
      pointerTimerId = null
      pendingPointerInComposer = false
      maybeReleaseAfterBlur()
    }, POINTER_SAFETY_TIMEOUT_MS)
  }

  function handlePointerEnd(delayMs: number): void {
    if (!pendingPointerInComposer)
      return
    clearPointerTimer()
    pointerTimerId = setTimeout(() => {
      pointerTimerId = null
      pendingPointerInComposer = false
      maybeReleaseAfterBlur()
    }, delayMs)
  }

  function handleDocumentClick(): void {
    handlePointerEnd(0)
  }

  function handleDocumentPointerCancel(): void {
    handlePointerEnd(0)
  }

  function handleDocumentPointerUp(): void {
    handlePointerEnd(POINTER_UP_RELEASE_DELAY_MS)
  }

  function handleViewportResize(): void {
    if (typeof window === 'undefined')
      return
    const vv = window.visualViewport
    if (!vv)
      return
    if (vv.scale > PINCH_ZOOM_SCALE_THRESHOLD)
      return
    if (rotating)
      return

    maxObservedVvHeight = Math.max(maxObservedVvHeight, vv.height)
    if (spacerHeight.value > 0 && vv.height >= maxObservedVvHeight - KEYBOARD_DISMISS_TOLERANCE) {
      lastVvHeight = vv.height
      if (pendingPointerInComposer) {
        pendingDismissAfterPointer = true
        return
      }
      clearScheduledAdjustments()
      spacerHeight.value = 0
      return
    }

    if (lastVvHeight > 0 && Math.abs(vv.height - lastVvHeight) < MIN_VIEWPORT_RESIZE_DELTA)
      return
    lastVvHeight = vv.height

    if (activeField && activeComposer)
      scheduleAdjustment(false)
  }

  function handleOrientationChange(): void {
    rotating = true
    maxObservedVvHeight = 0
    lastVvHeight = 0
    if (orientationTimerId !== null)
      clearTimeout(orientationTimerId)
    orientationTimerId = setTimeout(() => {
      orientationTimerId = null
      rotating = false
      const currentHeight = getCurrentViewportHeight()
      if (currentHeight > 0) {
        maxObservedVvHeight = currentHeight
        lastVvHeight = currentHeight
      }
      if (activeField && activeComposer)
        runAdjustment()
    }, ORIENTATION_SETTLE_DELAY_MS)
  }

  function detachListeners(): void {
    if (boundRoot) {
      boundRoot.removeEventListener('focusin', handleFocusIn)
      boundRoot.removeEventListener('focusout', handleFocusOut)
      boundRoot.removeEventListener('pointerdown', handlePointerDown, true)
      boundRoot = null
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', handleDocumentClick, true)
      document.removeEventListener('pointercancel', handleDocumentPointerCancel, true)
      document.removeEventListener('pointerup', handleDocumentPointerUp, true)
    }
    if (typeof window !== 'undefined') {
      window.visualViewport?.removeEventListener('resize', handleViewportResize)
      window.removeEventListener('orientationchange', handleOrientationChange)
    }
  }

  function attachListeners(el: HTMLElement | null): void {
    if (boundRoot === el)
      return
    detachListeners()
    reset()
    if (!el || typeof window === 'undefined' || typeof document === 'undefined')
      return
    boundRoot = el
    boundRoot.addEventListener('focusin', handleFocusIn)
    boundRoot.addEventListener('focusout', handleFocusOut)
    boundRoot.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('click', handleDocumentClick, true)
    document.addEventListener('pointercancel', handleDocumentPointerCancel, true)
    document.addEventListener('pointerup', handleDocumentPointerUp, true)
    window.visualViewport?.addEventListener('resize', handleViewportResize)
    window.addEventListener('orientationchange', handleOrientationChange)
  }

  watch(options.rootRef, (el) => {
    attachListeners(el)
  }, { flush: 'post' })

  onMounted(() => {
    attachListeners(options.rootRef.value)
  })

  onBeforeUnmount(() => {
    detachListeners()
    reset()
  })

  return {
    spacerHeight: readonly(spacerHeight),
    spacerTarget: readonly(spacerTarget),
    reset,
  }
}
