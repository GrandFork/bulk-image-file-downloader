import sharp from 'sharp'
import type { Inspection } from './inspect.ts'

const maxPixels = 25_000_000
const maxThumbBytes = 10_000 // 1,000 references fit in the 10 MB report budget.
const inputOptions = { limitInputPixels: maxPixels, failOn: 'warning' } as const

export function imageSignature(data: Buffer) {
  const head = data.toString('hex', 0, 12)
  if (head.startsWith('ffd8ff')) return 'jpeg'
  if (head.startsWith('89504e470d0a1a0a')) return 'png'
  if (head.startsWith('474946383761') || head.startsWith('474946383961')) return 'gif'
  if (head.startsWith('424d')) return 'bmp'
  if (head.startsWith('49492a00') || head.startsWith('4d4d002a')) return 'tiff'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  if (/^ftypavi[fs]$/.test(data.toString('latin1', 4, 12))) return 'avif'
}

// Pinned libvips has no BMP loader. Support BI_RGB 24/32-bit DIBs, checking
// the padded extent before touching any row or allocating a thumbnail input.
function bitmap(data: Buffer, thumbnail: boolean) {
  if (data.length < 54) throw new Error('truncated')
  const size = data.readUInt32LE(2)
  const offset = data.readUInt32LE(10)
  const dib = data.readUInt32LE(14)
  const width = data.readInt32LE(18)
  const signedHeight = data.readInt32LE(22)
  const height = Math.abs(signedHeight)
  const step = data.readUInt16LE(28) / 8
  if (size > data.length) throw new Error('truncated')
  if (![40,52,56,108,124].includes(dib) || ![3,4].includes(step) || data.readUInt32LE(30)) throw new Error('unsupported_type')
  if (size !== data.length || offset < 14 + dib || width < 1 || !height || data.readUInt16LE(26) !== 1) throw new Error('corrupt')
  if (width * height > maxPixels) throw new Error('pixel_limit')
  const stride = Math.ceil(width * step / 4) * 4
  if (offset + stride * height > size) throw new Error('corrupt')
  if (!thumbnail) return { width, height }
  const rgb = Buffer.allocUnsafe(width * height * 3)
  for (let y = 0, out = 0; y < height; y++) {
    let i = offset + (signedHeight < 0 ? y : height-1-y) * stride
    for (let x = 0; x < width; x++, i += step) {
      rgb[out++] = data[i+2]
      rgb[out++] = data[i+1]
      rgb[out++] = data[i]
    }
  }
  return { width, height, decoder: sharp(rgb, { ...inputOptions, raw: { width, height, channels: 3 } }) }
}

export async function inspectImage(data: Buffer, format: string, hint: string, thumbnail: boolean):
  Promise<Inspection & { jpeg?: Buffer }> {
  const ext = format === 'jpeg' && hint !== 'jpeg' ? 'jpg' : format === 'tiff' && hint === 'tif' ? 'tif' : format
  const info: Inspection = { type: 'image/' + format, ext }
  try {
    let decoder: sharp.Sharp | undefined
    if (format === 'bmp') {
      const bmp = bitmap(data, thumbnail)
      info.width = bmp.width
      info.height = bmp.height
      decoder = bmp.decoder
    } else {
      if ((format === 'jpeg' && data.lastIndexOf(Buffer.from([255,217])) < 0)
        || (format === 'png' && data.lastIndexOf('IEND') < 0)
        || (format === 'gif' && data.at(-1) !== 59)
        || (format === 'webp' && data.readUInt32LE(4) + 8 > data.length)) throw new Error('truncated')
      decoder = sharp(data, inputOptions)
      const meta = await decoder.metadata()
      if ((meta.pages ?? 1) > 1) throw new Error('frame_limit')
      if (meta.width * meta.height > maxPixels) throw new Error('pixel_limit')
      if (format === 'avif' ? meta.format !== 'heif' || meta.compression !== 'av1' : meta.format !== format) throw new Error('corrupt')
      info.width = meta.width
      info.height = meta.height
    }
    if (!decoder) return info
    if (!thumbnail) {
      // Force pixel decoding. Metadata alone accepts damaged image payloads.
      await decoder.raw().toBuffer()
      return info
    }
    const jpeg = await decoder.autoOrient().resize(160, 160, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).jpeg({ quality: 65 }).toBuffer()
    return jpeg.length <= maxThumbBytes ? { ...info, jpeg } : info
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const reason = ['truncated', 'frame_limit', 'pixel_limit', 'unsupported_type'].includes(message) ? message
      : message.includes('exceeds pixel limit') ? 'pixel_limit' : 'corrupt'
    return { ...info, reason }
  }
}
