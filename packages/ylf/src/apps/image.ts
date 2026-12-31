export async function normalizeIcon(file: string) {
  const { default: sharp } = await import('sharp')
  const image = sharp(file, { limitInputPixels: 40_000_000 })
  const { format, pages } = await image.metadata()
  if (!['png', 'jpeg', 'webp'].includes(format) || (pages && pages > 1))
    throw new Error('请选择静态 PNG、JPEG 或 WebP 图片')
  const png = await image.rotate().resize(1024, 1024, {
    fit: 'contain',
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  }).png().toBuffer()
  if (png.length > 4194304)
    throw new Error('图标转换后需在 4 MB 以内')
  return png
}
