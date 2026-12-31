import type { Buffer } from 'node:buffer'

export const apiOrigin = 'https://api.yunle.fun'

type IconSet = Partial<Record<'appIcon' | 'mark', { src: string, darkSrc?: string }>>
interface OwnedApp {
  _id: string
  name: string
  slug: string
  writeVersion?: string
  audience?: string
  isPublic?: boolean
  kind?: string
  iconAssets?: IconSet
  latestSubmission?: { kind: string, snapshot?: { iconAssets?: IconSet } }
  websiteUrl?: string
  privacyPolicyUrl?: string
  supportUrl?: string
}

const fields = [
  'slug',
  'name',
  'tagline',
  'description',
  'emoji',
  'themeColor',
  'logo',
  'category',
  'githubRepo',
  'websiteUrl',
  'backupUrl',
  'privacyPolicyUrl',
  'supportUrl',
  'tags',
  'trustedHosts',
  'accessMode',
  'releaseStage',
]

const messages: Record<number, string> = {
  401: '请重新运行 ylf app login',
  403: '无权执行该操作，请检查应用权限与账号状态',
  404: '应用不存在或无权访问',
  412: '应用版本已变更，请重新查看后再操作',
  429: '请求过于频繁，请稍后再试',
}

function iconsOf(app: OwnedApp) {
  return app.iconAssets ?? app.latestSubmission?.snapshot?.iconAssets ?? {}
}

export function createAppsClient(token: string, fetcher = globalThis.fetch) {
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetcher(`${apiOrigin}/v1/apps/${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    }).catch(() => { throw new Error('应用服务连接失败，请检查网络和应用当前状态') })
    if (!response.ok)
      throw new Error(`HTTP ${response.status} ${messages[response.status] ?? '应用请求失败'}`)
    return response.json().catch(() => {
      throw new Error('应用服务响应格式异常')
    }) as Promise<T>
  }

  async function get(slug: string) {
    if (!/^[a-z][a-z0-9-]{1,49}$/.test(slug))
      throw new Error('应用 slug 应为 2–50 位小写字母、数字或连字符，以字母开头')
    const { app } = await request<{ app: OwnedApp }>(`mine/${slug}`)
    if (app?.slug !== slug || !app._id)
      throw new Error('应用信息不匹配')
    return app
  }

  return {
    get,
    async list() {
      const { items } = await request<{ items: OwnedApp[] }>('mine')
      if (!Array.isArray(items))
        throw new Error('应用列表格式异常')
      return items
    },
    async setIcon(slug: string, png: Buffer, options: { dark?: boolean, mark?: boolean, dryRun?: boolean }) {
      const app = await get(slug)
      if (!app.writeVersion || !app.name || !app.websiteUrl || !app.privacyPolicyUrl || !app.supportUrl)
        throw new Error('应用缺少版本或必填信息，请先在网页编辑器中确认')
      if (/^web-build-[a-f0-9]{32}$/.test(slug))
        throw new Error('AI 网页请在制作页管理')
      const role = options.mark ? 'mark' : 'appIcon'
      const key = options.dark ? 'darkSrc' : 'src'
      const icons = iconsOf(app)
      if (options.dark && !icons[role]?.src)
        throw new Error('请先设置对应的浅色图标')
      const plan = { slug, role, key, bytes: png.length, previous: icons[role]?.[key] ?? null }
      if (options.dryRun)
        return { ...plan, dryRun: true }

      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'icon.png')
      form.append('assetRole', options.mark ? 'mark' : 'app-icon')
      const { fileID } = await request<{ fileID: string }>('icon-assets', { method: 'POST', body: form })
      if (typeof fileID !== 'string' || !fileID.trim())
        throw new Error('未收到图标标识，未保存应用')

      // The submissions endpoint replaces the editable snapshot. Keep server-managed fields out.
      const body = {
        ...Object.fromEntries(Object.entries(app).filter(([name]) => fields.includes(name))),
        kind: app.latestSubmission?.kind || app.kind || 'first_party',
        audience: app.audience || (app.isPublic ? 'public' : 'owner'),
        iconAssets: { ...icons, [role]: { ...icons[role], [key]: fileID } },
      }
      const { app: saved } = await request<{ app: OwnedApp }>(`${encodeURIComponent(app._id)}/submissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'If-Match': `"${app.writeVersion}"` },
        body: JSON.stringify(body),
      })
      if (saved?._id !== app._id || iconsOf(saved)[role]?.[key] !== fileID)
        throw new Error('未能确认保存结果，请用 ylf app get 核对后再操作')
      return { ...plan, dryRun: false, fileID }
    },
  }
}
