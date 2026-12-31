import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PRIVACY_POLICY_URL,
  DEFAULT_RECOMMENDATIONS,
  DEFAULT_RECOMMENDATIONS_CACHE_TTL_MS,
  DEFAULT_SOCIAL_LINKS,
  fetchRecommendationsCatalog,
  filterRecommendations,
  isOfficialYunleUrl,
  MAX_RECOMMENDATIONS_BYTES,
  OFFICIAL_WECHAT_ACCOUNT,
  parseRecommendationsCatalog,
  parseSocialCatalog,
  readCachedRecommendations,
  RECOMMENDATIONS_ENDPOINT,
  RECOMMENDATIONS_STORAGE_KEY,
  SUPPORT_BRAND_ICONS,
  writeCachedRecommendations,
} from '../src/catalog'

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

describe('@yunlefun/support-client/catalog', () => {
  it('stays in sync with apple-support Resources SSOT', () => {
    const resourcesDir = new URL('../../apple-support/Sources/YunleSupportUI/Resources/', import.meta.url)
    const rawRecommendations = JSON.parse(readFileSync(new URL('recommendations.json', resourcesDir), 'utf8'))
    const rawSocial = JSON.parse(readFileSync(new URL('social.json', resourcesDir), 'utf8'))

    expect(DEFAULT_RECOMMENDATIONS).toEqual(parseRecommendationsCatalog(rawRecommendations))
    expect(DEFAULT_SOCIAL_LINKS).toEqual(parseSocialCatalog(rawSocial))
    expect(DEFAULT_PRIVACY_POLICY_URL).toBe('https://www.yunle.fun/docs/privacy-policy')
    expect(OFFICIAL_WECHAT_ACCOUNT).toBe('云乐坊工作室')

    for (const id of ['wechat', 'github', 'x', 'bilibili'] as const) {
      const svg = readFileSync(new URL(`BrandAssets.xcassets/support-${id}.imageset/icon.svg`, resourcesDir), 'utf8')
      expect(svg).toContain(SUPPORT_BRAND_ICONS[id].path)
    }
  })

  it('validates official yunle.fun HTTPS URLs strictly', () => {
    expect(isOfficialYunleUrl('https://yunle.fun')).toBe(true)
    expect(isOfficialYunleUrl('https://apps.yunle.fun/showcase/app-icon.png')).toBe(true)
    expect(isOfficialYunleUrl('https://todo.yunle.fun/')).toBe(true)

    expect(isOfficialYunleUrl('http://todo.yunle.fun')).toBe(false)
    expect(isOfficialYunleUrl('https://user:pass@todo.yunle.fun')).toBe(false)
    expect(isOfficialYunleUrl('https://todo.yunle.fun:443')).toBe(false)
    expect(isOfficialYunleUrl('https://todo.yunle.fun:8443')).toBe(false)
    expect(isOfficialYunleUrl('https://yunle.fun.evil.example')).toBe(false)
    expect(isOfficialYunleUrl('https://notyunle.fun')).toBe(false)
    expect(isOfficialYunleUrl('javascript:alert(1)')).toBe(false)
  })

  it('filters recommendations by currentProductId case-insensitively', () => {
    expect(filterRecommendations(DEFAULT_RECOMMENDATIONS, 'todo').map(x => x.id)).toEqual([
      'yunlefun',
      'cook',
      'life',
    ])
    expect(filterRecommendations(DEFAULT_RECOMMENDATIONS, '  ToDo  ').map(x => x.id)).toEqual([
      'yunlefun',
      'cook',
      'life',
    ])
    expect(filterRecommendations(DEFAULT_RECOMMENDATIONS, null)).toHaveLength(DEFAULT_RECOMMENDATIONS.length)
    expect(filterRecommendations(DEFAULT_RECOMMENDATIONS, '   ')).toHaveLength(DEFAULT_RECOMMENDATIONS.length)
  })

  it('rejects invalid recommendations and social documents', () => {
    expect(() => parseRecommendationsCatalog({ schemaVersion: 2, items: [] })).toThrow()
    expect(() => parseRecommendationsCatalog({
      schemaVersion: 1,
      items: [
        {
          id: 'dup',
          name: 'A',
          subtitle: '',
          systemImage: 'star',
          accentStyle: 'blue',
          websiteURL: 'https://a.yunle.fun',
        },
        {
          id: 'dup',
          name: 'B',
          subtitle: '',
          systemImage: 'star',
          accentStyle: 'blue',
          websiteURL: 'https://b.yunle.fun',
        },
      ],
    })).toThrow()
    expect(() => parseRecommendationsCatalog({
      schemaVersion: 1,
      items: [
        {
          id: 'evil',
          name: 'Evil',
          subtitle: '',
          systemImage: 'star',
          accentStyle: 'blue',
          websiteURL: 'https://evil.example',
        },
      ],
    })).toThrow()
    expect(() => parseRecommendationsCatalog({
      schemaVersion: 1,
      items: [
        {
          id: 'bad-icon',
          name: 'Bad Icon',
          subtitle: '',
          systemImage: 'star',
          accentStyle: 'blue',
          websiteURL: 'https://todo.yunle.fun',
          iconURL: 'http://todo.yunle.fun/icon.png',
        },
      ],
    })).toThrow()
    expect(() => parseSocialCatalog({
      schemaVersion: 1,
      items: [{ id: 'wechat', title: '微信', value: 'x', url: 'https://example.com' }],
    })).toThrow()
  })

  it('fetches remote recommendations with redirect:error, omit credentials, and size limit', async () => {
    const payload = JSON.stringify({
      schemaVersion: 1,
      items: DEFAULT_RECOMMENDATIONS.slice(0, 2),
    })
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe('error')
      expect(init?.credentials).toBe('omit')
      return new Response(payload, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const items = await fetchRecommendationsCatalog({ fetch: fetchMock })
    expect(fetchMock).toHaveBeenCalledWith(RECOMMENDATIONS_ENDPOINT, expect.any(Object))
    expect(items.map(x => x.id)).toEqual(['yunlefun', 'cook'])

    await expect(fetchRecommendationsCatalog({
      endpoint: 'https://evil.example/recommendations.json',
      fetch: fetchMock,
    })).rejects.toThrow()

    const oversized = 'x'.repeat(MAX_RECOMMENDATIONS_BYTES + 10)
    await expect(fetchRecommendationsCatalog({
      fetch: async () => new Response(oversized, { status: 200 }),
    })).rejects.toThrow()

    await expect(fetchRecommendationsCatalog({
      fetch: async () => new Response('{"schemaVersion":99,"items":[]}', { status: 200 }),
    })).rejects.toThrow()
  })

  it('reads and writes cached recommendations safely with TTL handling', () => {
    const storage = createMemoryStorage()
    const t0 = 1_700_000_000_000
    writeCachedRecommendations(DEFAULT_RECOMMENDATIONS, storage, t0)

    const fresh = readCachedRecommendations(storage, DEFAULT_RECOMMENDATIONS_CACHE_TTL_MS, t0 + 10_000)
    expect(fresh?.fresh).toBe(true)
    expect(fresh?.items).toHaveLength(DEFAULT_RECOMMENDATIONS.length)

    const stale = readCachedRecommendations(
      storage,
      DEFAULT_RECOMMENDATIONS_CACHE_TTL_MS,
      t0 + DEFAULT_RECOMMENDATIONS_CACHE_TTL_MS + 1,
    )
    expect(stale?.fresh).toBe(false)
    expect(stale?.items).toHaveLength(DEFAULT_RECOMMENDATIONS.length)

    storage.setItem(RECOMMENDATIONS_STORAGE_KEY, '{corrupted json')
    expect(readCachedRecommendations(storage)).toBeNull()
  })
})
