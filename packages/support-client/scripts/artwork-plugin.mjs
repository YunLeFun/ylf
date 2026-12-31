import { Buffer } from 'node:buffer'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const VIRTUAL_ID = 'virtual:yunle-support-artwork'
const RESOLVED_ID = `\0${VIRTUAL_ID}`
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
const MAX_ARTWORK_BYTES = 1_048_576
const PRODUCT_FILE_RE = /^product-([a-z0-9][a-z0-9-]{0,63})\.png$/

const defaultResourcesDir = fileURLToPath(new URL('../../apple-support/Sources/YunleSupportUI/Resources/', import.meta.url))

export function loadBundledProductArtwork(resourcesDir = defaultResourcesDir) {
  const files = readdirSync(resourcesDir)
    .filter(name => PRODUCT_FILE_RE.test(name))
    .sort()

  const artwork = {}
  for (const file of files) {
    const match = PRODUCT_FILE_RE.exec(file)
    const id = match[1]
    const data = readFileSync(new URL(file, `file://${resourcesDir.endsWith('/') ? resourcesDir : `${resourcesDir}/`}`))
    if (data.byteLength > MAX_ARTWORK_BYTES)
      throw new Error(`Product artwork exceeds 1 MiB limit: ${file} (${data.byteLength} bytes)`)
    if (data.byteLength < PNG_SIGNATURE.byteLength || !data.subarray(0, PNG_SIGNATURE.byteLength).equals(PNG_SIGNATURE))
      throw new Error(`Product artwork is not a valid PNG file: ${file}`)
    artwork[id] = `data:image/png;base64,${data.toString('base64')}`
  }

  return artwork
}

export function supportArtworkPlugin(options = {}) {
  const resourcesDir = options.resourcesDir ?? defaultResourcesDir
  return {
    name: 'yunle-support-artwork',
    resolveId(id) {
      if (id === VIRTUAL_ID)
        return RESOLVED_ID
    },
    load(id) {
      if (id !== RESOLVED_ID)
        return
      const artwork = loadBundledProductArtwork(resourcesDir)
      return `export const BUNDLED_PRODUCT_ARTWORK = Object.freeze(${JSON.stringify(artwork, null, 2)})\n`
    },
  }
}
