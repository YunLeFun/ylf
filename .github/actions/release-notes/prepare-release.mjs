import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  collectPlatformRawCommits,
  DEFAULT_FALLBACK_BULLET,
  DRAFT_MARKER_RE,
  extractAppleVersionBuild,
  extractPlatformsFromText,
  findPreviousPlatformTag,
  formatCommitSubjectToBullet,
  hasStandaloneAndroidTag,
  headingContainsPlatformTag,
  headingContainsToken,
  headingMatchesPlatformVersion,
  loadReleaseNotesConfig,
  normalizeComparableVersion,
  scanLineStrippingComments,
} from './release-notes.mjs'

const SUPPORTED_TARGETS = [
  'android',
  'windows',
  'ios',
  'macos',
  'apple',
  'web',
]

const DRAFT_MARKER_COMMENT = '<!-- TODO: curate-release-notes -->'

const VALUE_FLAGS = new Set([
  'platform',
  'version',
  'version-code',
  'ios-build',
  'macos-build',
  'macos-tag',
  'date',
  'config',
  'cwd',
  'notes-file',
  'prev-ref',
])

const BOOL_FLAGS = new Set([
  'dry-run',
  'json',
  'keep-build',
  'replace',
  'allow-shared-replace',
])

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
    return `web-v${version} (${date})`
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

export function parseCuratedNotes(rawText) {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n')
  if (DRAFT_MARKER_RE.test(normalized) || /<!--\s*TODO\b/i.test(normalized))
    throw new Error('Curated notes must not contain unresolved TODO markers.')

  const lines = normalized.split('\n')
  const commentState = {
    inComment: false,
    commentBuffer: '',
  }
  const bullets = []
  const seen = new Set()

  for (const line of lines) {
    const { visible } = scanLineStrippingComments(line, commentState)
    const trimmed = visible.trim()
    if (!trimmed)
      continue
    if (/^#{1,6}\s+/.test(trimmed))
      continue
    const stripped = trimmed.replace(/^[-*+•]\s+/, '').trim()
    if (!stripped)
      continue
    if (/^[-*+•]+$/.test(stripped))
      continue
    if (seen.has(stripped))
      continue
    seen.add(stripped)
    bullets.push(stripped)
  }

  if (commentState.inComment)
    throw new Error('Unterminated HTML comment in curated notes.')

  if (bullets.length === 0)
    throw new Error('Curated notes must contain at least one non-empty release note bullet.')

  return bullets
}

function readNotesFile(notesFile, cwd) {
  if (notesFile === '-')
    return readFileSync(0, 'utf8')
  const absPath = path.resolve(cwd, notesFile)
  if (!existsSync(absPath))
    throw new Error(`Notes file not found: ${absPath}`)
  return readFileSync(absPath, 'utf8')
}

function parseSectionRanges(lines) {
  const sections = []
  let current = null
  const commentState = {
    inComment: false,
    commentBuffer: '',
  }

  for (let i = 0; i < lines.length; i += 1) {
    const { visible, completedComments } = scanLineStrippingComments(lines[i], commentState)
    const commentHasDraft = completedComments.some(comment => /<!--\s*TODO\b/i.test(comment))
    const headingMatch = /^##\s+(\S.*)$/.exec(visible)
    if (headingMatch) {
      if (current) {
        current.endLine = i
        sections.push(current)
      }
      current = {
        heading: headingMatch[1].trim(),
        startLine: i,
        endLine: lines.length,
        hasDraftMarker: commentHasDraft,
      }
      continue
    }
    if (current && commentHasDraft)
      current.hasDraftMarker = true
  }
  if (commentState.inComment)
    throw new Error('Unterminated HTML comment in CHANGELOG.md')
  if (current) {
    current.endLine = lines.length
    sections.push(current)
  }
  return sections
}

function isSharedHeadingForTarget(heading, platform) {
  const mentioned = extractPlatformsFromText(heading)
  if (hasStandaloneAndroidTag(heading))
    mentioned.add('android')
  if (platform === 'apple') {
    for (const item of mentioned) {
      if (item !== 'ios' && item !== 'macos')
        return true
    }
    return false
  }
  for (const item of mentioned) {
    if (item !== platform)
      return true
  }
  return false
}

function matchesReleaseIdentity(heading, identity) {
  if (!identity)
    return false
  const { platform, version, tag, iosBuild, macosBuild, macosTag } = identity
  if (platform === 'android') {
    return (version && headingContainsPlatformTag(heading, `v${version}`, 'android'))
      || headingMatchesPlatformVersion(heading, { platform: 'android', version })
  }
  if (platform === 'windows') {
    return (version && headingContainsToken(heading, `windows-v${version}`))
      || headingMatchesPlatformVersion(heading, { platform: 'windows', version })
  }
  if (platform === 'web') {
    return (tag && headingContainsToken(heading, tag))
      || (version && headingContainsToken(heading, `web-v${version}`))
      || headingMatchesPlatformVersion(heading, { platform: 'web', version })
  }
  if (platform === 'ios') {
    return headingMatchesPlatformVersion(heading, {
      platform: 'ios',
      version,
      build: String(iosBuild),
    })
  }
  if (platform === 'macos') {
    if (macosTag && headingContainsToken(heading, macosTag)) {
      const found = extractAppleVersionBuild(heading, 'macos')
      if (found) {
        return found.build === String(macosBuild)
          && normalizeComparableVersion(found.version, 'macos') === normalizeComparableVersion(version, 'macos')
      }
      return true
    }
    return headingMatchesPlatformVersion(heading, {
      platform: 'macos',
      version,
      build: String(macosBuild),
    })
  }
  if (platform === 'apple') {
    const iosMatch = headingMatchesPlatformVersion(heading, {
      platform: 'ios',
      version,
      build: String(iosBuild),
    })
    const macMatch = headingMatchesPlatformVersion(heading, {
      platform: 'macos',
      version,
      build: String(macosBuild),
    })
    const macTagMatch = Boolean(macosTag && headingContainsToken(heading, macosTag))
    const foundMac = extractAppleVersionBuild(heading, 'macos')
    const macCompatible = macMatch || (macTagMatch && (!foundMac || (
      foundMac.build === String(macosBuild)
      && normalizeComparableVersion(foundMac.version, 'macos') === normalizeComparableVersion(version, 'macos')
    )))
    return iosMatch && macCompatible
  }
  return false
}

function findMatchingSectionRange(lines, heading, options = {}) {
  const sections = parseSectionRanges(lines)
  const exactPattern = new RegExp(`^${escapeRegExp(heading)}\\s*$`)
  const identity = options.identity

  if (identity) {
    for (const section of sections) {
      if (exactPattern.test(section.heading) || matchesReleaseIdentity(section.heading, identity))
        return section
    }
    return null
  }

  const matchPrefix = options.matchPrefix
    ? String(options.matchPrefix)
    : heading
  const matchPattern = new RegExp(`^${escapeRegExp(matchPrefix)}(?![A-Za-z0-9._-])`)
  for (const section of sections) {
    if (exactPattern.test(section.heading) || matchPattern.test(section.heading))
      return section
  }
  return null
}

function hasDraftSectionForIdentity(markdown, identity) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const sections = parseSectionRanges(lines)
  return sections.some(section => section.hasDraftMarker && matchesReleaseIdentity(section.heading, identity))
}

function buildSectionBlock(heading, bullets, { draft = false, fallbackBullet = DEFAULT_FALLBACK_BULLET } = {}) {
  const items = bullets.length > 0
    ? bullets
    : [fallbackBullet]
  const parts = [`## ${heading}`]
  if (draft)
    parts.push(DRAFT_MARKER_COMMENT)
  parts.push(items.map(item => `- ${item}`).join('\n'))
  return parts.join('\n\n')
}

function upsertChangelogSectionWithMeta(markdown, heading, bullets, options = {}) {
  const normalized = String(markdown ?? '# 更新日志\n').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const draft = Boolean(options.draft)
  const replace = Boolean(options.replace)
  const allowSharedReplace = Boolean(options.allowSharedReplace)
  const platform = options.identity?.platform ?? null
  const sectionBlock = buildSectionBlock(heading, bullets, {
    draft,
    fallbackBullet: options.fallbackBullet ?? DEFAULT_FALLBACK_BULLET,
  })

  const existing = findMatchingSectionRange(lines, heading, options)
  if (existing) {
    if (platform && isSharedHeadingForTarget(existing.heading, platform) && !allowSharedReplace) {
      throw new Error(
        `Refusing to overwrite shared multi-platform CHANGELOG section "## ${existing.heading}" for ${platform}. Edit CHANGELOG.md manually or pass --allow-shared-replace.`,
      )
    }
    if (!existing.hasDraftMarker && draft && !replace) {
      const preservedBullets = []
      const innerCommentState = {
        inComment: false,
        commentBuffer: '',
      }
      for (let i = existing.startLine + 1; i < existing.endLine; i += 1) {
        const { visible } = scanLineStrippingComments(lines[i], innerCommentState)
        const bulletMatch = /^\s*[-*]\s+(\S.*)$/.exec(visible)
        if (bulletMatch)
          preservedBullets.push(bulletMatch[1].trim())
      }
      return {
        content: normalized.endsWith('\n')
          ? normalized
          : `${normalized}\n`,
        preservedCurated: true,
        matchedHeading: existing.heading,
        preservedBullets,
      }
    }
    const before = lines.slice(0, existing.startLine).join('\n').trimEnd()
    const after = lines.slice(existing.endLine).join('\n').trimStart()
    return {
      content: [
        before,
        sectionBlock,
        after,
      ].filter(Boolean).join('\n\n').concat('\n'),
      preservedCurated: false,
      matchedHeading: existing.heading,
    }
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
  return {
    content: [
      head || '# 更新日志',
      sectionBlock,
      tail,
    ].filter(Boolean).join('\n\n').concat('\n'),
    preservedCurated: false,
    matchedHeading: null,
  }
}

export function upsertChangelogSection(markdown, heading, bullets, options = {}) {
  return upsertChangelogSectionWithMeta(markdown, heading, bullets, options).content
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

function extractBulletsFromRawCommits(rawCommits, config) {
  const bullets = []
  const seen = new Set()
  for (const commit of rawCommits) {
    const bullet = formatCommitSubjectToBullet(commit.subject, config)
    if (!bullet || seen.has(bullet))
      continue
    seen.add(bullet)
    bullets.push(bullet)
  }
  return bullets
}

function dedupeRawCommits(lists) {
  const result = []
  const seen = new Set()
  for (const list of lists) {
    for (const commit of list) {
      if (seen.has(commit.sha))
        continue
      seen.add(commit.sha)
      result.push(commit)
    }
  }
  return result
}

export function prepareRelease(options) {
  const platform = String(options.platform ?? '').trim().toLowerCase()
  if (!SUPPORTED_TARGETS.includes(platform))
    throw new Error(`Unsupported platform "${options.platform}". Expected one of: ${SUPPORTED_TARGETS.join(', ')}`)

  const cwd = options.cwd ?? process.cwd()
  const config = options.config ?? loadReleaseNotesConfig(cwd, options.configPath)
  const date = options.date ?? formatTodayDate()
  const dryRun = Boolean(options.dryRun)
  const replace = Boolean(options.replace)
  const allowSharedReplace = Boolean(options.allowSharedReplace)
  const keepBuild = Boolean(options.keepBuild)
  const explicitPrevRef = String(options.prevRef ?? '').trim() || null
  const changelogRelPath = config.changelog
  const changelogPath = path.resolve(cwd, changelogRelPath)

  // Validate curated notes BEFORE reading/mutating any target files.
  let curatedNotes = null
  if (options.notesFile !== undefined) {
    if (!String(options.notesFile).trim())
      throw new Error('--notes-file must not be empty')
    curatedNotes = parseCuratedNotes(readNotesFile(options.notesFile, cwd))
  }
  else if (Array.isArray(options.notes)) {
    curatedNotes = parseCuratedNotes(options.notes.join('\n'))
  }
  else if (options.notes !== undefined) {
    curatedNotes = parseCuratedNotes(options.notes)
  }

  const mode = curatedNotes
    ? 'curated'
    : 'draft'
  const prevChangelog = existsSync(changelogPath)
    ? readFileSync(changelogPath, 'utf8')
    : '# 更新日志\n'

  const fileChanges = []
  let heading = ''
  let identity = null
  let bullets = []
  let commits = []
  let prevRef = null
  let headSha = null
  let truncated = false
  let historyError = null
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
    if (nextGradle !== gradleContent) {
      fileChanges.push({
        path: gradleRelPath,
        absPath: gradlePath,
        content: nextGradle,
      })
    }

    const resolvedPrev = explicitPrevRef ?? findPreviousPlatformTag('android', {
      currentTag: `v${version}`,
      cwd,
      config,
    })
    const raw = collectPlatformRawCommits({
      platform: 'android',
      prevRef: resolvedPrev,
      cwd,
      config,
    })
    if (explicitPrevRef && raw.error)
      throw new Error(`Invalid --prev-ref "${explicitPrevRef}": ${raw.error}`)
    if (raw.error)
      historyError = raw.error

    commits = raw.commits
    prevRef = raw.prevRef
    headSha = raw.headSha
    truncated = raw.truncated
    bullets = curatedNotes ?? extractBulletsFromRawCommits(raw.commits, config)
    heading = buildChangelogHeading({
      platform: 'android',
      version,
      date,
    })
    identity = {
      platform: 'android',
      version,
      tag: `v${version}`,
    }
    summary = {
      platform,
      version,
      versionCode: nextCode,
      prevTag: resolvedPrev,
    }
    nextSteps = mode === 'draft'
      ? [
          `审阅并润色 ${changelogRelPath} 中的草稿条目为面向用户的简体中文，并移除 ${DRAFT_MARKER_COMMENT}`,
          `node ../ylf/.github/actions/release-notes/release-notes.mjs resolve --platform android --tag v${version} --missing-changelog error --json`,
          `git add ${changelogRelPath} ${gradleRelPath} && git commit -m "chore(android): prepare v${version}"`,
          `git tag v${version} && git push origin main v${version}`,
        ]
      : [
          `node ../ylf/.github/actions/release-notes/release-notes.mjs resolve --platform android --tag v${version} --missing-changelog error --json`,
          `git add ${changelogRelPath} ${gradleRelPath} && git commit -m "chore(android): prepare v${version}"`,
          `git tag v${version} && git push origin main v${version}`,
        ]
  }
  else if (platform === 'windows') {
    const version = String(options.version ?? '').trim()
    if (!version)
      throw new Error('--version <X.Y.Z> is required for windows')
    validateSemver(version, true)

    const resolvedPrev = explicitPrevRef ?? findPreviousPlatformTag('windows', {
      currentTag: `windows-v${version}`,
      cwd,
      config,
    })
    const raw = collectPlatformRawCommits({
      platform: 'windows',
      prevRef: resolvedPrev,
      cwd,
      config,
    })
    if (explicitPrevRef && raw.error)
      throw new Error(`Invalid --prev-ref "${explicitPrevRef}": ${raw.error}`)
    if (raw.error)
      historyError = raw.error

    commits = raw.commits
    prevRef = raw.prevRef
    headSha = raw.headSha
    truncated = raw.truncated
    bullets = curatedNotes ?? extractBulletsFromRawCommits(raw.commits, config)
    heading = buildChangelogHeading({
      platform: 'windows',
      version,
      date,
    })
    identity = {
      platform: 'windows',
      version,
      tag: `windows-v${version}`,
    }
    summary = {
      platform,
      version,
      prevTag: resolvedPrev,
    }
    nextSteps = mode === 'draft'
      ? [
          `审阅并润色 ${changelogRelPath} 中的草稿条目为面向用户的简体中文，并移除 ${DRAFT_MARKER_COMMENT}`,
          `node ../ylf/.github/actions/release-notes/release-notes.mjs resolve --platform windows --tag windows-v${version} --version ${version} --missing-changelog error --json`,
          `git add ${changelogRelPath} && git commit -m "chore(windows): prepare windows-v${version}"`,
          `git tag windows-v${version} && git push origin main windows-v${version}`,
        ]
      : [
          `node ../ylf/.github/actions/release-notes/release-notes.mjs resolve --platform windows --tag windows-v${version} --version ${version} --missing-changelog error --json`,
          `git add ${changelogRelPath} && git commit -m "chore(windows): prepare windows-v${version}"`,
          `git tag windows-v${version} && git push origin main windows-v${version}`,
        ]
  }
  else if (platform === 'web') {
    const version = String(options.version ?? '').trim()
    if (!version)
      throw new Error('--version <X.Y.Z> is required for web')
    validateSemver(version)

    const resolvedPrev = explicitPrevRef ?? findPreviousPlatformTag('web', {
      currentTag: `web-v${version}`,
      cwd,
      config,
    })
    const raw = collectPlatformRawCommits({
      platform: 'web',
      prevRef: resolvedPrev,
      cwd,
      config,
    })
    if (explicitPrevRef && raw.error)
      throw new Error(`Invalid --prev-ref "${explicitPrevRef}": ${raw.error}`)
    if (raw.error)
      historyError = raw.error

    commits = raw.commits
    prevRef = raw.prevRef
    headSha = raw.headSha
    truncated = raw.truncated
    bullets = curatedNotes ?? extractBulletsFromRawCommits(raw.commits, config)
    heading = buildChangelogHeading({
      platform: 'web',
      version,
      date,
    })
    identity = {
      platform: 'web',
      version,
      tag: `web-v${version}`,
    }
    summary = {
      platform,
      version,
      prevTag: resolvedPrev,
    }
    nextSteps = mode === 'draft'
      ? [
          `审阅并润色 ${changelogRelPath} 中的草稿条目为面向用户的简体中文，并移除 ${DRAFT_MARKER_COMMENT}`,
          `node ../ylf/.github/actions/release-notes/release-notes.mjs resolve --platform web --tag web-v${version} --missing-changelog error --json`,
          `git add ${changelogRelPath} && git commit -m "chore(web): prepare web-v${version}"`,
          `git tag web-v${version} && git push origin main web-v${version}`,
        ]
      : [
          `node ../ylf/.github/actions/release-notes/release-notes.mjs resolve --platform web --tag web-v${version} --missing-changelog error --json`,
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
    const macosTag = String(options.macosTag ?? '').trim()
    if (macosTag && !/^macos-v\d+\.\d+\.\d+$/.test(macosTag))
      throw new Error(`Invalid --macos-tag "${macosTag}" (expected macos-vX.Y.Z)`)

    const existingDraftIdentity = {
      platform,
      version,
      iosBuild: currentIos.build,
      macosBuild: currentMacos.build,
      macosTag,
    }
    const autoKeepCurrentBuilds = Boolean(
      curatedNotes
      && options.iosBuild === undefined
      && options.macosBuild === undefined
      && hasDraftSectionForIdentity(prevChangelog, existingDraftIdentity),
    )

    const iosBuild = options.iosBuild !== undefined
      ? Number.parseInt(String(options.iosBuild), 10)
      : (platform === 'macos' || keepBuild || autoKeepCurrentBuilds
          ? currentIos.build
          : currentIos.build + 1)
    const macosBuild = options.macosBuild !== undefined
      ? Number.parseInt(String(options.macosBuild), 10)
      : (platform === 'ios' || keepBuild || autoKeepCurrentBuilds
          ? currentMacos.build
          : currentMacos.build + 1)

    if (!Number.isInteger(iosBuild) || iosBuild <= 0)
      throw new Error(`Invalid --ios-build "${options.iosBuild}"`)
    if (!Number.isInteger(macosBuild) || macosBuild <= 0)
      throw new Error(`Invalid --macos-build "${options.macosBuild}"`)

    if (platform === 'apple' || platform === 'ios') {
      const nextIos = updateAppleProjectYml(iosContent, { version, build: iosBuild })
      if (nextIos !== iosContent) {
        fileChanges.push({
          path: iosRelPath,
          absPath: iosPath,
          content: nextIos,
        })
      }
    }
    if (platform === 'apple' || platform === 'macos') {
      const nextMacos = updateAppleProjectYml(macosContent, { version, build: macosBuild })
      if (nextMacos !== macosContent) {
        fileChanges.push({
          path: macosRelPath,
          absPath: macosPath,
          content: nextMacos,
        })
      }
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

    const iosPrevRef = explicitPrevRef ?? findPreviousPlatformTag('ios', {
      currentTag: macosTag,
      cwd,
      config,
    })
    const macosPrevRef = explicitPrevRef ?? findPreviousPlatformTag('macos', {
      currentTag: macosTag,
      cwd,
      config,
    })
    const iosRaw = (platform === 'apple' || platform === 'ios')
      ? collectPlatformRawCommits({ platform: 'ios', prevRef: iosPrevRef, cwd, config })
      : null
    const macosRaw = (platform === 'apple' || platform === 'macos')
      ? collectPlatformRawCommits({ platform: 'macos', prevRef: macosPrevRef, cwd, config })
      : null
    if (explicitPrevRef && iosRaw?.error)
      throw new Error(`Invalid --prev-ref "${explicitPrevRef}": ${iosRaw.error}`)
    if (explicitPrevRef && macosRaw?.error)
      throw new Error(`Invalid --prev-ref "${explicitPrevRef}": ${macosRaw.error}`)
    if (iosRaw?.error || macosRaw?.error)
      historyError = [iosRaw?.error, macosRaw?.error].filter(Boolean).join('; ')

    const iosBullets = iosRaw
      ? extractBulletsFromRawCommits(iosRaw.commits, config)
      : []
    const macosBullets = macosRaw
      ? extractBulletsFromRawCommits(macosRaw.commits, config)
      : []

    commits = dedupeRawCommits([
      iosRaw?.commits ?? [],
      macosRaw?.commits ?? [],
    ])
    prevRef = platform === 'ios'
      ? iosPrevRef
      : platform === 'macos'
        ? macosPrevRef
        : (iosPrevRef === macosPrevRef ? iosPrevRef : { ios: iosPrevRef, macos: macosPrevRef })
    headSha = iosRaw?.headSha ?? macosRaw?.headSha ?? null
    truncated = Boolean(iosRaw?.truncated || macosRaw?.truncated)

    bullets = curatedNotes ?? (platform === 'apple'
      ? mergeAppleBullets(iosBullets, macosBullets)
      : (platform === 'ios'
          ? iosBullets
          : macosBullets))

    heading = buildChangelogHeading({
      platform,
      version,
      iosBuild,
      macosBuild,
      macosTag,
      date,
    })
    identity = {
      platform,
      version,
      iosBuild,
      macosBuild,
      macosTag,
    }
    summary = {
      platform,
      version,
      iosBuild,
      macosBuild,
      ...(macosTag
        ? { macosTag }
        : {}),
      iosPrevTag: iosPrevRef,
      macosPrevTag: macosPrevRef,
      ...(keepBuild || autoKeepCurrentBuilds
        ? { keptCurrentBuild: true }
        : {}),
    }
    const stageFiles = [changelogRelPath]
    if (platform === 'apple' || platform === 'ios')
      stageFiles.push(iosRelPath)
    if (platform === 'apple' || platform === 'macos')
      stageFiles.push(macosRelPath)
    if (existsSync(docPath) && (fileChanges.some(item => item.path === docRelPath) || keepBuild || autoKeepCurrentBuilds))
      stageFiles.push(docRelPath)
    for (const item of fileChanges) {
      if (!stageFiles.includes(item.path))
        stageFiles.push(item.path)
    }

    nextSteps = [
      mode === 'draft'
        ? `审阅并润色 ${changelogRelPath} 中的草稿条目为面向用户的简体中文（遵循 App Store 审核规范），并移除 ${DRAFT_MARKER_COMMENT}`
        : `核对 ${changelogRelPath} 中的更新说明（遵循 App Store 审核规范）`,
      `git add ${stageFiles.join(' ')} && git commit -m "chore(${platform}): prepare iOS ${version} (${iosBuild}) / macOS ${version} (${macosBuild})"`,
      `推送到 main 且 Apple CI 全绿后，按仓库 release-apple.yml 契约手动触发 Apple Release（macOS 请勿预先创建 tag）`,
    ]
  }

  const upsertResult = upsertChangelogSectionWithMeta(prevChangelog, heading, bullets, {
    identity,
    draft: mode === 'draft',
    replace,
    allowSharedReplace,
    fallbackBullet: config.fallbackBullet,
  })

  if (!upsertResult.preservedCurated) {
    fileChanges.push({
      path: changelogRelPath,
      absPath: changelogPath,
      content: upsertResult.content,
    })
  }

  if (!dryRun) {
    for (const change of fileChanges)
      writeFileSync(change.absPath, change.content, 'utf8')
  }

  const effectiveHeading = upsertResult.preservedCurated && upsertResult.matchedHeading
    ? upsertResult.matchedHeading
    : heading
  const effectiveBullets = upsertResult.preservedCurated && upsertResult.preservedBullets?.length
    ? upsertResult.preservedBullets
    : (bullets.length > 0
        ? bullets
        : [config.fallbackBullet])
  const effectiveNextSteps = upsertResult.preservedCurated
    ? nextSteps.filter(step => !step.includes(DRAFT_MARKER_COMMENT))
    : nextSteps

  return {
    dryRun,
    mode,
    preservedCurated: upsertResult.preservedCurated,
    ...(upsertResult.preservedCurated && upsertResult.matchedHeading !== heading
      ? { proposedHeading: heading }
      : {}),
    summary,
    heading: effectiveHeading,
    bullets: effectiveBullets,
    commits,
    prevRef,
    headSha,
    truncated,
    ...(historyError
      ? { historyError }
      : {}),
    updatedFiles: fileChanges.map(item => item.path),
    nextSteps: effectiveNextSteps,
  }
}

function parseCliArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--'))
      throw new Error(`Unexpected argument: ${token}`)
    const key = token.slice(2)
    if (BOOL_FLAGS.has(key)) {
      args[key] = true
      continue
    }
    if (!VALUE_FLAGS.has(key))
      throw new Error(`Unknown argument: --${key}`)
    const value = argv[i + 1]
    const allowDashValue = key === 'notes-file' && value === '-'
    if (value === undefined || (value.startsWith('--') && !allowDashValue))
      throw new Error(`Missing value for --${key}`)
    args[key] = value
    i += 1
  }
  return args
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (!args.platform)
    throw new Error('Usage: node prepare-release.mjs --platform <android|windows|ios|macos|apple|web> [--version <X.Y.Z>] [--version-code <N>] [--ios-build <N>] [--macos-build <N>] [--macos-tag <macos-vX.Y.Z>] [--date <YYYY-MM-DD>] [--notes-file <path|->] [--prev-ref <ref>] [--keep-build] [--replace] [--allow-shared-replace] [--config <path>] [--cwd <dir>] [--dry-run] [--json]')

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
    notesFile: args['notes-file'],
    prevRef: args['prev-ref'],
    keepBuild: Boolean(args['keep-build']),
    replace: Boolean(args.replace),
    allowSharedReplace: Boolean(args['allow-shared-replace']),
    cwd,
    config,
    dryRun: Boolean(args['dry-run']),
  })

  if (result.historyError) {
    process.stderr.write(
      `[prepare-release] Warning: Failed to inspect git history: ${result.historyError}\n`,
    )
  }
  if (result.mode === 'draft' && !result.preservedCurated) {
    process.stderr.write(
      `[prepare-release] Draft section generated with ${DRAFT_MARKER_COMMENT}. Translate/curate into user-facing Simplified Chinese and re-run with --notes-file (or edit CHANGELOG.md and remove the marker) before releasing.\n`,
    )
  }
  if (result.preservedCurated) {
    process.stderr.write(
      `[prepare-release] Preserved existing curated CHANGELOG section "## ${result.heading}". Pass --notes-file or --replace to overwrite it.\n`,
    )
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  const lines = [
    result.dryRun
      ? '[dry-run] 未写入任何文件'
      : '已更新发布文件',
    `模式：${result.mode === 'curated' ? 'curated' : 'draft'}`,
    `版本区块：## ${result.heading}`,
    `涉及文件：${result.updatedFiles.length > 0 ? result.updatedFiles.join(', ') : '(无)'}`,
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
