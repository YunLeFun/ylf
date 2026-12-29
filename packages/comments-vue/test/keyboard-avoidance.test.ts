import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import {
  computeComposerScrollAdjustment,
  findScrollContainer,
  useKeyboardAvoidance,
} from '../src/keyboard-avoidance'

class FakeVisualViewport extends EventTarget {
  height = 800
  offsetTop = 0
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
    // viewport height = 188; union [150, 360] = 210 > 188, so prioritize focusedField [150, 250]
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
    // neededDown = 60, maxSafeDown = 120 - 72 = 48 -> clamped to 48 so top stays visible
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

  it('handles nonzero offsetTop (iOS panning) and resizes-content (no redundant spacer)', () => {
    // Visual viewport shifted down by 100px: visible [172, 480]
    const iosPan = computeComposerScrollAdjustment({
      viewport: { top: 172, bottom: 480 },
      focusedField: { top: 430, bottom: 490, height: 60 },
      actionsRow: { top: 500, bottom: 536, height: 36 },
      availableDownwardScroll: 10,
    })
    expect(iosPan).toEqual({ scrollDelta: 56, requiredExtraBottomSpace: 46 })

    // resizes-content where field is already completely inside shrunk viewport
    const resizesContent = computeComposerScrollAdjustment({
      viewport: { top: 72, bottom: 380 },
      focusedField: { top: 220, bottom: 280, height: 60 },
      actionsRow: { top: 290, bottom: 326, height: 36 },
      availableDownwardScroll: 0,
    })
    expect(resizesContent).toEqual({ scrollDelta: 0, requiredExtraBottomSpace: 0 })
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
  const originalScrollBy = window.scrollBy
  const originalRaf = window.requestAnimationFrame
  const originalCaf = window.cancelAnimationFrame
  let fakeVv: FakeVisualViewport
  let scrollBySpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    fakeVv = new FakeVisualViewport()
    fakeVv.height = 800
    fakeVv.offsetTop = 0
    fakeVv.scale = 1
    Object.defineProperty(window, 'visualViewport', { value: fakeVv, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 800, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    scrollBySpy = vi.fn()
    Object.defineProperty(window, 'scrollBy', { value: scrollBySpy, configurable: true })
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0)
      return 1
    }) as typeof requestAnimationFrame
    window.cancelAnimationFrame = vi.fn()
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, 'visualViewport', { value: originalVisualViewport, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
    Object.defineProperty(window, 'scrollBy', { value: originalScrollBy, configurable: true })
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCaf
  })

  function mountHarness() {
    const clickSpy = vi.fn()
    const wrapper = mount(defineComponent({
      setup() {
        const rootRef = ref<HTMLElement | null>(null)
        const { spacerHeight } = useKeyboardAvoidance({ rootRef, scrollOffsetTop: 60 })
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
          spacerHeight.value > 0
            ? h('div', { 'data-ylc-keyboard-spacer': 'true', 'style': { height: `${spacerHeight.value}px` } })
            : null,
        ])
      },
    }), { attachTo: document.body })

    const textarea = wrapper.find('.field').element as HTMLTextAreaElement
    const actions = wrapper.find('[data-ylc-part="actions"]').element as HTMLElement
    vi.spyOn(textarea, 'getBoundingClientRect').mockReturnValue({
      top: 520,
      bottom: 580,
      height: 60,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 520,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(actions, 'getBoundingClientRect').mockReturnValue({
      top: 590,
      bottom: 626,
      height: 36,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 590,
      toJSON: () => ({}),
    } as DOMRect)

    return { wrapper, textarea, clickSpy }
  }

  it('adds spacer on focus + keyboard resize, protects button click across blur, and releases on keyboard dismiss', async () => {
    const { wrapper, textarea, clickSpy } = mountHarness()

    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Keyboard opens: visual viewport shrinks to 460px
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    // Bottom of actions = 626, visible bottom = 460 - 12 = 448 -> need 178px spacer
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').attributes('style')).toContain('178px')
    expect(scrollBySpy).toHaveBeenCalledWith({ top: 178, behavior: 'instant' })

    // Pointer down on button inside composer defers blur cleanup so click completes cleanly
    const submitBtn = wrapper.find('.submit-btn').element as HTMLButtonElement
    submitBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    vi.advanceTimersByTime(150)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)

    submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(clickSpy).toHaveBeenCalledOnce()
    textarea.blur()
    vi.advanceTimersByTime(150)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Re-focus and dismiss keyboard while textarea stays focused
    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)

    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('ignores report inputs, pinch zoom, and small resize jitter', async () => {
    const { wrapper, textarea } = mountHarness()

    const reportInput = wrapper.find('.report-input').element as HTMLInputElement
    reportInput.focus()
    reportInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Small jitter < 48px does not trigger resize adjustment
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    fakeVv.height = 770
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Pinch zoom (scale > 1.05) ignored even when focus settle timer fires
    fakeVv.scale = 1.5
    fakeVv.height = 400
    fakeVv.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(400)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    // Rotation does not treat new smaller viewport as keyboard dismissal
    fakeVv.scale = 1
    fakeVv.height = 460
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    window.dispatchEvent(new Event('orientationchange'))
    fakeVv.height = 240
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    vi.advanceTimersByTime(250)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)

    // Resize-driven keyboard dismissal waits for pending composer button click
    const submitBtn = wrapper.find('.submit-btn').element as HTMLButtonElement
    submitBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    fakeVv.height = 800
    fakeVv.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(true)
    submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    vi.advanceTimersByTime(10)
    await flushPromises()
    expect(wrapper.find('[data-ylc-keyboard-spacer="true"]').exists()).toBe(false)

    wrapper.unmount()
  })
})
