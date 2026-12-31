import type { AuthTokenStore } from '../src/auth'
import { afterEach, expect, it, vi } from 'vitest'
import { login } from '../src/apps/login'
import { createAuthTokenStore } from '../src/auth'

afterEach(() => vi.unstubAllGlobals())

it('keeps the apps login separate from the Pages account', async () => {
  const admin = await createAuthTokenStore({ platform: 'win32' })
  const apps = await createAuthTokenStore({ platform: 'win32', account: 'apps' })
  expect(apps.location).not.toBe(admin.location)
})

it('uses the dedicated native client, ignores unrelated callbacks and saves a short-lived session', async () => {
  const store: AuthTokenStore = {
    kind: 'file',
    location: 'mock',
    load: async () => null,
    clear: vi.fn(),
    save: vi.fn(),
  }
  const local = globalThis.fetch
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    access_token: 'example',
    token_type: 'Bearer',
    expires_in: 3600,
  }))
  vi.stubGlobal('fetch', send)
  let ready!: (url: string) => void
  const started = new Promise<string>((resolve) => {
    ready = resolve
  })
  const done = login(store, ready)
  const url = new URL(await Promise.race([started, done.then(() => '')]))
  const query = url.searchParams
  expect(query.get('client_id')).toBe('ylf-apps-cli')
  expect(query.get('resource')).toBe('https://api.yunle.fun')
  expect(query.get('code_challenge_method')).toBe('S256')
  const callback = query.get('redirect_uri')
  expect(callback).toBe('http://127.0.0.1:43822/oauth/callback')
  expect((await local(`${callback}?state=other&code=ignored`)).status).toBe(400)
  expect(send).not.toHaveBeenCalled()
  await local(`${callback}?state=${query.get('state')}&code=test`)
  await done
  expect(send).toHaveBeenCalledTimes(1)
  expect(store.save).toHaveBeenCalledWith(expect.objectContaining({
    apiBaseUrl: 'https://api.yunle.fun',
    accessToken: 'example',
    refreshToken: '',
  }))
}, 30000)
