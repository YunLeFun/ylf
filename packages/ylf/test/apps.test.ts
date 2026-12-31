import { Buffer } from 'node:buffer'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import yargs from 'yargs'
import { createAppsClient } from '../src/apps/client'
import { normalizeIcon } from '../src/apps/image'
import { registerAppCommand } from '../src/cli/app'

const app = {
  _id: 'app_http',
  slug: 'http',
  name: '小云状态码',
  writeVersion: 'rev1',
  websiteUrl: 'https://http.yunle.fun',
  privacyPolicyUrl: 'https://yunle.fun/privacy',
  supportUrl: 'https://support.yunle.fun',
  tags: ['HTTP'],
  audience: 'workshop',
  ownerUid: 'ignored',
  latestSubmission: { kind: 'third_party' },
  iconAssets: { appIcon: { src: 'light', darkSrc: 'dark' }, mark: { src: 'mark' } },
}

const png = Buffer.from('png')

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('my apps', () => {
  it('lists only the authenticated owner and rejects bad slugs locally', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [app] }))
    const api = createAppsClient('example', send)
    expect(await api.list()).toEqual([app])
    expect(send).toHaveBeenCalledWith('https://api.yunle.fun/v1/apps/mine', expect.objectContaining({
      headers: { Authorization: 'Bearer example' },
      redirect: 'error',
    }))
    await expect(api.get('../admin')).rejects.toThrow('slug')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('normalizes to transparent padding and honors --dry-run from the parser', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ylf-app-'))
    try {
      const file = path.join(dir, 'icon.jpg')
      await sharp({ create: { width: 60, height: 30, channels: 3, background: 'red' } }).jpeg().toFile(file)
      const icon = sharp(await normalizeIcon(file))
      expect(await icon.metadata()).toMatchObject({ width: 1024, height: 1024, format: 'png' })
      const pixels = await icon.raw().toBuffer()
      expect(pixels[3]).toBe(0)
      expect(pixels[512 * 1024 * 4 + 3]).toBe(255)
      const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ app }))
      vi.stubGlobal('fetch', send)
      vi.stubEnv('YLF_APP_ACCESS_TOKEN', 'example')
      const print = vi.spyOn(console, 'log').mockImplementation(() => {})
      const cli = yargs([]).exitProcess(false)
      registerAppCommand(cli)
      await cli.parseAsync(['app', 'icon', 'set', 'http', file, '--mark', '--dark', '--dry-run', '--json'])
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][0]).toBe('https://api.yunle.fun/v1/apps/mine/http')
      expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ dryRun: true, role: 'mark', key: 'darkSrc' })
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('saves one variant with the original write version and editable metadata only', async () => {
    const iconAssets = { ...app.iconAssets, appIcon: { src: 'new', darkSrc: 'dark' } }
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ app }))
      .mockResolvedValueOnce(Response.json({ fileID: 'new' }))
      .mockResolvedValueOnce(Response.json({ app: { ...app, iconAssets } }))
    expect(await createAppsClient('example', send).setIcon('http', png, {})).toMatchObject({ fileID: 'new' })
    const [, [upload, request], [save, write]] = send.mock.calls
    expect(upload).toBe('https://api.yunle.fun/v1/apps/icon-assets')
    expect((request?.body as FormData).get('assetRole')).toBe('app-icon')
    expect((request?.body as FormData).get('file')).toMatchObject({ name: 'icon.png', type: 'image/png' })
    expect(save).toBe('https://api.yunle.fun/v1/apps/app_http/submissions')
    expect(write?.headers).toMatchObject({ 'If-Match': '"rev1"' })
    const body = JSON.parse(String(write?.body))
    expect(body).toMatchObject({ iconAssets, audience: 'workshop', tags: ['HTTP'], kind: 'third_party' })
    expect(body).not.toHaveProperty('ownerUid')
    expect(body).not.toHaveProperty('latestSubmission')
    expect(send).toHaveBeenCalledTimes(3)
  })

  it.each([401, 403, 404])('stops before upload on HTTP %i and hides upstream details', async (status) => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('internal', { status }))
    await expect(createAppsClient('example', send).setIcon('http', png, {})).rejects.toThrow(new RegExp(`^HTTP ${status} (?!.*internal)`))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('requires light before dark and a known version before upload', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ app: { ...app, iconAssets: {} } }))
      .mockResolvedValueOnce(Response.json({ app: { ...app, writeVersion: '' } }))
    const api = createAppsClient('example', send)
    await expect(api.setIcon('http', png, { dark: true })).rejects.toThrow('浅色')
    await expect(api.setIcon('http', png, {})).rejects.toThrow('版本')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('never retries a conflict or publishes to the market', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ app }))
      .mockResolvedValueOnce(Response.json({ fileID: 'new' }))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
    await expect(createAppsClient('example', send).setIcon('http', png, { dark: true })).rejects.toThrow('版本已变更')
    expect(send).toHaveBeenCalledTimes(3)
  })
})
