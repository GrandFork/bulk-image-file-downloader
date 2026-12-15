import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import { inspectContainer } from './containers.ts'
import { inspectImage, imageSignature } from './images.ts'
import { inspectText } from './text.ts'

export interface Inspection {
  type: string
  ext: string
  width?: number
  height?: number
  reason?: string
  confidence?: 'syntax' | 'declared'
}

const maxBytes = 25_000_000
const unknown = { type: 'application/octet-stream', ext: '' }

// Queue paths, not file buffers. Both report and validation jobs share the
// decoder and the same bound on live input bytes. Storage errors propagate.
let ready = Promise.resolve()
async function inspect(path: string, hint: string, thumbnail: boolean): Promise<Inspection & { jpeg?: Buffer }> {
  const previous = ready
  let release!: () => void
  ready = new Promise<void>(resolve => { release = resolve })
  await previous
  try {
    const file = await open(path, 'r')
    let bytes: Buffer
    try {
      const { size } = await file.stat()
      if (size > maxBytes) return { ...unknown, reason: 'oversized' }
      if (!size) return { ...unknown, reason: 'empty' }
      bytes = Buffer.allocUnsafe(size)
      for (let offset = 0; offset < size;) {
        const { bytesRead } = await file.read(bytes, offset, size - offset, offset)
        if (!bytesRead) throw new Error('Retained source changed during inspection')
        offset += bytesRead
      }
    } finally {
      await file.close()
    }
    const ext = extname(hint).slice(1).toLowerCase()
    const signature = imageSignature(bytes)
    if (signature) return await inspectImage(bytes, signature, ext, thumbnail)
    if (thumbnail) return unknown
    return inspectContainer(bytes) ?? inspectText(bytes, ext)
  } finally {
    release()
  }
}

export async function inspectFile(path: string, hint: string): Promise<Inspection> {
  return inspect(path, hint, false)
}

export async function thumbnailFile(path: string): Promise<Buffer | undefined> {
  return (await inspect(path, '', true)).jpeg
}
