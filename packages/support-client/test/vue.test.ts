// @vitest-environment happy-dom
import type { SupportAppCatalogItem } from '../src/catalog'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFICIAL_WECHAT_ACCOUNT,
  RECOMMENDATIONS_STORAGE_KEY,
  writeCachedRecommendations,
} from '../src/catalog'
import { SupportAppsSection, SupportSocialSection } from '../src/vue'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

describe('@yunlefun/support-client/vue', () => {
  let storage: Storage

  beforeEach(() => {
    storage = createMemoryStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    storage.clear()
    vi.restoreAllMocks()
  })

  it('renders bundled product icons and excludes currentProductId', () => {
    const wrapper = mount(SupportAppsSection, {
      props: {
        currentProductId: 'todo',
      },
    })

    expect(wrapper.text()).toContain('云乐坊作品')
    expect(wrapper.find('[data-testid="support.apps.yunlefun"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="support.apps.cook"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="support.apps.life"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="support.apps.todo"]').exists()).toBe(false)

    for (const id of ['yunlefun', 'cook', 'life']) {
      const link = wrapper.get(`[data-testid="support.apps.${id}"]`)
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
      const img = link.get('img')
      expect(img.attributes('src')?.startsWith('data:image/png;base64,')).toBe(true)
    }
  })

  it('hides the apps section when the filtered list is empty', () => {
    const wrapper = mount(SupportAppsSection, {
      props: {
        currentProductId: 'todo',
        items: [],
      },
    })
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('falls back to inline SVG accent badge when a custom product has no icon artwork', async () => {
    const customItem: SupportAppCatalogItem = {
      id: 'newapp',
      name: '新作品',
      subtitle: '测试占位图标',
      systemImage: 'fork.knife',
      accentStyle: 'orange',
      websiteURL: 'https://newapp.yunle.fun',
      iconURL: 'https://newapp.yunle.fun/missing.png',
    }
    const wrapper = mount(SupportAppsSection, {
      props: {
        items: [customItem],
      },
    })

    const img = wrapper.get('[data-testid="support.apps.newapp"] img')
    expect(img.attributes('src')).toBe('https://newapp.yunle.fun/missing.png')
    await img.trigger('error')

    const badge = wrapper.get('[data-testid="support.apps.newapp"] .yls-product-badge--orange')
    expect(badge.find('svg').exists()).toBe(true)
  })

  it('supports remoteRefresh with cached fallback and ignores network errors', async () => {
    const cachedItem: SupportAppCatalogItem = {
      id: 'cook',
      name: '云食册（缓存）',
      subtitle: '缓存文案',
      systemImage: 'fork.knife',
      accentStyle: 'orange',
      websiteURL: 'https://cook.yunle.fun',
    }
    writeCachedRecommendations([cachedItem], storage, 0)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))

    const wrapper = mount(SupportAppsSection, {
      props: {
        remoteRefresh: true,
      },
    })
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalled()
    expect(wrapper.text()).toContain('云食册（缓存）')
    expect(storage.getItem(RECOMMENDATIONS_STORAGE_KEY)).toBeTruthy()
  })

  it('renders all canonical social links, SVG icons, and handles WeChat copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const wrapper = mount(SupportSocialSection)
    expect(wrapper.text()).toContain('社交媒体')

    const wechatBtn = wrapper.get('[data-testid="support.wechat-official.copy"]')
    expect(wechatBtn.find('svg').exists()).toBe(true)

    for (const id of ['github', 'x', 'bilibili', 'website']) {
      const link = wrapper.get(`[data-testid="support.social.${id}"]`)
      expect(link.find('svg').exists()).toBe(true)
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
    }

    await wechatBtn.trigger('click')
    await flushPromises()

    expect(writeText).toHaveBeenCalledWith(OFFICIAL_WECHAT_ACCOUNT)
    expect(wrapper.emitted('copyOfficialAccount')?.[0]).toEqual([
      { account: OFFICIAL_WECHAT_ACCOUNT, copied: true },
    ])
    expect(wrapper.text()).toContain(`已复制「${OFFICIAL_WECHAT_ACCOUNT}」，可在微信中搜索关注。`)
  })
})
