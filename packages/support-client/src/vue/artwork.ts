import { BUNDLED_PRODUCT_ARTWORK as RAW_ARTWORK } from 'virtual:yunle-support-artwork'

/** Bundled product icon PNG data URLs indexed by lowercase product ID. */
export const BUNDLED_PRODUCT_ARTWORK: Readonly<Record<string, string>> = RAW_ARTWORK

/**
 * Look up a bundled product icon data URL by product ID (case/whitespace insensitive).
 */
export function getBundledProductArtwork(productId: string): string | undefined {
  const key = productId.trim().toLowerCase()
  if (!key)
    return undefined
  return Object.prototype.hasOwnProperty.call(BUNDLED_PRODUCT_ARTWORK, key)
    ? BUNDLED_PRODUCT_ARTWORK[key]
    : undefined
}
