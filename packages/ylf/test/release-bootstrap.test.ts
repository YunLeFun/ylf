import type { GhCommandResult, GhRunner } from '../src/release'
import { describe, expect, it } from 'vitest'
import {
  bootstrapReleaseEnvironments,
  buildReleaseEnvironmentPlan,
  parseReleasePlatforms,
  REQUIRED_R2_SECRET_NAMES,
} from '../src/release'

describe('ylf release bootstrap', () => {
  it('builds deduplicated environment plans including apple-verify once', () => {
    const plan = buildReleaseEnvironmentPlan(parseReleasePlatforms('macos, ios, windows, android, macos'))
    expect(plan.map(item => item.name)).toEqual([
      'apple-macos',
      'apple-ios',
      'release-windows',
      'release-android',
      'apple-verify',
    ])
    expect(plan.find(item => item.name === 'release-windows')?.policies).toEqual([
      { name: 'main', type: 'branch' },
      { name: 'windows-v*', type: 'tag' },
    ])
    expect(plan.find(item => item.name === 'apple-verify')).toEqual({
      name: 'apple-verify',
      customBranchPolicies: false,
      policies: [],
    })
  })

  it('supports dry-run without calling ghRunner', async () => {
    let calls = 0
    const ghRunner: GhRunner = async () => {
      calls++
      return { ok: true, stdout: '' }
    }
    const result = await bootstrapReleaseEnvironments({
      repo: 'YunLeFun/pad',
      platforms: ['macos', 'windows'],
      prefix: 'pad',
      dryRun: true,
      ghRunner,
    })
    expect(calls).toBe(0)
    expect(result.plan.map(item => item.name)).toEqual(['apple-macos', 'release-windows', 'apple-verify'])
  })

  it('skips existing branch policies idempotently and sets RELEASE_REQUIRE_R2', async () => {
    const calls: Array<{ args: string[], stdin?: string }> = []
    const ghRunner: GhRunner = async (args, stdin): Promise<GhCommandResult> => {
      calls.push({ args, stdin })
      if (args[0] === 'api' && args[1] === 'repos/YunLeFun/pad/environments/release-windows/deployment-branch-policies') {
        return {
          ok: true,
          stdout: JSON.stringify({ branch_policies: [{ name: 'main', type: 'branch' }] }),
        }
      }
      return { ok: true, stdout: '{}' }
    }

    const result = await bootstrapReleaseEnvironments({
      repo: 'YunLeFun/pad',
      platforms: ['windows'],
      requireR2: true,
      ghRunner,
    })

    expect(result.skippedPolicies).toEqual([{ environment: 'release-windows', name: 'main', type: 'branch' }])
    expect(result.createdPolicies).toEqual([{ environment: 'release-windows', name: 'windows-v*', type: 'tag' }])
    expect(result.setVariables).toEqual(['RELEASE_REQUIRE_R2'])
    expect(calls.some(call => call.args.join(' ') === 'variable set RELEASE_REQUIRE_R2 --body true -R YunLeFun/pad')).toBe(true)
  })

  it('fails closed when --sync-r2-env is missing variables and passes secrets via stdin only', async () => {
    await expect(bootstrapReleaseEnvironments({
      repo: 'YunLeFun/pad',
      platforms: ['windows'],
      syncR2Env: true,
      env: { RELEASE_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com' },
      ghRunner: async () => ({ ok: true, stdout: '{}' }),
    })).rejects.toThrow(/Missing required R2 environment variables/)

    const secretCalls: Array<{ args: string[], stdin?: string }> = []
    const env = {
      RELEASE_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
      RELEASE_S3_BUCKET: 'yunle-releases',
      RELEASE_S3_ACCESS_KEY_ID: 'ak-test-value',
      RELEASE_S3_SECRET_ACCESS_KEY: 'sk-super-secret',
    }
    const result = await bootstrapReleaseEnvironments({
      repo: 'YunLeFun/pad',
      platforms: ['macos', 'windows'],
      syncR2Env: true,
      env,
      ghRunner: async (args, stdin) => {
        if (args[0] === 'secret')
          secretCalls.push({ args, stdin })
        if (args[0] === 'api' && !args.includes('-X'))
          return { ok: true, stdout: JSON.stringify({ branch_policies: [] }) }
        return { ok: true, stdout: '{}' }
      },
    })

    expect(result.syncedSecrets).toHaveLength(REQUIRED_R2_SECRET_NAMES.length * 2)
    expect(secretCalls.some(call => call.args.includes('apple-verify'))).toBe(false)
    for (const call of secretCalls) {
      expect(call.args.join(' ')).not.toContain('sk-super-secret')
      expect(call.args.join(' ')).not.toContain('ak-test-value')
      expect(call.stdin).toBeTruthy()
    }
  })

  it('rejects invalid repo, platform, and prefix inputs', async () => {
    await expect(bootstrapReleaseEnvironments({
      repo: 'bad-repo',
      platforms: ['windows'],
      dryRun: true,
    })).rejects.toThrow(/Invalid GitHub repository slug/)

    expect(() => parseReleasePlatforms('solaris')).toThrow(/Unsupported platform/)

    await expect(bootstrapReleaseEnvironments({
      repo: 'YunLeFun/pad',
      platforms: ['windows'],
      prefix: '../pad',
      dryRun: true,
    })).rejects.toThrow(/Invalid release prefix/)
  })
})
