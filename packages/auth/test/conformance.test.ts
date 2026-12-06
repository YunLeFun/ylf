import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  derivePkceChallenge,
  fetchUserInfo,
  isPkceVerifier,
  isSecureAuthUrl,
  normalizeIssuerUrl,
  parseAuthorizationCallback,
} from '../src'

interface ConformanceFixtures {
  version: number
  pkce: Array<{
    id: string
    appliesTo: string[]
    verifier: string
    expectedValid: boolean
    expectedChallenge?: string
  }>
  urlSecurity: Array<{
    id: string
    appliesTo: string[]
    url: string
    allowLocalhostHttp: boolean
    expectedSecure: boolean
    expectedNormalizedIssuer: string | null
  }>
  webCallbacks: Array<{
    id: string
    appliesTo: string[]
    search: string
    expected: null | {
      ok: boolean
      code?: string
      state?: string
      iss?: string
      error?: string
      errorDescription?: string
    }
  }>
  userinfo: Array<{
    id: string
    appliesTo: string[]
    allowLocalhostHttp: boolean
    payload: Record<string, unknown>
    expected: {
      ok: boolean
      reason?: string
      sub?: string
      displayName?: string | null
      avatarUrl?: string | null
    }
  }>
}

const fixturesPath = resolve(import.meta.dirname, '../../auth-conformance/fixtures.json')
const fixtures = JSON.parse(readFileSync(fixturesPath, 'utf8')) as ConformanceFixtures

describe('auth conformance fixtures (web)', () => {
  it('satisfies all PKCE vectors', async () => {
    for (const tc of fixtures.pkce.filter(item => item.appliesTo.includes('web'))) {
      expect(isPkceVerifier(tc.verifier), tc.id).toBe(tc.expectedValid)
      if (tc.expectedValid && tc.expectedChallenge) {
        await expect(derivePkceChallenge(tc.verifier), tc.id).resolves.toBe(tc.expectedChallenge)
      }
      else if (!tc.expectedValid) {
        await expect(derivePkceChallenge(tc.verifier), tc.id).rejects.toThrow()
      }
    }
  })

  it('satisfies all URL security and issuer normalization vectors', () => {
    for (const tc of fixtures.urlSecurity.filter(item => item.appliesTo.includes('web'))) {
      expect(
        isSecureAuthUrl(tc.url, { allowLocalhostHttp: tc.allowLocalhostHttp }),
        tc.id,
      ).toBe(tc.expectedSecure)

      if (tc.expectedNormalizedIssuer === null) {
        expect(
          () => normalizeIssuerUrl(tc.url, { allowLocalhostHttp: tc.allowLocalhostHttp }),
          tc.id,
        ).toThrow()
      }
      else {
        expect(
          normalizeIssuerUrl(tc.url, { allowLocalhostHttp: tc.allowLocalhostHttp }),
          tc.id,
        ).toBe(tc.expectedNormalizedIssuer)
      }
    }
  })

  it('satisfies all web callback parsing vectors', () => {
    for (const tc of fixtures.webCallbacks.filter(item => item.appliesTo.includes('web'))) {
      const actual = parseAuthorizationCallback(tc.search)
      if (tc.expected === null) {
        expect(actual, tc.id).toBeNull()
        continue
      }
      expect(actual, tc.id).not.toBeNull()
      if (tc.expected.ok) {
        expect(actual, tc.id).toEqual(tc.expected)
      }
      else {
        expect(actual?.ok, tc.id).toBe(false)
        if (actual && !actual.ok) {
          expect(actual.error, tc.id).toBe(tc.expected.error)
          if (tc.expected.errorDescription !== undefined)
            expect(actual.errorDescription, tc.id).toBe(tc.expected.errorDescription)
          if (tc.expected.state !== undefined)
            expect(actual.state, tc.id).toBe(tc.expected.state)
          if (tc.expected.iss !== undefined)
            expect(actual.iss, tc.id).toBe(tc.expected.iss)
        }
      }
    }
  })

  it('satisfies all userinfo validation vectors', async () => {
    for (const tc of fixtures.userinfo.filter(item => item.appliesTo.includes('web'))) {
      const mockFetch = async () => new Response(JSON.stringify(tc.payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })

      if (!tc.expected.ok) {
        await expect(
          fetchUserInfo('access_token_1234567890', {
            allowLocalhostHttp: tc.allowLocalhostHttp,
            fetch: mockFetch,
          }),
          tc.id,
        ).rejects.toThrow()
      }
      else {
        const info = await fetchUserInfo('access_token_1234567890', {
          allowLocalhostHttp: tc.allowLocalhostHttp,
          fetch: mockFetch,
        })
        expect(info.userId, tc.id).toBe(tc.expected.sub)
        expect(info.picture ?? null, tc.id).toBe(tc.expected.avatarUrl ?? null)
      }
    }
  })
})
