import type * as lark from '@larksuiteoapi/node-sdk'
import process from 'node:process'

import consola from 'consola'
import { colors } from 'consola/utils'

export interface SendFeishuMessageOptions {
  webhook_url?: string
  msg: {
    msg_type: 'interactive'
    card: lark.InteractiveCard
  }
}

/**
 * @see [自定义机器人使用指南-飞书](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)
 */
export async function sendFeishuMessageByWebhook(options: SendFeishuMessageOptions) {
  console.log()
  consola.start('💬 推送飞书消息')
  const webhookUrl = process.env.FEISHU_NOTIFICATION_WEBHOOK_URL || options.webhook_url
  if (!webhookUrl) {
    consola.warn('请设置飞书 webhook 地址，' + `可参考：${colors.underline('https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot')}`)
    return
  }

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(options.msg),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  await response.body?.cancel()
  if (!response.ok)
    throw new Error(`飞书通知失败 HTTP ${response.status}`)
  consola.success('💬 消息推送成功')
}
