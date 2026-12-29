import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import {
  computeComposerScrollAdjustment,
  findScrollContainer,
  getVisualViewportTopInRectCoords,
  useKeyboardAvoidance,
} from '../src/keyboard-avoidance'

class FakeVisualViewport extends EventTarget {
  height = 800
  offsetTop = 0
  pageTop = 0
  scale = 1
}

describe('keyboard-avoidance geometry', () => {
  it('returns zero scroll and zero spacer when field and actions fit within viewport', () => {
    const result = computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 480 },
      focusedField: { top: 200, bottom: 260, height: 60 },
      actionsRow: { top: 270, bottom: 306, height: 36 },
      availableDownwardScroll: 0,
    })
    expect(result).toEqual({ scrollDelta: 0, requiredExtraBottomSpace: 0 })
  })

  it('scrolls down and requests extra bottom space only when existing scroll range is insufficient', () => {
    const result = computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 400 },
      focusedField: { top: 340, bottom: 420, height: 80 },
      actionsRow: { top: 430, bottom: 466, height: 36 },
      availableDownwardScroll: 20,
    })
    expect(result.scrollDelta).toBe(66)
    expect(result.requiredExtraBottomSpace).toBe(46)

    const enoughSpace = computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 400 },
      focusedField: { top: 340, bottom: 420, height: 80 },
      actionsRow: { top: 430, bottom: 466, height: 36 },
      availableDownwardScroll: 200,
    })
    expect(enoughSpace).toEqual({ scrollDelta: 66, requiredExtraBottomSpace: 0 })

    // Short page: content ends at 506 inside an 800px viewport -> availableDownwardScroll = -294
    const shortPage = computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 400 },
      focusedField: { top: 340, bottom: 420, height: 80 },
      actionsRow: { top: 430, bottom: 472, height: 42 },
      availableDownwardScroll: -294,
    })
    expect(shortPage).toEqual({ scrollDelta: 72, requiredExtraBottomSpace: 366 })
  })

  it('prioritizes focusedField over actionsRow for oversized forms without pushing field above viewport top', () => {
    const oversized = computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 260 },
      focusedField: { top: 150, bottom: 250, height: 100 },
      actionsRow: { top: 260, bottom: 360, height: 100 },
      availableDownwardScroll: 0,
    })
    expect(oversized).toEqual({ scrollDelta: 0, requiredExtraBottomSpace: 0 })

    const clamped = computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 200 },
      focusedField: { top: 120, bottom: 260, height: 140 },
      actionsRow: { top: 270, bottom: 306, height: 36 },
      availableDownwardScroll: 0,
    })
    expect(clamped).toEqual({ scrollDelta: 48, requiredExtraBottomSpace: 48 })
  })

  it('scrolls up when focused field is hidden above viewport top and ignores tiny jitter', () => {
    expect(computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 400 },
      focusedField: { top: 20, bottom: 80, height: 60 },
      availableDownwardScroll: 0,
    })).toEqual({ scrollDelta: -52, requiredExtraBottomSpace: 0 })

    expect(computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 400 },
      focusedField: { top: 200, bottom: 404, height: 204 },
      availableDownwardScroll: 0,
    })).toEqual({ scrollDelta: 0, requiredExtraBottomSpace: 0 })
  })

  it('handles iOS 26.5 visualViewport offsetTop quirk and Android resizes-visual panning', () => {
    const originalScrollY = window.scrollY
    Object.defineProperty(window, 'scrollY', { value: 2584, configurable: true })

    // iOS 26.5 Safari: vv.offsetTop tracks scroll delta (296.7) while vv.pageTop === window.scrollY
    expect(getVisualViewportTopInRectCoords({ offsetTop: 296.7, pageTop: 2584 })).toBe(0)

    // Android resizes-visual: vv.pageTop === window.scrollY + vv.offsetTop
    expect(getVisualViewportTopInRectCoords({ offsetTop: 100, pageTop: 2684 })).toBe(100)

    // Missing pageTop falls back to offsetTop
    expect(getVisualViewportTopInRectCoords({ offsetTop: 80 })).toBe(80)

    Object.defineProperty(window, 'scrollY', { value: originalScrollY, configurable: true })
  })

  it('detects nested overflow scroll containers including constrained non-overflowing panes', () => {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    Object.defineProperty(scroller, 'scrollHeight', { value: 1200, configurable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true })
    const inner = document.createElement('div')
    scroller.appendChild(inner)
    document.body.appendChild(scroller)
    expect(findScrollContainer(inner)).toBe(scroller)
    scroller.remove()

    const fixedPane = document.createElement('div')
    fixedPane.style.overflowY = 'auto'
    fixedPane.style.maxHeight = '320px'
    Object.defineProperty(fixedPane, 'scrollHeight', { value: 300, configurable: true })
    Object.defineProperty(fixedPane, 'clientHeight', { value: 300, configurable: true })
    const paneChild = document.createElement('div')
    fixedPane.appendChild(paneChild)
    document.body.appendChild(fixedPane)
    expect(findScrollContainer(paneChild)).toBe(fixedPane)
    fixedPane.remove()
  })
})

describe('useKeyboardAvoidance controller', () => {
  const originalVisualViewport = window.visualViewport
  const originalInnerHeight = window.innerHeight
  const originalScrollTo = window.scrollTo
  const originalRaf = window.requestAnimationFrame
  const originalCaf = window.cancelAnimationFrame
  const originalMatchMedia = window.matchMedia
  let fakeVv: FakeVisualViewport
  let currentScrollY = 0
  let docScrollHeight = 800
  let scrollToSpy: ReturnType<typeof vi.fn>
  let rafQueue: Array<{ id: number, cb: FrameRequestCallback }>
  let nextRafId = 1
  let reducedMotion = false

  function flushRafFrames(count = 1, stepMs = 16) {
    for (let i = 0; i < count; i++) {
      const batch = rafQueue.splice(0, rafQueue.length)
      if (batch.length === 0)
        break
      vi.advanceTimersByTime(stepMs)
      const now = performance.now()
      for (const item of batch)
        item.cb(now)
    }
  }

  function flushAllRaf(maxFrames = 40, stepMs = 16) {
    for (let i = 0; i < maxFrames && rafQueue.length > 0; i++)
      flushRafFrames(1, stepMs)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    currentScrollY = 0
    docScrollHeight = 800
    reducedMotion = false
    rafQueue = []
    nextRafId = 1

    fakeVv = new FakeVisualViewport()
    fakeVv.height = 800
    fakeVv.offsetTop = 0
    fakeVv.pageTop = 0
    fakeVv.scale = 1

    Object.defineProperty(window, 'visualViewport', { value: fakeVv, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      get: () => docScrollHeight,
      configurable: true,
    })
    Object.defineProperty(window, 'scrollY', {
      get: () => currentScrollY,
      configurable: true,
    })
    scrollToSpy = vi.fn((options?: ScrollToOptions | number) => {
      const nextTop = typeof options === 'number' ? options : (options?.top ?? currentScrollY)
      currentScrollY = nextTop
    })
    Object.defineProperty(window, 'scrollTo', { value: scrollToSpy, configurable: true })
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafQueue.push({ id, cb })
      return id
    }) as typeof requestAnimationFrame
    window.cancelAnimationFrame = vi.fn((id: number) => {
      rafQueue = rafQueue.filter(entry => entry.id !== id)
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, 'visualViewport', { value: originalVisualViewport, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
    Object.defineProperty(window, 'scrollTo', { value: originalScrollTo, configurable: true })
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCaf
    window.matchMedia = originalMatchMedia
  })

  function mountHarness() {
    const clickSpy = vi.fn()
    let api!: ReturnType<typeof useKeyboardAvoidance>
    const wrapper = mount(defineComponent({
      setup() {
        const rootRef = ref<HTMLElement | null>(null)
        api = useKeyboardAvoidance({ rootRef, scrollOffsetTop: 60 })
        return () => h('section', { ref: rootRef }, [
          h('form', { 'data-ylc-part': 'composer' }, [
            h('textarea', { class: 'field' }),
            h('div', { 'data-ylc-part': 'actions' }, [
              h('button', { type: 'button', class: 'submit-btn', onClick: clickSpy }, 'Reply'),
            ]),
          ]),
          h('div', { class: 'report-box' }, [
            h('input', { class: 'report-input', type: 'text' }),
          ]),
          api.spacerHeight.value > 0
            ? h('div', { 'data-ylc-keyboard-spacer': 'true', 'style': { height: `${api.spacerHeight.value}px` } })
            : null,
        ])
      },
    }), { attachTo: document.body })

    const textarea = wrapper.find('.field').element as HTMLTextAreaElement
    const actions = wrapper.find('[data-ylc-part="actions"]').element as HTMLElement
    vi.spyOn(textarea, 'getBoundingClientRect').mockImplementation(() => ({
      top: 520 - currentScrollY,
      bottom: 580 - currentScrollY,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 520 - currentScrollY,
      toJSON: () => ({}),
    } as DOMRect))
    vi.spyOn(actions, 'getBoundingClientRect').mockImplementation(() => ({
      top: 590 - currentScrollY,
      bottom: 626 - currentScrollY,
      height: 36,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 590 - currentScrollY,
      toJSON: () => ({}),
    } as DOMRect))

    return { wrapper, textarea, clickSpy, api }
  }

  it('adds spacer using DEFAULT_BOTTOM_MARGIN=16, scrolls smoothly across frames, protects click, and releases smoothly', async () => {
    const { wrapper, textarea, clickSpy } = mountHarness()

    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Keyboard opens: visual viewport shrinks to 460px; visible bottom = 460 - 16 = 444
    // Actions bottom = 626 -> need 182px spacer
    fakeVv.height = 460
    fakeVv.offsetTop = 0
    fakeVv.pageTop = currentScrollY
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1) // runAdjustment sets spacerHeight
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').attributes('style')).toContain('182px')
    docScrollHeight = 800 + 182

    // Remeasure rAF starts smooth eased scroll (intermediate step, not a single teleport to 182)
    flushRafFrames(2)
    expect(currentScrollY).toBeGreaterThan(0)
    expect(currentScrollY).toBeLessThan(182)
    const midY = currentScrollY
    flushRafFrames(2)
    expect(currentScrollY).toBeGreaterThan(midY)

    flushAllRaf()
    expect(currentScrollY).toBeCloseTo(182, 1)

    // Pointer down on button inside composer defers blur cleanup so click completes cleanly
    const submitBtn = wrapper.find('.submit-btn').element as HTMLButtonElement
    submitBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    vi.advanceTimersByTime(150)
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)

    submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(clickSpy).toHaveBeenCalledOnce()

    // Dismissing while scrolled into spacer zone smoothly scrolls back to naturalMax before dropping spacer
    textarea.blur()
    vi.advanceTimersByTime(150)
    flushRafFrames(2) // measurement rAF + first release animation frame
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    expect(currentScrollY).toBeGreaterThan(0)
    expect(currentScrollY).toBeLessThan(182)

    flushAllRaf()
    await flushPromises()
    expect(currentScrollY).toBe(0)
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('uses instant single-step scroll and release when prefers-reduced-motion is enabled', async () => {
    reducedMotion = true
    const { wrapper, textarea } = mountHarness()

    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    docScrollHeight = 800 + 182
    flushRafFrames(1) // instant single step to 182
    expect(currentScrollY).toBe(182)

    // Instant release on dismiss
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('ignores iOS 26.5 drifting vv.offsetTop when computing visible bounds and supports mid-flight retargeting', async () => {
    const { wrapper, textarea } = mountHarness()

    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)

    // Initial keyboard resize to 500 -> visible bottom = 484 -> need 142px
    fakeVv.height = 500
    fakeVv.offsetTop = 296.7
    fakeVv.pageTop = currentScrollY // iOS 26.5 invariant
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').attributes('style')).toContain('142px')
    docScrollHeight = 800 + 142

    // Start scrolling partway, then resize further to 440 -> retarget cleanly to 626 - (440 - 16) = 202
    flushRafFrames(3)
    const beforeRetarget = currentScrollY
    expect(beforeRetarget).toBeGreaterThan(0)
    expect(beforeRetarget).toBeLessThan(142)

    fakeVv.height = 440
    fakeVv.pageTop = currentScrollY
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').attributes('style')).toContain('202px')
    docScrollHeight = 800 + 202
    flushAllRaf()
    expect(currentScrollY).toBeCloseTo(202, 1)

    // Settle timer must NOT yank back despite huge fake vv.offsetTop=296.7
    vi.advanceTimersByTime(400)
    flushAllRaf()
    expect(currentScrollY).toBeCloseTo(202, 1)

    wrapper.unmount()
  })

  it('cancels animation on user touchstart/wheel and prevents settle yank, and cancels release on refocus', async () => {
    const { wrapper, textarea, api } = mountHarness()

    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    docScrollHeight = 800 + 182

    flushRafFrames(3)
    const interruptedY = currentScrollY
    window.dispatchEvent(new Event('touchstart'))
    vi.advanceTimersByTime(400)
    flushAllRaf()
    expect(currentScrollY).toBe(interruptedY)

    // Re-focus clears interruption and finishes adjustment; then trigger release and refocus mid-release
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushAllRaf()
    expect(currentScrollY).toBeCloseTo(182, 1)

    api.release()
    flushRafFrames(2)
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    const midReleaseY = currentScrollY
    expect(midReleaseY).toBeLessThan(182)

    // Re-focusing cancels collapse and keeps spacer alive
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushAllRaf()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('absorbs collapsed inline composer height into spacer on release to avoid clamp bounce', async () => {
    const { wrapper, textarea, api } = mountHarness()

    // When no spacer is active, collapsedHeight must NOT create a spacer
    api.release({ collapsedHeight: 176 })
    await flushPromises()
    expect(api.spacerHeight.value).toBe(0)

    // Activate spacer and scroll into the spacer zone
    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    expect(api.spacerHeight.value).toBe(182)
    docScrollHeight = 800 + 182
    flushAllRaf()
    expect(currentScrollY).toBeCloseTo(182, 1)

    // Releasing with collapsedHeight bumps spacer synchronously so docScrollHeight stays invariant
    api.release({ collapsedHeight: 176 })
    expect(api.spacerHeight.value).toBe(182 + 176)
    await flushPromises()
    // Simulate DOM unmount of the 176px inline reply composer (net docScrollHeight unchanged)
    flushRafFrames(2)
    expect(api.spacerHeight.value).toBe(358)
    expect(currentScrollY).toBeGreaterThan(0)
    expect(currentScrollY).toBeLessThan(182)

    flushAllRaf()
    await flushPromises()
    expect(currentScrollY).toBe(0)
    expect(api.spacerHeight.value).toBe(0)

    wrapper.unmount()
  })

  it('covers Codex edge cases: keyboard reopen while focused, release cancels adjust, touch allows future resize, short-page trim, list-spacer ownership, and field switch', async () => {
    // 1. Keyboard reopen (800 -> 460 -> 800 -> 460) while textarea remains focused
    const { wrapper, textarea, api } = mountHarness()
    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(api.spacerHeight.value).toBe(182)
    docScrollHeight = 800 + 182
    flushAllRaf()

    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(api.spacerHeight.value).toBe(0)
    docScrollHeight = 800

    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(api.spacerHeight.value).toBe(182)
    docScrollHeight = 800 + 182

    // 2. Touch cancels current adjustment & settle, but subsequent keyboard height change still adjusts
    window.dispatchEvent(new Event('touchstart'))
    vi.advanceTimersByTime(400)
    flushAllRaf()
    fakeVv.height = 400
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(api.spacerHeight.value).toBe(242)
    wrapper.unmount()

    // 3. Release cancels in-flight adjustment even when no spacer is active
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 1600
    const noSpacer = mountHarness()
    noSpacer.textarea.focus()
    noSpacer.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(3)
    const beforeReleaseY = currentScrollY
    expect(beforeReleaseY).toBeGreaterThan(0)
    expect(beforeReleaseY).toBeLessThan(182)
    noSpacer.api.release()
    flushAllRaf()
    expect(currentScrollY).toBe(beforeReleaseY)
    noSpacer.wrapper.unmount()

    // 4. Short-page interrupted release preserves empty viewport gap (unused scroll room only)
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 800 // 650px content inside 800px viewport -> 150px empty air below
    const shortPage = mountHarness()
    vi.spyOn(shortPage.wrapper.element, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 650,
      height: 650,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)
    shortPage.textarea.focus()
    shortPage.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    const shortSpacer = shortPage.api.spacerHeight.value
    expect(shortSpacer).toBe(332)
    docScrollHeight = 650 + shortSpacer
    currentScrollY = 135 // unusedScrollRoom = (982 - 800) - 135 = 47
    shortPage.api.release()
    flushRafFrames(1) // enter release animation
    window.dispatchEvent(new Event('touchstart'))
    expect(shortPage.api.spacerHeight.value).toBe(285)
    shortPage.wrapper.unmount()

    // 5. List spacer stays owned by its original list container when focus moves to top composer
    currentScrollY = 700
    docScrollHeight = 2000
    let listApi!: ReturnType<typeof useKeyboardAvoidance>
    const listWrapper = mount(defineComponent({
      setup() {
        const rootRef = ref<HTMLElement | null>(null)
        listApi = useKeyboardAvoidance({ rootRef, scrollOffsetTop: 60 })
        return () => h('section', { ref: rootRef }, [
          h('form', { 'data-ylc-part': 'composer', 'class': 'top-composer' }, [
            h('textarea', { class: 'top-ta' }),
          ]),
          h('ul', { 'data-ylc-part': 'list', 'class': 'scroll-list', 'style': { overflowY: 'auto', maxHeight: '400px' } }, [
            h('li', {}, [
              h('form', { 'data-ylc-part': 'composer', 'class': 'inline-composer' }, [
                h('textarea', { class: 'inline-ta' }),
                h('div', { 'data-ylc-part': 'actions', 'class': 'inline-actions' }),
              ]),
            ]),
          ]),
        ])
      },
    }), { attachTo: document.body })
    const listEl = listWrapper.find('.scroll-list').element as HTMLElement
    Object.defineProperty(listEl, 'scrollHeight', { value: 400, configurable: true })
    Object.defineProperty(listEl, 'clientHeight', { value: 400, configurable: true })
    Object.defineProperty(listEl, 'scrollTop', { value: 0, writable: true, configurable: true })
    vi.spyOn(listEl, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 500,
      height: 400,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect)
    const inlineTa = listWrapper.find('.inline-ta').element as HTMLTextAreaElement
    const inlineAct = listWrapper.find('.inline-actions').element as HTMLElement
    const topTa = listWrapper.find('.top-ta').element as HTMLTextAreaElement
    vi.spyOn(inlineTa, 'getBoundingClientRect').mockReturnValue({
      top: 420,
      bottom: 480,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 420,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(inlineAct, 'getBoundingClientRect').mockReturnValue({
      top: 485,
      bottom: 520,
      height: 35,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 485,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(topTa, 'getBoundingClientRect').mockReturnValue({
      top: 120,
      bottom: 180,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 120,
      toJSON: () => ({}),
    } as DOMRect)

    fakeVv.height = 460
    inlineTa.focus()
    inlineTa.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushAllRaf()
    await flushPromises()
    expect(listApi.spacerTarget.value).toBe('list')
    expect(listApi.spacerHeight.value).toBeGreaterThan(0)

    // Move focus to already-visible top composer (window scroll container)
    topTa.focus()
    topTa.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushAllRaf()
    await flushPromises()
    // Releasing spacer must NOT scroll the window downward/upward away from 700
    listApi.release()
    flushAllRaf()
    expect(currentScrollY).toBe(700)
    expect(listApi.spacerHeight.value).toBe(0)

    // 6. Moving focus to another visible field cancels the previous field's in-flight adjust animation
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 1600
    listWrapper.unmount()

    const switchWrapper = mount(defineComponent({
      setup() {
        const rootRef = ref<HTMLElement | null>(null)
        useKeyboardAvoidance({ rootRef, scrollOffsetTop: 60 })
        return () => h('section', { ref: rootRef }, [
          h('form', { 'data-ylc-part': 'composer' }, [
            h('textarea', { class: 'field-a' }),
            h('textarea', { class: 'field-b' }),
          ]),
        ])
      },
    }), { attachTo: document.body })
    const fieldA = switchWrapper.find('.field-a').element as HTMLTextAreaElement
    const fieldB = switchWrapper.find('.field-b').element as HTMLTextAreaElement
    vi.spyOn(fieldA, 'getBoundingClientRect').mockImplementation(() => ({
      top: 520 - currentScrollY,
      bottom: 580 - currentScrollY,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 520 - currentScrollY,
      toJSON: () => ({}),
    } as DOMRect))
    vi.spyOn(fieldB, 'getBoundingClientRect').mockImplementation(() => ({
      top: 150,
      bottom: 210,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 150,
      toJSON: () => ({}),
    } as DOMRect))
    fieldA.focus()
    fieldA.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(3)
    const switchY = currentScrollY
    expect(switchY).toBeGreaterThan(0)
    fieldB.focus()
    fieldB.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushAllRaf()
    expect(currentScrollY).toBe(switchY)

    // 7. Manual touch suppresses visualViewport scroll fighting until next resize/focus
    fieldA.focus()
    fieldA.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    fakeVv.offsetTop = 120
    fakeVv.pageTop = currentScrollY + 120
    fakeVv.dispatchEvent(new Event('scroll'))
    flushAllRaf()
    const beforeDragY = currentScrollY
    window.dispatchEvent(new Event('touchstart'))
    fakeVv.offsetTop = 0
    fakeVv.pageTop = currentScrollY
    fakeVv.dispatchEvent(new Event('scroll'))
    flushAllRaf()
    expect(currentScrollY).toBe(beforeDragY)

    // 8. Expanding viewport without a spacer cancels obsolete in-flight adjustment
    fakeVv.offsetTop = 0
    fakeVv.pageTop = 0
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 1600
    fieldA.focus()
    fieldA.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(2)
    const beforeExpandY = currentScrollY
    expect(beforeExpandY).toBeGreaterThan(0)
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    expect(currentScrollY).toBe(beforeExpandY)

    // 9. Rotation mid-animation stops further stale adjustment frames
    currentScrollY = 0
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(2)
    const beforeRotateY = currentScrollY
    expect(beforeRotateY).toBeGreaterThan(0)
    window.dispatchEvent(new Event('orientationchange'))
    flushAllRaf()
    expect(currentScrollY).toBe(beforeRotateY)

    switchWrapper.unmount()

    // 10. Detached list spacer drops cleanly without scrolling the window
    currentScrollY = 700
    docScrollHeight = 2000
    fakeVv.height = 800
    const detachedShow = ref(true)
    let detachedApi!: ReturnType<typeof useKeyboardAvoidance>
    const detachedWrapper = mount(defineComponent({
      setup() {
        const rootRef = ref<HTMLElement | null>(null)
        detachedApi = useKeyboardAvoidance({ rootRef, scrollOffsetTop: 60 })
        return () => h('section', { ref: rootRef }, [
          detachedShow.value
            ? h('ul', { 'data-ylc-part': 'list', 'class': 'd-list', 'style': { overflowY: 'auto', maxHeight: '400px' } }, [
                h('li', {}, [
                  h('form', { 'data-ylc-part': 'composer' }, [
                    h('textarea', { class: 'd-ta' }),
                    h('div', { 'data-ylc-part': 'actions', 'class': 'd-act' }),
                  ]),
                ]),
              ])
            : null,
        ])
      },
    }), { attachTo: document.body })
    const dList = detachedWrapper.find('.d-list').element as HTMLElement
    Object.defineProperty(dList, 'scrollHeight', { value: 400, configurable: true })
    Object.defineProperty(dList, 'clientHeight', { value: 400, configurable: true })
    Object.defineProperty(dList, 'scrollTop', { value: 0, writable: true, configurable: true })
    vi.spyOn(dList, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 500, height: 400, left: 0, right: 300, width: 300, x: 0, y: 100, toJSON: () => ({}) } as DOMRect)
    const dTa = detachedWrapper.find('.d-ta').element as HTMLTextAreaElement
    const dAct = detachedWrapper.find('.d-act').element as HTMLElement
    vi.spyOn(dTa, 'getBoundingClientRect').mockReturnValue({ top: 420, bottom: 480, height: 60, left: 0, right: 300, width: 300, x: 0, y: 420, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(dAct, 'getBoundingClientRect').mockReturnValue({ top: 485, bottom: 520, height: 35, left: 0, right: 300, width: 300, x: 0, y: 485, toJSON: () => ({}) } as DOMRect)
    fakeVv.height = 460
    dTa.focus()
    dTa.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushAllRaf()
    await flushPromises()
    expect(detachedApi.spacerTarget.value).toBe('list')
    expect(detachedApi.spacerHeight.value).toBeGreaterThan(0)
    detachedShow.value = false
    await flushPromises()
    detachedApi.release()
    flushAllRaf()
    expect(detachedApi.spacerHeight.value).toBe(0)
    expect(currentScrollY).toBe(700)
    detachedWrapper.unmount()
  })

  it('covers final Codex race fixes: vv.scroll reconciliation, shrink reveal preservation, stale trim clear, focusout stop, and rotation release', async () => {
    // 1. vv.scroll panning during an adjust animation reconciles on completion
    fakeVv.height = 800
    fakeVv.offsetTop = 0
    fakeVv.pageTop = 0
    currentScrollY = 0
    docScrollHeight = 1600
    const panHarness = mountHarness()
    panHarness.textarea.focus()
    panHarness.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(2)
    // Browser pans visualViewport down while adjust animation is mid-flight
    fakeVv.offsetTop = 100
    fakeVv.pageTop = currentScrollY + 100
    fakeVv.dispatchEvent(new Event('scroll'))
    // After animation finishes, pendingVvScrollCheck reconciles to keep actions clear
    fakeVv.offsetTop = 0
    fakeVv.pageTop = currentScrollY
    fakeVv.height = 350
    flushAllRaf()
    // Actions bottom = 626 - currentScrollY should be within 350 - 16 + 14 = 348
    expect(626 - currentScrollY).toBeLessThanOrEqual(348)
    panHarness.wrapper.unmount()

    // 2. Small shrink (800 -> 750) does NOT cancel an active reveal; full expand (460 -> 800) does
    fakeVv.height = 800
    fakeVv.offsetTop = 0
    fakeVv.pageTop = 0
    currentScrollY = 0
    docScrollHeight = 1600
    const resizeHarness = mountHarness()
    const taRectSpy = vi.spyOn(resizeHarness.textarea, 'getBoundingClientRect')
    const actRectSpy = vi.spyOn(resizeHarness.wrapper.find('[data-ylc-part="actions"]').element, 'getBoundingClientRect')
    taRectSpy.mockImplementation(() => ({ top: 760 - currentScrollY, bottom: 820 - currentScrollY, height: 60, left: 0, right: 300, width: 300, x: 0, y: 760 - currentScrollY, toJSON: () => ({}) } as DOMRect))
    actRectSpy.mockImplementation(() => ({ top: 830 - currentScrollY, bottom: 866 - currentScrollY, height: 36, left: 0, right: 300, width: 300, x: 0, y: 830 - currentScrollY, toJSON: () => ({}) } as DOMRect))
    resizeHarness.textarea.focus()
    resizeHarness.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 750
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    // Should still have revealed field into [0, 750 - 16]
    expect(866 - currentScrollY).toBeLessThanOrEqual(734)
    resizeHarness.wrapper.unmount()

    // 3. Interrupting release then calling release({ collapsedHeight }) clears stale trim state
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 800
    const trimHarness = mountHarness()
    trimHarness.textarea.focus()
    trimHarness.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    docScrollHeight = 800 + trimHarness.api.spacerHeight.value
    flushAllRaf()
    trimHarness.api.release()
    flushRafFrames(1)
    window.dispatchEvent(new Event('touchstart'))
    trimHarness.api.release({ collapsedHeight: 176 })
    const enlargedSpacer = trimHarness.api.spacerHeight.value
    expect(enlargedSpacer).toBeGreaterThan(182)
    currentScrollY = 0
    window.dispatchEvent(new Event('scroll'))
    // Stale trim state must NOT wipe out the newly enlarged spacer before the new release settles
    expect(trimHarness.api.spacerHeight.value).toBe(enlargedSpacer)
    flushAllRaf()
    await flushPromises()
    expect(trimHarness.api.spacerHeight.value).toBe(0)
    trimHarness.wrapper.unmount()

    // 4. Focusout immediately stops in-flight adjust frames before the 80ms blur timer fires
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 1600
    const blurHarness = mountHarness()
    blurHarness.textarea.focus()
    blurHarness.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(2)
    const beforeBlurY = currentScrollY
    expect(beforeBlurY).toBeGreaterThan(0)
    blurHarness.textarea.blur()
    blurHarness.textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    flushRafFrames(4, 16)
    expect(currentScrollY).toBe(beforeBlurY)
    blurHarness.wrapper.unmount()

    // 5. Orientation change mid-release stops stale pre-rotation frames and releases after settle
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 800
    const rotateHarness = mountHarness()
    rotateHarness.textarea.focus()
    rotateHarness.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    docScrollHeight = 800 + rotateHarness.api.spacerHeight.value
    flushAllRaf()
    rotateHarness.api.release()
    flushRafFrames(2)
    const beforeRotateReleaseY = currentScrollY
    expect(beforeRotateReleaseY).toBeGreaterThan(0)
    window.dispatchEvent(new Event('orientationchange'))
    flushRafFrames(5, 16)
    expect(currentScrollY).toBe(beforeRotateReleaseY)
    vi.advanceTimersByTime(220)
    flushAllRaf()
    await flushPromises()
    expect(rotateHarness.api.spacerHeight.value).toBe(0)
    rotateHarness.wrapper.unmount()
  })

  it('covers round-4 edge cases: non-scrolling touch resume, resize preserving release, actual spacer scroll range, shadow-root focus, and early dismiss reveal', async () => {
    // 1. Non-scrolling touchstart + touchend during release resumes and clears spacer
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 800
    const tapHarness = mountHarness()
    tapHarness.textarea.focus()
    tapHarness.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    docScrollHeight = 800 + tapHarness.api.spacerHeight.value
    flushAllRaf()
    tapHarness.api.release()
    flushRafFrames(2)
    window.dispatchEvent(new Event('touchstart'))
    expect(tapHarness.api.spacerHeight.value).toBeGreaterThan(0)
    window.dispatchEvent(new Event('touchend'))
    vi.advanceTimersByTime(150)
    flushAllRaf()
    await flushPromises()
    expect(tapHarness.api.spacerHeight.value).toBe(0)
    tapHarness.wrapper.unmount()

    // 2. 800 -> 460 -> 800 -> 740 while focused still releases unnecessary spacer
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 800
    const seqHarness = mountHarness()
    seqHarness.textarea.focus()
    seqHarness.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    docScrollHeight = 800 + seqHarness.api.spacerHeight.value
    flushAllRaf()
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(2)
    fakeVv.height = 740
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(seqHarness.api.spacerHeight.value).toBe(0)
    seqHarness.wrapper.unmount()

    // 3. Partially filled min-height: 100vh section releases back to actual base maxTop (600, not 450)
    fakeVv.height = 800
    currentScrollY = 600
    docScrollHeight = 1400 // 600px preceding + 800px section in 800px viewport
    const sectionHarness = mountHarness()
    vi.spyOn(sectionHarness.wrapper.element, 'getBoundingClientRect').mockImplementation(() => ({
      top: 600 - currentScrollY,
      bottom: 1250 - currentScrollY,
      height: 650,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 600 - currentScrollY,
      toJSON: () => ({}),
    } as DOMRect))
    const secTa = sectionHarness.textarea
    const secAct = sectionHarness.wrapper.find('[data-ylc-part="actions"]').element as HTMLElement
    vi.spyOn(secTa, 'getBoundingClientRect').mockImplementation(() => ({
      top: 1120 - currentScrollY,
      bottom: 1180 - currentScrollY,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 1120 - currentScrollY,
      toJSON: () => ({}),
    } as DOMRect))
    vi.spyOn(secAct, 'getBoundingClientRect').mockImplementation(() => ({
      top: 1190 - currentScrollY,
      bottom: 1226 - currentScrollY,
      height: 36,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 1190 - currentScrollY,
      toJSON: () => ({}),
    } as DOMRect))
    secTa.focus()
    secTa.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    const secSpacer = sectionHarness.api.spacerHeight.value
    expect(secSpacer).toBe(332)
    docScrollHeight = 1250 + secSpacer // 1582 -> actual added scroll range = 182
    flushAllRaf()
    expect(currentScrollY).toBeCloseTo(782, 0)
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(currentScrollY).toBeCloseTo(600, 0)
    expect(sectionHarness.api.spacerHeight.value).toBe(0)
    sectionHarness.wrapper.unmount()

    // 4. ShadowRoot-mounted composer scrolls normally when focused inside its shadow root
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const container = document.createElement('div')
    shadow.appendChild(container)
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 1600
    const shadowWrapper = mount(defineComponent({
      setup() {
        const rootRef = ref<HTMLElement | null>(null)
        useKeyboardAvoidance({ rootRef, scrollOffsetTop: 60 })
        return () => h('section', { ref: rootRef }, [
          h('form', { 'data-ylc-part': 'composer' }, [
            h('textarea', { class: 's-ta' }),
            h('div', { 'data-ylc-part': 'actions', 'class': 's-act' }),
          ]),
        ])
      },
    }), { attachTo: container })
    const sTa = shadowWrapper.find('.s-ta').element as HTMLTextAreaElement
    const sAct = shadowWrapper.find('.s-act').element as HTMLElement
    vi.spyOn(sTa, 'getBoundingClientRect').mockImplementation(() => ({ top: 520 - currentScrollY, bottom: 580 - currentScrollY, height: 60, left: 0, right: 300, width: 300, x: 0, y: 520 - currentScrollY, toJSON: () => ({}) } as DOMRect))
    vi.spyOn(sAct, 'getBoundingClientRect').mockImplementation(() => ({ top: 590 - currentScrollY, bottom: 626 - currentScrollY, height: 36, left: 0, right: 300, width: 300, x: 0, y: 590 - currentScrollY, toJSON: () => ({}) } as DOMRect))
    sTa.focus()
    sTa.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    expect(currentScrollY).toBeGreaterThan(150)
    shadowWrapper.unmount()
    host.remove()

    // 5. Early keyboard dismissal while reply is below 800px viewport finishes revealing after spacer drops
    fakeVv.height = 800
    currentScrollY = 0
    docScrollHeight = 1600
    const earlyDismiss = mountHarness()
    vi.spyOn(earlyDismiss.textarea, 'getBoundingClientRect').mockImplementation(() => ({ top: 810 - currentScrollY, bottom: 870 - currentScrollY, height: 60, left: 0, right: 300, width: 300, x: 0, y: 810 - currentScrollY, toJSON: () => ({}) } as DOMRect))
    vi.spyOn(earlyDismiss.wrapper.find('[data-ylc-part="actions"]').element, 'getBoundingClientRect').mockImplementation(() => ({ top: 880 - currentScrollY, bottom: 916 - currentScrollY, height: 36, left: 0, right: 300, width: 300, x: 0, y: 880 - currentScrollY, toJSON: () => ({}) } as DOMRect))
    earlyDismiss.textarea.focus()
    earlyDismiss.textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushRafFrames(1)
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushRafFrames(1)
    await flushPromises()
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(916 - currentScrollY).toBeLessThanOrEqual(784 + 6)
    earlyDismiss.wrapper.unmount()
  })

  it('ignores report inputs, pinch zoom, small resize jitter, and protects rotation & pending clicks', async () => {
    const { wrapper, textarea } = mountHarness()

    const reportInput = wrapper.find('.report-input').element as HTMLInputElement
    reportInput.focus()
    reportInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Small jitter < 48px does not trigger resize adjustment
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    flushAllRaf()
    fakeVv.height = 770
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Pinch zoom (scale > 1.05) ignored even when focus settle timer fires
    fakeVv.scale = 1.5
    fakeVv.height = 400
    fakeVv.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(400)
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Rotation does not treat new smaller viewport as keyboard dismissal
    fakeVv.scale = 1
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    docScrollHeight = 800 + 182
    window.dispatchEvent(new Event('orientationchange'))
    fakeVv.height = 240
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    vi.advanceTimersByTime(250)
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)

    // Resize-driven keyboard dismissal waits for pending composer button click
    const submitBtn = wrapper.find('.submit-btn').element as HTMLButtonElement
    submitBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    vi.advanceTimersByTime(10)
    flushAllRaf()
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    wrapper.unmount()
  })
})
