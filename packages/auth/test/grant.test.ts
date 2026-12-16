import type { AuthFetch } from '../src/client'
import { expect, it, vi } from 'vitest'
import { createServerTokenGrant } from '../src/server'

const initial = { accessToken: 'first', refreshToken: 'r1', expiresIn: 60 }
const config = { clientId: 'app', resource: 'https://api.example.com' }

function success() {
  return Response.json({ access_token: 'next', token_type: 'Bearer', refresh_token: 'r2', expires_in: 120 })
}

it('shares a refresh within a session and rotates credentials', async () => {
  let time = 0
  const fetch = vi.fn<AuthFetch>(async () => success())
  const grant = createServerTokenGrant(initial, { ...config, fetch, now: () => time })
  expect(await Promise.all([grant.getAccessToken(), grant.getAccessToken()])).toEqual(['next', 'next'])
  expect(await grant.getAccessToken()).toBe('next')
  expect(fetch).toHaveBeenCalledTimes(1)
  time = 60_000
  await grant.getAccessToken()
  expect(fetch.mock.calls.map(([, init]) => new URLSearchParams(String(init?.body)).get('refresh_token'))).toEqual(['r1', 'r2'])
})

it('does not restore credentials after logout or clear another session', async () => {
  const options = { ...config, fetch: async () => success() }
  const grant = createServerTokenGrant(initial, options)
  const other = createServerTokenGrant(initial, options)
  const pending = grant.getAccessToken()
  grant.clear()
  expect(await pending).toBeNull()
  expect(await grant.getAccessToken()).toBeNull()
  expect(await other.getAccessToken()).toBe('next')
})

it('reports revocation to the session owner and drops both tokens', async () => {
  const fetch = vi.fn(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }))
  const grant = createServerTokenGrant(initial, { ...config, fetch })
  await expect(grant.getAccessToken()).rejects.toMatchObject({ code: 'invalid_grant' })
  expect(await grant.getAccessToken()).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('only falls back to an unexpired token during a transient failure', async () => {
  let time = 0
  const fetch = async () => Response.json({ error: 'unavailable' }, { status: 503 })
  const grant = createServerTokenGrant(initial, { ...config, fetch, now: () => time })
  expect(await grant.getAccessToken()).toBe('first')
  time = 60_000
  await expect(grant.getAccessToken()).rejects.toMatchObject({ statusCode: 503 })
})

it('uses seconds for the default TTL without a refresh token', async () => {
  let time = 0
  const grant = createServerTokenGrant({ accessToken: 'opaque' }, { ...config, now: () => time })
  expect(await grant.getAccessToken()).toBe('opaque')
  time = 3_600_000
  expect(await grant.getAccessToken()).toBeNull()
})

it('never substitutes a default lifetime for an explicitly expired token', async () => {
  const grant = createServerTokenGrant({ accessToken: 'old', expiresIn: 0 }, config)
  expect(await grant.getAccessToken()).toBeNull()
})
