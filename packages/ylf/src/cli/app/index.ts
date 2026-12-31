import type { Argv } from 'yargs'
import process from 'node:process'
import { apiOrigin, createAppsClient } from '../../apps/client'
import { normalizeIcon } from '../../apps/image'
import { login } from '../../apps/login'
import { createAuthTokenStore } from '../../auth'

const store = () => createAuthTokenStore({ account: 'apps' })

async function client() {
  const token = process.env.YLF_APP_ACCESS_TOKEN?.trim()
  if (token)
    return createAppsClient(token)
  const session = await (await store()).load()
  if (!session?.accessToken || session.apiBaseUrl !== apiOrigin || session.accessExpiresAt <= Date.now())
    throw new Error('请先运行 ylf app login 完成应用授权')
  return createAppsClient(session.accessToken)
}

export function registerAppCommand(args: Argv) {
  args.command('app', '管理我的云乐坊应用', app => app
    .strict()
    .option('json', { type: 'boolean', default: false, describe: '输出 JSON' })
    .command('login', '使用云乐坊账号授权应用管理', {}, async (argv) => {
      if (process.env.CI || !process.stdin.isTTY)
        throw new Error('请在本机交互终端运行 ylf app login')
      const storage = await store()
      if (storage.kind === 'file')
        console.error(`使用权限为 0600 的本地文件 ${storage.location}`)
      await login(storage, url => console.error(`请在本机浏览器打开以下地址完成授权：\n${url}`))
      console.log(argv.json ? JSON.stringify({ loggedIn: true }) : '应用授权成功')
    })
    .command('logout', '清除本地应用授权', {}, async (argv) => {
      await (await store()).clear()
      console.log(argv.json ? JSON.stringify({ cleared: true }) : '已清除本地应用授权')
    })
    .command('list', '列出我的应用', {}, async (argv) => {
      const items = await (await client()).list()
      console.log(argv.json ? JSON.stringify({ items }) : items.map(item => `${item.slug}\t${item.name}`).join('\n') || '暂无应用')
    })
    .command('get <slug>', '查看应用详情', cmd => cmd
      .positional('slug', { type: 'string', demandOption: true }), async (argv) => {
      const app = await (await client()).get(argv.slug)
      console.log(JSON.stringify({ app }, null, argv.json ? undefined : 2))
    })
    .command('icon', '管理应用图标', icon => icon
      .command('set <slug> <file>', '上传并保存图标', cmd => cmd
        .positional('slug', { type: 'string', demandOption: true })
        .positional('file', { type: 'string', demandOption: true })
        .option('dry-run', { type: 'boolean', default: false, describe: '检查图片并读取应用，不上传或保存' })
        .option('dark', { type: 'boolean', default: false, describe: '设置深色版本' })
        .option('mark', { type: 'boolean', default: false, describe: '设置主体图案' }), async (argv) => {
        const api = await client()
        const result = await api.setIcon(argv.slug, await normalizeIcon(argv.file), argv)
        console.log(argv.json
          ? JSON.stringify(result)
          : `${result.slug} ${result.role}.${result.key} 1024×1024 PNG (${result.bytes} B) ${result.dryRun ? '预检通过，未写入' : '已保存'}`)
      })
      .demandCommand(1))
    .demandCommand(1))
}
