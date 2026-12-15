import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { openPromise } from 'yauzl'
import type { Delivery } from './archive.ts'
import { safePath } from './paths.ts'

export const manifestName = 'manifest.csv'
type Expected = { path: string, sha256: string, size?: number }

/** Reopen a generated part independently of the writer and stream every member. */
export async function verifyPart(target: string, files: readonly Expected[], manifest?: Buffer) {
  const expected = new Map(files.map(f => [f.path, f]))
  if (expected.size !== files.length || !files.length || expected.has(manifestName)) {
    throw new Error('Invalid ZIP membership')
  }
  const info = await lstat(target)
  if (!info.isFile() || info.size > 100_000_000) throw new Error('Invalid ZIP file')
  const zip = await openPromise(target, { strictFileNames: true })
  let foundManifest = false
  for await (const entry of zip.eachEntry()) {
    const path = entry.fileName
    const isManifest = path === manifestName
    const fact = expected.get(path)
    const local = await zip.readLocalFileHeaderPromise(entry)
    if (!safePath(path) || !Buffer.from(path).equals(local.fileName) ||
        entry.compressionMethod !== 0 || local.compressionMethod !== 0 ||
        local.generalPurposeBitFlag !== entry.generalPurposeBitFlag ||
        entry.isEncrypted() || (entry.externalFileAttributes >>> 28) !== 8 ||
        (isManifest ? foundManifest : !fact)) throw new Error('Unexpected ZIP member')
    const hash = createHash('sha256')
    let crc = 0
    let size = 0
    for await (const chunk of await zip.openReadStreamPromise(entry)) {
      hash.update(chunk)
      crc = crc32(chunk, crc)
      size += chunk.length
    }
    const actual = hash.digest('hex')
    const expectedHash = isManifest && manifest ? createHash('sha256').update(manifest).digest('hex') : fact?.sha256
    if (size !== entry.uncompressedSize || crc !== entry.crc32 ||
        (fact?.size !== undefined && fact.size !== size) || (expectedHash && actual !== expectedHash)) {
      throw new Error('ZIP integrity check failed')
    }
    if (isManifest) foundManifest = true
    else expected.delete(path)
  }
  if (expected.size || !foundManifest) throw new Error('Missing ZIP member')
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(target)) digest.update(chunk)
  return { size: info.size, sha256: digest.digest('hex') }
}

/** Recheck saved delivery facts including the checksum covering the manifest. */
export async function verifyDelivery(delivery: Delivery, outputDir: string) {
  const grouped = new Map<string, Expected[]>()
  const hashes = new Set<string>()
  const paths = new Set<string>()
  for (const entry of delivery.entries) {
    const path = entry.path.normalize('NFKC').toUpperCase().toLowerCase()
    if (hashes.has(entry.sha256) || paths.has(path)) throw new Error('Duplicate delivery entry')
    hashes.add(entry.sha256)
    paths.add(path)
    if (!grouped.has(entry.part)) grouped.set(entry.part, [])
    grouped.get(entry.part)!.push(entry)
  }
  for (const [index, part] of delivery.parts.entries()) {
    const files = grouped.get(part.name)
    if (!files || part.name !== 'part-' + String(index + 1).padStart(4, '0') + '.zip') {
      throw new Error('Invalid ZIP index')
    }
    const actual = await verifyPart(join(outputDir, part.name), files)
    if (part.sha256 !== actual.sha256 || part.size !== actual.size) throw new Error('ZIP integrity check failed')
    grouped.delete(part.name)
  }
  if (grouped.size) throw new Error('Missing ZIP part')
}
