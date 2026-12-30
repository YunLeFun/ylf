import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildChangelogHeading,
  mergeAppleBullets,
  parseCuratedNotes,
  prepareRelease,
  readAndroidVersion,
  readAppleProjectVersion,
  upsertChangelogSection,
} from '../.github/actions/release-notes/prepare-release.mjs'
import {
  collectPlatformRawCommits,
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
const prepareScriptPath = path.resolve(__dirname, '../.github/actions/release-notes/prepare-release.mjs')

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
  it('parses CHANGELOG sections, ignores commented headings, and detects single/multi-line TODO draft markers', () => {
    const markdown = [
      '# 更新日志',
      '',
      '<!-- [Android] [iOS] [macOS] [Apple] [Windows] [Web] -->',
      '',
      '## 未发布 · iOS 1.0 (27) 与 macOS 1.0 (7)',
      '',
      '<!--',
      '## Fake Heading Inside Comment',
      '- should be ignored',
      '-->',
      '',
      '- [iOS] 修复灵动岛布局裁切',
      '- [macOS] 修复三栏编译超时',
      '- [Apple] 同步微软重导时间戳',
      '- [Android] 不应出现在 Apple 日志里',
      '- 通用优化',
      '',
      '## web-v0.1.12 (2026-12-30)',
      '',
      '<!-- TODO: curate-release-notes -->',
      '',
      '- raw english commit',
      '',
      '## web-v0.1.13 (2026-12-31)',
      '',
      '<!--',
      'TODO: verify wording',
      '-->',
      '',
      '- another draft item',
      '',
      '## Android v0.1.8 (2026-12-24)',
      '',
      '- 优化桌面小组件刷新',
      '',
    ].join('\n')

    const sections = parseChangelogSections(markdown)
    expect(sections).toHaveLength(4)
    expect(sections[0].hasDraftMarker).toBe(false)
    expect(sections[1].hasDraftMarker).toBe(true)
    expect(sections[2].hasDraftMarker).toBe(true)
    expect(sections[3].hasDraftMarker).toBe(false)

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

  it('filters conventional commit subjects, ignores noise, and preserves PR references', () => {
    expect(formatCommitSubjectToBullet('feat(web): 支持批量导入 (#123)')).toBe('支持批量导入 (#123)')
    expect(formatCommitSubjectToBullet('fix!: 修复启动崩溃')).toBe('修复启动崩溃')
    expect(formatCommitSubjectToBullet('perf: 减少重渲染')).toBe('减少重渲染')
    expect(formatCommitSubjectToBullet('chore: bump deps')).toBeNull()
    expect(formatCommitSubjectToBullet('ci(apple): update workflow')).toBeNull()
    expect(formatCommitSubjectToBullet('Merge pull request #12')).toBeNull()
  })

  it('enforces missing-changelog policy for missing, empty, draft, wrong-platform, generic unreleased, and conflicting identities', async () => {
    const repoDir = await initTempGitRepo()
    await mkdir(path.join(repoDir, 'apps/web'), { recursive: true })
    await writeFile(path.join(repoDir, 'apps/web/app.ts'), 'export const v = 1\n', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(web): initial web app',
    ], repoDir)
    runGit([
      'tag',
      'web-v0.1.10',
    ], repoDir)

    await writeFile(path.join(repoDir, 'apps/web/app.ts'), 'export const v = 2\n', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(web): 支持个人待办深链与登录后直达详情 (#11)',
    ], repoDir)

    await writeFile(path.join(repoDir, 'apps/web/app.ts'), 'export const v = 3\n', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(web): sync personal list and group order across devices',
    ], repoDir)

    // Mixed-language incident fixture: no web-v0.1.11 section in CHANGELOG.md
    await writeFile(
      path.join(repoDir, 'CHANGELOG.md'),
      [
        '# 更新日志',
        '',
        '## 未发布',
        '',
        '- 通用草稿说明',
        '',
        '## 未发布 · iOS 1.0 (27)',
        '',
        '- [iOS] 旧构建说明',
        '',
        '## Android v0.1.14 · web-v0.1.10 · windows-v0.3.8 · iOS 1.0 (29) · macOS 1.0 (9) · macos-v1.0.4',
        '',
        '- [Android] 仅安卓变更',
        '- [macOS] 优化菜单栏间距',
        '',
        '## web-v0.1.12 (2026-12-30)',
        '',
        '<!-- TODO: curate-release-notes -->',
        '',
        '- sync personal list and group order across devices',
        '',
        '## web-v0.1.13 (2026-12-31)',
        '',
        '- [Android] 错误平台条目',
        '',
      ].join('\n'),
      'utf8',
    )

    // Strict error rejects mixed-language incident (no generic unreleased fallback)
    expect(() => resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.11',
      missingChangelog: 'error',
      cwd: repoDir,
    })).toThrow(/No curated CHANGELOG section found for web web-v0\.1\.11/)

    // Fallback bypasses git log completely and returns Chinese fallback bullet with warning
    const fallbackResult = resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.11',
      missingChangelog: 'fallback',
      cwd: repoDir,
    })
    expect(fallbackResult.source).toBe('fallback')
    expect(fallbackResult.prevTag).toBeNull()
    expect(fallbackResult.bullets).toEqual(['例行维护与稳定性优化。'])
    expect(fallbackResult.warning).toMatch(/web-v0\.1\.11/)

    // Draft marker rejected in strict mode and bypassed in fallback mode
    expect(() => resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.12',
      missingChangelog: 'error',
      cwd: repoDir,
    })).toThrow(/TODO draft marker/)
    const draftFallback = resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.12',
      missingChangelog: 'fallback',
      cwd: repoDir,
    })
    expect(draftFallback.source).toBe('fallback')
    expect(draftFallback.bullets).toEqual(['例行维护与稳定性优化。'])

    // Wrong-platform / empty-for-platform section rejected
    expect(() => resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.13',
      missingChangelog: 'error',
      cwd: repoDir,
    })).toThrow(/no bullets matching web/)

    // macOS marketing version (1.0) is independent from GitHub tag (macos-v1.0.4)
    const macOk = resolveReleaseNotes({
      platform: 'macos',
      tag: 'macos-v1.0.4',
      version: '1.0',
      build: '9',
      missingChangelog: 'error',
      cwd: repoDir,
    })
    expect(macOk.source).toBe('changelog-version')
    expect(macOk.bullets).toEqual(['优化菜单栏间距'])

    // Conflicting Apple build rejected even when tag matches
    expect(() => resolveReleaseNotes({
      platform: 'macos',
      tag: 'macos-v1.0.4',
      version: '1.0',
      build: '99',
      missingChangelog: 'error',
      cwd: repoDir,
    })).toThrow(/macos build mismatch/)

    // Unreleased heading for iOS build 27 must not match build 28
    expect(() => resolveReleaseNotes({
      platform: 'ios',
      version: '1.0',
      build: '28',
      missingChangelog: 'error',
      cwd: repoDir,
    })).toThrow(/No curated CHANGELOG section found/)
    expect(findMatchingChangelogSection(
      parseChangelogSections('## 未发布 · iOS 1.0 (27)\n\n- 旧说明\n'),
      {
        platform: 'ios',
        version: '1.0',
        build: '28',
      },
    )).toBeNull()

    // Default git-log mode keeps legacy generic-unreleased priority when present
    const legacyUnreleasedResult = resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.11',
      cwd: repoDir,
    })
    expect(legacyUnreleasedResult.source).toBe('changelog-unreleased')

    // Without a generic unreleased section, default git-log falls back to commits with warning
    const changelogWithoutUnreleased = (await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8'))
      .replace('## 未发布\n\n- 通用草稿说明\n\n', '')
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), changelogWithoutUnreleased, 'utf8')
    const gitLogResult = resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.11',
      cwd: repoDir,
    })
    expect(gitLogResult.source).toBe('git-log')
    expect(gitLogResult.prevTag).toBe('web-v0.1.10')
    expect(gitLogResult.warning).toMatch(/web-v0\.1\.11/)
    expect(gitLogResult.bullets).toEqual([
      'sync personal list and group order across devices',
      '支持个人待办深链与登录后直达详情 (#11)',
    ])

    // Invalid missingChangelog value rejected
    expect(() => resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.11',
      missingChangelog: 'invalid',
      cwd: repoDir,
    })).toThrow(/Unsupported missing-changelog policy/)

    // After curating web-v0.1.11, strict error mode succeeds cleanly
    const curated = await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')
    await writeFile(
      path.join(repoDir, 'CHANGELOG.md'),
      curated.replace(
        '# 更新日志\n',
        '# 更新日志\n\n## web-v0.1.11 (2026-12-30)\n\n- 支持个人待办深链与登录后直达详情。\n- 支持个人清单与分组排序跨设备同步。\n',
      ),
      'utf8',
    )
    const curatedResult = resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v0.1.11',
      missingChangelog: 'error',
      cwd: repoDir,
    })
    expect(curatedResult.source).toBe('changelog-version')
    expect(curatedResult.warning).toBeNull()
    expect(curatedResult.bullets).toEqual([
      '支持个人待办深链与登录后直达详情。',
      '支持个人清单与分组排序跨设备同步。',
    ])

    // CLI strict error exits non-zero and --json stdout stays clean with warnings on stderr
    expect(() => execFileSync(process.execPath, [
      actionScriptPath,
      'resolve',
      '--platform',
      'web',
      '--tag',
      'web-v0.1.99',
      '--missing-changelog',
      'error',
      '--cwd',
      repoDir,
    ], { stdio: 'pipe' })).toThrow()

    const fallbackJsonStdout = execFileSync(process.execPath, [
      actionScriptPath,
      'resolve',
      '--platform',
      'web',
      '--tag',
      'web-v0.1.99',
      '--missing-changelog',
      'fallback',
      '--cwd',
      repoDir,
      '--json',
    ], {
      encoding: 'utf8',
      stdio: [
        'ignore',
        'pipe',
        'pipe',
      ],
    })
    const parsedFallback = JSON.parse(fallbackJsonStdout)
    expect(parsedFallback.source).toBe('fallback')
    expect(parsedFallback.warning).toMatch(/web-v0\.1\.99/)

    // Unknown CLI flag is rejected
    expect(() => execFileSync(process.execPath, [
      actionScriptPath,
      'resolve',
      '--platform',
      'web',
      '--unknown-flag',
      'foo',
    ], { stdio: 'pipe' })).toThrow()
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

  it('loads custom .github/release-notes.json config overrides including missingChangelog', async () => {
    const dir = await createTempDir()
    await mkdir(path.join(dir, '.github'), { recursive: true })
    await writeFile(
      path.join(dir, '.github', 'release-notes.json'),
      JSON.stringify({
        changelog: 'docs/CHANGELOG.md',
        fallbackBullet: 'Routine maintenance.',
        missingChangelog: 'error',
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
    expect(config.missingChangelog).toBe('error')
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

  it('exposes raw commits with sha/subject/truncation separately from filtered bullets', async () => {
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

    await writeFile(path.join(repoDir, 'apps/android/a.txt'), 'v3', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'chore(android): update comment',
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

    const raw = collectPlatformRawCommits({
      platform: 'android',
      prevRef: 'v0.1.0',
      cwd: repoDir,
    })
    expect(raw.prevRef).toBe('v0.1.0')
    expect(raw.headSha).toMatch(/^[0-9a-f]{40}$/)
    expect(raw.truncated).toBe(false)
    expect(raw.commits.map(c => c.subject)).toEqual([
      'chore(android): update comment',
      'fix(android): 修复离线去重',
    ])

    const untrackedRange = collectPlatformRawCommits({
      platform: 'android',
      cwd: repoDir,
      limit: 2,
    })
    expect(untrackedRange.prevRef).toBeNull()
    expect(untrackedRange.truncated).toBe(true)
    expect(untrackedRange.commits).toHaveLength(2)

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

  it('protects shared multi-platform sections and curated history, and supports safe repeated preparation', async () => {
    const repoDir = await initTempGitRepo()
    await mkdir(path.join(repoDir, 'apps/android/app'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/ios'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/macos'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/web'), { recursive: true })
    await mkdir(path.join(repoDir, 'docs'), { recursive: true })

    await writeFile(
      path.join(repoDir, 'apps/android/app/build.gradle.kts'),
      'android {\n  defaultConfig {\n    versionCode = 14\n    versionName = "0.1.14"\n  }\n}\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'apps/ios/project.yml'),
      [
        'targets:',
        '  App:',
        '    settings:',
        '      MARKETING_VERSION: 1.0',
        '      CURRENT_PROJECT_VERSION: 29',
        '  Widget:',
        '    settings:',
        '      MARKETING_VERSION: 1.0',
        '      CURRENT_PROJECT_VERSION: 29',
        '  Share:',
        '    settings:',
        '      MARKETING_VERSION: 1.0',
        '      CURRENT_PROJECT_VERSION: 29',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'apps/macos/project.yml'),
      'targets:\n  Mac:\n    settings:\n      MARKETING_VERSION: 1.0\n      CURRENT_PROJECT_VERSION: 9\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'docs/apple-release.md'),
      '本轮 iOS 1.0 (29) 和 macOS 1.0 (9) 待发布。\n',
      'utf8',
    )
    const sharedChangelog = [
      '# 更新日志',
      '',
      '<!-- comment -->',
      '',
      '## Android v0.1.14 · web-v0.1.10 · windows-v0.3.8 · iOS 1.0 (29) · macOS 1.0 (9) · macos-v1.0.4',
      '',
      '- 五端共享更新说明',
      '',
      '## Android v0.1.7 (2026-12-01)',
      '',
      '- 旧版本',
      '',
    ].join('\n')
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), sharedChangelog, 'utf8')
    await writeFile(path.join(repoDir, 'apps/android/a.txt'), 'v1', 'utf8')
    await writeFile(path.join(repoDir, 'apps/web/w.txt'), 'w1', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(android): add desktop widget',
    ], repoDir)

    // Re-preparing Android 0.1.14 must refuse to overwrite the shared 5-platform section
    expect(() => prepareRelease({
      platform: 'android',
      version: '0.1.14',
      date: '2026-12-30',
      cwd: repoDir,
    })).toThrow(/shared multi-platform CHANGELOG section/)
    expect(await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')).toBe(sharedChangelog)

    // Android draft preparation emits TODO marker and bumps versionCode once
    const dry = prepareRelease({
      platform: 'android',
      version: '0.1.15',
      date: '2026-12-30',
      cwd: repoDir,
      dryRun: true,
    })
    expect(dry.dryRun).toBe(true)
    expect(dry.mode).toBe('draft')
    expect(dry.summary.versionCode).toBe(15)
    expect(readAndroidVersion(await readFile(path.join(repoDir, 'apps/android/app/build.gradle.kts'), 'utf8')).versionCode).toBe(14)

    prepareRelease({
      platform: 'android',
      version: '0.1.15',
      date: '2026-12-30',
      cwd: repoDir,
    })
    const draftChangelog = await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')
    expect(draftChangelog).toContain('<!-- TODO: curate-release-notes -->')
    expect(readAndroidVersion(await readFile(path.join(repoDir, 'apps/android/app/build.gradle.kts'), 'utf8'))).toEqual({
      versionCode: 15,
      versionName: '0.1.15',
    })

    // Curate via notes file (replaces draft, removes TODO marker, keeps versionCode = 15)
    const notesPath = path.join(repoDir, 'notes.md')
    await writeFile(notesPath, '### 更新内容\n\n- 优化桌面小组件刷新体验。\n', 'utf8')
    const curatedAndroid = prepareRelease({
      platform: 'android',
      version: '0.1.15',
      date: '2026-12-30',
      notesFile: notesPath,
      cwd: repoDir,
    })
    expect(curatedAndroid.mode).toBe('curated')
    expect(readAndroidVersion(await readFile(path.join(repoDir, 'apps/android/app/build.gradle.kts'), 'utf8')).versionCode).toBe(15)
    const afterCurate = await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')
    expect(afterCurate).not.toContain('TODO: curate-release-notes')
    expect(afterCurate).toContain('- 优化桌面小组件刷新体验。')

    // Re-running draft mode on the same curated version preserves curated content
    const preserved = prepareRelease({
      platform: 'android',
      version: '0.1.15',
      date: '2026-12-30',
      cwd: repoDir,
    })
    expect(preserved.preservedCurated).toBe(true)
    expect(await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')).toBe(afterCurate)

    // Apple draft bumps 29/9 -> 30/10, then applying notes-file auto-keeps 30/10 without double-bump
    const appleDraft = prepareRelease({
      platform: 'apple',
      date: '2026-12-30',
      cwd: repoDir,
    })
    expect(appleDraft.heading).toBe(buildChangelogHeading({
      platform: 'apple',
      version: '1.0',
      iosBuild: 30,
      macosBuild: 10,
    }))
    const iosYml = await readFile(path.join(repoDir, 'apps/ios/project.yml'), 'utf8')
    expect(iosYml.match(/CURRENT_PROJECT_VERSION: 30/g)).toHaveLength(3)
    expect(readAppleProjectVersion(await readFile(path.join(repoDir, 'apps/macos/project.yml'), 'utf8')).build).toBe(10)
    expect(await readFile(path.join(repoDir, 'docs/apple-release.md'), 'utf8')).toContain('本轮 iOS 1.0 (30) 和 macOS 1.0 (10)')

    const appleNotesPath = path.join(repoDir, 'apple-notes.md')
    await writeFile(appleNotesPath, '- [iOS] 修复灵动岛裁切。\n- [macOS] 优化菜单栏间距。\n', 'utf8')
    const appleCurated = prepareRelease({
      platform: 'apple',
      date: '2026-12-30',
      notesFile: appleNotesPath,
      cwd: repoDir,
    })
    expect(appleCurated.summary.iosBuild).toBe(30)
    expect(appleCurated.summary.macosBuild).toBe(10)
    expect(appleCurated.summary.keptCurrentBuild).toBe(true)

    // Repeated preparation with --keep-build leaves build numbers intact
    const appleKeep = prepareRelease({
      platform: 'apple',
      date: '2026-12-30',
      keepBuild: true,
      cwd: repoDir,
    })
    expect(appleKeep.summary.iosBuild).toBe(30)
    expect(appleKeep.summary.macosBuild).toBe(10)
    expect(appleKeep.preservedCurated).toBe(true)

    // Web heading uses normalized web-vX.Y.Z format and matches both bare and prefixed headings
    expect(buildChangelogHeading({
      platform: 'web',
      version: '0.1.12',
      date: '2026-12-30',
    })).toBe('web-v0.1.12 (2026-12-30)')

    // Version boundary check: Android v0.1.1 must not match Android v0.1.14
    const untouched = upsertChangelogSection(
      '# 更新日志\n\n## Android v0.1.14 (2026-12-01)\n\n- 原内容\n',
      'Android v0.1.1 (2026-12-02)',
      ['新内容'],
      { matchPrefix: 'Android v0.1.1' },
    )
    expect(untouched).toContain('## Android v0.1.14 (2026-12-01)')
    expect(untouched).toContain('## Android v0.1.1 (2026-12-02)')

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

  it('supports prepare-release CLI --dry-run --json, stdin notes-file, and rejects invalid inputs without mutation', async () => {
    const repoDir = await initTempGitRepo()
    await mkdir(path.join(repoDir, 'apps/web'), { recursive: true })
    await writeFile(path.join(repoDir, 'apps/web/w.txt'), 'v1', 'utf8')
    const initialChangelog = '# 更新日志\n\n## web-v0.1.10 (2026-12-20)\n\n- 旧说明\n'
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), initialChangelog, 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(web): add keyboard shortcut',
    ], repoDir)

    // --dry-run --json writes clean JSON to stdout and leaves CHANGELOG unchanged
    const stdout = execFileSync(process.execPath, [
      prepareScriptPath,
      '--platform',
      'web',
      '--version',
      '0.1.11',
      '--date',
      '2026-12-30',
      '--dry-run',
      '--json',
      '--cwd',
      repoDir,
    ], {
      encoding: 'utf8',
      stdio: [
        'ignore',
        'pipe',
        'pipe',
      ],
    })
    const inspected = JSON.parse(stdout)
    expect(inspected.dryRun).toBe(true)
    expect(inspected.mode).toBe('draft')
    expect(inspected.heading).toBe('web-v0.1.11 (2026-12-30)')
    expect(inspected.commits).toHaveLength(1)
    expect(inspected.commits[0].subject).toBe('feat(web): add keyboard shortcut')
    expect(inspected.commits[0].shortSha).toMatch(/^[0-9a-f]+$/)
    expect(await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')).toBe(initialChangelog)

    // Unknown CLI option fails without mutation
    expect(() => execFileSync(process.execPath, [
      prepareScriptPath,
      '--platform',
      'web',
      '--version',
      '0.1.11',
      '--bogus-flag',
      '1',
      '--cwd',
      repoDir,
    ], { stdio: 'pipe' })).toThrow()

    // Empty notes and TODO markers fail without mutation
    expect(() => parseCuratedNotes('### 更新内容\n\n   \n')).toThrow(/at least one/)
    expect(() => parseCuratedNotes('- 优化体验\n<!-- TODO: finish -->\n')).toThrow(/TODO/)
    expect(() => prepareRelease({
      platform: 'web',
      version: '0.1.11',
      notesFile: path.join(repoDir, 'does-not-exist.md'),
      cwd: repoDir,
    })).toThrow(/Notes file not found/)
    expect(await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')).toBe(initialChangelog)

    // Reading curated notes from stdin (-) works cleanly
    const stdinStdout = execFileSync(process.execPath, [
      prepareScriptPath,
      '--platform',
      'web',
      '--version',
      '0.1.11',
      '--date',
      '2026-12-30',
      '--notes-file',
      '-',
      '--json',
      '--cwd',
      repoDir,
    ], {
      input: '- [Web] 新增键盘快捷键支持。\n',
      encoding: 'utf8',
      stdio: [
        'pipe',
        'pipe',
        'pipe',
      ],
    })
    const stdinResult = JSON.parse(stdinStdout)
    expect(stdinResult.mode).toBe('curated')
    expect(stdinResult.bullets).toEqual(['[Web] 新增键盘快捷键支持。'])
    const updated = await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')
    expect(updated).toContain('## web-v0.1.11 (2026-12-30)')
    expect(updated).toContain('- [Web] 新增键盘快捷键支持。')
    expect(updated).not.toContain('TODO: curate-release-notes')
  })

  it('fixes Codex review edge cases: tag conflicts, Apple paired builds, bare Android tags, unterminated comments, and complete version tokens', async () => {
    const repoDir = await initTempGitRepo()
    await mkdir(path.join(repoDir, 'apps/ios'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/macos'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/android/app'), { recursive: true })
    await mkdir(path.join(repoDir, 'apps/web'), { recursive: true })
    await mkdir(path.join(repoDir, 'docs'), { recursive: true })

    await writeFile(
      path.join(repoDir, 'apps/android/app/build.gradle.kts'),
      'android {\n  defaultConfig {\n    versionCode = 14\n    versionName = "0.1.14"\n  }\n}\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'apps/ios/project.yml'),
      'targets:\n  App:\n    settings:\n      MARKETING_VERSION: 1.0\n      CURRENT_PROJECT_VERSION: 30\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'apps/macos/project.yml'),
      'targets:\n  Mac:\n    settings:\n      MARKETING_VERSION: 1.0\n      CURRENT_PROJECT_VERSION: 10\n',
      'utf8',
    )
    await writeFile(
      path.join(repoDir, 'docs/apple-release.md'),
      '本轮 iOS 1.0 (30) 和 macOS 1.0 (10) 待发布。\n',
      'utf8',
    )
    await writeFile(path.join(repoDir, 'apps/web/w.txt'), 'w1', 'utf8')
    runGit([
      'add',
      '.',
    ], repoDir)
    runGit([
      'commit',
      '-m',
      'feat(web): seed fixture',
    ], repoDir)

    // 1. Exact tag conflict must fail before falling through to older version-only section
    const conflictSections = parseChangelogSections([
      '## macOS 1.0 (9) · macos-v1.0.4',
      '',
      '- build 9 notes',
      '',
      '## macOS 1.0 (8) · macos-v1.0.3',
      '',
      '- older build 8 notes',
      '',
    ].join('\n'))
    expect(findMatchingChangelogSection(conflictSections, {
      platform: 'macos',
      tag: 'macos-v1.0.4',
      version: '1.0',
      build: '8',
    })).toBeNull()

    // 2. Complete version token boundary: web-v1.0.0.1 must not match web-v1.0.0
    const tokenSections = parseChangelogSections('## web-v1.0.0.1 (2026-12-30)\n\n- extended version\n')
    expect(findMatchingChangelogSection(tokenSections, {
      platform: 'web',
      tag: 'web-v1.0.0',
      version: '1.0.0',
    })).toBeNull()

    // 3. Windows tag-only 4-part tag matches normalized 3-part heading
    const winSections = parseChangelogSections('## Windows windows-v0.3.5 (2026-12-30)\n\n- windows fix\n')
    expect(findMatchingChangelogSection(winSections, {
      platform: 'windows',
      tag: 'windows-v0.3.5.0',
    })?.source).toBe('changelog-version')

    // 4. Bare Android tag must not match Web v0.1.8, and shared ## v0.1.14 · web-v0.1.10 must protect both
    const webOnlyHeading = parseChangelogSections('## Web v0.1.8 (2026-12-30)\n\n- web only\n')
    expect(findMatchingChangelogSection(webOnlyHeading, {
      platform: 'android',
      tag: 'v0.1.8',
    })).toBeNull()

    const bareShared = '# 更新日志\n\n## v0.1.14 · web-v0.1.10\n\n- shared android and web\n'
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), bareShared, 'utf8')
    const notesPath = path.join(repoDir, 'notes.md')
    await writeFile(notesPath, '- new web item\n', 'utf8')
    expect(() => prepareRelease({
      platform: 'web',
      version: '0.1.10',
      notesFile: notesPath,
      cwd: repoDir,
    })).toThrow(/shared multi-platform CHANGELOG section/)
    expect(await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')).toBe(bareShared)

    // 5. Combined Apple preparation requires both builds to match before replacing or auto-reusing builds
    const appleChangelog = [
      '# 更新日志',
      '',
      '## 未发布 · iOS 1.0 (30) 与 macOS 1.0 (10)',
      '',
      '- existing release for iOS 30 and macOS 10',
      '',
      '## 未发布 · iOS 1.0 (30)',
      '',
      '<!-- TODO: curate-release-notes -->',
      '',
      '- ios only draft',
      '',
    ].join('\n')
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), appleChangelog, 'utf8')
    const appleCurated = prepareRelease({
      platform: 'apple',
      iosBuild: 30,
      macosBuild: 11,
      notesFile: notesPath,
      cwd: repoDir,
    })
    const afterApple = await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')
    expect(afterApple).toContain('## 未发布 · iOS 1.0 (30) 与 macOS 1.0 (10)')
    expect(afterApple).toContain('## 未发布 · iOS 1.0 (30) 与 macOS 1.0 (11)')
    expect(appleCurated.summary.macosBuild).toBe(11)

    // iOS-only draft must not trigger autoKeepCurrentBuilds for combined Apple
    const iosDraftOnly = '# 更新日志\n\n## 未发布 · iOS 1.0 (30)\n\n<!-- TODO: curate-release-notes -->\n\n- ios draft\n'
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), iosDraftOnly, 'utf8')
    const bumpedBoth = prepareRelease({
      platform: 'apple',
      notesFile: notesPath,
      cwd: repoDir,
      dryRun: true,
    })
    expect(bumpedBoth.summary.iosBuild).toBe(31)
    expect(bumpedBoth.summary.macosBuild).toBe(12)

    // Auto-kept Apple draft includes project.yml files and apple-release.md in git add instructions
    const pairedDraft = '# 更新日志\n\n## 未发布 · iOS 1.0 (30) 与 macOS 1.0 (11)\n\n<!-- TODO: curate-release-notes -->\n\n- draft\n'
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), pairedDraft, 'utf8')
    const appliedPaired = prepareRelease({
      platform: 'apple',
      notesFile: notesPath,
      cwd: repoDir,
      dryRun: true,
    })
    expect(appliedPaired.summary.keptCurrentBuild).toBe(true)
    const gitAddStep = appliedPaired.nextSteps.find(step => step.startsWith('git add '))
    expect(gitAddStep).toContain('apps/ios/project.yml')
    expect(gitAddStep).toContain('apps/macos/project.yml')
    expect(gitAddStep).toContain('docs/apple-release.md')

    // Windows verification command includes --version
    const winPrep = prepareRelease({
      platform: 'windows',
      version: '0.3.5.0',
      cwd: repoDir,
      dryRun: true,
    })
    expect(winPrep.nextSteps.some(step => step.includes('--version 0.3.5.0'))).toBe(true)

    // 6. Unterminated HTML comment throws in both parser and prepareRelease without mutating file
    const brokenChangelog = '# 更新日志\n\n## web-v0.1.11 (2026-12-30)\n\n<!-- TODO: unclosed\n\n- item\n'
    expect(() => parseChangelogSections(brokenChangelog)).toThrow(/Unterminated HTML comment/)
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), brokenChangelog, 'utf8')
    expect(() => prepareRelease({
      platform: 'web',
      version: '0.1.11',
      notesFile: notesPath,
      cwd: repoDir,
    })).toThrow(/Unterminated HTML comment/)
    expect(await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')).toBe(brokenChangelog)

    // 7. action.yml defaults missing-changelog to empty string so repo config takes precedence
    const actionYaml = await readFile(path.resolve(__dirname, '../.github/actions/release-notes/action.yml'), 'utf8')
    expect(actionYaml).toMatch(/missing-changelog:[\s\S]*?default:\s*''/)

    // 8. Round-2 fixes: Apple tag requires matching platform build, fallback regex blocks prerelease suffix,
    //    conflicting tag vs version rejected, Win/Mac aliases protected, unterminated notes comments rejected,
    //    blank missingChangelog override preserves config policy, non-git historyError surfaced, preserved section reported accurately.
    const iosVsMacSections = parseChangelogSections([
      '## macOS 1.0 (10) · macos-v1.0.5',
      '',
      '- macos only',
      '',
      '## 未发布 · iOS 1.0 (30)',
      '',
      '- ios build 30',
      '',
    ].join('\n'))
    expect(findMatchingChangelogSection(iosVsMacSections, {
      platform: 'ios',
      tag: 'macos-v1.0.5',
      version: '1.0',
      build: '30',
    })).toBeNull()

    const prereleaseWebChangelog = '# 更新日志\n\n## [Web] 1.2.3-rc.1\n\n- rc curated notes\n'
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), prereleaseWebChangelog, 'utf8')
    prepareRelease({
      platform: 'web',
      version: '1.2.3',
      date: '2026-12-30',
      notesFile: notesPath,
      cwd: repoDir,
    })
    const afterStableWeb = await readFile(path.join(repoDir, 'CHANGELOG.md'), 'utf8')
    expect(afterStableWeb).toContain('## [Web] 1.2.3-rc.1')
    expect(afterStableWeb).toContain('## web-v1.2.3 (2026-12-30)')

    expect(findMatchingChangelogSection(
      parseChangelogSections('## windows-v1.2.3\n\n- old win\n'),
      {
        platform: 'windows',
        tag: 'windows-v1.2.4',
        version: '1.2.3.0',
      },
    )).toBeNull()

    const winAliasShared = '# 更新日志\n\n## web-v1.2.3 · Win v1.0.0\n\n- shared alias\n'
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), winAliasShared, 'utf8')
    expect(() => prepareRelease({
      platform: 'web',
      version: '1.2.3',
      notesFile: notesPath,
      cwd: repoDir,
    })).toThrow(/shared multi-platform CHANGELOG section/)

    expect(() => parseCuratedNotes('- valid item\n<!-- unclosed reminder\n- dropped item\n')).toThrow(/Unterminated HTML comment/)

    await mkdir(path.join(repoDir, '.github'), { recursive: true })
    await writeFile(
      path.join(repoDir, '.github/release-notes.json'),
      JSON.stringify({ missingChangelog: 'error' }),
      'utf8',
    )
    expect(() => resolveReleaseNotes({
      platform: 'web',
      tag: 'web-v9.9.9',
      missingChangelog: '   ',
      cwd: repoDir,
    })).toThrow(/No curated CHANGELOG section found/)

    const nonGitDir = await createTempDir('ylf-non-git-')
    await writeFile(path.join(nonGitDir, 'CHANGELOG.md'), '# 更新日志\n', 'utf8')
    const nonGitPrep = prepareRelease({
      platform: 'web',
      version: '0.1.1',
      dryRun: true,
      cwd: nonGitDir,
    })
    expect(nonGitPrep.historyError).toBeTruthy()

    const olderCurated = '# 更新日志\n\n## web-v2.0.0 (2026-11-01)\n\n- 已整理的历史说明\n'
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), olderCurated, 'utf8')
    const preservedMeta = prepareRelease({
      platform: 'web',
      version: '2.0.0',
      date: '2026-12-30',
      cwd: repoDir,
    })
    expect(preservedMeta.preservedCurated).toBe(true)
    expect(preservedMeta.heading).toBe('web-v2.0.0 (2026-11-01)')
    expect(preservedMeta.proposedHeading).toBe('web-v2.0.0 (2026-12-30)')
    expect(preservedMeta.bullets).toEqual(['已整理的历史说明'])
    expect(preservedMeta.nextSteps.some(step => step.includes('TODO: curate-release-notes'))).toBe(false)
  })
})
