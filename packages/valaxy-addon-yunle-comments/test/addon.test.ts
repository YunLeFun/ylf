import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addonYunleComments, YUNLE_COMMENTS_ADDON_NAME } from '../src/index.js'

describe('valaxy-addon-yunle-comments', () => {
  it('uses an unscoped valaxy-addon-* package name for Valaxy 1.7 getAddonRoot', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string }
    expect(pkg.name).toBe(YUNLE_COMMENTS_ADDON_NAME)
    expect(pkg.name.startsWith('valaxy-addon-')).toBe(true)
    expect(pkg.name.startsWith('@')).toBe(false)
  })

  it('builds addon config and honors enable flag', () => {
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
      },
    })

    const disabled = addonYunleComments({ spaceKey: 'blog:yunyoujun', enable: false })
    expect(disabled.enable).toBe(false)
  })
})
