import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import {
  addonYunleComments,
  YUNLE_COMMENTS_ADDON_NAME,
  YUNLE_COMMENTS_STYLE_CONTRACT,
} from '../src/index.js'

const mockValaxyState = {
  locale: ref<string | undefined>('zh-CN'),
  siteLang: ref<string | undefined>('zh-CN'),
  i18nThrows: false,
}

vi.mock('valaxy', () => ({
  useValaxyI18n: () => {
    if (mockValaxyState.i18nThrows)
      throw new Error('no i18n context')
    return { locale: mockValaxyState.locale }
  },
  useSiteConfig: () => ({ value: { lang: mockValaxyState.siteLang.value } }),
}))

describe('valaxy-addon-yunle-comments', () => {
  it('lets Valaxy resolve the addon root and its stylesheet through the public exports', () => {
    const require = createRequire(import.meta.url)
    const manifest = require.resolve(`${YUNLE_COMMENTS_ADDON_NAME}/package.json`)
    expect(manifest).toBe(fileURLToPath(new URL('../package.json', import.meta.url)))
    expect(require.resolve(`${YUNLE_COMMENTS_ADDON_NAME}/style.css`)).toBe(fileURLToPath(new URL('../style.css', import.meta.url)))
    const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { name: string }
    expect(pkg.name).toBe(YUNLE_COMMENTS_ADDON_NAME)
    expect(pkg.name.startsWith('valaxy-addon-')).toBe(true)
    expect(pkg.name.startsWith('@')).toBe(false)
  })

  it('builds addon config and honors enable, preset, tokens, classes, unstyled, and headless flags', () => {
    const enabled = addonYunleComments({
      spaceKey: 'blog:yunyoujun',
      baseUrl: 'https://api.yunle.fun/',
    })
    expect(enabled).toEqual({
      name: 'valaxy-addon-yunle-comments',
      enable: true,
      options: {
        baseUrl: 'https://api.yunle.fun',
        spaceKey: 'blog:yunyoujun',
        enable: true,
        readonly: false,
        showPoweredBy: true,
        pageSize: 20,
        preset: 'default',
        tokens: {},
        classes: {},
        unstyled: false,
        headless: false,
      },
    })

    const styled = addonYunleComments({
      spaceKey: 'blog:yunyoujun',
      preset: 'glass',
      tokens: { '--ylc-brand': '#fb7299' },
      classes: { root: 'my-root' },
    })
    expect(styled.options.preset).toBe('glass')
    expect(styled.options.unstyled).toBe(false)
    expect(styled.options.tokens).toEqual({ '--ylc-brand': '#fb7299' })
    expect(styled.options.classes).toEqual({ root: 'my-root' })

    const presetUnstyled = addonYunleComments({ spaceKey: 'blog:yunyoujun', preset: 'unstyled' })
    expect(presetUnstyled.options.preset).toBe('unstyled')
    expect(presetUnstyled.options.unstyled).toBe(true)

    const headless = addonYunleComments({ spaceKey: 'blog:yunyoujun', headless: true })
    expect(headless.options.headless).toBe(true)
    expect(headless.options.unstyled).toBe(true)
    expect(headless.options.preset).toBe('unstyled')

    const disabled = addonYunleComments({ spaceKey: 'blog:yunyoujun', enable: false })
    expect(disabled.enable).toBe(false)
  })

  it('ships zero-CSS entrypoints for headless and addon index', () => {
    const headlessDist = new URL('../../comments-vue/dist/headless.mjs', import.meta.url)
    const addonIndexDist = new URL('../dist/index.mjs', import.meta.url)
    expect(existsSync(headlessDist)).toBe(true)
    expect(existsSync(addonIndexDist)).toBe(true)
    expect(readFileSync(headlessDist, 'utf8')).not.toMatch(/\.css\b/)
    expect(readFileSync(addonIndexDist, 'utf8')).not.toMatch(/\.css\b/)
  })

  it('exposes the same Valaxy theme tokens that the stylesheet applies', () => {
    const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8')
    const declarations = Array.from(css.matchAll(/(--ylc-[\w-]+):([^;]+);/g), ([, name, value]) => [name, value.trim()])
    expect(YUNLE_COMMENTS_STYLE_CONTRACT.valaxyTokenMap).toEqual(Object.fromEntries(declarations))
  })

  it('keeps llms.txt in sync with YUNLE_COMMENTS_STYLE_CONTRACT presets and tokens', () => {
    const llmsUrl = new URL('../llms.txt', import.meta.url)
    expect(existsSync(llmsUrl)).toBe(true)
    const content = readFileSync(llmsUrl, 'utf8')
    for (const preset of YUNLE_COMMENTS_STYLE_CONTRACT.presets)
      expect(content, `llms.txt missing preset: ${preset}`).toContain(preset)
    for (const token of YUNLE_COMMENTS_STYLE_CONTRACT.tokens)
      expect(content, `llms.txt missing token: ${token}`).toContain(token)
    for (const part of YUNLE_COMMENTS_STYLE_CONTRACT.parts)
      expect(content, `llms.txt missing part: ${part}`).toContain(part)
    for (const slot of YUNLE_COMMENTS_STYLE_CONTRACT.slots)
      expect(content, `llms.txt missing slot: #${slot}`).toContain(`#${slot}`)
  })

  it('auto-follows Valaxy site locale with explicit override and fallback', async () => {
    const { useValaxyCommentLocale } = await import('../client/locale.js')

    mockValaxyState.i18nThrows = false
    mockValaxyState.locale.value = 'zh-CN'
    mockValaxyState.siteLang.value = 'zh-CN'

    const explicit = ref<string | undefined>(undefined)
    const resolved = useValaxyCommentLocale(explicit)
    expect(resolved.value).toBe('zh-CN')

    mockValaxyState.locale.value = 'en'
    expect(resolved.value).toBe('en')

    explicit.value = 'zh-CN'
    expect(resolved.value).toBe('zh-CN')

    explicit.value = undefined
    mockValaxyState.i18nThrows = true
    mockValaxyState.siteLang.value = 'en'
    const fallbackResolved = useValaxyCommentLocale()
    expect(fallbackResolved.value).toBe('en')

    const withLocale = addonYunleComments({ spaceKey: 'blog:yunyoujun', locale: 'en' })
    expect(withLocale.options.locale).toBe('en')
    const defaultOpts = addonYunleComments({ spaceKey: 'blog:yunyoujun' })
    expect('locale' in defaultOpts.options).toBe(false)
  })
})
