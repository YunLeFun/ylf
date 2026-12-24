import { describe, expect, it } from 'vitest'
import { isValidReleasePrefix, parseClientReleaseManifest } from '../packages/types/src/client-downloads'

const sampleManifest = {
  schemaVersion: 1,
  product: 'pad',
  updatedAt: '2026-12-24T04:00:00.000Z',
  platforms: {
    macos: {
      version: '0.1.1',
      tag: 'macos-v0.1.1',
      publishedAt: '2026-12-24T04:00:00.000Z',
      prerelease: false,
      minimumVersion: 'macOS 14.0+',
      releaseUrl: 'https://github.com/YunLeFun/pad/releases/tag/macos-v0.1.1',
      checksumsUrl: 'https://dl.yunle.fun/pad/macos-v0.1.1/SHA256SUMS.txt',
      assets: [{
        id: 'macos-dmg',
        kind: 'dmg',
        arch: 'universal',
        label: '下载 macOS DMG',
        fileName: 'YunPadMac-0.1.1.dmg',
        url: 'https://dl.yunle.fun/pad/macos-v0.1.1/YunPadMac-0.1.1.dmg',
        size: 123456,
        sha256: 'a'.repeat(64),
      }],
    },
  },
}

describe('@yunlefun/types client-downloads contract', () => {
  it('validates product prefixes strictly', () => {
    expect(isValidReleasePrefix('pad')).toBe(true)
    expect(isValidReleasePrefix('saier-studio')).toBe(true)
    expect(isValidReleasePrefix('')).toBe(false)
    expect(isValidReleasePrefix('../pad')).toBe(false)
    expect(isValidReleasePrefix('Pad')).toBe(false)
  })

  it('validates canonical clients-latest.json v1 payloads', () => {
    expect(parseClientReleaseManifest(sampleManifest, 'pad')?.platforms.macos?.version).toBe('0.1.1')
    expect(parseClientReleaseManifest(sampleManifest, 'other')).toBeNull()
    expect(parseClientReleaseManifest({
      ...sampleManifest,
      platforms: {
        macos: {
          ...sampleManifest.platforms.macos,
          prerelease: true,
        },
      },
    }, 'pad')).toBeNull()
    expect(parseClientReleaseManifest({
      ...sampleManifest,
      platforms: {
        macos: {
          ...sampleManifest.platforms.macos,
          assets: [{
            ...sampleManifest.platforms.macos.assets[0],
            url: 'https://dl.yunle.fun/pad/macos-v0.1.1/../evil.dmg',
          }],
        },
      },
    }, 'pad')).toBeNull()
  })
})
