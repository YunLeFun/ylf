import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  collectPlatformCommits,
  DEFAULT_FALLBACK_BULLET,
  findPreviousPlatformTag,
  loadReleaseNotesConfig,
} from './release-notes.mjs'

const SUPPORTED_TARGETS = [
  'android',
  'windows',
  'ios',
  'macos',
  'apple',
  'web',
]

function formatTodayDate() {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildChangelogHeading(options) {
  const { platform, version, iosBuild, macosBuild, macosTag, date } = options
  if (platform === 'apple') {
    const tagSuffix = macosTag
      ? ` · ${macosTag}`
      : ''
    return `未发布 · iOS ${version} (${iosBuild}) 与 macOS ${version} (${macosBuild})${tagSuffix}`
  }
  if (platform === 'ios')
    return `未发布 · iOS ${version} (${iosBuild})`
  if (platform === 'macos') {
    const tagSuffix = macosTag
      ? ` · ${macosTag}`
      : ''
    return `未发布 · macOS ${version} (${macosBuild})${tagSuffix}`
  }
  if (platform === 'android')
    return `Android v${version} (${date})`
  if (platform === 'windows')
    return `Windows windows-v${version} (${date})`
  if (platform === 'web')
    return `Web web-v${version} (${date})`
  throw new Error(`Unsupported platform: ${platform}`)
}

export function mergeAppleBullets(iosBullets, macosBullets) {
  const iosSet = new Set(iosBullets)
  const macosSet = new Set(macosBullets)
  const merged = []
  const seen = new Set()

  for (const item of iosBullets) {
    if (seen.has(item))
      continue
    seen.add(item)
    merged.push(macosSet.has(item)
      ? item
      : `[iOS] ${item}`)
  }
  for (const item of macosBullets) {
    if (seen.has(item))
      continue
    seen.add(item)
    merged.push(iosSet.has(item)
      ? item
      : `[macOS] ${item}`)
  }

  return merged
}

export function upsertChangelogSection(markdown, heading, bullets, options = {}) {
  const normalized = String(markdown ?? '# 更新日志\n').replace(/\r\n?/g, '\n')
  const matchPrefix = options.matchPrefix
    ? String(options.matchPrefix)
    : heading
  const fallbackBullet = options.fallbackBullet ?? DEFAULT_FALLBACK_BULLET
  const items = bullets.length > 0
    ? bullets
    : [fallbackBullet]
  const sectionBlock = `## ${heading}\n\n${items.map(item => `- ${item}`).join('\n')}`

  const lines = normalized.split('\n')
  const matchPattern = new RegExp(`^##\\s+${escapeRegExp(matchPrefix)}(?:\\b|\\s|·|$)`)
  const exactPattern = new RegExp(`^##\\s+${escapeRegExp(heading)}\\s*$`)

  let replaceStart = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (exactPattern.test(lines[i]) || matchPattern.test(lines[i])) {
      replaceStart = i
      break
    }
  }

  if (replaceStart !== -1) {
    let replaceEnd = lines.length
    for (let i = replaceStart + 1; i < lines.length; i += 1) {
      if (/^##\s+/.test(lines[i])) {
        replaceEnd = i
        break
      }
    }
    const before = lines.slice(0, replaceStart).join('\n').trimEnd()
    const after = lines.slice(replaceEnd).join('\n').trimStart()
    return [
      before,
      sectionBlock,
      after,
    ].filter(Boolean).join('\n\n').concat('\n')
  }

  // Insert right after `# 更新日志` heading and any leading HTML comment block.
  let insertIndex = 0
  if (lines[0]?.startsWith('# '))
    insertIndex = 1
  while (insertIndex < lines.length && lines[insertIndex].trim() === '')
    insertIndex += 1
  while (insertIndex < lines.length && lines[insertIndex].trim().startsWith('<!--')) {
    while (insertIndex < lines.length && !lines[insertIndex].includes('-->'))
      insertIndex += 1
    if (insertIndex < lines.length)
      insertIndex += 1
    while (insertIndex < lines.length && lines[insertIndex].trim() === '')
      insertIndex += 1
  }

  const head = lines.slice(0, insertIndex).join('\n').trimEnd()
  const tail = lines.slice(insertIndex).join('\n').trimStart()
  return [
    head || '# 更新日志',
    sectionBlock,
    tail,
  ].filter(Boolean).join('\n\n').concat('\n')
}

export function readAndroidVersion(content) {
  const codeMatch = /versionCode\s*=\s*(\d+)/.exec(content)
  const nameMatch = /versionName\s*=\s*"([^"]+)"/.exec(content)
  if (!codeMatch || !nameMatch)
    throw new Error('Could not parse versionCode / versionName in build.gradle.kts')
  return {
    versionCode: Number.parseInt(codeMatch[1], 10),
    versionName: nameMatch[1],
  }
}

export function updateAndroidGradle(content, { versionCode, versionName }) {
  let updated = content
  if (!/versionCode\s*=\s*\d+/.test(updated) || !/versionName\s*=\s*"[^"]+"/.test(updated))
    throw new Error('Could not locate versionCode / versionName in build.gradle.kts')
  updated = updated.replace(/versionCode\s*=\s*\d+/, `versionCode = ${versionCode}`)
  updated = updated.replace(/versionName\s*=\s*"[^"]+"/, `versionName = "${versionName}"`)
  return updated
}

export function readAppleProjectVersion(content) {
  const marketingMatch = /MARKETING_VERSION:\s*(\d[\dA-Za-z.-]*)/.exec(content)
  const buildMatch = /CURRENT_PROJECT_VERSION:\s*(\d+)/.exec(content)
  if (!marketingMatch || !buildMatch)
    throw new Error('Could not parse MARKETING_VERSION / CURRENT_PROJECT_VERSION in project.yml')
  return {
    version: marketingMatch[1],
    build: Number.parseInt(buildMatch[1], 10),
  }
}

export function updateAppleProjectYml(content, { version, build }) {
  let updated = content
  if (version) {
    updated = updated.replace(
      /(MARKETING_VERSION:\s*)\d[\dA-Za-z.-]*/g,
      `$1${version}`,
    )
  }
  if (build !== undefined && build !== null) {
    updated = updated.replace(
      /(CURRENT_PROJECT_VERSION:\s*)\d+/g,
      `$1${build}`,
    )
  }
  return updated
}

export function updateAppleReleaseDoc(content, { version, iosBuild, macosBuild }) {
  return content.replace(
    /本轮 iOS [0-9.]+ \(\d+\) 和 macOS [0-9.]+ \(\d+\)/,
    `本轮 iOS ${version} (${iosBuild}) 和 macOS ${version} (${macosBuild})`,
  )
}

function validateSemver(version, allowFourParts = false) {
  const pattern = allowFourParts
    ? /^\d+\.\d+\.\d+(?:\.\d+)?$/
    : /^\d+\.\d+\.\d+(?:-[\da-z.-]+)?$/i
  if (!pattern.test(version))
    throw new Error(`Invalid version "${version}"`)
}

export function prepareRelease(options) {
  const platform = String(options.platform ?? '').trim().toLowerCase()
  if (!SUPPORTED_TARGETS.includes(platform))
    throw new Error(`Unsupported platform "${options.platform}". Expected one of: ${SUPPORTED_TARGETS.join(', ')}`)

  const cwd = options.cwd ?? process.cwd()
  const config = options.config ?? loadReleaseNotesConfig(cwd, options.configPath)
  const date = options.date ?? formatTodayDate()
  const dryRun = Boolean(options.dryRun)
  const changelogRelPath = config.changelog
  const changelogPath = path.resolve(cwd, changelogRelPath)
  const prevChangelog = existsSync(changelogPath)
    ? readFileSync(changelogPath, 'utf8')
    : '# 更新日志\n'

  const fileChanges = []
  let heading = ''
  let matchPrefix = ''
  let bullets = []
  /** @type {Record<string, unknown>} */
  let summary = {}
  let nextSteps = []

  if (platform === 'android') {
    const version = String(options.version ?? '').trim()
    if (!version)
      throw new Error('--version <X.Y.Z> is required for android')
    validateSemver(version)

    const gradleRelPath = config.versionFiles.androidGradle
    const gradlePath = path.resolve(cwd, gradleRelPath)
    const gradleContent = readFileSync(gradlePath, 'utf8')
    const current = readAndroidVersion(gradleContent)
    const nextCode = options.versionCode !== undefined
      ? Number.parseInt(String(options.versionCode), 10)
      : (current.versionName === version
          ? current.versionCode
          : current.versionCode + 1)
    if (!Number.isInteger(nextCode) || nextCode <= 0)
      throw new Error(`Invalid --version-code "${options.versionCode}"`)

    const nextGradle = updateAndroidGradle(gradleContent, {
      versionCode: nextCode,
      versionName: version,
    })
    fileChanges.push({
      path: gradleRelPath,
      absPath: gradlePath,
      content: nextGradle,
    })

    const prevTag = findPreviousPlatformTag('android', {
      currentTag: `v${version}`,
      cwd,
      config,
    })
    bullets = collectPlatformCommits({
      platform: 'android',
      prevTag,
      cwd,
      config,
    })
    heading = buildChangelogHeading({
      platform: 'android',
      version,
      date,
    })
    matchPrefix = `Android v${version}`
    summary = {
      platform,
      version,
      versionCode: nextCode,
      prevTag,
    }
    nextSteps = [
      `审阅并按需润色 ${changelogRelPath} 中的更新说明`,
      `git add ${changelogRelPath} ${gradleRelPath} && git commit -m "chore(android): prepare v${version}"`,
      `git tag v${version} && git push origin main v${version}`,
    ]
  }
  else if (platform === 'windows') {
    const version = String(options.version ?? '').trim()
    if (!version)
      throw new Error('--version <X.Y.Z> is required for windows')
    validateSemver(version, true)

    const prevTag = findPreviousPlatformTag('windows', {
      currentTag: `windows-v${version}`,
      cwd,
      config,
    })
    bullets = collectPlatformCommits({
      platform: 'windows',
      prevTag,
      cwd,
      config,
    })
    heading = buildChangelogHeading({
      platform: 'windows',
      version,
      date,
    })
    matchPrefix = `Windows windows-v${version}`
    summary = {
      platform,
      version,
      prevTag,
    }
    nextSteps = [
      `审阅并按需润色 ${changelogRelPath} 中的更新说明`,
      `git add ${changelogRelPath} && git commit -m "chore(windows): prepare windows-v${version}"`,
      `git tag windows-v${version} && git push origin main windows-v${version}`,
    ]
  }
  else if (platform === 'web') {
    const version = String(options.version ?? '').trim()
    if (!version)
      throw new Error('--version <X.Y.Z> is required for web')
    validateSemver(version)

    const prevTag = findPreviousPlatformTag('web', {
      currentTag: `web-v${version}`,
      cwd,
      config,
    })
    bullets = collectPlatformCommits({
      platform: 'web',
      prevTag,
      cwd,
      config,
    })
    heading = buildChangelogHeading({
      platform: 'web',
      version,
      date,
    })
    matchPrefix = `Web web-v${version}`
    summary = {
      platform,
      version,
      prevTag,
    }
    nextSteps = [
      `审阅并按需润色 ${changelogRelPath} 中的更新说明`,
      `git add ${changelogRelPath} && git commit -m "chore(web): prepare web-v${version}"`,
      `git tag web-v${version} && git push origin main web-v${version}`,
    ]
  }
  else {
    const iosRelPath = config.versionFiles.iosProject
    const macosRelPath = config.versionFiles.macosProject
    const docRelPath = config.versionFiles.appleReleaseDoc
    const iosPath = path.resolve(cwd, iosRelPath)
    const macosPath = path.resolve(cwd, macosRelPath)
    const docPath = path.resolve(cwd, docRelPath)

    const iosContent = readFileSync(iosPath, 'utf8')
    const macosContent = readFileSync(macosPath, 'utf8')
    const currentIos = readAppleProjectVersion(iosContent)
    const currentMacos = readAppleProjectVersion(macosContent)

    const version = String(options.version ?? currentIos.version).trim()
    const iosBuild = options.iosBuild !== undefined
      ? Number.parseInt(String(options.iosBuild), 10)
      : (platform === 'macos'
          ? currentIos.build
          : currentIos.build + 1)
    const macosBuild = options.macosBuild !== undefined
      ? Number.parseInt(String(options.macosBuild), 10)
      : (platform === 'ios'
          ? currentMacos.build
          : currentMacos.build + 1)

    if (!Number.isInteger(iosBuild) || iosBuild <= 0)
      throw new Error(`Invalid --ios-build "${options.iosBuild}"`)
    if (!Number.isInteger(macosBuild) || macosBuild <= 0)
      throw new Error(`Invalid --macos-build "${options.macosBuild}"`)

    const macosTag = String(options.macosTag ?? '').trim()
    if (macosTag && !/^macos-v\d+\.\d+\.\d+$/.test(macosTag))
      throw new Error(`Invalid --macos-tag "${macosTag}" (expected macos-vX.Y.Z)`)

    if (platform === 'apple' || platform === 'ios') {
      fileChanges.push({
        path: iosRelPath,
        absPath: iosPath,
        content: updateAppleProjectYml(iosContent, { version, build: iosBuild }),
      })
    }
    if (platform === 'apple' || platform === 'macos') {
      fileChanges.push({
        path: macosRelPath,
        absPath: macosPath,
        content: updateAppleProjectYml(macosContent, { version, build: macosBuild }),
      })
    }
    if (existsSync(docPath)) {
      const docContent = readFileSync(docPath, 'utf8')
      const nextDoc = updateAppleReleaseDoc(docContent, {
        version,
        iosBuild,
        macosBuild,
      })
      if (nextDoc !== docContent) {
        fileChanges.push({
          path: docRelPath,
          absPath: docPath,
          content: nextDoc,
        })
      }
    }

    const iosPrevTag = findPreviousPlatformTag('ios', {
      currentTag: macosTag,
      cwd,
      config,
    })
    const macosPrevTag = findPreviousPlatformTag('macos', {
      currentTag: macosTag,
      cwd,
      config,
    })
    const iosBullets = (platform === 'apple' || platform === 'ios')
      ? collectPlatformCommits({ platform: 'ios', prevTag: iosPrevTag, cwd, config })
      : []
    const macosBullets = (platform === 'apple' || platform === 'macos')
      ? collectPlatformCommits({ platform: 'macos', prevTag: macosPrevTag, cwd, config })
      : []

    bullets = platform === 'apple'
      ? mergeAppleBullets(iosBullets, macosBullets)
      : (platform === 'ios'
          ? iosBullets
          : macosBullets)

    heading = buildChangelogHeading({
      platform,
      version,
      iosBuild,
      macosBuild,
      macosTag,
      date,
    })
    matchPrefix = platform === 'apple'
      ? '未发布 · iOS'
      : (platform === 'ios'
          ? `未发布 · iOS ${version} (${iosBuild})`
          : `未发布 · macOS ${version} (${macosBuild})`)
    summary = {
      platform,
      version,
      iosBuild,
      macosBuild,
      ...(macosTag
        ? { macosTag }
        : {}),
      iosPrevTag,
      macosPrevTag,
    }
    nextSteps = [
      `审阅并按需润色 ${changelogRelPath} 中的更新说明（注意遵循 App Store 审核规范）`,
      `git add ${[
        changelogRelPath,
        ...fileChanges.map(item => item.path),
      ].join(' ')} && git commit -m "chore(${platform}): prepare iOS ${version} (${iosBuild}) / macOS ${version} (${macosBuild})"`,
      `推送到 main 且 Apple CI 全绿后，手动运行 Apple Release（notes 留空将自动读取 ${changelogRelPath}）`,
    ]
  }

  const nextChangelog = upsertChangelogSection(prevChangelog, heading, bullets, {
    matchPrefix,
    fallbackBullet: config.fallbackBullet,
  })
  fileChanges.push({
    path: changelogRelPath,
    absPath: changelogPath,
    content: nextChangelog,
  })

  if (!dryRun) {
    for (const change of fileChanges)
      writeFileSync(change.absPath, change.content, 'utf8')
  }

  return {
    dryRun,
    summary,
    heading,
    bullets: bullets.length > 0
      ? bullets
      : [config.fallbackBullet],
    updatedFiles: fileChanges.map(item => item.path),
    nextSteps,
  }
}

function parseCliArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--dry-run') {
      args.dryRun = true
      continue
    }
    if (!token.startsWith('--'))
      throw new Error(`Unexpected argument: ${token}`)
    const key = token.slice(2)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--'))
      throw new Error(`Missing value for --${key}`)
    args[key] = value
    i += 1
  }
  return args
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (!args.platform)
    throw new Error('Usage: node prepare-release.mjs --platform <android|windows|ios|macos|apple|web> [--version <X.Y.Z>] [--version-code <N>] [--ios-build <N>] [--macos-build <N>] [--macos-tag <macos-vX.Y.Z>] [--date <YYYY-MM-DD>] [--config <path>] [--cwd <dir>] [--dry-run]')

  const cwd = args.cwd
    ? path.resolve(args.cwd)
    : process.cwd()
  const config = loadReleaseNotesConfig(cwd, args.config)

  const result = prepareRelease({
    platform: args.platform,
    version: args.version,
    versionCode: args['version-code'],
    iosBuild: args['ios-build'],
    macosBuild: args['macos-build'],
    macosTag: args['macos-tag'],
    date: args.date,
    cwd,
    config,
    dryRun: Boolean(args.dryRun),
  })

  const lines = [
    result.dryRun
      ? '[dry-run] 未写入任何文件'
      : '已更新发布文件',
    `版本区块：## ${result.heading}`,
    `涉及文件：${result.updatedFiles.join(', ')}`,
    '',
    '更新内容：',
    ...result.bullets.map(item => `- ${item}`),
    '',
    '下一步：',
    ...result.nextSteps.map(step => `- ${step}`),
  ]
  process.stdout.write(`${lines.join('\n')}\n`)
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  try {
    main()
  }
  catch (error) {
    process.stderr.write(`${error instanceof Error
      ? error.message
      : String(error)}\n`)
    process.exit(1)
  }
}
