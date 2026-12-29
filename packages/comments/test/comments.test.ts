import { describe, expect, it, vi } from 'vitest'
import { createYunleCommentsProvider, YUNLE_COMMENTS_CAPABILITIES, YunleCommentsClient, YunleCommentsError } from '../src/index.js'

describe('@yunlefun/comments', () => {
  it('calls public and management endpoints with auth and Idempotency-Key', async () => {
    const calls: Array<{ url: string, method: string, auth: string | null, idem: string | null }> = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        auth: headers.get('Authorization'),
        idem: headers.get('Idempotency-Key'),
      })
      const url = String(input)
      if (url.includes('/threads/summary'))
        return new Response(JSON.stringify({ spaceKey: 'blog:yunyoujun', items: [] }), { status: 200 })
      if (url.includes('/manage/inbox')) {
        return new Response(JSON.stringify({
          items: [{
            comment: { id: 'c1', guestNick: 'Alice', contentMd: 'hi', contentHtml: '<p>hi</p>', status: 'waiting', isPinned: false, createdAt: '2026-01-01T00:00:00Z' },
            spaceKey: 'blog:yunyoujun',
            canonicalKey: '/about',
            reportCount: 0,
          }],
          page: 1,
          pageSize: 20,
          total: 1,
          totalPages: 1,
          waitingCount: 1,
          spamCount: 0,
          reportedCount: 0,
        }), { status: 200 })
      }
      if (url.includes('/comments') && (init?.method ?? 'GET') === 'POST') {
        return new Response(JSON.stringify({
          comment: { id: 'c2', threadId: 't1', canonicalKey: '/about', rootId: null, parentId: null, authorType: 'guest', authorDisplay: 'Bob', contentHtml: '<p>yo</p>', status: 'approved', isPinned: false, likeCount: 0, createdAt: '2026-01-01T00:00:00Z' },
        }), { status: 201 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    const client = new YunleCommentsClient({
      baseUrl: 'https://api.yunle.fun/',
      getAccessToken: () => 'tok-123',
      fetchImpl,
    })

    await client.getThreadSummaries('blog:yunyoujun', ['/about'])
    await client.createComment('blog:yunyoujun', { threadKey: '/about', contentMd: 'yo', nick: 'Bob' })

    const provider = createYunleCommentsProvider(client)
    expect(provider.kind).toBe('yunle-comments')
    expect(provider.capabilities).toEqual(YUNLE_COMMENTS_CAPABILITIES)
    expect(provider.capabilities.spaces).toBe(true)
    expect(provider.capabilities.batchModeration).toBe(true)
    expect(provider.capabilities.reports).toBe(true)

    const inbox = await provider.listInbox({ status: 'waiting' })
    expect(inbox.items[0]?.authorDisplay).toBe('Alice')
    expect(calls[0]?.url).toBe('https://api.yunle.fun/v1/comments/spaces/blog%3Ayunyoujun/threads/summary?keys=%2Fabout')
    expect(calls[1]?.idem).toBeTruthy()
    expect(calls[2]?.auth).toBe('Bearer tok-123')
  })

  it('throws YunleCommentsError with status and code on API error', async () => {
    const client = new YunleCommentsClient({
      baseUrl: 'https://api.yunle.fun',
      fetchImpl: (async () => new Response(JSON.stringify({ error: 'RATE_LIMITED' }), { status: 429 })) as unknown as typeof fetch,
    })
    await expect(client.createComment('blog:yunyoujun', { threadKey: '/about', contentMd: 'hi' })).rejects.toThrow(YunleCommentsError)
  })

  it('supports per-call accessToken overrides including explicit null', async () => {
    const authHeaders: Array<string | null> = []
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get('Authorization'))
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    const client = new YunleCommentsClient({
      baseUrl: 'https://api.yunle.fun',
      getAccessToken: () => 'default-tok',
      fetchImpl,
    })

    await client.resolveThread('blog:yunyoujun', '/about', { accessToken: null })
    await client.createComment('blog:yunyoujun', { threadKey: '/about', contentMd: 'hi' }, { accessToken: 'override-tok' })
    await client.getThreadSummaries('blog:yunyoujun', ['/about'])

    expect(authHeaders).toEqual([null, 'Bearer override-tok', 'Bearer default-tok'])
  })

  it('never invokes fetchImpl with the client instance as receiver', async () => {
    const strictFetch = function (this: unknown, _input: RequestInfo | URL, _init?: RequestInit) {
      if (this !== undefined && this !== globalThis)
        throw new TypeError('Illegal invocation')
      return Promise.resolve(new Response(JSON.stringify({ spaceKey: 'blog:yunyoujun', items: [] }), { status: 200 }))
    } as unknown as typeof fetch

    const client = new YunleCommentsClient({
      baseUrl: 'https://api.yunle.fun',
      fetchImpl: strictFetch,
    })
    await expect(client.getThreadSummaries('blog:yunyoujun', ['/about'])).resolves.toEqual({
      spaceKey: 'blog:yunyoujun',
      items: [],
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = strictFetch
    try {
      const defaultClient = new YunleCommentsClient({ baseUrl: 'https://api.yunle.fun' })
      await expect(defaultClient.getThreadSummaries('blog:yunyoujun', ['/about'])).resolves.toEqual({
        spaceKey: 'blog:yunyoujun',
        items: [],
      })
    }
    finally {
      globalThis.fetch = originalFetch
    }
  })
})
