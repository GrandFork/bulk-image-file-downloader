import type { Inspection } from './inspect.ts'

const ole = 'd0cf11e0a1b11ae1'
const unknown = { type: 'application/octet-stream', ext: '' }
const zip = { type: 'application/zip', ext: 'zip' }
const pdf = { type: 'application/pdf', ext: 'pdf' }

function check(condition: unknown, reason = 'corrupt'): asserts condition {
  if (!condition) throw new Error(reason)
}

const classicXref = /^xref\s+\d+\s+\d+\s+\d{10} \d{5} [nf]/
const pdfRoot = /\/Root\s+\d+\s+\d+\s+R\b/

function xrefStreamHeader(section: string) {
  const end = section.indexOf('stream')
  if (end < 0) return ''
  const dict = section.slice(0,end)
  return /^\d+\s+\d+\s+obj\s*<</.test(dict) && /\/Type\s*\/XRef\b/.test(dict) ? dict : ''
}

// Linearized files point back to a first-page xref. Its /Prev points
// forward to the main table. Validate both locations without rendering.
function linearizedRoot(data: Buffer, start: number, head: string) {
  if (start >= 1024 || !/\/Linearized\s+1(?:\.0+)?\b/.test(head.slice(0,start))) return false
  const length = /\/L\s+(\d+)\b/.exec(head.slice(0,start))
  if (!length || Number(length[1]) !== data.length) return false
  const section = data.toString('latin1',start,start+65_536)
  let dict = xrefStreamHeader(section)
  if (classicXref.test(section)) {
    const trailer = section.indexOf('trailer')
    if (trailer < 0) return false
    const end = section.indexOf('>>',trailer)
    if (end < 0) return false
    dict = section.slice(trailer,end)
    if (!/^trailer\s*<</.test(dict)) return false
  }
  if (!pdfRoot.test(dict) || !/\/Size\s+\d+/.test(dict)) return false
  const prev = Number(/\/Prev\s+(\d+)\b/.exec(dict)?.[1])
  if (!Number.isSafeInteger(prev) || prev <= start || prev >= data.length) return false
  const main = data.toString('latin1',prev,prev+8192)
  return classicXref.test(main) || !!xrefStreamHeader(main)
}

function inspectPdf(data: Buffer): Inspection {
  const head = data.toString('latin1', 0, 1024)
  check(/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(head))
  const tail = data.toString('latin1', Math.max(0, data.length - 65_536))
  check(tail.includes('%%EOF'), 'truncated')
  const offset = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail)
  check(offset)
  const start = Number(offset[1])
  check(start >= 8 && start < data.length)
  const xref = data.toString('latin1', start, start + 8192)
  if (xref.startsWith('xref')) {
    check(classicXref.test(xref))
    check(/trailer\s*<</.test(tail) && /\/Size\s+\d+/.test(tail))
    const object = data.indexOf(' obj'), close = data.indexOf('endobj')
    check(object > 0 && close > object && close < start)
  } else {
    check(/^\d+\s+\d+\s+obj\s*<</.test(xref) && /\/Type\s*\/XRef\b/.test(xref) && tail.includes('endstream'))
  }
  check(pdfRoot.test(tail) || /\/Prev\s+\d+/.test(tail) || linearizedRoot(data,start,head))
  return pdf
}

function inspectZip(data: Buffer): Inspection {
  // Classic, single-volume ZIP. Inspect the two independent metadata records
  // for each entry, never touching a codec or opening an entry stream.
  const end = data.lastIndexOf('PK\x05\x06')
  check(end >= 0 && end + 22 <= data.length, 'truncated')
  check(end + 22 + data.readUInt16LE(end+20) === data.length)
  check(data.readUInt32LE(end+4) === 0, 'unsupported_type')
  const count = data.readUInt16LE(end+10)
  check(count <= 4096, 'structure_limit')
  check(count === data.readUInt16LE(end+8))
  const central = data.readUInt32LE(end+16)
  check(central + data.readUInt32LE(end+12) === end)
  let pos = central
  const names = new Map<string,number>()
  const intervals: [number, number][] = []
  for (let i = 0; i < count; ++i) {
    check(pos + 46 <= end && data.readUInt32LE(pos) === 0x02014b50)
    const flags = data.readUInt16LE(pos+8), method = data.readUInt16LE(pos+10)
    check(!(flags & 0x2041) && (method === 0 || method === 8), 'unsupported_type')
    const packed = data.readUInt32LE(pos+20), size = data.readUInt32LE(pos+24)
    check(method !== 0 || size === packed)
    check(!size || packed)
    check(data.readUInt16LE(pos+34) === 0)
    const length = data.readUInt16LE(pos+28)
    check(length && length <= 4096)
    const name = data.subarray(pos+46, pos+46+length)
    const key = new TextDecoder(flags & 2048 ? 'utf-8' : 'latin1', { fatal: true }).decode(name).toLowerCase()
    check(!names.has(key), 'ambiguous_container')
    check(!key.includes('\0') && !key.includes('\\') && !key.startsWith('/') && !key.split('/').includes('..'))
    names.set(key, size)
    const local = data.readUInt32LE(pos+42)
    check(local + 30 <= central && data.readUInt32LE(local) === 0x04034b50)
    check(data.readUInt16LE(local+6) === flags && data.readUInt16LE(local+8) === method)
    check(data.readUInt16LE(local+26) === length && name.equals(data.subarray(local+30, local+30+length)))
    let stop = local + 30 + length + data.readUInt16LE(local+28) + packed
    check(stop <= central)
    // A writer using data descriptors stores CRC and sizes after the payload.
    let fields = local+14
    if (flags & 8) {
      fields = stop + (data.readUInt32LE(stop) === 0x08074b50 ? 4 : 0)
      stop = fields+12
    }
    check(stop <= central && data.subarray(pos+16,pos+28).equals(data.subarray(fields,fields+12)))
    intervals.push([local, stop])
    pos += 46 + length + data.readUInt16LE(pos+30) + data.readUInt16LE(pos+32)
  }
  check(pos === end)
  let boundary = 0
  for (const [from, to] of intervals.sort((a,b) => a[0]-b[0])) {
    check(from === boundary)
    boundary = to
  }
  check(boundary === central)
  const parts = [
    ['word/document.xml','docx','wordprocessingml.document'],
    ['xl/workbook.xml','xlsx','spreadsheetml.sheet'],
    ['ppt/presentation.xml','pptx','presentationml.presentation'],
  ].filter(([part]) => names.has(part))
  if (!parts.length && !names.has('[content_types].xml')) return zip
  check(parts.length === 1, 'ambiguous_container')
  const [part, ext, subtype] = parts[0]
  check(names.get(part) && names.get('[content_types].xml') && names.get('_rels/.rels'), 'ambiguous_container')
  for (const name of names.keys()) check(!name.endsWith('/vbaproject.bin'), 'unsupported_type')
  return { ext, type: 'application/vnd.openxmlformats-officedocument.' + subtype }
}

function inspectCompound(data: Buffer): Inspection {
  const free = 0xffffffff, end = 0xfffffffe
  check(data.length >= 512, 'truncated')
  const major = data.readUInt16LE(26), shift = data.readUInt16LE(30)
  check((major === 3 && shift === 9) || (major === 4 && shift === 12))
  check(data.readUInt16LE(28) === 0xfffe && data.readUInt16LE(32) === 6 && data.readUInt32LE(56) === 4096)
  const unit = 2 ** shift
  check(data.length % unit === 0, 'truncated')
  const sectors = data.length / unit - 1
  const fatCount = data.readUInt32LE(44)
  check(fatCount && fatCount <= sectors)
  const used = new Set<number>()
  function sector(id: number) {
    check(id < sectors && !used.has(id))
    used.add(id)
    return data.subarray((id+1)*unit, (id+2)*unit)
  }
  const fatIds: number[] = [], difatIds: number[] = []
  function addIds(bytes: Buffer) {
    for (let i = 0; i < bytes.length; i += 4) {
      const id = bytes.readUInt32LE(i)
      if (id !== free) fatIds.push(id)
    }
  }
  addIds(data.subarray(76,512))
  let next = data.readUInt32LE(68)
  check(data.readUInt32LE(72) <= Math.ceil(sectors / (unit/4-1)))
  for (let i = 0; i < data.readUInt32LE(72); i++) {
    difatIds.push(next)
    const block = sector(next)
    addIds(block.subarray(0, unit-4))
    next = block.readUInt32LE(unit-4)
  }
  check(next === end && fatIds.length === fatCount)
  const fat = Buffer.concat(fatIds.map(sector))
  for (const id of fatIds) check(fat.readUInt32LE(id*4) === 0xfffffffd)
  for (const id of difatIds) check(fat.readUInt32LE(id*4) === 0xfffffffc)

  // Walk allocation metadata only. Return slices only for metadata tables.
  function chain(first: number, count?: number, table = false) {
    const blocks: Buffer[] = []
    let length = 0
    for (let id = first; id !== end; id = fat.readUInt32LE(id*4)) {
      const bytes = sector(id)
      if (table) blocks.push(bytes)
      length++
    }
    check(count === undefined || count === length)
    return Buffer.concat(blocks)
  }
  const directory = chain(data.readUInt32LE(48), major === 4 ? data.readUInt32LE(40) : undefined, true)
  check(directory.length > 0 && directory.length <= 4096 * 128, 'structure_limit')
  const miniFat = chain(data.readUInt32LE(60), data.readUInt32LE(64), true)
  const miniSectors = new Set<number>()
  const visited = new Set<number>()
  const rootNames = new Map<string,number>()
  const pending = [{ index: 0, level: 0 }]
  let miniSize = 0
  while (pending.length) {
    const { index, level } = pending.pop()!
    check(index < directory.length / 128 && !visited.has(index))
    visited.add(index)
    const entry = directory.subarray(index*128, index*128+128)
    const length = entry.readUInt16LE(64), kind = entry[66]
    check(index === 0 ? kind === 5 : kind === 1 || kind === 2)
    check(length >= 4 && length <= 64 && length % 2 === 0 && entry.readUInt16LE(length-2) === 0)
    const name = entry.toString('utf16le',0,length-2).toLowerCase()
    check(!name.includes('\0') && (index || name === 'root entry'))
    for (const offset of [68,72,76]) {
      const child = entry.readUInt32LE(offset)
      if (child === free) continue
      check(offset === 76 ? kind !== 2 : index !== 0)
      pending.push({ index: child, level: level + Number(offset === 76) })
    }
    if (kind === 1) continue
    const first = entry.readUInt32LE(116), size = Number(entry.readBigUInt64LE(120))
    check(size <= data.length)
    if (kind === 5) miniSize = size
    if (size >= 4096 || kind === 5) {
      chain(first, Math.ceil(size / unit))
    } else {
      let id = first
      for (let n = 0; n < size; n += 64) {
        check(id * 64 < miniSize && !miniSectors.has(id))
        miniSectors.add(id)
        id = miniFat.readUInt32LE(id*4)
      }
      check(id === end)
    }
    if (level === 1) {
      check(!rootNames.has(name))
      rootNames.set(name, size)
    }
  }
  for (let i = 0; i < directory.length / 128; i++) {
    if (!visited.has(i)) check(directory[i*128 + 66] === 0)
  }
  check(!rootNames.has('encryptedpackage') && !rootNames.has('encryptioninfo'), 'unsupported_type')
  const detected = [
    ['worddocument', 'doc', 'application/msword'],
    ['workbook', 'xls', 'application/vnd.ms-excel'],
    ['book', 'xls', 'application/vnd.ms-excel'],
    ['powerpoint document', 'ppt', 'application/vnd.ms-powerpoint'],
  ].filter(([name]) => rootNames.get(name))
  check(detected.length === 1, 'ambiguous_container')
  const [, ext, type] = detected[0]
  return { ext, type }
}

export function inspectContainer(data: Buffer): Inspection | undefined {
  const signature = data.toString('latin1', 0, 5)
  const family = signature === '%PDF-' ? pdf : /^PK(?:\x03\x04|\x05\x06)/.test(signature) ? zip
    : data.toString('hex', 0, 8) === ole ? unknown : undefined
  if (!family) return
  try {
    return family === pdf ? inspectPdf(data) : family === zip ? inspectZip(data) : inspectCompound(data)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const reason = ['truncated','ambiguous_container','unsupported_type','structure_limit'].includes(message) ? message : 'corrupt'
    return { ...family, reason }
  }
}
