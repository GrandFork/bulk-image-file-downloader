import { createReadStream, createWriteStream, type ReadStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import { nameFiles, type Named } from './paths.ts'
import { manifestName, verifyPart } from './verify.ts'

export interface Original {
  source: string
  sha256: string
  size: number
  ext: string
  rowId: string
  supplier?: string
  sku?: string
  variant?: string
  role?: string
  position?: number
  priorPath?: string
}

export interface Options {
  maxPartBytes?: number
  maxOutputBytes?: number
  folders?: boolean
  template?: string
}

export interface Delivery {
  parts: { name: string, size: number, sha256: string }[]
  entries: { sha256: string, path: string, part: string }[]
  pending: string[]
}

const header = 'path,part,sha256,size,rowId,supplier,sku,variant,role,position\r\n'
const zipOptions = { compress: false, mtime: new Date(2000, 0, 1), mode: 0o100644, forceDosTimestamp: true }

function line(f: Named, part: string): string {
  return [f.path, part, f.sha256, f.size, f.rowId, f.supplier, f.sku, f.variant, f.role, f.position]
    .map(value => {
      const cell = String(value ?? '')
      const escaped = /^[\s\p{Cf}]*[=+@-]|^[\r\n\t]/u.test(cell) ? "'" + cell : cell
      return '"' + escaped.replaceAll('"', '""') + '"'
    }).join(',') + '\r\n'
}

async function writePart(target: string, files: Named[], manifest: Buffer) {
  const zip = new ZipFile()
  const output = zip.outputStream as Readable
  zip.on('error', error => output.destroy(error))
  const written = pipeline(output, createWriteStream(target, { flags: 'wx', mode:0o600 }))
  let active: ReadStream | undefined
  for (const f of files) {
    zip.addReadStreamLazy(f.path, { ...zipOptions, size: f.size }, ready => {
      active = createReadStream(f.source, { end: f.size })
      active.on('error', error => output.destroy(error))
      ready(null, active)
    })
  }
  zip.addBuffer(manifest, manifestName, zipOptions)
  zip.end()
  try {
    await written
  } finally {
    active?.destroy()
  }
}

// STORE, no extras, no comments, no ZIP64. The local header and central
// directory each include the UTF-8 name. Only streamed payloads use a descriptor.
const headerBytes = (name: string) => 30 + 46 + 2 * Buffer.byteLength(name)
const fixedBytes = 22 + headerBytes(manifestName) + Buffer.byteLength(header)

function limit(value: number | undefined, ceiling: number) {
  if (value === undefined) return ceiling
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid ZIP limit')
  return Math.min(value, ceiling)
}

export async function packFiles(files: readonly Original[], outputDir: string, options: Options = {}): Promise<Delivery> {
  const delivery: Delivery = { parts: [], entries: [], pending: [] }
  const partLimit = limit(options.maxPartBytes, 100_000_000)
  let remaining = limit(options.maxOutputBytes, 500_000_000)
  const named = nameFiles(files, options)
  await mkdir(outputDir, { recursive: true, mode:0o700 })
  const stage = await mkdtemp(join(outputDir, '.packing-'))
  try {
    for (let next = 0; next < named.length;) {
      const name = 'part-' + String(delivery.parts.length + 1).padStart(4, '0') + '.zip'
      const selected: Named[] = []
      const rows = [header]
      let size = fixedBytes
      while (next < named.length) {
        const file = named[next]
        const row = line(file, name)
        const cost = headerBytes(file.path) + file.size + 16 + Buffer.byteLength(row)
        if (fixedBytes + cost > partLimit) {
          delivery.pending.push(file.sha256)
          next++
          continue
        }
        if (size + cost > Math.min(partLimit, remaining)) break
        selected.push(file)
        rows.push(row)
        size += cost
        next++
      }
      if (!selected.length) {
        for (; next < named.length; next++) delivery.pending.push(named[next].sha256)
        break
      }
      const temp = join(stage, name)
      const manifest = Buffer.from(rows.join(''))
      await writePart(temp, selected, manifest)
      const verified = await verifyPart(temp, selected, manifest)
      if (verified.size !== size) throw new Error('ZIP size mismatch')
      remaining -= size
      delivery.parts.push({ name, ...verified })
      for (const { sha256, path } of selected) delivery.entries.push({ sha256, path, part: name })
    }
    // Publish the generated part allowlist only after every part has passed.
    const index = 'zip-parts.json'
    await writeFile(join(stage, index), JSON.stringify({ parts: delivery.parts, empty: !delivery.parts.length }),{mode:0o600})
    for (const { name } of delivery.parts) await rename(join(stage, name), join(outputDir, name))
    await rename(join(stage, index), join(outputDir, index))
    return delivery
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
