import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Window } from 'happy-dom'
import { expect, it } from 'vitest'

const styles = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8')

it.each([
  ['dark', '', '#e5e7eb'],
  ['dark', 'light', '#1f2937'],
  ['light', 'dark', '#e5e7eb'],
])('preserves host colors with system %s and html class "%s"', async (system, theme, defaultText) => {
  const browser = new Window({ settings: { device: { prefersColorScheme: system } } })
  try {
    const { document } = browser
    document.documentElement.className = theme
    // A lazy-loaded thread can inject its stylesheet after the site's own theme.
    document.head.innerHTML = `<style>.site { --ylc-text: #333; --ylc-bg-soft: #fafafa; }</style><style>${styles}</style>`
    const thread = document.createElement('section')
    thread.className = 'ylc-root'
    document.body.append(thread)
    expect(browser.getComputedStyle(thread).getPropertyValue('--ylc-text')).toBe(defaultText)

    thread.classList.add('site')
    const themed = browser.getComputedStyle(thread)
    expect(themed.getPropertyValue('--ylc-text')).toBe('#333')
    expect(themed.getPropertyValue('--ylc-bg-soft')).toBe('#fafafa')
  }
  finally {
    await browser.happyDOM.close()
  }
})
