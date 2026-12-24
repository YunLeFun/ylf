import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildChangelogHeading,
  mergeAppleBullets,
  prepareRelease,
  readAndroidVersion,
  readAppleProjectVersion,
  upsertChangelogSection,
} from '../.github/actions/release-notes/prepare-release.mjs'
import {
  filterBulletsForPlatform,
  findMatchingChangelogSection,
  formatCommitSubjectToBullet,
  loadReleaseNotesConfig,
  mergeReleaseBody,
  parseChangelogSections,
  resolveReleaseNotes,
  truncateToMaxLength,
  upsertManagedBlock,
  writeGithubOutput,
} from '../.github/actions/release-notes/release-notes.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const actionScriptPath = path.resolve(__dirname, '../.github/actions/release-notes/release-notes.mjs')

const tempDirs: string[] = []

async function createTempDir(prefix = 'ylf-release-notes-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runGit(args: string[], cwd: string) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: [
      'ignore',
      'pipe',
      'pipe',
    ],
  }).trim()
}

async function initTempGitRepo() {
  const repoDir = await createTempDir('ylf-rn-repo-')
  runGit([
    'init',
    '-b',
    'main',
  ], repoDir)
  runGit([
    'config',
    'user.name',
    'Test User',
  ], repoDir)
  runGit([
    'config',
    'user.email',
    'test@example.com',
  ], repoDir)
  return repoDir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, {
        recursive: true,
        force: true,
      })
    }
  }
})

describe('release-notes action', () => {
  it('parses CHANGELOG sections, strips HTML comments, and isolates cross-platform unreleased headings', () => {
    const markdown = [
      '# 更新日志',
      '',
      '<!-- [Android] [iOS] [macOS] [Apple] [Windows] [Web] -->',
      '',
      '## 未发布 · iOS 1.0 (27) 与 macOS 1.0 (7)',
      '',
      '- [iOS] 修复灵动岛布局裁切',
      '- [macOS] 修复三栏编译超时',
      '- [Apple] 同步微软重导时间戳',
      '- [Android] 不应出现在 Apple 日志里',
      '- 通用优化',
      '',
      '## Android v0.1.8 (2026-12-24)',
      '',
      '- 优化桌面小组件刷新',
      '',
    ].join('\n')

    const sections = parseChangelogSections(markdown)
    expect(sections).toHaveLength(2)

    const iosMatch = findMatchingChangelogSection(sections, {
      platform: 'ios',
      version: '1.0',
      build: '27',
    })
    expect(iosMatch?.source).toBe('changelog-version')
    expect(filterBulletsForPlatform(iosMatch!.section.bullets, 'ios')).toEqual([
      '修复灵动岛布局裁切',
      '同步微软重导时间戳',
      '通用优化',
    ])

    const macMatch = findMatchingChangelogSection(sections, {
      platform: 'macos',
      version: '1.0',
      build: '7',
    })
    expect(macMatch?.source).toBe('changelog-version')
    expect(filterBulletsForPlatform(macMatch!.section.bullets, 'macos')).toEqual([
      '修复三栏编译超时',
      '同步微软重导时间戳',
      '通用优化',
    ])

    const windowsMatch = findMatchingChangelogSection(sections, {
      platform: 'windows',
      tag: 'windows-v0.3.6',
      version: '0.3.6.0',
    })
    expect(windowsMatch).toBeNull()

    const androidMatch = findMatchingChangelogSection(sections, {
      platform: 'android',
      tag: 'v0.1.8',
    })
    expect(androidMatch?.source).toBe('changelog-version')
    expect(filterBulletsForPlatform(androidMatch!.section.bullets, 'android')).toEqual(['优化桌面小组件刷新'])
  })

  it('filters conventional commit subjects and ignores chore/ci/merge noise', () => {
    expect(formatCommitSubjectToBullet('feat(web): 支持批量导入')).toBe('支持批量导入')
    expect(formatCommitSubjectToBullet('fix!: 修复启动崩溃')).toBe('修复启动崩溃')
    expect(formatCommitSubjectToBullet('perf: 减少重渲染')).toBe('减少重渲染')
    expect(formatCommitSubjectToBullet('chore: bump deps')).toBeNull()
    expect(formatCommitSubjectToBullet('ci(apple): update workflow')).toBeNull()
    expect(formatCommitSubjectToBullet('Merge pull request #12')).toBeNull()
  })

  it('supports override notes and line-safe max-length truncation', () => {
    const overridden = resolveReleaseNotes({
      platform: 'ios',
      overrideNotes: '  手动指定的发布说明  ',
    })
    expect(overridden.source).toBe('override')
    expect(overridden.text).toBe('手动指定的发布说明')

    const longText = Array.from({ length: 10 }, (_, idx) => `- 更新条目 ${idx + 1}：说明文本内容`).join('\n')
    const truncated = truncateToMaxLength(longText, 60)
    expect(truncated.length).toBeLessThanOrEqual(60)
    expect(truncated.endsWith('\n- …')).toBe(true)

    const shortText = '简短说明'
    expect(truncateToMaxLength(shortText, 60)).toBe(shortText)
  })

  it('loads custom .github/release-notes.json config overrides', async () => {
    const dir = await createTempDir()
    await mkdir(path.join(dir, '.github'), { recursive: true })
    await writeFile(
      path.join(dir, '.github', 'release-notes.json'),
      JSON.stringify({
        changelog: 'docs/CHANGELOG.md',
        fallbackBullet: 'Routine maintenance.',
        platforms: {
          android: {
            paths: ['packages/android-app'],
            tagGlobs: ['android-v*'],
            tagRegex: '^android-v(\\d+\\.\\d+\\.\\d+)$',
          },
        },
      }),
      'utf8',
    )

    const config = loadReleaseNotesConfig(dir)
    expect(config.changelog).toBe('docs/CHANGELOG.md')
    expect(config.fallbackBullet).toBe('Routine maintenance.')
    expect(config.platforms.android.paths).toEqual(['packages/android-app'])
    expect(config.platforms.android.tagGlobs).toEqual(['android-v*'])
    expect(config.platforms.android.tagRegex.test('android-v1.2.3')).toBe(true)
    expect(config.platforms.windows.paths).toEqual(['apps/windows'])
  })

  it('merges managed blocks idempotently and handles merge-body CLI', async () => {
    const initial = mergeReleaseBody({
      existingBody: '人工备注',
      prependBlocks: [{ marker: 'android-changelog', content: '### 更新内容\n\n- 旧条目' }],
      appendBlocks: [{ marker: 'android-assets', content: '下载链接 v1' }],
    })
    expect(initial).toContain('<!-- android-changelog:start -->')
    expect(initial).toContain('人工备注')
    expect(initial).toContain('<!-- android-assets:end -->')
    expect(initial.indexOf('android-changelog')).toBeLessThan(initial.indexOf('人工备注'))
    expect(initial.indexOf('人工备注')).toBeLessThan(initial.indexOf('android-assets'))

    const updated = upsertManagedBlock(initial, 'android-changelog', '### 更新内容\n\n- 新条目', 'prepend')
    expect(updated).toContain('- 新条目')
    expect(updated).not.toContain('- 旧条目')
    expect(updated).toContain('人工备注')

    const dir = await createTempDir()
    const changelogFile = path.join(dir, 'changelog.md')
    const assetsFile = path.join(dir, 'assets.md')
    const existingFile = path.join(dir, 'existing.md')
    const outputFile = path.join(dir, 'out.md')

    await writeFile(changelogFile, '### 更新内容\n\n- 修复同步', 'utf8')
    await writeFile(assetsFile, '下载提示', 'utf8')
    await writeFile(existingFile, '人工补充', 'utf8')

    execFileSync(process.execPath, [
      actionScriptPath,
      'merge-body',
      '--existing-file',
      existingFile,
      '--prepend-block',
      `android-changelog=${changelogFile}`,
      '--append-block',
      `android-assets=${assetsFile}`,
      '--output',
      outputFile,
    ])

    const output = await readFile(outputFile, 'utf8')
    expect(output).toContain('<!-- android-changelog:start -->\n### 更新内容\n\n- 修复同步\n<!-- android-changelog:end -->')
    expect(output).toContain('人工补充')
    expect(output).toContain('<!-- android-assets:start -->\n下载提示\n<!-- android-assets:end -->')
  })

  it('writes multiline notes, source, and prev_tag via writeGithubOutput', async () => {
    const dir = await createTempDir()
    const outFile = path.join(dir, 'github_output')
    await writeFile(outFile, '', 'utf8')

    writeGithubOutput(outFile, {
      text: '### 更新内容\n\n- 第一条\n- 第二条',
      source: 'git-log',
      prevTag: 'v0.1.7',
    })

    const raw = await readFile(outFile, 'utf8')
    const match = /^notes<<([0-9a-f]+)\n([\s\S]*?)\n\1\nsource=git-log\nprev_tag=v0\.1\.7\n$/.exec(raw)
    expect(match).not.toBeNull()
    expect(match![2]).toBe('### 更新内容\n\n- 第一条\n- 第二条')
  })

  it('falls back to path-scoped git log since previous platform tag', async () => {
    const repoDir = await initTempGitRepo()
    await mkdir(path.join(repoDir, 'apps/android'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/web'), { recursive: true })

    await writeFile(path.join(repoDir, 'apps/android/a.txt'), 'v1', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(android): 初始版本',
    ], repoDir)
    runGit([
      'tag',
      'v0.1.0',
    ], repoDir)

    await writeFile(path.join(repoDir, 'apps/android/a.txt'), 'v2', 'utf8')
    await writeFile(path.join(repoDir, 'apps/web/w.txt'), 'w1', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'fix(android): 修复离线去重',
    ], repoDir)

    await writeFile(path.join(repoDir, 'apps/web/w.txt'), 'w2', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(web): 仅 Web 变更',
    ], repoDir)

    const resolved = resolveReleaseNotes({
      platform: 'android',
      tag: 'v0.1.1',
      format: 'markdown',
      cwd: repoDir,
    })
    expect(resolved.source).toBe('git-log')
    expect(resolved.prevTag).toBe('v0.1.0')
    expect(resolved.bullets).toEqual(['修复离线去重'])
    expect(resolved.text).toBe('### 更新内容\n\n- 修复离线去重')
  })

  it('prepares releases idempotently for Android and updates all Apple targets', async () => {
    const repoDir = await initTempGitRepo()
    await mkdir(path.join(repoDir, 'apps/android/app'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/ios'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/macos'), { recursive: true })
    await mkdir(path.join(repoDir, 'docs'), { recursive: true })

    await writeFile(
      path.join(repoDir, 'apps/android/app/build.gradle.kts'),
      'android {\n  defaultConfig {\n    versionCode = 8\n    versionName = "0.1.7"\n  }\n}\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'apps/ios/project.yml'),
      [
        'targets:',
        '  App:',
        '    settings:',
        '      MARKETING_VERSION: 1.0',
        '      CURRENT_PROJECT_VERSION: 27',
        '  Widget:',
        '    settings:',
        '      MARKETING_VERSION: 1.0',
        '      CURRENT_PROJECT_VERSION: 27',
        '  Share:',
        '    settings:',
        '      MARKETING_VERSION: 1.0',
        '      CURRENT_PROJECT_VERSION: 27',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'apps/macos/project.yml'),
      'targets:\n  Mac:\n    settings:\n      MARKETING_VERSION: 1.0\n      CURRENT_PROJECT_VERSION: 7\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'docs/apple-release.md'),
      '本轮 iOS 1.0 (27) 和 macOS 1.0 (7) 待发布。\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'CHANGELOG.md'),
      '# 更新日志\n\n<!-- comment -->\n\n## Android v0.1.7 (2026-12-01)\n\n- 旧版本\n',
      'utf8',
    )
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(android): 新增桌面小组件',
    ], repoDir)

    const dry = prepareRelease({
      platform: 'android',
      version: '0.1.8',
      date: '2026-12-24',
      cwd: repoDir,
      dryRun: true,
    })
    expect(dry.dryRun).toBe(true)
    expect(dry.summary.versionCode).toBe(9)
    expect(readAndroidVersion(await readFile(path.join(repoDir, 'apps/android/app/build.gradle.kts'), 'utf8')).versionCode).toBe(8)

    prepareRelease({
      platform: 'android',
      version: '0.1.8',
      date: '2026-12-24',
      cwd: repoDir,
    })
    expect(readAndroidVersion(await readFile(path.join(repoDir, 'apps/android/app/build.gradle.kts'), 'utf8'))).toEqual({
      versionCode: 9,
      versionName: '0.1.8',
    })

    // Re-running for the same version keeps versionCode unchanged.
    prepareRelease({
      platform: 'android',
      version: '0.1.8',
      date: '2026-12-24',
      cwd: repoDir,
    })
    expect(readAndroidVersion(await readFile(path.join(repoDir, 'apps/android/app/build.gradle.kts'), 'utf8')).versionCode).toBe(9)

    const apple = prepareRelease({
      platform: 'apple',
      date: '2026-12-24',
      cwd: repoDir,
    })
    expect(apple.heading).toBe(buildChangelogHeading({
      platform: 'apple',
      version: '1.0',
      iosBuild: 28,
      macosBuild: 8,
    }))
    const iosYml = await readFile(path.join(repoDir, 'apps/ios/project.yml'), 'utf8')
    expect(iosYml.match(/CURRENT_PROJECT_VERSION: 28/g)).toHaveLength(3)
    expect(readAppleProjectVersion(await readFile(path.join(repoDir, 'apps/macos/project.yml'), 'utf8')).build).toBe(8)
    expect(await readFile(path.join(repoDir, 'docs/apple-release.md'), 'utf8')).toContain('本轮 iOS 1.0 (28) 和 macOS 1.0 (8)')

    expect(mergeAppleBullets([
      '共用修复',
      'iOS 专属',
    ], [
      '共用修复',
      'macOS 专属',
    ])).toEqual([
      '共用修复',
      '[iOS] iOS 专属',
      '[macOS] macOS 专属',
    ])

    const updatedChangelog = upsertChangelogSection(
      '# 更新日志\n\n<!-- 注释 -->\n\n## Android v0.1.7 (2026-12-01)\n\n- 旧',
      'Android v0.1.8 (2026-12-24)',
      ['新功能'],
      { matchPrefix: 'Android v0.1.8' },
    )
    expect(updatedChangelog.indexOf('<!-- 注释 -->')).toBeLessThan(updatedChangelog.indexOf('## Android v0.1.8'))
  })
})
