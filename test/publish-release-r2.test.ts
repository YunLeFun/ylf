import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CasConflictError,
  generateReleaseManifests,
  ImmutabilityError,
  IMMUTABLE_CACHE_CONTROL,
  POINTER_CACHE_CONTROL,
  publishGitHubRelease,
  publishReleaseToS3,
  validatePlatformRelease,
  validateR2Config,
} from '../.github/actions/publish-release-r2/publish-release-r2.mjs'

const envOf = (values: Record<string, string | undefined>) => values as unknown as NodeJS.ProcessEnv
const fetchOf = (fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) => fn as unknown as typeof fetch

interface StoredObject {
  body: Buffer
  contentType: string
  cacheControl: string
  etag: string | null
}

function createMemoryS3() {
  const objects = new Map<string, StoredObject>()
  const puts: Array<{
    key: string
    cacheControl: string
    contentType: string
    ifMatch?: string
    ifNoneMatch?: string
  }> = []
  let seq = 0
  let forceConflictCount = 0
  let onBeforePut: ((key: string, attempt: number) => Promise<void> | void) | null = null
  let putAttempt = 0
  const omitEtagKeys = new Set<string>()

  const nextEtag = () => {
    seq += 1
    return `"etag-${seq}"`
  }

  return {
    objects,
    puts,
    setForceConflictCount(count: number) {
      forceConflictCount = count
    },
    setOnBeforePut(fn: typeof onBeforePut) {
      onBeforePut = fn
    },
    setOmitEtag(key: string) {
      omitEtagKeys.add(key)
    },
    adapter: {
      async headObject(key: string) {
        const obj = objects.get(key)
        if (!obj)
          return null
        return { key, etag: obj.etag, contentLength: obj.body.length }
      },
      async getObjectSha256(key: string) {
        const obj = objects.get(key)
        if (!obj)
          return null
        return createHash('sha256').update(obj.body).digest('hex')
      },
      async getObjectWithEtag(key: string) {
        const obj = objects.get(key)
        if (!obj)
          return null
        return { body: obj.body.toString('utf8'), etag: omitEtagKeys.has(key) ? null : obj.etag }
      },
      async putObject(params: {
        key: string
        filePath?: string
        body?: string | Uint8Array
        contentType: string
        cacheControl: string
        ifMatch?: string
        ifNoneMatch?: string
      }) {
        putAttempt += 1
        if (onBeforePut)
          await onBeforePut(params.key, putAttempt)
        if (forceConflictCount > 0 && params.key.endsWith('clients-latest.json')) {
          forceConflictCount -= 1
          throw new CasConflictError(`412 PreconditionFailed for ${params.key}`)
        }
        const existing = objects.get(params.key)
        if (params.ifNoneMatch === '*' && existing)
          throw new CasConflictError(`412 PreconditionFailed for ${params.key}`)
        if (params.ifMatch !== undefined && existing?.etag !== params.ifMatch)
          throw new CasConflictError(`412 ETag mismatch for ${params.key}`)

        const data = params.filePath
          ? await readFile(params.filePath)
          : Buffer.from(params.body ?? '')

        objects.set(params.key, {
          body: data,
          contentType: params.contentType,
          cacheControl: params.cacheControl,
          etag: nextEtag(),
        })
        puts.push({
          key: params.key,
          cacheControl: params.cacheControl,
          contentType: params.contentType,
          ifMatch: params.ifMatch,
          ifNoneMatch: params.ifNoneMatch,
        })
      },
    },
  }
}

function createHeadFetch(
  memoryS3: ReturnType<typeof createMemoryS3>,
  options: { overrideStatus?: (url: string) => number | undefined } = {},
) {
  const calls: Array<{ url: string, acceptEncoding: string | null }> = []
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    calls.push({ url, acceptEncoding: headers.get('accept-encoding') })
    const forced = options.overrideStatus?.(url)
    if (forced)
      return new Response(null, { status: forced })
    const key = new URL(url).pathname.replace(/^\/+/, '')
    const obj = memoryS3.objects.get(key)
    if (!obj)
      return new Response(null, { status: 404 })
    return new Response(null, {
      status: 200,
      headers: { 'content-length': String(obj.body.length) },
    })
  }
  return { calls, fetchImpl: fetchOf(fetchImpl) }
}

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeFixture({
  product = 'pad',
  platform,
  tag,
  versionCode,
  files,
  publishedAt = '2026-12-24T04:00:00.000Z',
}: {
  product?: string
  platform: 'macos' | 'windows' | 'android' | 'linux'
  tag: string
  versionCode?: number
  files: Array<{ id: string, kind: string, arch: string, label: string, fileName: string, content: string }>
  publishedAt?: string
}) {
  const root = await mkdtemp(join(tmpdir(), 'ylf-release-r2-'))
  tempDirs.push(root)
  const assetsDir = join(root, 'assets')
  const r2MetaDir = join(root, 'r2-meta')
  await mkdir(assetsDir, { recursive: true })
  for (const file of files)
    await writeFile(join(assetsDir, file.fileName), file.content, 'utf8')

  const generated = await generateReleaseManifests({
    product,
    platform,
    tag,
    versionCode,
    repo: 'YunLeFun/pad',
    assetsDir,
    r2MetaDir,
    publishedAt,
    minimumVersion: platform === 'macos' ? 'macOS 14.0+' : undefined,
    assetsSpec: files.map(({ content: _c, ...spec }) => spec),
  })
  return { root, assetsDir, r2MetaDir, generated }
}

describe('publish-release-r2', () => {
  it('generates dual R2 and GitHub disaster-recovery manifests with exact URLs', async () => {
    const fx = await makeFixture({
      platform: 'macos',
      tag: 'macos-v0.1.1',
      files: [
        { id: 'macos-dmg', kind: 'dmg', arch: 'universal', label: '下载 DMG', fileName: 'YunPadMac-0.1.1.dmg', content: 'dmg-bytes' },
      ],
    })
    expect(fx.generated.r2Snapshot.release.assets[0].url).toBe('https://dl.yunle.fun/pad/macos-v0.1.1/YunPadMac-0.1.1.dmg')
    expect(fx.generated.r2Snapshot.release.checksumsUrl).toBe('https://dl.yunle.fun/pad/macos-v0.1.1/SHA256SUMS.txt')
    expect(fx.generated.githubManifest.release.assets[0].url).toBe('https://github.com/YunLeFun/pad/releases/download/macos-v0.1.1/YunPadMac-0.1.1.dmg')
    expect(fx.generated.githubManifest.release.checksumsUrl).toBe('https://github.com/YunLeFun/pad/releases/download/macos-v0.1.1/SHA256SUMS.txt')
  })

  it('rejects invalid URLs, path traversal, prerelease != false, duplicate IDs, and missing Android versionCode', () => {
    const base = {
      version: '0.1.1',
      tag: 'macos-v0.1.1',
      publishedAt: '2026-12-24T04:00:00.000Z',
      prerelease: false,
      checksumsUrl: 'https://dl.yunle.fun/pad/macos-v0.1.1/SHA256SUMS.txt',
      assets: [{
        id: 'dmg-1',
        kind: 'dmg',
        arch: 'universal',
        label: 'DMG',
        fileName: 'App.dmg',
        url: 'https://dl.yunle.fun/pad/macos-v0.1.1/App.dmg',
        size: 10,
        sha256: 'a'.repeat(64),
      }],
    }
    expect(() => validatePlatformRelease(base, { product: 'pad', platform: 'macos' })).not.toThrow()
    expect(() => validatePlatformRelease({ ...base, prerelease: undefined }, { product: 'pad', platform: 'macos' })).toThrow(/prerelease/)
    expect(() => validatePlatformRelease({
      ...base,
      assets: [{ ...base.assets[0], fileName: '../App.dmg' }],
    }, { product: 'pad', platform: 'macos' })).toThrow(/fileName/)
    expect(() => validatePlatformRelease({
      ...base,
      assets: [{ ...base.assets[0], url: 'https://dl.yunle.fun/other/macos-v0.1.1/App.dmg' }],
    }, { product: 'pad', platform: 'macos' })).toThrow(/URL mismatch/)
    expect(() => validatePlatformRelease({
      ...base,
      assets: [base.assets[0], base.assets[0]],
    }, { product: 'pad', platform: 'macos' })).toThrow(/Duplicate asset id/)
    expect(() => validatePlatformRelease({
      ...base,
      tag: 'android-v0.1.1',
      checksumsUrl: 'https://dl.yunle.fun/pad/android-v0.1.1/SHA256SUMS.txt',
      assets: [{
        ...base.assets[0],
        kind: 'apk',
        url: 'https://dl.yunle.fun/pad/android-v0.1.1/App.dmg',
      }],
    }, { product: 'pad', platform: 'android' })).toThrow(/versionCode/)
  })

  it('merges concurrent macOS and Windows promotions into clients-latest.json without clobbering', async () => {
    const memory = createMemoryS3()
    const head = createHeadFetch(memory)
    const mac = await makeFixture({
      platform: 'macos',
      tag: 'macos-v0.1.1',
      files: [{ id: 'mac-dmg', kind: 'dmg', arch: 'universal', label: 'DMG', fileName: 'YunPadMac-0.1.1.dmg', content: 'mac-v1' }],
    })
    const win = await makeFixture({
      platform: 'windows',
      tag: 'windows-v0.2.0',
      files: [
        { id: 'win-x64', kind: 'portable', arch: 'x64', label: 'x64', fileName: 'YunPadWin-amd64.exe', content: 'win-x64' },
        { id: 'win-arm64', kind: 'portable', arch: 'arm64', label: 'ARM64', fileName: 'YunPadWin-arm64.exe', content: 'win-arm64' },
      ],
    })

    const r1 = await publishReleaseToS3({
      product: 'pad',
      platform: 'macos',
      tag: 'macos-v0.1.1',
      assetsDir: mac.assetsDir,
      manifestPath: mac.generated.r2SnapshotPath!,
      checksumsPath: mac.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })
    expect(r1.promoted).toBe(true)
    expect(r1.reason).toBe('initialized')
    expect(head.calls.every(c => c.acceptEncoding === 'identity')).toBe(true)

    // Inject 2 CAS conflicts before Windows succeeds
    memory.setForceConflictCount(2)
    const r2 = await publishReleaseToS3({
      product: 'pad',
      platform: 'windows',
      tag: 'windows-v0.2.0',
      assetsDir: win.assetsDir,
      manifestPath: win.generated.r2SnapshotPath!,
      checksumsPath: win.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })
    expect(r2.promoted).toBe(true)
    expect(r2.reason).toBe('added-platform')
    expect(r2.attempts).toBe(3)

    const pointer = JSON.parse(memory.objects.get('pad/clients-latest.json')!.body.toString('utf8'))
    expect(Object.keys(pointer.platforms).sort()).toEqual(['macos', 'windows'])
    expect(pointer.platforms.macos.tag).toBe('macos-v0.1.1')
    expect(pointer.platforms.windows.assets).toHaveLength(2)

    const macPut = memory.puts.find(p => p.key === 'pad/macos-v0.1.1/YunPadMac-0.1.1.dmg')!
    expect(macPut.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL)
    expect(macPut.ifNoneMatch).toBe('*')
    const pointerPut = memory.puts.filter(p => p.key === 'pad/clients-latest.json').at(-1)!
    expect(pointerPut.cacheControl).toBe(POINTER_CACHE_CONTROL)
  })

  it('throws CasConflictError after exhausting 5 CAS attempts', async () => {
    const memory = createMemoryS3()
    const head = createHeadFetch(memory)
    const fx = await makeFixture({
      platform: 'linux',
      tag: 'linux-v1.0.0',
      files: [{ id: 'linux-deb', kind: 'deb', arch: 'x64', label: 'DEB', fileName: 'app.deb', content: 'deb' }],
    })
    memory.setForceConflictCount(10)
    await expect(publishReleaseToS3({
      product: 'pad',
      platform: 'linux',
      tag: 'linux-v1.0.0',
      assetsDir: fx.assetsDir,
      manifestPath: fx.generated.r2SnapshotPath!,
      checksumsPath: fx.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })).rejects.toBeInstanceOf(CasConflictError)
  })

  it('reconciles concurrent immutable artifact creation race and rejects differing bytes', async () => {
    const memory = createMemoryS3()
    const head = createHeadFetch(memory)
    const fx = await makeFixture({
      platform: 'macos',
      tag: 'macos-v0.1.1',
      files: [{ id: 'mac-dmg', kind: 'dmg', arch: 'universal', label: 'DMG', fileName: 'YunPadMac-0.1.1.dmg', content: 'same-bytes' }],
    })
    // Simulate another worker creating the exact same object right before putObject
    memory.setOnBeforePut((key) => {
      if (key === 'pad/macos-v0.1.1/YunPadMac-0.1.1.dmg' && !memory.objects.has(key)) {
        memory.objects.set(key, {
          body: Buffer.from('same-bytes'),
          contentType: 'application/x-apple-diskimage',
          cacheControl: IMMUTABLE_CACHE_CONTROL,
          etag: `"${createHash('md5').update('same-bytes').digest('hex')}"`,
        })
      }
    })
    const ok = await publishReleaseToS3({
      product: 'pad',
      platform: 'macos',
      tag: 'macos-v0.1.1',
      assetsDir: fx.assetsDir,
      manifestPath: fx.generated.r2SnapshotPath!,
      checksumsPath: fx.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })
    expect(ok.promoted).toBe(true)
    expect(ok.skippedKeys).toContain('pad/macos-v0.1.1/YunPadMac-0.1.1.dmg')

    // Now simulate conflicting bytes
    const fxDiff = await makeFixture({
      platform: 'macos',
      tag: 'macos-v0.1.2',
      files: [{ id: 'mac-dmg', kind: 'dmg', arch: 'universal', label: 'DMG', fileName: 'YunPadMac-0.1.2.dmg', content: 'local-bytes' }],
    })
    memory.objects.set('pad/macos-v0.1.2/YunPadMac-0.1.2.dmg', {
      body: Buffer.from('tampered-xx'),
      contentType: 'application/x-apple-diskimage',
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      etag: `"${createHash('md5').update('tampered-xx').digest('hex')}"`,
    })
    await expect(publishReleaseToS3({
      product: 'pad',
      platform: 'macos',
      tag: 'macos-v0.1.2',
      assetsDir: fxDiff.assetsDir,
      manifestPath: fxDiff.generated.r2SnapshotPath!,
      checksumsPath: fxDiff.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })).rejects.toBeInstanceOf(ImmutabilityError)
  })

  it('supports timestamp-independent idempotent retries, refuses downgrades, and rejects bad pointers/HEAD failures', async () => {
    const memory = createMemoryS3()
    const head = createHeadFetch(memory)
    const v2 = await makeFixture({
      platform: 'android',
      tag: 'android-v0.2.0',
      versionCode: 2,
      publishedAt: '2026-12-24T04:00:00.000Z',
      files: [{ id: 'android-apk', kind: 'apk', arch: 'universal', label: 'APK', fileName: 'pad.apk', content: 'apk-v2' }],
    })
    const v2Retry = await makeFixture({
      platform: 'android',
      tag: 'android-v0.2.0',
      versionCode: 2,
      publishedAt: '2026-12-24T09:00:00.000Z',
      files: [{ id: 'android-apk', kind: 'apk', arch: 'universal', label: 'APK', fileName: 'pad.apk', content: 'apk-v2' }],
    })
    const v1 = await makeFixture({
      platform: 'android',
      tag: 'android-v0.1.0',
      versionCode: 1,
      files: [{ id: 'android-apk', kind: 'apk', arch: 'universal', label: 'APK', fileName: 'pad.apk', content: 'apk-v1' }],
    })
    const v3BadCode = await makeFixture({
      platform: 'android',
      tag: 'android-v0.3.0',
      versionCode: 2,
      files: [{ id: 'android-apk', kind: 'apk', arch: 'universal', label: 'APK', fileName: 'pad.apk', content: 'apk-v3' }],
    })

    await publishReleaseToS3({
      product: 'pad',
      platform: 'android',
      tag: 'android-v0.2.0',
      assetsDir: v2.assetsDir,
      manifestPath: v2.generated.r2SnapshotPath!,
      checksumsPath: v2.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })

    const retryRes = await publishReleaseToS3({
      product: 'pad',
      platform: 'android',
      tag: 'android-v0.2.0',
      assetsDir: v2Retry.assetsDir,
      manifestPath: v2Retry.generated.r2SnapshotPath!,
      checksumsPath: v2Retry.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })
    expect(retryRes.promoted).toBe(false)
    expect(retryRes.reason).toBe('already-current')

    const downgrade = await publishReleaseToS3({
      product: 'pad',
      platform: 'android',
      tag: 'android-v0.1.0',
      assetsDir: v1.assetsDir,
      manifestPath: v1.generated.r2SnapshotPath!,
      checksumsPath: v1.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })
    expect(downgrade.promoted).toBe(false)
    expect(downgrade.reason).toBe('stale-version')

    await expect(publishReleaseToS3({
      product: 'pad',
      platform: 'android',
      tag: 'android-v0.3.0',
      assetsDir: v3BadCode.assetsDir,
      manifestPath: v3BadCode.generated.r2SnapshotPath!,
      checksumsPath: v3BadCode.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })).rejects.toBeInstanceOf(ImmutabilityError)

    // Missing ETag must fail
    memory.setOmitEtag('pad/clients-latest.json')
    const v4 = await makeFixture({
      platform: 'android',
      tag: 'android-v0.4.0',
      versionCode: 4,
      files: [{ id: 'android-apk', kind: 'apk', arch: 'universal', label: 'APK', fileName: 'pad.apk', content: 'apk-v4' }],
    })
    await expect(publishReleaseToS3({
      product: 'pad',
      platform: 'android',
      tag: 'android-v0.4.0',
      assetsDir: v4.assetsDir,
      manifestPath: v4.generated.r2SnapshotPath!,
      checksumsPath: v4.generated.r2ChecksumsPath!,
      s3: memory.adapter,
      fetchImpl: head.fetchImpl,
      verifyDelayMs: 0,
    })).rejects.toThrow(/Missing ETag/)

    // Failed HEAD verification aborts before touching pointer
    const freshMem = createMemoryS3()
    const badHead = createHeadFetch(freshMem, { overrideStatus: () => 500 })
    await expect(publishReleaseToS3({
      product: 'pad',
      platform: 'android',
      tag: 'android-v0.4.0',
      assetsDir: v4.assetsDir,
      manifestPath: v4.generated.r2SnapshotPath!,
      checksumsPath: v4.generated.r2ChecksumsPath!,
      s3: freshMem.adapter,
      fetchImpl: badHead.fetchImpl,
      maxVerifyAttempts: 2,
      verifyDelayMs: 0,
    })).rejects.toThrow(/HTTP 500/)
    expect(freshMem.objects.has('pad/clients-latest.json')).toBe(false)
  })

  it('validates R2 config and refuses silent fallback when pointer is already live', async () => {
    const res = await validateR2Config({
      product: 'pad',
      platform: 'macos',
      tag: 'macos-v0.1.1',
      env: envOf({}),
      fetchImpl: fetchOf(async () => new Response(null, { status: 404 })),
    })
    expect(res.r2Enabled).toBe(false)

    await expect(validateR2Config({
      product: 'pad',
      platform: 'macos',
      tag: 'macos-v0.1.1',
      env: envOf({}),
      fetchImpl: fetchOf(async () => new Response(null, { status: 200 })),
    })).rejects.toThrow(/already live/)
  })

  it('creates, idempotently skips matching assets, and refuses conflicting overwrites in publishGitHubRelease', async () => {
    const fx = await makeFixture({
      platform: 'windows',
      tag: 'windows-v0.1.2',
      files: [{ id: 'win-x64', kind: 'portable', arch: 'x64', label: 'x64', fileName: 'YunPadWin-amd64.exe', content: 'win-bytes' }],
    })
    const calls: string[][] = []
    const createRes = await publishGitHubRelease({
      product: 'pad',
      platform: 'windows',
      tag: 'windows-v0.1.2',
      repo: 'YunLeFun/pad',
      title: 'YunPad Windows v0.1.2',
      notes: 'notes',
      assetsDir: fx.assetsDir,
      githubManifestPath: fx.generated.githubManifestPath,
      ghRunner: async (args: string[]) => {
        calls.push(args)
        if (args[1] === 'view')
          return { ok: false, message: 'release not found' }
        return { ok: true, stdout: '' }
      },
    })
    expect(createRes.created).toBe(true)
    expect(createRes.uploaded).toEqual(['YunPadWin-amd64.exe', 'SHA256SUMS.txt', 'clients-windows-github.json'])
    expect(calls[1]?.[1]).toBe('create')

    // Existing release with matching exe uploads only missing metadata files
    const uploadCalls: string[][] = []
    const partialRes = await publishGitHubRelease({
      product: 'pad',
      platform: 'windows',
      tag: 'windows-v0.1.2',
      repo: 'YunLeFun/pad',
      assetsDir: fx.assetsDir,
      githubManifestPath: fx.generated.githubManifestPath,
      ghRunner: async (args: string[]) => {
        uploadCalls.push(args)
        if (args[1] === 'view')
          return { ok: true, stdout: JSON.stringify({ assets: [{ name: 'YunPadWin-amd64.exe', size: 9 }] }) }
        return { ok: true, stdout: '' }
      },
    })
    expect(partialRes.created).toBe(false)
    expect(partialRes.skipped).toEqual(['YunPadWin-amd64.exe'])
    expect(partialRes.uploaded).toEqual(['SHA256SUMS.txt', 'clients-windows-github.json'])
    expect(uploadCalls[1]?.[1]).toBe('upload')

    // Conflicting existing asset size must refuse overwrite
    await expect(publishGitHubRelease({
      product: 'pad',
      platform: 'windows',
      tag: 'windows-v0.1.2',
      repo: 'YunLeFun/pad',
      assetsDir: fx.assetsDir,
      githubManifestPath: fx.generated.githubManifestPath,
      ghRunner: async () => ({
        ok: true,
        stdout: JSON.stringify({ assets: [{ name: 'YunPadWin-amd64.exe', size: 999 }] }),
      }),
    })).rejects.toBeInstanceOf(ImmutabilityError)
  })
})
