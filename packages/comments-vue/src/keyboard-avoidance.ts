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

type AnimationMode = 'adjust' | 'release'

const DEFAULT_SCROLL_OFFSET_TOP = 72
const DEFAULT_BOTTOM_MARGIN = 16
const DEFAULT_THRESHOLD_PX = 6
const SETTLE_THRESHOLD_PX = 14
const MIN_VIEWPORT_RESIZE_DELTA = 48
const MIN_VV_SCROLL_DELTA = 12
const KEYBOARD_DISMISS_TOLERANCE = 60
const PINCH_ZOOM_SCALE_THRESHOLD = 1.05
const KEYBOARD_SETTLE_DELAY_MS = 320
const POST_RESIZE_SETTLE_DELAY_MS = 280
const BLUR_RELEASE_DELAY_MS = 80
const POINTER_SAFETY_TIMEOUT_MS = 450
const POINTER_UP_RELEASE_DELAY_MS = 120
const TOUCH_RESUME_RELEASE_DELAY_MS = 120
const TOUCH_SCROLL_TOLERANCE_PX = 4
const ORIENTATION_SETTLE_DELAY_MS = 200
const ADJUST_ANIM_MIN_MS = 200
const ADJUST_ANIM_MAX_MS = 320
const ADJUST_ANIM_BASE_MS = 180
const ADJUST_ANIM_PER_PX = 0.45
const RELEASE_ANIM_MS = 280
const SYNTHETIC_FRAME_MS = 16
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

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function')
    return performance.now()
  return Date.now()
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return false
  return window.matchMedia('(prefers-reduced-motion: reduce)')?.matches === true
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2
}

function getScrollTop(scrollContainer: HTMLElement | null): number {
  if (scrollContainer)
    return scrollContainer.scrollTop
  if (typeof window === 'undefined' || typeof document === 'undefined')
    return 0
  return window.scrollY || document.documentElement.scrollTop || 0
}

function getMaxScrollTop(scrollContainer: HTMLElement | null): number {
  if (scrollContainer)
    return Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight)
  if (typeof window === 'undefined' || typeof document === 'undefined')
    return 0
  const docEl = document.documentElement
  const viewportHeight = window.innerHeight || docEl.clientHeight || 0
  return Math.max(0, docEl.scrollHeight - viewportHeight)
}

function measureAvailableDownwardScroll(scrollContainer: HTMLElement | null): number {
  if (scrollContainer)
    return scrollContainer.scrollHeight - scrollContainer.clientHeight - scrollContainer.scrollTop
  const docEl = document.documentElement
  const scrollTop = window.scrollY || docEl.scrollTop || 0
  return docEl.scrollHeight - (window.innerHeight || docEl.clientHeight || 0) - scrollTop
}

function setScrollTop(scrollContainer: HTMLElement | null, top: number): void {
  const clamped = Math.max(0, top)
  if (scrollContainer) {
    if (typeof scrollContainer.scrollTo === 'function')
      scrollContainer.scrollTo({ top: clamped, behavior: 'instant' })
    else if (typeof scrollContainer.scrollBy === 'function')
      scrollContainer.scrollBy({ top: clamped - scrollContainer.scrollTop, behavior: 'instant' })
    else
      scrollContainer.scrollTop = clamped
    return
  }
  if (typeof window.scrollTo === 'function') {
    window.scrollTo({ top: clamped, behavior: 'instant' })
    return
  }
  if (typeof window.scrollBy === 'function')
    window.scrollBy({ top: clamped - getScrollTop(null), behavior: 'instant' })
}

function getAdjustAnimationDuration(delta: number): number {
  return Math.min(
    ADJUST_ANIM_MAX_MS,
    Math.max(ADJUST_ANIM_MIN_MS, Math.round(ADJUST_ANIM_BASE_MS + Math.abs(delta) * ADJUST_ANIM_PER_PX)),
  )
}

/**
 * In iOS 26.5 Safari, `visualViewport.offsetTop` tracks `scrollY - layoutViewportTop`
 * while `getBoundingClientRect()` is already shifted relative to the visual viewport,
 * keeping `vv.pageTop === window.scrollY`. On browsers using `resizes-visual` panning
 * (e.g. Android Chrome), `vv.pageTop === window.scrollY + vv.offsetTop`.
 * Clamping by `vv.pageTop - scrollY` handles both accurately.
 */
export function getVisualViewportTopInRectCoords(vv: Pick<VisualViewport, 'offsetTop'> & Partial<Pick<VisualViewport, 'pageTop'>>): number {
  if (typeof vv.pageTop === 'number' && Number.isFinite(vv.pageTop) && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0
    return Math.max(0, Math.min(vv.offsetTop, vv.pageTop - scrollY))
  }
  return vv.offsetTop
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
    ? Math.max(0, Math.ceil(scrollDelta - input.availableDownwardScroll - 1e-6))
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

function getActiveElementFor(node: Node | null): Element | null {
  if (!node || typeof document === 'undefined')
    return null
  const root = typeof node.getRootNode === 'function' ? node.getRootNode() : document
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot)
    return root.activeElement
  return document.activeElement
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
  const vvTop = vv ? getVisualViewportTopInRectCoords(vv) : 0
  const vvBottom = vv ? vvTop + vv.height : (window.innerHeight || 0)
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
  let spacerScrollContainer: HTMLElement | null = null
  let spacerBaseMaxTop: number | null = null
  let spacerAddedScrollRange = 0
  let spacerPendingRelease = false
  let pendingPointerInComposer = false
  let pendingDismissAfterPointer = false
  let pendingVvScrollCheck = false
  let suppressVvScroll = false
  let rotating = false
  let maxObservedVvHeight = 0
  let lastVvHeight = 0
  let lastVvRectTop = 0

  let adjustRafId: number | null = null
  let remeasureRafId: number | null = null
  let pendingReleaseRafId: number | null = null
  let settleTimerId: ReturnType<typeof setTimeout> | null = null
  let blurTimerId: ReturnType<typeof setTimeout> | null = null
  let pointerTimerId: ReturnType<typeof setTimeout> | null = null
  let orientationTimerId: ReturnType<typeof setTimeout> | null = null
  let interruptedReleaseResumeTimerId: ReturnType<typeof setTimeout> | null = null

  let animToken = 0
  let animRafId: number | null = null
  let animMode: AnimationMode | null = null
  let animContainer: HTMLElement | null = null
  let animTargetTop = 0

  let pendingTrimNaturalMax: number | null = null
  let pendingTrimContainer: HTMLElement | null = null
  let interruptedReleaseTouchScrollTop: number | null = null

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

  function clearSettleTimer() {
    if (settleTimerId !== null) {
      clearTimeout(settleTimerId)
      settleTimerId = null
    }
  }

  function cancelAnimation() {
    animToken += 1
    if (animRafId !== null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(animRafId)
    animRafId = null
    animMode = null
    animContainer = null
    animTargetTop = 0
    pendingVvScrollCheck = false
  }

  function clearPendingReleaseRaf() {
    if (pendingReleaseRafId !== null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(pendingReleaseRafId)
    pendingReleaseRafId = null
  }

  function clearTrimState() {
    pendingTrimNaturalMax = null
    pendingTrimContainer = null
    interruptedReleaseTouchScrollTop = null
    if (interruptedReleaseResumeTimerId !== null) {
      clearTimeout(interruptedReleaseResumeTimerId)
      interruptedReleaseResumeTimerId = null
    }
  }

  function cancelPendingRelease() {
    clearPendingReleaseRaf()
    if (animMode === 'release')
      cancelAnimation()
    clearTrimState()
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

  function animateScrollTo(
    scrollContainer: HTMLElement | null,
    targetTop: number,
    config: {
      mode: AnimationMode
      durationMs: number
      onComplete?: () => void
    },
  ): void {
    const clampedTarget = Math.max(0, targetTop)
    const startTop = getScrollTop(scrollContainer)
    const delta = clampedTarget - startTop

    cancelAnimation()

    if (Math.abs(delta) < 1 || config.durationMs <= 0 || prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      setScrollTop(scrollContainer, clampedTarget)
      config.onComplete?.()
      return
    }

    const token = animToken
    animMode = config.mode
    animContainer = scrollContainer
    animTargetTop = clampedTarget
    const startClock = nowMs()
    let lastClock = startClock
    let syntheticElapsed = 0

    const step = () => {
      if (token !== animToken)
        return
      if (
        config.mode === 'adjust'
        && (
          rotating
          || (typeof window !== 'undefined' && (window.visualViewport?.scale ?? 1) > PINCH_ZOOM_SCALE_THRESHOLD)
          || !activeField
          || !activeComposer
          || !boundRoot
          || !boundRoot.contains(activeField)
          || !boundRoot.contains(activeComposer)
          || getActiveElementFor(activeField) !== activeField
          || (scrollContainer && !scrollContainer.isConnected)
        )
      ) {
        cancelAnimation()
        return
      }
      const currentClock = nowMs()
      let elapsed: number
      if (currentClock > lastClock) {
        elapsed = currentClock - startClock
        lastClock = currentClock
        syntheticElapsed = elapsed
      }
      else {
        syntheticElapsed += SYNTHETIC_FRAME_MS
        elapsed = syntheticElapsed
      }
      const progress = Math.min(1, elapsed / config.durationMs)
      const eased = config.mode === 'release' ? easeInOutCubic(progress) : easeOutCubic(progress)
      const nextTop = progress >= 1
        ? clampedTarget
        : startTop + delta * eased
      setScrollTop(scrollContainer, nextTop)

      if (progress >= 1) {
        if (token === animToken) {
          animRafId = null
          animMode = null
          animContainer = null
          animTargetTop = 0
        }
        config.onComplete?.()
        return
      }

      if (token === animToken)
        animRafId = requestAnimationFrame(step)
    }

    animRafId = requestAnimationFrame(step)
  }

  function dropSpacerImmediately(): void {
    clearTrimState()
    spacerScrollContainer = null
    spacerBaseMaxTop = null
    spacerAddedScrollRange = 0
    spacerPendingRelease = false
    spacerTarget.value = 'root'
    spacerHeight.value = 0
  }

  function reset(): void {
    clearScheduledAdjustments()
    cancelPendingRelease()
    cancelAnimation()
    clearOrientationTimer()
    clearPointerTimer()
    clearBlurTimer()
    pendingPointerInComposer = false
    pendingDismissAfterPointer = false
    pendingVvScrollCheck = false
    suppressVvScroll = false
    activeField = null
    activeComposer = null
    dropSpacerImmediately()
  }

  function startSpacerRelease(): void {
    if (spacerHeight.value <= 0) {
      dropSpacerImmediately()
      return
    }
    if (spacerScrollContainer && !spacerScrollContainer.isConnected) {
      dropSpacerImmediately()
      return
    }
    const container = spacerScrollContainer
    const currentTop = getScrollTop(container)
    const maxTop = getMaxScrollTop(container)
    const naturalMax = Math.max(0, maxTop - spacerAddedScrollRange)

    const finishDrop = () => {
      dropSpacerImmediately()
      if (activeField && activeComposer)
        runAdjustment(DEFAULT_THRESHOLD_PX)
    }

    if (currentTop <= naturalMax + 2 || prefersReducedMotion()) {
      finishDrop()
      return
    }

    animateScrollTo(container, naturalMax, {
      mode: 'release',
      durationMs: RELEASE_ANIM_MS,
      onComplete: finishDrop,
    })
  }

  function release(releaseOptions?: { collapsedHeight?: number, keepActiveField?: boolean }): void {
    clearScheduledAdjustments()
    cancelPendingRelease()
    cancelAnimation()
    pendingVvScrollCheck = false
    if (!releaseOptions?.keepActiveField) {
      clearBlurTimer()
      activeField = null
      activeComposer = null
    }
    pendingDismissAfterPointer = false
    if (spacerHeight.value <= 0) {
      dropSpacerImmediately()
      return
    }
    if (spacerScrollContainer && !spacerScrollContainer.isConnected) {
      dropSpacerImmediately()
      return
    }
    spacerPendingRelease = true
    if (prefersReducedMotion()) {
      cancelAnimation()
      dropSpacerImmediately()
      if (activeField && activeComposer)
        runAdjustment(DEFAULT_THRESHOLD_PX)
      return
    }
    const collapsedHeight = Math.max(0, Math.ceil(releaseOptions?.collapsedHeight ?? 0))
    if (collapsedHeight > 0) {
      const container = spacerScrollContainer
      const currentTop = getScrollTop(container)
      const maxTop = getMaxScrollTop(container)
      if (currentTop > Math.max(0, maxTop - spacerAddedScrollRange - collapsedHeight) + 2) {
        spacerHeight.value += collapsedHeight
        spacerAddedScrollRange += collapsedHeight
      }
    }
    pendingReleaseRafId = scheduleRaf(() => {
      pendingReleaseRafId = null
      startSpacerRelease()
    })
  }

  function measureAndCompute(thresholdPx = DEFAULT_THRESHOLD_PX) {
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
      viewport,
      focusedField,
      actionsRow,
      rawScrollRoom: effectiveScrollRoom,
      adjustment: computeComposerScrollAdjustment({
        viewport,
        focusedField,
        actionsRow,
        availableDownwardScroll: effectiveScrollRoom,
        thresholdPx,
      }),
    }
  }

  function isSpacerStillNeededAfterMeasurement(measured: NonNullable<ReturnType<typeof measureAndCompute>>): boolean {
    const currentTop = getScrollTop(measured.scrollContainer)
    const maxTop = getMaxScrollTop(measured.scrollContainer)
    const naturalMax = Math.max(0, maxTop - spacerAddedScrollRange)
    const releaseShift = Math.max(0, currentTop - naturalMax)
    const availableHeight = Math.max(0, measured.viewport.bottom - measured.viewport.top)
    let targetBottom = measured.focusedField.bottom
    if (measured.actionsRow) {
      const unionTop = Math.min(measured.focusedField.top, measured.actionsRow.top)
      const unionBottom = Math.max(measured.focusedField.bottom, measured.actionsRow.bottom)
      if (unionBottom - unionTop <= availableHeight)
        targetBottom = unionBottom
    }
    return targetBottom + releaseShift > measured.viewport.bottom + DEFAULT_THRESHOLD_PX
  }

  function applySmoothAdjustment(scrollContainer: HTMLElement | null, scrollDelta: number, thresholdPx: number): void {
    if (scrollDelta === 0)
      return
    const desiredTop = Math.max(0, getScrollTop(scrollContainer) + scrollDelta)
    if (
      animMode === 'adjust'
      && animContainer === scrollContainer
      && Math.abs(desiredTop - animTargetTop) <= thresholdPx
    ) {
      return
    }
    animateScrollTo(scrollContainer, desiredTop, {
      mode: 'adjust',
      durationMs: getAdjustAnimationDuration(desiredTop - getScrollTop(scrollContainer)),
      onComplete: () => {
        if (pendingVvScrollCheck && !suppressVvScroll && activeField && activeComposer) {
          pendingVvScrollCheck = false
          const vv = typeof window !== 'undefined' ? window.visualViewport : null
          if (vv)
            lastVvRectTop = getVisualViewportTopInRectCoords(vv)
          runAdjustment(SETTLE_THRESHOLD_PX)
        }
      },
    })
  }

  function runAdjustment(thresholdPx = DEFAULT_THRESHOLD_PX, cancelObsoleteAdjust = false): void {
    if (typeof window !== 'undefined' && (window.visualViewport?.scale ?? 1) > PINCH_ZOOM_SCALE_THRESHOLD)
      return
    if (rotating)
      return
    const measured = measureAndCompute(thresholdPx)
    if (!measured)
      return
    const { scrollContainer, target, rawScrollRoom, adjustment } = measured
    if (adjustment.requiredExtraBottomSpace > 0) {
      const cap = Math.max((window.innerHeight || 600) * 1.5, 900) + Math.max(0, -rawScrollRoom)
      const isNewSpacer = spacerHeight.value === 0 || spacerTarget.value !== target || spacerScrollContainer !== scrollContainer
      const currentSpacer = isNewSpacer ? 0 : spacerHeight.value
      const nextSpacer = Math.min(cap, currentSpacer + adjustment.requiredExtraBottomSpace)
      if (isNewSpacer || nextSpacer > spacerHeight.value) {
        if (isNewSpacer) {
          spacerBaseMaxTop = getMaxScrollTop(scrollContainer)
          spacerAddedScrollRange = 0
        }
        const addedScrollRange = Math.max(0, Math.ceil(adjustment.scrollDelta - Math.max(0, rawScrollRoom) - 1e-6))
        spacerPendingRelease = false
        spacerScrollContainer = scrollContainer
        spacerTarget.value = target
        spacerHeight.value = nextSpacer
        spacerAddedScrollRange = Math.min(nextSpacer, spacerAddedScrollRange + addedScrollRange)
        if (remeasureRafId !== null && typeof cancelAnimationFrame === 'function')
          cancelAnimationFrame(remeasureRafId)
        remeasureRafId = scheduleRaf(() => {
          remeasureRafId = null
          if (typeof window !== 'undefined' && (window.visualViewport?.scale ?? 1) > PINCH_ZOOM_SCALE_THRESHOLD)
            return
          if (rotating)
            return
          if (spacerBaseMaxTop !== null && (!spacerScrollContainer || spacerScrollContainer.isConnected)) {
            const actualDelta = getMaxScrollTop(spacerScrollContainer) - spacerBaseMaxTop
            if (actualDelta > 0)
              spacerAddedScrollRange = Math.min(spacerHeight.value, actualDelta)
          }
          const remeasured = measureAndCompute(thresholdPx)
          if (remeasured && remeasured.adjustment.scrollDelta !== 0)
            applySmoothAdjustment(remeasured.scrollContainer, remeasured.adjustment.scrollDelta, thresholdPx)
          else if (cancelObsoleteAdjust && animMode === 'adjust')
            cancelAnimation()
        })
        return
      }
    }
    if (adjustment.scrollDelta !== 0)
      applySmoothAdjustment(scrollContainer, adjustment.scrollDelta, thresholdPx)
    else if (cancelObsoleteAdjust && animMode === 'adjust')
      cancelAnimation()
  }

  function scheduleAdjustment(options: { settleDelayMs?: number, thresholdPx?: number, cancelObsoleteAdjust?: boolean } = {}): void {
    const thresholdPx = options.thresholdPx ?? DEFAULT_THRESHOLD_PX
    const cancelObsoleteAdjust = options.cancelObsoleteAdjust ?? false
    if (adjustRafId !== null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(adjustRafId)
    adjustRafId = scheduleRaf(() => {
      adjustRafId = null
      runAdjustment(thresholdPx, cancelObsoleteAdjust)
    })
    if (options.settleDelayMs !== undefined) {
      clearSettleTimer()
      settleTimerId = setTimeout(() => {
        settleTimerId = null
        runAdjustment(SETTLE_THRESHOLD_PX)
      }, options.settleDelayMs)
    }
  }

  function maybeReleaseAfterBlur(): void {
    if (pendingPointerInComposer || !boundRoot)
      return
    const currentFocused = getActiveElementFor(boundRoot)
    const stillFocusedInComposer = Boolean(
      currentFocused && isTextEntryControl(currentFocused) && findOwningComposer(boundRoot, currentFocused),
    )
    if (pendingDismissAfterPointer) {
      pendingDismissAfterPointer = false
      release({ keepActiveField: stillFocusedInComposer })
      return
    }
    if (stillFocusedInComposer)
      return
    release()
  }

  function handleUserInterruption(event: Event): void {
    suppressVvScroll = true
    pendingVvScrollCheck = false
    clearScheduledAdjustments()
    if (animMode === 'adjust')
      cancelAnimation()
    if (animMode === 'release' || pendingReleaseRafId !== null) {
      clearPendingReleaseRaf()
      if (animMode === 'release')
        cancelAnimation()
      if (spacerHeight.value > 0) {
        if (spacerScrollContainer && !spacerScrollContainer.isConnected) {
          dropSpacerImmediately()
          return
        }
        const container = spacerScrollContainer
        const maxTop = getMaxScrollTop(container)
        const currentTop = getScrollTop(container)
        const naturalMax = Math.max(0, maxTop - spacerAddedScrollRange)
        const unusedScrollRoom = Math.max(0, maxTop - currentTop)
        const trim = Math.min(spacerAddedScrollRange, Math.floor(unusedScrollRoom))
        const keep = Math.max(0, spacerHeight.value - trim)
        if (keep <= 0) {
          dropSpacerImmediately()
        }
        else {
          spacerHeight.value = keep
          spacerAddedScrollRange = Math.max(0, spacerAddedScrollRange - trim)
          pendingTrimNaturalMax = naturalMax
          pendingTrimContainer = container
          interruptedReleaseTouchScrollTop = event.type === 'touchstart' ? currentTop : null
        }
      }
    }
  }

  function handleTouchEnd(): void {
    if (interruptedReleaseTouchScrollTop === null || pendingTrimNaturalMax === null || spacerHeight.value <= 0)
      return
    const startTop = interruptedReleaseTouchScrollTop
    interruptedReleaseTouchScrollTop = null
    if (interruptedReleaseResumeTimerId !== null)
      clearTimeout(interruptedReleaseResumeTimerId)
    interruptedReleaseResumeTimerId = setTimeout(() => {
      interruptedReleaseResumeTimerId = null
      if (pendingTrimNaturalMax === null || spacerHeight.value <= 0)
        return
      if (spacerScrollContainer && !spacerScrollContainer.isConnected) {
        dropSpacerImmediately()
        return
      }
      if (Math.abs(getScrollTop(spacerScrollContainer) - startTop) <= TOUCH_SCROLL_TOLERANCE_PX)
        release({ keepActiveField: Boolean(activeField) })
    }, TOUCH_RESUME_RELEASE_DELAY_MS)
  }

  function handlePassiveScroll(): void {
    if (pendingTrimNaturalMax === null || spacerHeight.value <= 0)
      return
    if (pendingTrimContainer && !pendingTrimContainer.isConnected) {
      dropSpacerImmediately()
      return
    }
    if (getScrollTop(pendingTrimContainer) <= pendingTrimNaturalMax + 1)
      dropSpacerImmediately()
  }

  function handleFocusIn(event: FocusEvent): void {
    if (!boundRoot || !isTextEntryControl(event.target))
      return
    const composer = findOwningComposer(boundRoot, event.target)
    if (!composer)
      return

    clearBlurTimer()
    clearScheduledAdjustments()
    cancelPendingRelease()
    spacerPendingRelease = false
    pendingVvScrollCheck = false
    suppressVvScroll = false
    if (activeField !== event.target && animMode === 'adjust')
      cancelAnimation()
    activeField = event.target
    activeComposer = composer

    const vv = window.visualViewport
    const currentHeight = getCurrentViewportHeight()
    if (currentHeight > 0) {
      maxObservedVvHeight = Math.max(maxObservedVvHeight, currentHeight)
      lastVvHeight = currentHeight
    }
    lastVvRectTop = vv ? getVisualViewportTopInRectCoords(vv) : 0
    scheduleAdjustment({ settleDelayMs: KEYBOARD_SETTLE_DELAY_MS })
  }

  function handleFocusOut(): void {
    clearScheduledAdjustments()
    pendingVvScrollCheck = false
    if (animMode === 'adjust')
      cancelAnimation()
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
    const isExpanding = lastVvHeight > 0 && vv.height > lastVvHeight
    if (isExpanding && vv.height >= maxObservedVvHeight - KEYBOARD_DISMISS_TOLERANCE) {
      const changed = Math.abs(vv.height - lastVvHeight) >= MIN_VIEWPORT_RESIZE_DELTA
      lastVvHeight = vv.height
      lastVvRectTop = getVisualViewportTopInRectCoords(vv)
      if (changed)
        suppressVvScroll = false
      if (spacerHeight.value > 0) {
        if (pendingPointerInComposer) {
          pendingDismissAfterPointer = true
          return
        }
        release({ keepActiveField: true })
        return
      }
      if (changed && activeField && activeComposer) {
        clearSettleTimer()
        if (animMode === 'adjust') {
          const immediate = measureAndCompute(DEFAULT_THRESHOLD_PX)
          if (!immediate || immediate.adjustment.scrollDelta === 0)
            cancelAnimation()
        }
        scheduleAdjustment({ cancelObsoleteAdjust: true })
      }
      return
    }

    if (lastVvHeight > 0 && Math.abs(vv.height - lastVvHeight) < MIN_VIEWPORT_RESIZE_DELTA)
      return
    suppressVvScroll = false
    lastVvHeight = vv.height
    lastVvRectTop = getVisualViewportTopInRectCoords(vv)

    if (activeField && activeComposer) {
      if (spacerPendingRelease && spacerHeight.value > 0) {
        const measured = measureAndCompute(DEFAULT_THRESHOLD_PX)
        if (measured && !isSpacerStillNeededAfterMeasurement(measured)) {
          release({ keepActiveField: true })
          return
        }
        spacerPendingRelease = false
      }
      cancelPendingRelease()
      // Cancel focusin's settle timer so resize does not trigger a duplicate second jump.
      clearSettleTimer()
      scheduleAdjustment({ settleDelayMs: POST_RESIZE_SETTLE_DELAY_MS, cancelObsoleteAdjust: true })
    }
  }

  function handleViewportScroll(): void {
    if (typeof window === 'undefined')
      return
    const vv = window.visualViewport
    if (!vv)
      return
    if (!activeField || !activeComposer || suppressVvScroll || rotating)
      return
    if (vv.scale > PINCH_ZOOM_SCALE_THRESHOLD)
      return

    const rectTop = getVisualViewportTopInRectCoords(vv)
    if (animMode === 'adjust') {
      if (Math.abs(rectTop - lastVvRectTop) >= MIN_VV_SCROLL_DELTA)
        pendingVvScrollCheck = true
      return
    }
    if (animMode !== null)
      return
    if (Math.abs(rectTop - lastVvRectTop) < MIN_VV_SCROLL_DELTA)
      return
    lastVvRectTop = rectTop
    runAdjustment(SETTLE_THRESHOLD_PX)
  }

  function handleOrientationChange(): void {
    rotating = true
    suppressVvScroll = false
    pendingVvScrollCheck = false
    clearScheduledAdjustments()
    cancelPendingRelease()
    cancelAnimation()
    maxObservedVvHeight = 0
    lastVvHeight = 0
    lastVvRectTop = 0
    if (orientationTimerId !== null)
      clearTimeout(orientationTimerId)
    orientationTimerId = setTimeout(() => {
      orientationTimerId = null
      rotating = false
      const vv = window.visualViewport
      const currentHeight = getCurrentViewportHeight()
      if (currentHeight > 0) {
        maxObservedVvHeight = currentHeight
        lastVvHeight = currentHeight
      }
      lastVvRectTop = vv ? getVisualViewportTopInRectCoords(vv) : 0
      if (activeField && activeComposer) {
        if (spacerPendingRelease && spacerHeight.value > 0) {
          const measured = measureAndCompute(DEFAULT_THRESHOLD_PX)
          if (measured && !isSpacerStillNeededAfterMeasurement(measured)) {
            release({ keepActiveField: true })
            return
          }
          spacerPendingRelease = false
        }
        runAdjustment(DEFAULT_THRESHOLD_PX, true)
      }
      else if (spacerHeight.value > 0) {
        release()
      }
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
      window.removeEventListener('touchstart', handleUserInterruption, true)
      window.removeEventListener('touchend', handleTouchEnd, true)
      window.removeEventListener('touchcancel', handleTouchEnd, true)
      window.removeEventListener('wheel', handleUserInterruption, true)
      window.removeEventListener('scroll', handlePassiveScroll, true)
      window.visualViewport?.removeEventListener('resize', handleViewportResize)
      window.visualViewport?.removeEventListener('scroll', handleViewportScroll)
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
    window.addEventListener('touchstart', handleUserInterruption, { passive: true, capture: true })
    window.addEventListener('touchend', handleTouchEnd, { passive: true, capture: true })
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true, capture: true })
    window.addEventListener('wheel', handleUserInterruption, { passive: true, capture: true })
    window.addEventListener('scroll', handlePassiveScroll, { passive: true, capture: true })
    window.visualViewport?.addEventListener('resize', handleViewportResize)
    window.visualViewport?.addEventListener('scroll', handleViewportScroll)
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
    release,
    reset,
  }
}
