import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const resourcesDir = new URL('../../apple-support/Sources/YunleSupportUI/Resources/', import.meta.url)
const outputPath = fileURLToPath(new URL('../src/catalog-data.ts', import.meta.url))
const checkOnly = process.argv.includes('--check')

const PRODUCT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const STORE_ID_RE = /^\d{1,18}$/
const ALLOWED_ACCENTS = new Set(['indigo', 'orange', 'blue', 'cyan'])
const BRAND_ICON_IDS = ['wechat', 'github', 'x', 'bilibili']

function isOfficialYunleUrl(raw) {
  if (typeof raw !== 'string')
    return false
  const authorityMatch = /^https:\/\/([^/?#]+)/i.exec(raw)
  if (!authorityMatch)
    return false
  const authority = authorityMatch[1]
  if (authority.includes('@') || authority.includes(':'))
    return false
  let url
  try {
    url = new URL(raw)
  }
  catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port)
    return false
  const host = url.hostname.toLowerCase()
  return host === 'yunle.fun' || host.endsWith('.yunle.fun')
}

function isSafeHttpsUrl(raw) {
  if (typeof raw !== 'string')
    return false
  let url
  try {
    url = new URL(raw)
  }
  catch {
    return false
  }
  return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
}

function validateRecommendations(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw new Error('recommendations.json must be an object')
  if (doc.schemaVersion !== 1)
    throw new Error(`Unsupported recommendations schemaVersion: ${String(doc.schemaVersion)}`)
  if (!Array.isArray(doc.items) || doc.items.length > 32)
    throw new Error('recommendations.json items must be an array of at most 32 entries')

  const seen = new Set()
  const items = doc.items.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error(`recommendations.json items[${idx}] must be an object`)
    if (typeof item.id !== 'string' || !PRODUCT_ID_RE.test(item.id))
      throw new Error(`Invalid product id at items[${idx}]: ${String(item.id)}`)
    if (seen.has(item.id))
      throw new Error(`Duplicate product id: ${item.id}`)
    seen.add(item.id)
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 48)
      throw new Error(`Invalid product name for ${item.id}`)
    if (typeof item.subtitle !== 'string' || item.subtitle.length > 160)
      throw new Error(`Invalid product subtitle for ${item.id}`)
    if (typeof item.systemImage !== 'string' || !item.systemImage.trim())
      throw new Error(`Invalid systemImage for ${item.id}`)
    if (!ALLOWED_ACCENTS.has(item.accentStyle))
      throw new Error(`Invalid accentStyle for ${item.id}: ${String(item.accentStyle)}`)
    if (item.appStoreID !== undefined && (typeof item.appStoreID !== 'string' || !STORE_ID_RE.test(item.appStoreID)))
      throw new Error(`Invalid appStoreID for ${item.id}`)
    if (!isOfficialYunleUrl(item.websiteURL))
      throw new Error(`Invalid websiteURL for ${item.id}: ${String(item.websiteURL)}`)
    if (item.iconURL !== undefined && !isOfficialYunleUrl(item.iconURL))
      throw new Error(`Invalid iconURL for ${item.id}: ${String(item.iconURL)}`)

    const normalized = {
      id: item.id,
      name: item.name,
      subtitle: item.subtitle,
      systemImage: item.systemImage,
      accentStyle: item.accentStyle,
    }
    if (item.appStoreID !== undefined)
      normalized.appStoreID = item.appStoreID
    normalized.websiteURL = item.websiteURL
    if (item.iconURL !== undefined)
      normalized.iconURL = item.iconURL
    return normalized
  })

  return {
    schemaVersion: 1,
    items,
  }
}

function validateSocial(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw new Error('social.json must be an object')
  if (doc.schemaVersion !== 1)
    throw new Error(`Unsupported social schemaVersion: ${String(doc.schemaVersion)}`)
  if (!Array.isArray(doc.items))
    throw new Error('social.json items must be an array')

  const seen = new Set()
  const items = doc.items.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error(`social.json items[${idx}] must be an object`)
    if (typeof item.id !== 'string' || !PRODUCT_ID_RE.test(item.id))
      throw new Error(`Invalid social id at items[${idx}]: ${String(item.id)}`)
    if (seen.has(item.id))
      throw new Error(`Duplicate social id: ${item.id}`)
    seen.add(item.id)
    if (typeof item.title !== 'string' || !item.title.trim())
      throw new Error(`Invalid social title for ${item.id}`)
    if (item.value !== undefined && typeof item.value !== 'string')
      throw new Error(`Invalid social value for ${item.id}`)
    if (item.id === 'wechat') {
      if (item.url !== undefined || !item.value?.trim())
        throw new Error('wechat social entry must have a non-empty value and no url')
    }
    else if (!isSafeHttpsUrl(item.url)) {
      throw new Error(`Invalid social url for ${item.id}: ${String(item.url)}`)
    }

    const normalized = {
      id: item.id,
      title: item.title,
    }
    if (item.value !== undefined)
      normalized.value = item.value
    if (item.url !== undefined)
      normalized.url = item.url
    return normalized
  })

  return {
    schemaVersion: 1,
    items,
  }
}

function parseBrandSvg(id, svg) {
  if (/\btransform\s*=/i.test(svg))
    throw new Error(`Unsupported transform attribute in brand SVG: ${id}`)
  const viewBoxMatch = /\bviewBox\s*=\s*"([^"]+)"/i.exec(svg)
  if (!viewBoxMatch)
    throw new Error(`Missing viewBox in brand SVG: ${id}`)
  const parts = viewBoxMatch[1].trim().split(/\s+/).map(Number)
  if (parts.length !== 4 || parts[0] !== 0 || parts[1] !== 0 || !parts.every(n => Number.isFinite(n) && n >= 0) || parts[2] <= 0 || parts[3] <= 0)
    throw new Error(`Unsupported viewBox in brand SVG ${id}: ${viewBoxMatch[1]}`)
  const pathTags = svg.match(/<path\b[^>]*>/gi) ?? []
  if (pathTags.length !== 1)
    throw new Error(`Expected exactly 1 <path> in brand SVG ${id}, found ${pathTags.length}`)
  const dMatch = /\bd\s*=\s*"([^"]+)"/i.exec(pathTags[0])
  if (!dMatch || !dMatch[1].trim())
    throw new Error(`Missing path data in brand SVG: ${id}`)

  return {
    viewBox: parts.join(' '),
    path: dMatch[1],
  }
}

function quote(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`
}

function formatRecommendations(doc) {
  const rows = doc.items.map((item) => {
    const fields = [
      `      id: ${quote(item.id)},`,
      `      name: ${quote(item.name)},`,
      `      subtitle: ${quote(item.subtitle)},`,
      `      systemImage: ${quote(item.systemImage)},`,
      `      accentStyle: ${quote(item.accentStyle)},`,
    ]
    if (item.appStoreID !== undefined)
      fields.push(`      appStoreID: ${quote(item.appStoreID)},`)
    fields.push(`      websiteURL: ${quote(item.websiteURL)},`)
    if (item.iconURL !== undefined)
      fields.push(`      iconURL: ${quote(item.iconURL)},`)
    return `    {\n${fields.join('\n')}\n    },`
  })
  return `{\n  schemaVersion: ${doc.schemaVersion},\n  items: [\n${rows.join('\n')}\n  ],\n}`
}

function formatSocial(doc) {
  const rows = doc.items.map((item) => {
    const fields = [
      `      id: ${quote(item.id)},`,
      `      title: ${quote(item.title)},`,
    ]
    if (item.value !== undefined)
      fields.push(`      value: ${quote(item.value)},`)
    if (item.url !== undefined)
      fields.push(`      url: ${quote(item.url)},`)
    return `    {\n${fields.join('\n')}\n    },`
  })
  return `{\n  schemaVersion: ${doc.schemaVersion},\n  items: [\n${rows.join('\n')}\n  ],\n}`
}

function formatBrandIcons(icons) {
  const rows = BRAND_ICON_IDS.map((id) => {
    const def = icons[id]
    return `  ${id}: {\n    viewBox: ${quote(def.viewBox)},\n    path: ${quote(def.path)},\n  },`
  })
  return `{\n${rows.join('\n')}\n}`
}

const recommendationsRaw = JSON.parse(readFileSync(new URL('recommendations.json', resourcesDir), 'utf8'))
const socialRaw = JSON.parse(readFileSync(new URL('social.json', resourcesDir), 'utf8'))
const recommendations = validateRecommendations(recommendationsRaw)
const social = validateSocial(socialRaw)

const brandIcons = {}
for (const id of BRAND_ICON_IDS) {
  const svg = readFileSync(new URL(`BrandAssets.xcassets/support-${id}.imageset/icon.svg`, resourcesDir), 'utf8')
  brandIcons[id] = parseBrandSvg(id, svg)
}

const generated = [
  '// Generated by scripts/sync-catalog-resources.mjs — do not edit manually.',
  '',
  `export const BUNDLED_RECOMMENDATIONS_DOCUMENT = ${formatRecommendations(recommendations)} as const`,
  '',
  `export const BUNDLED_SOCIAL_DOCUMENT = ${formatSocial(social)} as const`,
  '',
  `export const SUPPORT_BRAND_ICONS = ${formatBrandIcons(brandIcons)} as const`,
  '',
].join('\n')

if (checkOnly) {
  let existing = ''
  try {
    existing = readFileSync(outputPath, 'utf8')
  }
  catch {
    console.error('Missing src/catalog-data.ts. Run: pnpm --filter @yunlefun/support-client sync:resources')
    process.exit(1)
  }
  if (existing !== generated) {
    console.error('src/catalog-data.ts is out of date with apple-support Resources. Run: pnpm --filter @yunlefun/support-client sync:resources')
    process.exit(1)
  }
}
else {
  writeFileSync(outputPath, generated, 'utf8')
}
