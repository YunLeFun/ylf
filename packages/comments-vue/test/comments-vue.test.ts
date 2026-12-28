import type { CommentProvider, YunleCommentsClient } from '@yunlefun/comments'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import CommentModerationPanel from '../src/CommentModerationPanel.vue'
import CommentThread from '../src/CommentThread.vue'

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
    const reportToggle = wrapper.findAll('.ylc-item-actions button').find(b => b.text() === '举报')!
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
})
