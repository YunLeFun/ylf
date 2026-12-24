import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const PLATFORMS = [
  'android',
  'windows',
  'ios',
  'macos',
  'web',
]

export const PLATFORM_PATHS = {
  android: ['apps/android'],
  windows: ['apps/windows'],
  macos: [
    'apps/macos',
    'apps/ios/Shared',
    'apps/apple',
  ],
  ios: [
    'apps/ios',
    'apps/apple',
  ],
  web: ['apps/web'],
}

export const PLATFORM_TAG_SPECS = {
  android: {
    globs: ['v[0-9]*.[0-9]*.[0-9]*'],
    regex: /^v(\d+\.\d+\.\d+)$/,
  },
  windows: {
    globs: ['windows-v[0-9]*'],
    regex: /^windows-v(\d+\.\d+\.\d+(?:\.\d+)?)$/,
  },
  macos: {
    globs: ['macos-v[0-9]*'],
    regex: /^macos-v(\d+\.\d+\.\d+)$/,
  },
  ios: {
    globs: [
      'ios-v[0-9]*',
      'macos-v[0-9]*',
    ],
    regex: /^(?:ios|macos)-v(\d+\.\d+\.\d+)$/,
  },
  web: {
    globs: ['web-v[0-9]*'],
    regex: /^web-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/,
  },
}

const DEFAULT_INCLUDED_COMMIT_TYPES = [
  'feat',
  'fix',
  'perf',
  'style',
]

const DEFAULT_EXCLUDED_COMMIT_TYPES = [
  'ci',
  'chore',
  'test',
  'docs',
  'build',
  'refactor',
]

export const DEFAULT_FALLBACK_BULLET = '例行维护与稳定性优化。'

const PLATFORM_ALIAS_MAP = {
  android: ['android'],
  windows: ['windows'],
  win: ['windows'],
  ios: ['ios'],
  ipados: ['ios'],
  macos: ['macos'],
  mac: ['macos'],
  apple: [
    'ios',
    'macos',
  ],
  web: ['web'],
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripHtmlComments(markdown) {
  return markdown.replace(/<!--[\s\S]*?-->/g, '')
}

function extractPlatformsFromText(text) {
  const found = new Set()
  const lower = text.toLowerCase()
  const checks = [
    [
      /\bandroid\b/,
      'android',
    ],
    [
      /\bwindows\b/,
      'windows',
    ],
    [
      /\bios\b|\bipados\b/,
      'ios',
    ],
    [
      /\bmacos\b/,
      'macos',
    ],
    [
      /\bapple\b/,
      'apple',
    ],
    [
      /\bweb\b/,
      'web',
    ],
  ]
  for (const [pattern, name] of checks) {
    if (!pattern.test(lower))
      continue
    for (const expanded of PLATFORM_ALIAS_MAP[name])
      found.add(expanded)
  }
  return found
}

export function loadReleaseNotesConfig(cwd = process.cwd(), configPath = '') {
  const hasExplicitPath = Boolean(String(configPath ?? '').trim())
  const resolvedPath = hasExplicitPath
    ? path.resolve(cwd, configPath)
    : path.join(cwd, '.github', 'release-notes.json')

  const defaultConfig = {
    changelog: 'CHANGELOG.md',
    fallbackBullet: DEFAULT_FALLBACK_BULLET,
    includedCommitTypes: [...DEFAULT_INCLUDED_COMMIT_TYPES],
    excludedCommitTypes: [...DEFAULT_EXCLUDED_COMMIT_TYPES],
    versionFiles: {
      androidGradle: 'apps/android/app/build.gradle.kts',
      iosProject: 'apps/ios/project.yml',
      macosProject: 'apps/macos/project.yml',
      appleReleaseDoc: 'docs/apple-release.md',
    },
    platforms: Object.fromEntries(
      PLATFORMS.map(name => [
        name,
        {
          paths: [...PLATFORM_PATHS[name]],
          tagGlobs: [...PLATFORM_TAG_SPECS[name].globs],
          tagRegex: PLATFORM_TAG_SPECS[name].regex,
        },
      ]),
    ),
    configPath: null,
  }

  if (!existsSync(resolvedPath)) {
    if (hasExplicitPath)
      throw new Error(`Release notes config not found: ${resolvedPath}`)
    return defaultConfig
  }

  const raw = JSON.parse(readFileSync(resolvedPath, 'utf8'))
  const mergedPlatforms = { ...defaultConfig.platforms }
  if (raw && typeof raw.platforms === 'object' && raw.platforms !== null) {
    for (const [key, value] of Object.entries(raw.platforms)) {
      const name = String(key).trim().toLowerCase()
      if (!PLATFORMS.includes(name) || !value || typeof value !== 'object')
        continue
      const base = mergedPlatforms[name]
      mergedPlatforms[name] = {
        paths: Array.isArray(value.paths)
          ? value.paths.map(String).filter(Boolean)
          : base.paths,
        tagGlobs: Array.isArray(value.tagGlobs)
          ? value.tagGlobs.map(String).filter(Boolean)
          : base.tagGlobs,
        tagRegex: typeof value.tagRegex === 'string' && value.tagRegex.trim()
          ? new RegExp(value.tagRegex)
          : base.tagRegex,
      }
    }
  }

  return {
    changelog: typeof raw?.changelog === 'string' && raw.changelog.trim()
      ? raw.changelog.trim()
      : defaultConfig.changelog,
    fallbackBullet: typeof raw?.fallbackBullet === 'string' && raw.fallbackBullet.trim()
      ? raw.fallbackBullet.trim()
      : defaultConfig.fallbackBullet,
    includedCommitTypes: Array.isArray(raw?.includedCommitTypes)
      ? raw.includedCommitTypes.map(item => String(item).trim().toLowerCase()).filter(Boolean)
      : defaultConfig.includedCommitTypes,
    excludedCommitTypes: Array.isArray(raw?.excludedCommitTypes)
      ? raw.excludedCommitTypes.map(item => String(item).trim().toLowerCase()).filter(Boolean)
      : defaultConfig.excludedCommitTypes,
    versionFiles: {
      ...defaultConfig.versionFiles,
      ...(raw?.versionFiles && typeof raw.versionFiles === 'object'
        ? Object.fromEntries(
            Object.entries(raw.versionFiles)
              .filter(([, value]) => typeof value === 'string' && value.trim())
              .map(([key, value]) => [key, value.trim()]),
          )
        : {}),
    },
    platforms: mergedPlatforms,
    configPath: resolvedPath,
  }
}

export function normalizePlatform(raw) {
  const value = String(raw ?? '').trim().toLowerCase()
  if (!PLATFORMS.includes(value))
    throw new Error(`Unsupported platform "${raw}". Expected one of: ${PLATFORMS.join(', ')}`)
  return value
}

export function parseChangelogSections(markdown) {
  const cleaned = stripHtmlComments(String(markdown ?? ''))
  const lines = cleaned.replace(/\r\n?/g, '\n').split('\n')
  const sections = []
  let current = null

  for (const line of lines) {
    const headingMatch = /^##\s+(\S.*)$/.exec(line)
    if (headingMatch) {
      if (current)
        sections.push(current)
      current = {
        heading: headingMatch[1].trim(),
        bullets: [],
      }
      continue
    }
    if (!current)
      continue
    const bulletMatch = /^\s*[-*]\s+(\S.*)$/.exec(line)
    if (bulletMatch)
      current.bullets.push(bulletMatch[1].trim())
  }
  if (current)
    sections.push(current)

  return sections
}

export function filterBulletsForPlatform(bullets, platform) {
  const target = normalizePlatform(platform)
  const result = []
  const seen = new Set()

  for (const raw of bullets) {
    let text = String(raw ?? '').trim()
    if (!text)
      continue
    const tagPrefixMatch = /^\[([^\]]+)\]\s*(\S.*)$/.exec(text)
    if (tagPrefixMatch) {
      const labelTokens = tagPrefixMatch[1]
        .split(/[/,、|&\s]+/)
        .map(token => token.trim().toLowerCase())
        .filter(Boolean)
      const mentioned = new Set()
      let allKnown = labelTokens.length > 0
      for (const token of labelTokens) {
        const mapped = PLATFORM_ALIAS_MAP[token]
        if (!mapped) {
          allKnown = false
          break
        }
        for (const p of mapped)
          mentioned.add(p)
      }
      if (allKnown && mentioned.size > 0) {
        if (!mentioned.has(target))
          continue
        text = tagPrefixMatch[2].trim()
      }
    }
    if (!text || seen.has(text))
      continue
    seen.add(text)
    result.push(text)
  }

  return result
}

function headingContainsToken(heading, token) {
  const trimmed = String(token ?? '').trim()
  if (!trimmed)
    return false
  const pattern = new RegExp(`(?<![A-Za-z0-9._-])${escapeRegExp(trimmed)}(?![A-Za-z0-9._-])`, 'i')
  return pattern.test(heading)
}

function headingMatchesPlatformVersion(heading, { platform, version, build }) {
  const mentioned = extractPlatformsFromText(heading)
  if (!mentioned.has(platform))
    return false

  const trimmedVersion = String(version ?? '').trim()
  const trimmedBuild = String(build ?? '').trim()

  if (trimmedBuild && (platform === 'ios' || platform === 'macos')) {
    const label = platform === 'ios'
      ? 'ios'
      : 'macos'
    const buildPattern = trimmedVersion
      ? new RegExp(`\\b${label}\\s+v?${escapeRegExp(trimmedVersion)}\\s*\\(\\s*${escapeRegExp(trimmedBuild)}\\s*\\)`, 'i')
      : new RegExp(`\\b${label}\\b[^·与和,，]*\\(\\s*${escapeRegExp(trimmedBuild)}\\s*\\)`, 'i')
    return buildPattern.test(heading)
  }

  if (!trimmedVersion)
    return false

  const normalizedVersion = trimmedVersion.replace(/^v/i, '')
  const versionPattern = new RegExp(`(?<![A-Za-z0-9.])v?${escapeRegExp(normalizedVersion)}(?![0-9.])`, 'i')
  return versionPattern.test(heading)
}

function isUnreleasedHeading(heading) {
  return /未发布|unreleased/i.test(heading)
}

export function findMatchingChangelogSection(sections, options) {
  const platform = normalizePlatform(options.platform)
  const tag = String(options.tag ?? '').trim()
  const version = String(options.version ?? '').trim()
  const build = String(options.build ?? '').trim()

  // Priority 1: exact tag match or platform + version/build match.
  for (const section of sections) {
    if (tag && headingContainsToken(section.heading, tag)) {
      return {
        section,
        source: 'changelog-version',
      }
    }
    if (headingMatchesPlatformVersion(section.heading, { platform, version, build })) {
      return {
        section,
        source: 'changelog-version',
      }
    }
  }

  // Priority 2: unreleased section matching all platforms or explicitly naming this platform.
  for (const section of sections) {
    if (!isUnreleasedHeading(section.heading))
      continue
    const mentioned = extractPlatformsFromText(section.heading)
    if (mentioned.size === 0 || mentioned.has(platform)) {
      return {
        section,
        source: 'changelog-unreleased',
      }
    }
  }

  return null
}

export function formatCommitSubjectToBullet(subject, options = {}) {
  const raw = String(subject ?? '').trim()
  if (!raw || /^merge\b/i.test(raw))
    return null

  const match = /^([a-z]+)(?:\([^)]*\))?!?:\s*(\S.*)$/i.exec(raw)
  if (!match)
    return null

  const includedTypes = options.includedCommitTypes
    ? new Set(options.includedCommitTypes.map(item => String(item).toLowerCase()))
    : new Set(DEFAULT_INCLUDED_COMMIT_TYPES)
  const excludedTypes = options.excludedCommitTypes
    ? new Set(options.excludedCommitTypes.map(item => String(item).toLowerCase()))
    : new Set(DEFAULT_EXCLUDED_COMMIT_TYPES)

  const type = match[1].toLowerCase()
  if (excludedTypes.has(type) || !includedTypes.has(type))
    return null

  const summary = match[2].trim()
  return summary || null
}

function runGit(args, cwd) {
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

export function findPreviousPlatformTag(platform, options = {}) {
  const target = normalizePlatform(platform)
  const cwd = options.cwd ?? process.cwd()
  const config = options.config ?? loadReleaseNotesConfig(cwd, options.configPath)
  const spec = config.platforms[target]
  const currentTag = String(options.currentTag ?? '').trim()
  const ref = String(options.ref ?? 'HEAD').trim() || 'HEAD'

  for (const glob of spec.tagGlobs) {
    let output = ''
    try {
      output = runGit([
        'tag',
        '--merged',
        ref,
        '--list',
        glob,
        '--sort=-creatordate',
      ], cwd)
    }
    catch {
      continue
    }
    const tags = output
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
    const candidate = tags.find(tag => tag !== currentTag && spec.tagRegex.test(tag))
    if (candidate)
      return candidate
  }

  return null
}

export function collectPlatformCommits(options) {
  const platform = normalizePlatform(options.platform)
  const ref = String(options.ref ?? 'HEAD').trim() || 'HEAD'
  const cwd = options.cwd ?? process.cwd()
  const config = options.config ?? loadReleaseNotesConfig(cwd, options.configPath)
  const paths = config.platforms[platform].paths
  const prevTag = options.prevTag ?? null

  const args = [
    'log',
    '--no-merges',
    '--format=%s',
  ]
  if (prevTag) {
    args.push(`${prevTag}..${ref}`)
  }
  else {
    args.push(
      '-n',
      '20',
      ref,
    )
  }
  args.push('--', ...paths)

  let output = ''
  try {
    output = runGit(args, cwd)
  }
  catch {
    return []
  }

  const bullets = []
  const seen = new Set()
  for (const line of output.split('\n')) {
    const bullet = formatCommitSubjectToBullet(line, config)
    if (!bullet || seen.has(bullet))
      continue
    seen.add(bullet)
    bullets.push(bullet)
  }
  return bullets
}

export function formatReleaseNotes(bullets, format = 'markdown', fallbackBullet = DEFAULT_FALLBACK_BULLET) {
  const items = bullets.length > 0
    ? bullets
    : [fallbackBullet]
  const lines = items.map(item => `- ${item}`)
  if (format === 'plain')
    return lines.join('\n')
  return `### 更新内容\n\n${lines.join('\n')}`
}

export function truncateToMaxLength(text, maxLength) {
  const limit = Number(maxLength)
  if (!Number.isFinite(limit) || limit <= 0)
    return text
  const normalized = String(text ?? '')
  if (normalized.length <= limit)
    return normalized

  const lineSuffix = '\n- …'
  const inlineSuffix = '…'
  if (limit <= inlineSuffix.length)
    return normalized.slice(0, limit)

  const targetForLines = limit - lineSuffix.length
  if (targetForLines > 0) {
    const slice = normalized.slice(0, targetForLines)
    const lastNewline = slice.lastIndexOf('\n')
    if (lastNewline > 0) {
      const kept = slice.slice(0, lastNewline).trimEnd()
      if (kept)
        return `${kept}${lineSuffix}`
    }
  }

  return `${normalized.slice(0, limit - inlineSuffix.length).trimEnd()}${inlineSuffix}`
}

export function upsertManagedBlock(existingBody, markerName, content, position = 'append') {
  const startMarker = `<!-- ${markerName}:start -->`
  const endMarker = `<!-- ${markerName}:end -->`
  const trimmedContent = String(content ?? '').trim()
  const block = `${startMarker}\n${trimmedContent}\n${endMarker}`
  const body = String(existingBody ?? '').trim()
  const pattern = new RegExp(`${escapeRegExp(startMarker)}[\\s\\S]*?${escapeRegExp(endMarker)}`)

  if (pattern.test(body))
    return body.replace(pattern, () => block)

  if (!body)
    return block

  if (position === 'prepend')
    return `${block}\n\n${body}`

  return `${body}\n\n${block}`
}

/**
 * @param {object} [options]
 * @param {string} [options.existingBody]
 * @param {Array<{ marker: string, content: string }>} [options.prependBlocks]
 * @param {Array<{ marker: string, content: string }>} [options.appendBlocks]
 */
export function mergeReleaseBody({ existingBody = '', prependBlocks = [], appendBlocks = [] } = {}) {
  let body = String(existingBody ?? '')
  for (const block of prependBlocks) {
    if (!block || !block.marker)
      continue
    const content = String(block.content ?? '').trim()
    if (!content)
      continue
    body = upsertManagedBlock(body, block.marker, content, 'prepend')
  }
  for (const block of appendBlocks) {
    if (!block || !block.marker)
      continue
    const content = String(block.content ?? '').trim()
    if (!content)
      continue
    body = upsertManagedBlock(body, block.marker, content, 'append')
  }
  return body.trim()
}

export function resolveReleaseNotes(options) {
  const platform = normalizePlatform(options.platform)
  const format = options.format === 'plain'
    ? 'plain'
    : 'markdown'
  const cwd = options.cwd ?? process.cwd()
  const config = options.config ?? loadReleaseNotesConfig(cwd, options.configPath)
  const maxLength = options.maxLength
  const overrideNotes = String(options.overrideNotes ?? '').trim()

  if (overrideNotes) {
    return {
      platform,
      source: 'override',
      heading: null,
      prevTag: null,
      bullets: [],
      text: truncateToMaxLength(overrideNotes, maxLength),
    }
  }

  const changelogPath = options.changelogPath ?? path.resolve(cwd, config.changelog)
  const tag = String(options.tag ?? '').trim()
  const version = String(options.version ?? '').trim()
  const build = String(options.build ?? '').trim()
  const ref = String(options.ref ?? 'HEAD').trim() || 'HEAD'

  if (existsSync(changelogPath)) {
    const markdown = readFileSync(changelogPath, 'utf8')
    const sections = parseChangelogSections(markdown)
    const matched = findMatchingChangelogSection(sections, {
      platform,
      tag,
      version,
      build,
    })
    if (matched) {
      const bullets = filterBulletsForPlatform(matched.section.bullets, platform)
      if (bullets.length > 0) {
        return {
          platform,
          source: matched.source,
          heading: matched.section.heading,
          prevTag: null,
          bullets,
          text: truncateToMaxLength(formatReleaseNotes(bullets, format, config.fallbackBullet), maxLength),
        }
      }
    }
  }

  const prevTag = findPreviousPlatformTag(platform, {
    currentTag: tag,
    ref,
    cwd,
    config,
  })
  const bullets = collectPlatformCommits({
    platform,
    prevTag,
    ref,
    cwd,
    config,
  })
  const source = bullets.length > 0
    ? 'git-log'
    : 'fallback'
  const finalBullets = bullets.length > 0
    ? bullets
    : [config.fallbackBullet]

  return {
    platform,
    source,
    heading: null,
    prevTag,
    bullets: finalBullets,
    text: truncateToMaxLength(formatReleaseNotes(finalBullets, format, config.fallbackBullet), maxLength),
  }
}

export function writeGithubOutput(outputPath, result) {
  const delimiter = randomBytes(12).toString('hex')
  const payload = [
    `notes<<${delimiter}`,
    result.text,
    delimiter,
    `source=${result.source}`,
    `prev_tag=${result.prevTag ?? ''}`,
    '',
  ].join('\n')
  appendFileSync(outputPath, payload, 'utf8')
}

function parseBlockSpec(raw) {
  const index = String(raw ?? '').indexOf('=')
  if (index <= 0 || index === raw.length - 1)
    throw new Error(`Invalid block specification "${raw}". Expected <marker>=<file>`)
  return {
    marker: raw.slice(0, index).trim(),
    file: raw.slice(index + 1).trim(),
  }
}

function parseCliArgs(argv) {
  let command = 'resolve'
  let startIndex = 0
  if (argv[0] && !argv[0].startsWith('--')) {
    command = argv[0]
    startIndex = 1
  }

  const args = {
    command,
    prependBlocks: [],
    appendBlocks: [],
  }
  for (let i = startIndex; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--json') {
      args.json = true
      continue
    }
    if (!token.startsWith('--'))
      throw new Error(`Unexpected argument: ${token}`)
    const key = token.slice(2)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--'))
      throw new Error(`Missing value for --${key}`)
    if (key === 'prepend-block')
      args.prependBlocks.push(parseBlockSpec(value))
    else if (key === 'append-block')
      args.appendBlocks.push(parseBlockSpec(value))
    else
      args[key] = value
    i += 1
  }
  return args
}

function runMergeBodyCommand(args) {
  const existingPath = args['existing-file']
    ? path.resolve(args['existing-file'])
    : null
  const existingBody = existingPath && existsSync(existingPath)
    ? readFileSync(existingPath, 'utf8')
    : ''

  const readBlockList = list => list.map(({ marker, file }) => {
    const absPath = path.resolve(file)
    return {
      marker,
      content: existsSync(absPath)
        ? readFileSync(absPath, 'utf8')
        : '',
    }
  })

  const merged = mergeReleaseBody({
    existingBody,
    prependBlocks: readBlockList(args.prependBlocks),
    appendBlocks: readBlockList(args.appendBlocks),
  })

  if (args.output) {
    const outputPath = path.resolve(args.output)
    writeFileSync(outputPath, `${merged}\n`, 'utf8')
    return
  }

  process.stdout.write(`${merged}\n`)
}

function runResolveCommand(args) {
  if (!args.platform)
    throw new Error('Usage: node release-notes.mjs [resolve] --platform <android|windows|ios|macos|web> [--tag <tag>] [--version <ver>] [--build <num>] [--ref <ref>] [--format markdown|plain] [--changelog <path>] [--config <path>] [--cwd <dir>] [--override-notes <text>] [--max-length <n>] [--output <file>] [--github-output <file>] [--json]')

  const cwd = args.cwd
    ? path.resolve(args.cwd)
    : process.cwd()
  const config = loadReleaseNotesConfig(cwd, args.config)
  const changelogPath = args.changelog
    ? path.resolve(cwd, args.changelog)
    : path.resolve(cwd, config.changelog)

  const maxLength = args['max-length'] !== undefined && args['max-length'] !== ''
    ? Number.parseInt(args['max-length'], 10)
    : undefined
  if (maxLength !== undefined && (!Number.isInteger(maxLength) || maxLength <= 0))
    throw new Error(`Invalid --max-length "${args['max-length']}"`)

  const result = resolveReleaseNotes({
    platform: args.platform,
    tag: args.tag,
    version: args.version,
    build: args.build,
    ref: args.ref,
    format: args.format,
    changelogPath,
    cwd,
    config,
    overrideNotes: args['override-notes'],
    maxLength,
  })

  if (args['github-output'])
    writeGithubOutput(path.resolve(args['github-output']), result)

  if (args.output) {
    const outputPath = path.resolve(args.output)
    writeFileSync(outputPath, `${result.text}\n`, 'utf8')
    return
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  if (!args['github-output'])
    process.stdout.write(`${result.text}\n`)
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.command === 'resolve') {
    runResolveCommand(args)
    return
  }
  if (args.command === 'merge-body') {
    runMergeBodyCommand(args)
    return
  }
  throw new Error(`Unsupported command "${args.command}". Expected: resolve | merge-body`)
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
