import type { CommentProvider, YunleCommentsClient } from '@yunlefun/comments'
import type { CommentThreadSlotContext } from '../src/comment-thread-types'
import { flushPromises, mount } from '@vue/test-utils'
import { YunleCommentsError } from '@yunlefun/comments'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import CommentModerationPanel from '../src/CommentModerationPanel.vue'
import CommentThread from '../src/CommentThread.vue'
import { mergeCommentMessages } from '../src/i18n'
import { useCommentThread } from '../src/useCommentThread'

describe('@yunlefun/comments-vue', () => {
  it('mounts CommentThread, renders comments, submits, likes, and reports', async () => {
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/about',
        resolvedFromAlias: false,
        readonlyMode: false,
        thread: {
          id: 't1',
          canonicalKey: '/about',
          title: 'About',
          status: 'open' as const,
          approvedCount: 1,
          viewCount: 10,
          reactionCounts: {},
        },
        comments: [{
          id: 'c1',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'Alice',
          contentHtml: '<p>Hello</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 2,
          createdAt: '2026-12-28T00:00:00.000Z',
          children: [],
        }],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
      createComment: vi.fn(async () => ({
        comment: {
          id: 'c2',
          threadId: 't1',
          canonicalKey: '/about',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'Bob',
          contentHtml: '<p>Hi</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-28T00:01:00.000Z',
        },
      })),
      toggleReaction: vi.fn(async () => ({ active: true, count: 3, reactionCounts: { like: 3 } })),
      createReport: vi.fn(async () => ({ reportId: 'r1', status: 'open' as const, created: true })),
    } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/about',
      },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="yunle-comment-count"]').text()).toBe('1')
    expect(wrapper.text()).toContain('Alice')
    expect(wrapper.text()).toContain('Hello')

    // Submit comment
    await wrapper.find('textarea').setValue('New comment')
    await wrapper.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(client.createComment).toHaveBeenCalledTimes(1)

    // Like
    await wrapper.find('.ylc-item-actions button').trigger('click')
    await flushPromises()
    expect(client.toggleReaction).toHaveBeenCalledWith('blog:yunyoujun', {
      targetType: 'comment',
      targetId: 'c1',
      reactionKey: 'like',
    })
    expect(wrapper.text()).toContain('3')

    // Report
    const reportToggle = wrapper.find('.ylc-item-actions button[data-action="report"]')
    expect(reportToggle.attributes('aria-label')).toBe('举报')
    expect(reportToggle.attributes('title')).toBe('举报')
    await reportToggle.trigger('click')
    await wrapper.find('.ylc-report-box button').trigger('click')
    await flushPromises()
    expect(client.createReport).toHaveBeenCalledTimes(1)
  })

  it('respects provider capabilities in CommentModerationPanel', async () => {
    const provider: CommentProvider = {
      kind: 'custom',
      capabilities: {
        spaces: false,
        moderation: true,
        batchModeration: false,
        reports: false,
        reactions: false,
        threads: false,
        pinning: false,
        aliases: false,
        importExport: false,
      },
      listInbox: vi.fn(async () => ({
        items: [{
          id: 'c1',
          spaceKey: 'custom',
          canonicalKey: '/post',
          authorDisplay: 'Guest',
          contentMd: 'Waiting text',
          contentHtml: '<p>Waiting text</p>',
          status: 'waiting' as const,
          isPinned: false,
          createdAt: '2026-12-28T00:00:00.000Z',
          reportCount: 0,
        }],
        page: 1,
        pageSize: 20,
        total: 1,
        totalPages: 1,
        waitingCount: 1,
        spamCount: 0,
        reportedCount: 0,
      })),
      updateComment: vi.fn(async () => {}),
      replyComment: vi.fn(async () => {}),
      deleteComment: vi.fn(async () => {}),
    }

    const wrapper = mount(CommentModerationPanel, {
      props: { provider, manageUrl: 'https://kotodama.yunyoujun.cn/' },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="ylc-space-select"]').exists()).toBe(false)
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(wrapper.find('a.ylc-admin-link').attributes('href')).toBe('https://kotodama.yunyoujun.cn/')
    expect(wrapper.text()).toContain('Waiting text')

    // Approve button calls provider.updateComment
    const approveBtn = wrapper.findAll('button').find(b => b.text() === '通过')!
    await approveBtn.trigger('click')
    await flushPromises()
    expect(provider.updateComment).toHaveBeenCalledWith('c1', { status: 'approved' })

    // Inline reply
    const replyBtn = wrapper.findAll('button').find(b => b.text() === '回复')!
    await replyBtn.trigger('click')
    await wrapper.find('.ylc-admin-reply-box textarea').setValue('Thanks!')
    await wrapper.findAll('.ylc-admin-reply-box button').find(b => b.text() === '发送回复')!.trigger('click')
    await flushPromises()
    expect(provider.replyComment).toHaveBeenCalledWith('c1', 'Thanks!', { threadKey: '/post' })
  })

  it('supports unstyled mode with custom classes and data-ylc-part hooks', async () => {
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/about',
        resolvedFromAlias: false,
        readonlyMode: false,
        thread: { id: 't1', canonicalKey: '/about', title: 'About', status: 'open' as const, approvedCount: 1, viewCount: 1, reactionCounts: {} },
        comments: [{
          id: 'c1',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'Alice',
          contentHtml: '<p>Hello unstyled</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-28T00:00:00.000Z',
          children: [],
        }],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
    } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/about',
        unstyled: true,
        classes: {
          root: 'custom-root',
          item: 'custom-item',
          button: 'custom-btn',
        },
      },
    })
    await flushPromises()

    expect(wrapper.html()).not.toMatch(/class="[^"]*\bylc-/)
    expect(wrapper.find('[data-ylc-part="root"]').classes()).toContain('custom-root')
    expect(wrapper.find('[data-ylc-part="item"]').classes()).toContain('custom-item')
    expect(wrapper.find('[data-ylc-part="button"]').classes()).toContain('custom-btn')
  })

  it('supports renderless default scoped slot and standalone useCommentThread', async () => {
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/headless',
        resolvedFromAlias: false,
        readonlyMode: false,
        thread: { id: 't2', canonicalKey: '/headless', title: 'Headless', status: 'open' as const, approvedCount: 1, viewCount: 3, reactionCounts: {} },
        comments: [{
          id: 'c9',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'Miku',
          contentHtml: '<p>Pure headless</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 4,
          createdAt: '2026-12-28T00:00:00.000Z',
          children: [],
        }],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
      createComment: vi.fn(async () => ({
        comment: {
          id: 'c10',
          threadId: 't2',
          canonicalKey: '/headless',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'Anon',
          contentHtml: '<p>Sent</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-28T00:02:00.000Z',
        },
      })),
      toggleReaction: vi.fn(async () => ({ active: true, count: 5, reactionCounts: { like: 5 } })),
    } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: { client, spaceKey: 'blog:yunyoujun', threadKey: '/headless' },
      slots: {
        default: (ctx: CommentThreadSlotContext) => h('div', { class: 'my-headless' }, [
          h('span', { class: 'my-author' }, ctx.comments[0]?.authorDisplay ?? ''),
          h('button', { class: 'my-like', onClick: () => ctx.comments[0] && ctx.toggleLike(ctx.comments[0]) }, String(ctx.comments[0]?.likeCount ?? 0)),
          h('button', {
            class: 'my-send',
            onClick: () => {
              ctx.setContentMd('From slot')
              return ctx.submit()
            },
          }, 'Send'),
        ]),
      },
    })
    await flushPromises()

    expect(wrapper.find('[data-ylc-part="root"]').exists()).toBe(false)
    expect(wrapper.find('.my-author').text()).toBe('Miku')
    await wrapper.find('.my-like').trigger('click')
    await flushPromises()
    expect(client.toggleReaction).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.my-like').text()).toBe('5')

    await wrapper.find('.my-send').trigger('click')
    await flushPromises()
    expect(client.createComment).toHaveBeenCalledTimes(1)

    const Host = defineComponent({
      setup() {
        const state = useCommentThread({
          client,
          spaceKey: 'blog:yunyoujun',
          threadKey: '/headless',
        })
        return () => h('div', { class: 'composable-host' }, String(state.approvedCount.value))
      },
    })
    const hostWrapper = mount(Host)
    await flushPromises()
    expect(hostWrapper.find('.composable-host').text()).toBe('1')
  })

  it('applies preset, inline tokens, state attributes, and preset="unstyled"', async () => {
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/styled',
        resolvedFromAlias: false,
        readonlyMode: false,
        thread: { id: 't3', canonicalKey: '/styled', title: 'Styled', status: 'open' as const, approvedCount: 1, viewCount: 2, reactionCounts: {} },
        comments: [{
          id: 'c20',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'YunYouJun',
          badge: '站长',
          contentHtml: '<p>Pinned comment</p>',
          status: 'approved' as const,
          isPinned: true,
          likeCount: 3,
          createdAt: '2026-12-28T00:00:00.000Z',
          children: [{
            id: 'c21',
            rootId: 'c20',
            parentId: 'c20',
            authorType: 'guest' as const,
            authorDisplay: 'Visitor',
            contentHtml: '<p>Reply</p>',
            status: 'approved' as const,
            isPinned: false,
            likeCount: 0,
            createdAt: '2026-12-28T00:01:00.000Z',
            children: [],
          }],
        }],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
    } as unknown as YunleCommentsClient

    const glassWrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/styled',
        preset: 'glass',
        tokens: {
          '--ylc-brand': '#fb7299',
          '--ylc-radius': '1rem',
        },
      },
    })
    await flushPromises()

    const root = glassWrapper.find('[data-ylc-part="root"]')
    expect(root.attributes('data-ylc-preset')).toBe('glass')
    expect(root.attributes('data-readonly')).toBe('false')
    expect(root.attributes('style')).toContain('--ylc-brand: #fb7299')
    expect(root.attributes('style')).toContain('--ylc-radius: 1rem')

    const item = glassWrapper.find('[data-ylc-part="item"]')
    expect(item.attributes('data-pinned')).toBe('true')
    expect(item.attributes('data-deleted')).toBe('false')
    expect(item.attributes('data-has-replies')).toBe('true')
    expect(item.find('[data-badge-kind="author"]').text()).toBe('站长')
    expect(item.find('[data-badge-kind="pinned"]').text()).toBe('置顶')
    expect(item.find('[data-action="like"]').exists()).toBe(true)
    expect(item.find('[data-action="reply"]').exists()).toBe(true)
    expect(item.find('[data-action="report"]').exists()).toBe(true)

    const unstyledWrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/styled',
        preset: 'unstyled',
      },
    })
    await flushPromises()
    expect(unstyledWrapper.find('[data-ylc-part="root"]').attributes('data-ylc-preset')).toBe('unstyled')
    expect(unstyledWrapper.html()).not.toMatch(/class="[^"]*\bylc-/)
  })

  it('guards one-shot autofocus across remounts and prevents pending-submit draft races', async () => {
    let resolveFirstSubmit!: (val: unknown) => void
    const createComment = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirstSubmit = resolve }))
      .mockResolvedValue({
        comment: {
          id: 'c-top',
          threadId: 't1',
          canonicalKey: '/race',
          rootId: null,
          parentId: null,
          authorType: 'yunlefun_user' as const,
          authorDisplay: '云游君',
          contentHtml: '<p>Top</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-29T00:02:00.000Z',
        },
      })
    const resolveThread = vi.fn(async () => ({
      spaceKey: 'blog:yunyoujun',
      canonicalKey: '/race',
      resolvedFromAlias: false,
      authPolicy: 'guest_or_user' as const,
      readonlyMode: false,
      thread: { id: 't1', canonicalKey: '/race', title: 'Race', status: 'open' as const, approvedCount: 2, viewCount: 1, reactionCounts: {} },
      comments: [
        {
          id: 'c-a',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'AuthorA',
          contentHtml: '<p>A</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-29T00:00:00.000Z',
          children: [],
        },
        {
          id: 'c-b',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'AuthorB',
          contentHtml: '<p>B</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-29T00:01:00.000Z',
          children: [],
        },
      ],
      nextCursor: null,
      myReactions: { thread: [], comments: {} },
    }))
    const client = { resolveThread, createComment } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      attachTo: document.body,
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/race',
        currentUser: { displayName: '云游君' },
      },
    })
    await flushPromises()

    // 1. Open reply A -> autofocuses A textarea once
    await wrapper.find('[data-comment-id="c-a"] button[data-action="reply"]').trigger('click')
    await flushPromises()
    const replyATextarea = wrapper.find('[data-comment-id="c-a"] textarea').element as HTMLTextAreaElement
    expect(document.activeElement).toBe(replyATextarea)

    // 2. Submit reply A (in-flight), switch to reply B and type B draft before A resolves
    await wrapper.find('[data-comment-id="c-a"] textarea').setValue('Reply to A')
    await wrapper.find('[data-comment-id="c-a"] form').trigger('submit.prevent')
    await wrapper.find('[data-comment-id="c-b"] button[data-action="reply"]').trigger('click')
    await wrapper.find('[data-comment-id="c-b"] textarea').setValue('Draft for B')

    // Now resolve A's submission — B's target and draft MUST remain untouched
    resolveFirstSubmit({
      comment: {
        id: 'c-new-a',
        threadId: 't1',
        canonicalKey: '/race',
        rootId: 'c-a',
        parentId: 'c-a',
        authorType: 'yunlefun_user' as const,
        authorDisplay: '云游君',
        contentHtml: '<p>Reply to A</p>',
        status: 'approved' as const,
        isPinned: false,
        likeCount: 0,
        createdAt: '2026-12-29T00:03:00.000Z',
      },
    })
    await flushPromises()
    expect((wrapper.vm as unknown as { replyTo: { id: string } | null }).replyTo?.id).toBe('c-b')
    expect((wrapper.vm as unknown as { replyContentMd: string }).replyContentMd).toBe('Draft for B')

    // 3. Submitting top composer refreshes and remounts inline reply B WITHOUT stealing focus from top textarea
    const topTextarea = wrapper.find('form[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"]) textarea')
    ;(topTextarea.element as HTMLTextAreaElement).focus()
    await topTextarea.setValue('New top comment')
    await wrapper.find('form[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"])').trigger('submit.prevent')
    await flushPromises()
    const remountedBTextarea = wrapper.find('[data-comment-id="c-b"] textarea').element as HTMLTextAreaElement
    expect(document.activeElement).not.toBe(remountedBTextarea)

    // 4. Toggling readonly -> editable remounts inline reply B WITHOUT stealing focus
    ;(topTextarea.element as HTMLTextAreaElement).focus()
    await wrapper.setProps({ readonly: true })
    await flushPromises()
    await wrapper.setProps({ readonly: false })
    await flushPromises()
    const afterReadonlyB = wrapper.find('[data-comment-id="c-b"] textarea').element as HTMLTextAreaElement
    expect(document.activeElement).not.toBe(afterReadonlyB)

    // 4b. Preserves focus when user is actively typing in inline reply B during a background refresh
    const activeB = wrapper.find('[data-comment-id="c-b"] textarea').element as HTMLTextAreaElement
    activeB.focus()
    expect(document.activeElement).toBe(activeB)
    await (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh()
    await flushPromises()
    const refreshedB = wrapper.find('[data-comment-id="c-b"] textarea').element as HTMLTextAreaElement
    expect(document.activeElement).toBe(refreshedB)

    // 5. Editing an inline reply while its submission is pending keeps both draft and replyTo attached
    let resolveEdited!: (val: unknown) => void
    createComment.mockImplementationOnce(() => new Promise((resolve) => {
      resolveEdited = resolve
    }))
    await wrapper.find('[data-comment-id="c-b"] textarea').setValue('Original B')
    await wrapper.find('[data-comment-id="c-b"] form').trigger('submit.prevent')
    await wrapper.find('[data-comment-id="c-b"] textarea').setValue('Edited B while pending')
    resolveEdited({
      comment: {
        id: 'c-new-b',
        threadId: 't1',
        canonicalKey: '/race',
        rootId: 'c-b',
        parentId: 'c-b',
        authorType: 'yunlefun_user' as const,
        authorDisplay: '云游君',
        contentHtml: '<p>Original B</p>',
        status: 'waiting' as const,
        isPinned: false,
        likeCount: 0,
        createdAt: '2026-12-29T00:04:00.000Z',
      },
    })
    await flushPromises()
    expect((wrapper.vm as unknown as { replyTo: { id: string } | null }).replyTo?.id).toBe('c-b')
    expect((wrapper.vm as unknown as { replyContentMd: string }).replyContentMd).toBe('Edited B while pending')

    // 6. When inline reply target disappears after list refresh, top composer still posts as root (not hijacked)
    resolveThread.mockResolvedValueOnce({
      spaceKey: 'blog:yunyoujun',
      canonicalKey: '/race',
      resolvedFromAlias: false,
      authPolicy: 'guest_or_user' as const,
      readonlyMode: false,
      thread: { id: 't1', canonicalKey: '/race', title: 'Race', status: 'open' as const, approvedCount: 1, viewCount: 1, reactionCounts: {} },
      comments: [{
        id: 'c-a',
        rootId: null,
        parentId: null,
        authorType: 'guest' as const,
        authorDisplay: 'AuthorA',
        contentHtml: '<p>A</p>',
        status: 'approved' as const,
        isPinned: false,
        likeCount: 0,
        createdAt: '2026-12-29T00:00:00.000Z',
        children: [],
      }],
      nextCursor: null,
      myReactions: { thread: [], comments: {} },
    })
    createComment.mockClear()
    await (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh()
    await flushPromises()
    const topForm2 = wrapper.find('form[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"])')
    expect(topForm2.find('.ylc-reply-banner').exists()).toBe(false)
    await topForm2.find('textarea').setValue('Independent root post')
    await topForm2.trigger('submit.prevent')
    await flushPromises()
    expect(createComment).toHaveBeenCalledWith('blog:yunyoujun', expect.objectContaining({
      parentId: null,
      contentMd: 'Independent root post',
    }))

    wrapper.unmount()
  })

  it('supports zh-CN short submit label, English locale, and interactive Markdown tip', async () => {
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/i18n',
        resolvedFromAlias: false,
        readonlyMode: false,
        thread: { id: 't4', canonicalKey: '/i18n', title: 'i18n', status: 'open' as const, approvedCount: 0, viewCount: 1, reactionCounts: {} },
        comments: [],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
    } as unknown as YunleCommentsClient

    const zhWrapper = mount(CommentThread, {
      props: { client, spaceKey: 'blog:yunyoujun', threadKey: '/i18n' },
    })
    await flushPromises()
    expect(zhWrapper.find('button[type="submit"]').text()).toBe('发表')
    const zhTipBtn = zhWrapper.find('.ylc-md-tip-trigger')
    expect(zhTipBtn.attributes('aria-expanded')).toBe('false')
    expect(zhWrapper.find('.ylc-md-tip-popover').exists()).toBe(false)
    await zhTipBtn.trigger('click')
    expect(zhTipBtn.attributes('aria-expanded')).toBe('true')
    expect(zhWrapper.find('.ylc-md-tip-popover').exists()).toBe(true)
    expect(zhWrapper.find('.ylc-md-tip-popover').text()).toContain('**粗体**')
    await zhTipBtn.trigger('click')
    expect(zhTipBtn.attributes('aria-expanded')).toBe('false')
    expect(zhWrapper.find('.ylc-md-tip-popover').exists()).toBe(false)

    const enWrapper = mount(CommentThread, {
      props: { client, spaceKey: 'blog:yunyoujun', threadKey: '/i18n', locale: 'en' },
    })
    await flushPromises()
    expect(enWrapper.find('.ylc-title').text()).toContain('Comments')
    expect(enWrapper.find('button[type="submit"]').text()).toBe('Post')
    expect(enWrapper.find('.ylc-powered').text()).toContain('Powered by Yunle Comments')
    expect(enWrapper.find('.ylc-empty').text()).toContain('No comments yet')
    await enWrapper.find('.ylc-md-tip-trigger').trigger('click')
    expect(enWrapper.find('.ylc-md-tip-popover').text()).toContain('Markdown syntax')
  })

  it('preserves array reportOptions, isolates message packs, and retranslates notices on locale change', async () => {
    const enPack = mergeCommentMessages('en')
    enPack.markdownTipItems.push({ syntax: '~~s~~', label: 'Strike' })
    expect(mergeCommentMessages('en').markdownTipItems.some(i => i.syntax === '~~s~~')).toBe(false)

    const locale = ref('zh-CN')
    const client = {
      resolveThread: vi.fn(async () => {
        throw new Error('offline')
      }),
    } as unknown as YunleCommentsClient

    let mappedLabels: string[] = []
    let capturedError = ''
    let capturedState!: ReturnType<typeof useCommentThread>
    const Host = defineComponent({
      setup() {
        const state = useCommentThread({
          client,
          spaceKey: 'blog:yunyoujun',
          threadKey: '/reactive-i18n',
          locale,
        })
        capturedState = state
        mappedLabels = state.reportOptions.map(o => o.label)
        return () => {
          capturedError = state.errorMessage.value
          return h('div', state.errorMessage.value)
        }
      },
    })
    mount(Host)
    await flushPromises()
    expect(mappedLabels.length).toBe(5)
    expect(capturedError).toContain('评论服务暂时不可用')

    locale.value = 'en'
    expect(capturedState.reportOptions[0]?.label).toBe('Spam')
    await flushPromises()
    expect(capturedError).toContain('Comment service is temporarily unavailable')

    capturedState.errorMessage.value = ''
    expect(capturedState.errorMessage.value).toBe('')
    capturedState.noticeMessage.value = 'Custom notice'
    expect(capturedState.noticeMessage.value).toBe('Custom notice')
  })

  it('renders inline 16px SVG mark, optional poweredByHref, and user_only auth gate while keeping guest reactions', async () => {
    const toggleReaction = vi.fn(async () => ({ active: true, count: 4, reactionCounts: { like: 4 } }))
    const createReport = vi.fn(async () => ({ reportId: 'r1', status: 'open', created: true }))
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/user-only',
        resolvedFromAlias: false,
        authPolicy: 'user_only',
        readonlyMode: false,
        thread: {
          id: 't1',
          canonicalKey: '/user-only',
          title: 'Test',
          status: 'open',
          approvedCount: 1,
          viewCount: 10,
          reactionCounts: {},
        },
        comments: [
          {
            id: 'c1',
            rootId: null,
            parentId: null,
            authorType: 'yunlefun_user',
            authorDisplay: 'Alice',
            avatarUrl: 'https://cravatar.com/avatar/0123456789abcdef0123456789abcdef?d=identicon&s=96',
            contentHtml: '<p>Hello</p>',
            status: 'approved',
            isPinned: false,
            likeCount: 3,
            createdAt: '2026-12-28T00:00:00.000Z',
            children: [
              {
                id: 'c2',
                rootId: 'c1',
                parentId: 'c1',
                authorType: 'yunlefun_user',
                authorDisplay: '云游君',
                avatarUrl: 'https://assets.yunle.fun/avatars/owner.webp',
                badge: '站长',
                contentHtml: '<p>Reply</p>',
                status: 'approved',
                isPinned: false,
                likeCount: 0,
                createdAt: '2026-12-28T01:00:00.000Z',
                children: [],
              },
            ],
          },
        ],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
      toggleReaction,
      createReport,
    } as unknown as YunleCommentsClient

    // Mount both instances in the same Vue app so useId() produces distinct SVG mask IDs on one page
    const DualHost = defineComponent({
      setup() {
        return () => h('div', [
          h(CommentThread, {
            client,
            spaceKey: 'blog:yunyoujun',
            threadKey: '/user-only',
          }),
          h(CommentThread, {
            client,
            spaceKey: 'blog:yunyoujun',
            threadKey: '/user-only',
            poweredByHref: 'https://comments.yunle.fun/',
            currentUser: { displayName: '云游君' },
          }),
        ])
      },
    })
    const wrapper = mount(DualHost)
    await flushPromises()
    const instances = wrapper.findAllComponents(CommentThread)
    expect(instances).toHaveLength(2)
    const [first, second] = instances

    // Root and child avatars render with no-referrer, child displays badge, and broken avatars fall back to monogram
    const rootAvatar = first!.find('.ylc-item-main > img.ylc-avatar')
    expect(rootAvatar.exists()).toBe(true)
    expect(rootAvatar.attributes('referrerpolicy')).toBe('no-referrer')
    const childAvatar = first!.find('.ylc-child-main > img.ylc-avatar--sm')
    expect(childAvatar.exists()).toBe(true)
    expect(childAvatar.attributes('referrerpolicy')).toBe('no-referrer')
    expect(first!.find('.ylc-child [data-badge-kind="author"]').text()).toBe('站长')
    await rootAvatar.trigger('error')
    expect(first!.find('.ylc-item-main > .ylc-avatar--fallback').text()).toBe('A')

    expect(first!.find('.ylc-powered-brand').element.tagName).toBe('SPAN')
    const firstSvg = first!.find('svg.ylc-powered-mark')
    expect(firstSvg.exists()).toBe(true)
    expect(firstSvg.attributes('width')).toBe('16')
    const firstMaskId = firstSvg.find('mask').attributes('id')
    expect(firstMaskId).toBeTruthy()
    expect(first!.find('[data-ylc-auth-gate="true"]').exists()).toBe(true)
    expect(first!.find('.ylc-auth-gate-text').text()).toBe('登录云乐坊账号，参与评论')
    const loginBtn = first!.find('[data-testid="yunle-login-btn"]')
    expect(loginBtn.text()).toBe('登录')
    expect(loginBtn.find('svg.ylc-login-mark').exists()).toBe(true)
    expect(first!.html()).not.toContain('👍')
    const childLikeBtn = first!.find('.ylc-child button[data-action="like"]')
    expect(childLikeBtn.attributes('aria-label')).toBe('点赞 (0)')
    expect(childLikeBtn.find('.ylc-like-count').exists()).toBe(false)
    expect(first!.find('input[autocomplete="nickname"]').exists()).toBe(false)
    await loginBtn.trigger('click')
    expect(first!.emitted('login')).toHaveLength(1)

    // Guest like & report remain usable without login
    const likeBtn = first!.find('.ylc-item-actions button')
    await likeBtn.trigger('click')
    await flushPromises()
    expect(toggleReaction).toHaveBeenCalledOnce()

    // Second instance gets a distinct mask ID and renders anchor when poweredByHref is set
    const brandLink = second!.find('a.ylc-powered-brand')
    expect(brandLink.exists()).toBe(true)
    expect(brandLink.attributes('href')).toBe('https://comments.yunle.fun/')
    const secondMaskId = second!.find('svg.ylc-powered-mark mask').attributes('id')
    expect(secondMaskId).not.toBe(firstMaskId)

    // Signed-in state hides guest inputs and emits logout
    expect(second!.find('[data-ylc-auth-gate="true"]').exists()).toBe(false)
    expect(second!.find('input[autocomplete="nickname"]').exists()).toBe(false)
    expect(second!.find('[data-testid="yunle-user-bar"]').text()).toContain('云游君')
    await second!.find('[data-testid="yunle-logout-btn"]').trigger('click')
    expect(second!.emitted('logout')).toHaveLength(1)
  })

  it('preserves reply target inside user_only auth gate without emitting login and supports cancel', async () => {
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/reply-gate',
        resolvedFromAlias: false,
        authPolicy: 'user_only',
        readonlyMode: false,
        thread: { id: 't1', canonicalKey: '/reply-gate', title: 'Test', status: 'open', approvedCount: 1, viewCount: 1, reactionCounts: {} },
        comments: [{
          id: 'c1',
          rootId: null,
          parentId: null,
          authorType: 'yunlefun_user',
          authorDisplay: 'Alice',
          contentHtml: '<p>Hello</p>',
          status: 'approved',
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-28T00:00:00.000Z',
          children: [],
        }],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
    } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/reply-gate',
        currentUser: null,
      },
    })
    await flushPromises()

    await wrapper.find('button[data-action="reply"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('login')).toBeUndefined()
    const inlineGate = wrapper.find('[data-ylc-inline-reply="true"][data-ylc-auth-gate="true"]')
    expect(inlineGate.exists()).toBe(true)
    const banner = inlineGate.find('.ylc-reply-banner')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('@Alice')
    expect(wrapper.find('[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"]) .ylc-reply-banner').exists()).toBe(false)

    await banner.find('button').trigger('click')
    expect(wrapper.find('[data-ylc-inline-reply="true"]').exists()).toBe(false)
  })

  it('reveals auth gate on server 401 AUTH_REQUIRED, preserves draft and reply, and emits authRequired', async () => {
    const client = {
      resolveThread: vi.fn(async () => ({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/server-401',
        resolvedFromAlias: false,
        authPolicy: 'guest_or_user',
        readonlyMode: false,
        thread: { id: 't1', canonicalKey: '/server-401', title: 'Test', status: 'open', approvedCount: 1, viewCount: 1, reactionCounts: {} },
        comments: [{
          id: 'c1',
          rootId: null,
          parentId: null,
          authorType: 'guest',
          authorDisplay: '历史读者',
          contentHtml: '<p>Old comment</p>',
          status: 'approved',
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-28T00:00:00.000Z',
          children: [],
        }],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
      createComment: vi.fn(async () => {
        throw new YunleCommentsError('AUTH_REQUIRED', 401, 'AUTH_REQUIRED')
      }),
    } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/server-401',
      },
    })
    await flushPromises()

    await wrapper.find('button[data-action="reply"]').trigger('click')
    await flushPromises()
    const inlineForm = wrapper.find('form[data-ylc-inline-reply="true"]')
    expect(inlineForm.exists()).toBe(true)
    await inlineForm.find('textarea').setValue('Draft kept on 401')
    await inlineForm.trigger('submit.prevent')
    await flushPromises()

    expect(wrapper.emitted('login')).toBeUndefined()
    expect(wrapper.emitted('authRequired')).toHaveLength(1)
    const inlineGate = wrapper.find('[data-ylc-inline-reply="true"][data-ylc-auth-gate="true"]')
    expect(inlineGate.exists()).toBe(true)
    expect(inlineGate.find('.ylc-reply-banner').text()).toContain('@历史读者')
    expect(wrapper.find('[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"]) .ylc-reply-banner').exists()).toBe(false)
    expect((wrapper.vm as unknown as { replyContentMd: string }).replyContentMd).toBe('Draft kept on 401')
  })

  it('renders inline reply composer under root and nested comments, keeps top composer independent, supports fallback and unstyled', async () => {
    const createComment = vi.fn(async () => ({
      comment: {
        id: 'c-new',
        threadId: 't1',
        canonicalKey: '/inline-reply',
        rootId: null,
        parentId: null,
        authorType: 'guest' as const,
        authorDisplay: 'Tester',
        contentHtml: '<p>Reply</p>',
        status: 'approved' as const,
        isPinned: false,
        likeCount: 0,
        createdAt: '2026-12-29T00:00:00.000Z',
      },
    }))
    const resolveThread = vi.fn(async () => ({
      spaceKey: 'blog:yunyoujun',
      canonicalKey: '/inline-reply',
      resolvedFromAlias: false,
      authPolicy: 'guest_or_user' as const,
      readonlyMode: false,
      thread: { id: 't1', canonicalKey: '/inline-reply', title: 'Test', status: 'open' as const, approvedCount: 2, viewCount: 1, reactionCounts: {} },
      comments: [{
        id: 'c-root',
        rootId: null,
        parentId: null,
        authorType: 'guest' as const,
        authorDisplay: 'RootAuthor',
        contentHtml: '<p>Root</p>',
        status: 'approved' as const,
        isPinned: false,
        likeCount: 0,
        createdAt: '2026-12-29T00:00:00.000Z',
        children: [{
          id: 'c-child',
          rootId: 'c-root',
          parentId: 'c-root',
          authorType: 'guest' as const,
          authorDisplay: 'ChildAuthor',
          contentHtml: '<p>Child</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-29T00:01:00.000Z',
          children: [],
        }],
      }],
      nextCursor: null,
      myReactions: { thread: [], comments: {} },
    }))
    const client = { resolveThread, createComment } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/inline-reply',
        currentUser: { displayName: '云游君' },
      },
    })
    await flushPromises()

    // 1. Open inline reply under root comment, toggle closed on second click
    const rootItem = wrapper.find('[data-comment-id="c-root"]')
    const rootReplyBtn = rootItem.find('.ylc-item-main > .ylc-body > .ylc-item-actions button[data-action="reply"]')
    await rootReplyBtn.trigger('click')
    await flushPromises()
    expect(rootReplyBtn.attributes('aria-expanded')).toBe('true')
    expect(rootItem.find('[data-ylc-inline-reply="true"]').exists()).toBe(true)
    expect(wrapper.find('[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"]) .ylc-reply-banner').exists()).toBe(false)

    await rootReplyBtn.trigger('click')
    expect(rootItem.find('[data-ylc-inline-reply="true"]').exists()).toBe(false)

    // 2. Re-open inline reply under root, draft a reply, AND post a root comment from the top composer without clobbering reply draft
    await rootReplyBtn.trigger('click')
    const rootInline = rootItem.find('form[data-ylc-inline-reply="true"]')
    await rootInline.find('textarea').setValue('Keep my inline draft')

    const topForm = wrapper.find('form[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"])')
    await topForm.find('textarea').setValue('Root comment text')
    await topForm.trigger('submit.prevent')
    await flushPromises()
    expect(createComment).toHaveBeenNthCalledWith(1, 'blog:yunyoujun', expect.objectContaining({
      parentId: null,
      contentMd: 'Root comment text',
    }))
    expect(rootItem.find('form[data-ylc-inline-reply="true"]').exists()).toBe(true)
    expect((wrapper.vm as unknown as { replyContentMd: string }).replyContentMd).toBe('Keep my inline draft')

    // 3. Submit inline reply under root comment (re-query because top submit refreshed the thread list)
    const activeRootInline = wrapper.find('[data-comment-id="c-root"] form[data-ylc-inline-reply="true"]')
    await activeRootInline.trigger('submit.prevent')
    await flushPromises()
    expect(createComment).toHaveBeenNthCalledWith(2, 'blog:yunyoujun', expect.objectContaining({
      parentId: 'c-root',
      contentMd: 'Keep my inline draft',
    }))
    expect(wrapper.find('[data-ylc-inline-reply="true"]').exists()).toBe(false)

    // 4. Reply to nested child comment renders directly under that child
    const childItem = wrapper.find('[data-comment-id="c-child"]')
    await childItem.find('button[data-action="reply"]').trigger('click')
    await flushPromises()
    const childInline = childItem.find('form[data-ylc-inline-reply="true"]')
    expect(childInline.exists()).toBe(true)
    await childInline.find('textarea').setValue('Reply to child')
    await childInline.trigger('submit.prevent')
    await flushPromises()
    expect(createComment).toHaveBeenNthCalledWith(3, 'blog:yunyoujun', expect.objectContaining({
      parentId: 'c-child',
      contentMd: 'Reply to child',
    }))

    // 5. Fallback to top banner when replyTo references an unmounted comment ID
    ;(wrapper.vm as unknown as { setReplyTo: (v: { id: string, authorDisplay: string } | null) => void }).setReplyTo({
      id: 'missing-id',
      authorDisplay: 'Ghost',
    })
    await flushPromises()
    expect(wrapper.find('[data-ylc-inline-reply="true"]').exists()).toBe(false)
    expect(wrapper.find('[data-ylc-part="composer"]:not([data-ylc-inline-reply="true"]) .ylc-reply-banner').text()).toContain('@Ghost')

    // 6. Unstyled mode emits zero ylc-* classes even with an open inline reply
    const unstyledWrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/inline-reply',
        unstyled: true,
        currentUser: { displayName: '云游君' },
      },
    })
    await flushPromises()
    await unstyledWrapper.find('[data-comment-id="c-root"] button[data-action="reply"]').trigger('click')
    await flushPromises()
    expect(unstyledWrapper.find('[data-ylc-inline-reply="true"]').exists()).toBe(true)
    expect(unstyledWrapper.html()).not.toMatch(/class="[^"]*\bylc-/)
  })

  it('calls onResolveUnauthorized and retries resolveThread without token on 401', async () => {
    const onResolveUnauthorized = vi.fn()
    const resolveThread = vi.fn()
      .mockRejectedValueOnce(new YunleCommentsError('UNAUTHORIZED', 401, 'UNAUTHORIZED'))
      .mockResolvedValueOnce({
        spaceKey: 'blog:yunyoujun',
        canonicalKey: '/expired',
        resolvedFromAlias: false,
        authPolicy: 'user_only',
        readonlyMode: false,
        thread: { id: 't1', canonicalKey: '/expired', title: 'Test', status: 'open', approvedCount: 0, viewCount: 1, reactionCounts: {} },
        comments: [],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })
    const client = { resolveThread } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/expired',
        getAccessToken: () => 'expired-tok',
        onResolveUnauthorized,
      },
    })
    await flushPromises()

    expect(onResolveUnauthorized).toHaveBeenCalledWith('expired-tok')
    expect(resolveThread).toHaveBeenCalledTimes(2)
    expect(resolveThread).toHaveBeenNthCalledWith(1, 'blog:yunyoujun', '/expired', { cursor: null, limit: 20, accessToken: 'expired-tok' })
    expect(resolveThread).toHaveBeenNthCalledWith(2, 'blog:yunyoujun', '/expired', { cursor: null, limit: 20, accessToken: null })
    expect(wrapper.find('[data-ylc-auth-gate="true"]').exists()).toBe(true)
  })

  it('supports beforeSubmit abort and accessToken override', async () => {
    const createComment = vi.fn(async () => ({
      comment: {
        id: 'c2',
        threadId: 't1',
        canonicalKey: '/before-submit',
        rootId: null,
        parentId: null,
        authorType: 'yunlefun_user' as const,
        authorDisplay: 'Alice',
        contentHtml: '<p>Hi</p>',
        status: 'approved' as const,
        isPinned: false,
        likeCount: 0,
        createdAt: '2026-12-28T00:01:00.000Z',
      },
    }))
    const resolveThread = vi.fn(async () => ({
      spaceKey: 'blog:yunyoujun',
      canonicalKey: '/before-submit',
      resolvedFromAlias: false,
      authPolicy: 'guest_or_user',
      readonlyMode: false,
      thread: { id: 't1', canonicalKey: '/before-submit', title: 'Test', status: 'open', approvedCount: 0, viewCount: 1, reactionCounts: {} },
      comments: [],
      nextCursor: null,
      myReactions: { thread: [], comments: {} },
    }))
    const client = { resolveThread, createComment } as unknown as YunleCommentsClient

    const beforeSubmit = vi.fn()
      .mockResolvedValueOnce({ ok: false, errorMessage: '登录状态已变更' })
      .mockResolvedValueOnce({ ok: true, accessToken: 'fresh-tok' })

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/before-submit',
        beforeSubmit,
      },
    })
    await flushPromises()

    await wrapper.find('textarea').setValue('Hello')
    await wrapper.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(createComment).not.toHaveBeenCalled()
    expect(wrapper.find('[data-ylc-part="notice-err"]').text()).toBe('登录状态已变更')

    await wrapper.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(createComment).toHaveBeenCalledWith(
      'blog:yunyoujun',
      expect.objectContaining({ threadKey: '/before-submit', contentMd: 'Hello' }),
      { accessToken: 'fresh-tok' },
    )
  })

  it('exposes draft setters, error setter, and refresh via defineExpose', async () => {
    const resolveThread = vi.fn(async () => ({
      spaceKey: 'blog:yunyoujun',
      canonicalKey: '/expose',
      resolvedFromAlias: false,
      authPolicy: 'guest_or_user',
      readonlyMode: false,
      thread: { id: 't1', canonicalKey: '/expose', title: 'Test', status: 'open', approvedCount: 0, viewCount: 1, reactionCounts: {} },
      comments: [],
      nextCursor: null,
      myReactions: { thread: [], comments: {} },
    }))
    const client = { resolveThread } as unknown as YunleCommentsClient

    const wrapper = mount(CommentThread, {
      props: {
        client,
        spaceKey: 'blog:yunyoujun',
        threadKey: '/expose',
      },
    })
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      contentMd: string
      replyTo: { id: string, authorDisplay: string } | null
      setContentMd: (v: string) => void
      setReplyTo: (v: { id: string, authorDisplay: string } | null) => void
      setErrorMessage: (v: string) => void
      refresh: () => Promise<void>
    }
    vm.setContentMd('Restored draft')
    vm.setReplyTo({ id: 'c9', authorDisplay: 'Bob' })
    await flushPromises()
    expect(vm.contentMd).toBe('Restored draft')
    expect(wrapper.find('.ylc-reply-banner').text()).toContain('@Bob')

    vm.setErrorMessage('Custom error')
    await flushPromises()
    expect(wrapper.find('[data-ylc-part="notice-err"]').text()).toBe('Custom error')

    await vm.refresh()
    expect(resolveThread).toHaveBeenCalledTimes(2)
  })

  it('coordinates inline reply reveal with keyboard avoidance on mobile while keeping desktop and auth-gate scrollIntoView', async () => {
    const originalMatchMedia = window.matchMedia
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    const scrollIntoViewSpy = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy

    let finePointer = false
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('pointer: fine') ? finePointer : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia

    const client = {
      resolveThread: vi.fn(async (spaceKey: string, key: string) => ({
        spaceKey,
        canonicalKey: key,
        resolvedFromAlias: false,
        authPolicy: key === '/gate' ? 'user_only' as const : 'guest_or_user' as const,
        readonlyMode: false,
        thread: { id: 't1', canonicalKey: key, title: 'Test', status: 'open' as const, approvedCount: 1, viewCount: 1, reactionCounts: {} },
        comments: [{
          id: 'c1',
          rootId: null,
          parentId: null,
          authorType: 'guest' as const,
          authorDisplay: 'Alice',
          contentHtml: '<p>Hi</p>',
          status: 'approved' as const,
          isPinned: false,
          likeCount: 0,
          createdAt: '2026-12-29T00:00:00.000Z',
          children: [],
        }],
        nextCursor: null,
        myReactions: { thread: [], comments: {} },
      })),
    } as unknown as YunleCommentsClient

    try {
      // 1. Mobile editable reply skips competing scrollIntoView and focuses with preventScroll
      const mobileWrapper = mount(CommentThread, {
        attachTo: document.body,
        props: { client, spaceKey: 'blog:yunyoujun', threadKey: '/mobile', currentUser: { displayName: '云游君' } },
      })
      await flushPromises()
      scrollIntoViewSpy.mockClear()
      await mobileWrapper.find('button[data-action="reply"]').trigger('click')
      await flushPromises()
      expect(scrollIntoViewSpy).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(mobileWrapper.find('form[data-ylc-inline-reply="true"] textarea').element)
      mobileWrapper.unmount()

      // 2. Mobile logged-out auth gate still calls scrollIntoView (no keyboard)
      const gateWrapper = mount(CommentThread, {
        attachTo: document.body,
        props: { client, spaceKey: 'blog:yunyoujun', threadKey: '/gate' },
      })
      await flushPromises()
      scrollIntoViewSpy.mockClear()
      await gateWrapper.find('button[data-action="reply"]').trigger('click')
      await flushPromises()
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
      gateWrapper.unmount()

      // 3. Mobile pinch-zoom fallback restores scrollIntoView when keyboard avoidance skips zoomed viewports
      const originalVv = window.visualViewport
      Object.defineProperty(window, 'visualViewport', {
        value: { height: 700, offsetTop: 0, pageTop: 0, scale: 1.5, addEventListener: vi.fn(), removeEventListener: vi.fn() },
        configurable: true,
      })
      try {
        const zoomedWrapper = mount(CommentThread, {
          attachTo: document.body,
          props: { client, spaceKey: 'blog:yunyoujun', threadKey: '/zoomed', currentUser: { displayName: '云游君' } },
        })
        await flushPromises()
        scrollIntoViewSpy.mockClear()
        await zoomedWrapper.find('button[data-action="reply"]').trigger('click')
        await flushPromises()
        expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
        zoomedWrapper.unmount()
      }
      finally {
        Object.defineProperty(window, 'visualViewport', { value: originalVv, configurable: true })
      }

      // 4. Desktop fine pointer calls scrollIntoView(nearest)
      finePointer = true
      const desktopWrapper = mount(CommentThread, {
        attachTo: document.body,
        props: { client, spaceKey: 'blog:yunyoujun', threadKey: '/desktop', currentUser: { displayName: '云游君' } },
      })
      await flushPromises()
      scrollIntoViewSpy.mockClear()
      await desktopWrapper.find('button[data-action="reply"]').trigger('click')
      await flushPromises()
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' })
      desktopWrapper.unmount()
    }
    finally {
      window.matchMedia = originalMatchMedia
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })
})
