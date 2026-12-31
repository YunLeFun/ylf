import { describe, expect, it } from 'vitest'
import {
  createConfirmationYunleCard,
  createFormYunleCard,
  createListYunleCard,
  createMetricYunleCard,
  createReceiptYunleCard,
  createSummaryYunleCard,
  wrapToolOutputWithCard,
  YUNLE_CARD_SCHEMA_VERSION,
} from '../src/cards'

describe('@yunlefun/mcp-server/cards', () => {
  it('builds bounded yunleCard payloads and drops unsafe URLs', () => {
    const metric = createMetricYunleCard({
      title: '云空间配额',
      progress: { label: '已用', value: 142, valueLabel: '142%' },
      metrics: Array.from({ length: 12 }, (_, i) => ({ label: `M${i}`, value: `${i}` })),
      actionUrl: 'javascript:alert(1)',
      links: [
        { kind: 'url', label: '安全', url: 'https://drive.yunle.fun' },
        { kind: 'url', label: '危险', url: 'http://evil.example' },
      ],
    })
    expect(metric.schemaVersion).toBe(YUNLE_CARD_SCHEMA_VERSION)
    expect(metric.progress?.value).toBe(100)
    expect(metric.metrics).toHaveLength(8)
    expect(metric.actionUrl).toBeUndefined()
    expect(metric.links).toEqual([{ kind: 'url', label: '安全', url: 'https://drive.yunle.fun' }])

    const list = createListYunleCard({
      title: '文件列表',
      items: Array.from({ length: 20 }, (_, i) => ({ text: `f-${i}` })),
    })
    expect(list.items).toHaveLength(12)

    expect(createSummaryYunleCard({ title: '摘要', summary: '概览' }).template).toBe('summary')
    expect(createConfirmationYunleCard({ title: '确认', serverActions: [{ label: '确认', toolName: 'op' }] }).template).toBe('confirmation')
    expect(createReceiptYunleCard({ title: '回执', summary: '已完成' }).template).toBe('receipt')
    expect(createFormYunleCard({
      title: '表单',
      form: { formId: 'f1', toolName: 'submit', fields: [{ name: 'q', label: '关键词', kind: 'text' }] },
    }).form?.fields).toHaveLength(1)

    const wrapped = wrapToolOutputWithCard({ quotaBytes: 100 }, metric, '共 100 B')
    expect(wrapped.text).toBe('共 100 B')
    expect(wrapped.structuredContent).toEqual({ quotaBytes: 100, yunleCard: metric })

    const overlongTool = 'a'.repeat(121)
    const overlongActionCard = createConfirmationYunleCard({
      title: '超长路由校验',
      actionUrl: `https://drive.yunle.fun/?q=${'x'.repeat(2005)}`,
      links: [{ kind: 'url', label: '过长链接', url: `https://drive.yunle.fun/?k=${'y'.repeat(2005)}` }],
      serverActions: [{ label: '跳过', toolName: overlongTool }],
    })
    expect(overlongActionCard.actionUrl).toBeUndefined()
    expect(overlongActionCard.links).toBeUndefined()
    expect(overlongActionCard.serverActions).toBeUndefined()
    expect(() => createFormYunleCard({
      title: '超长表单',
      form: { formId: 'f1', toolName: overlongTool, fields: [{ name: 'q', label: '关键词', kind: 'text' }] },
    })).toThrow(/toolName/)

    const emojiCard = createSummaryYunleCard({ title: `${'a'.repeat(119)}🎉` })
    expect(emojiCard.title.isWellFormed()).toBe(true)
    expect(Array.from(emojiCard.title)).toHaveLength(120)
  })
})
