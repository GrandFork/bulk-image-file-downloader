import type { Options, Original } from './archive.ts'

export type Named = Original & { path: string }

const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:[ .]|$)/i
const portable = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_ .-]*$/u
const fold = (value: string) => value.normalize('NFKC').toUpperCase().toLowerCase()

// Buyers may unpack all parts beside the reports, original files and ZIPs.
// Reserve these names at the extraction root, including as ancestor folders.
const outputs = new Set([
  'originals', 'manifest.csv', 'summary.json', 'products.csv', 'suppliers.csv', 'missing.csv',
  'errors.csv', 'enriched.json', 'files.json', 'downloads.json', 'dataset.json', 'dataset.jsonl',
  'dataset.csv', 'comparison.csv', 'comparison.json', 'recovery.json', 'recovery.csv',
  'retry.json', 'events.json', 'review.html', 'history.json', 'ledger.json', 'zip-parts.json'
])
function isOutput(key: string) {
  return outputs.has(key) || /^part-\d+\.zip$/.test(key) || /^corrections-[a-f0-9]{16}\.csv$/.test(key) ||
    /^file-[a-f0-9]{64}\.[a-z0-9]{1,12}$/.test(key)
}

function segment(value: string, limit: number): string {
  let result = ''
  let bytes = 0
  for (const c of value.normalize('NFKC').trim().replace(/[^\p{L}\p{N}\p{M} _-]+/gu, '_')) {
    bytes += Buffer.byteLength(c)
    if (bytes > limit) break
    result += c
  }
  result = result.trimEnd()
  return !portable.test(result) || reserved.test(result) ? '_' + result : result
}

export function safePath(path: string): boolean {
  // verifyPart also checks the exact manifest written by the packer.
  if (path !== 'manifest.csv' && isOutput(fold(path.split('/', 1)[0]))) return false
  return path === path.normalize('NFKC') && Buffer.byteLength(path) <= 240 &&
    path.split('/').every(s => portable.test(s) && !reserved.test(s) && !/[ .]$|\.\./.test(s) &&
      Buffer.byteLength(s) <= 160)
}

// Reserve file and directory names together. Two folders with different supplier
// identities must not merge when unpacked on a case-insensitive filesystem.
class Paths {
  files = new Set<string>()
  directories = new Map<string, string>()
  folders = new Map<string, string>()

  occupied(path: string) {
    const key = fold(path)
    return isOutput(key) || this.files.has(key) || this.directories.has(key)
  }

  reserve(path: string) {
    if (!safePath(path) || this.occupied(path)) return false
    const parents: string[] = []
    for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) {
      const parent = path.slice(0, end)
      const existing = this.directories.get(fold(parent))
      if (this.files.has(fold(parent)) || existing && existing !== parent) return false
      parents.push(parent)
    }
    for (const parent of parents) this.directories.set(fold(parent), parent)
    this.files.add(fold(path))
    return true
  }

  rememberFolders(path: string, f: Original) {
    const folders = path.split('/').slice(0, -1)
    const components = folderValues(f)
    if (folders.length !== components.length) return
    let prefix = ''
    for (const [index, raw] of components.entries()) {
      const base = segment(raw, 36)
      const folder = folders[index]
      if (folder !== base && !(folder.startsWith(base) && /^_\d{1,5}$/.test(folder.slice(base.length)))) return
      const id = JSON.stringify([prefix, raw])
      prefix += folder + '/'
      if (!this.folders.has(id)) this.folders.set(id, prefix)
    }
  }

  folder(prefix: string, raw: string) {
    const id = JSON.stringify([prefix, raw])
    const known = this.folders.get(id)
    if (known) return known
    const base = prefix + segment(raw, 36)
    let path = base
    let i = 1
    while (this.occupied(path)) path = base + '_' + ++i
    this.folders.set(id, path + '/')
    this.directories.set(fold(path), path)
    return path + '/'
  }
}

function folderValues(f: Original) {
  return [f.supplier, f.sku, f.variant].filter((s): s is string => Boolean(s))
}

function stem(f: Original, index: number, options: Options) {
  const fallback = 'file-' + String(index).padStart(4, '0')
  const { supplier, sku, variant, role, position, rowId, ext } = f
  if (options.template) {
    const values = new Map(Object.entries({ supplier, sku, variant, role, position, rowId, index, ext }))
    const template = options.template.replace(/\.?\{ext\}$/i, '')
    const text = template.replace(/\{(\w+)\}/g, (_, token) => String(values.get(token) ?? ''))
    return segment(text || fallback, 90)
  }
  const product = options.folders ? [] : folderValues(f).map(s => segment(s, 18))
  return [...product, role && segment(role, 20), position].filter(Boolean).join('_') || fallback
}

export function nameFiles(files: readonly Original[], options: Options = {}): Named[] {
  const unique = new Map<string, Original>()
  for (const f of files) {
    const ext = f.ext.replace(/^\./, '').toLowerCase()
    if (!/^[a-z0-9]{1,12}$/.test(ext) || !/^[a-f0-9]{64}$/.test(f.sha256) ||
        !Number.isSafeInteger(f.size) || f.size < 0 || f.size > 25_000_000 ||
        (f.position !== undefined && (!Number.isSafeInteger(f.position) || f.position < 1))) {
      throw new Error('Invalid delivery metadata')
    }
    const previous = unique.get(f.sha256)
    if (!previous) unique.set(f.sha256, { ...f, ext })
    else if (!previous.priorPath && f.priorPath) unique.set(f.sha256, { ...previous, priorPath: f.priorPath })
  }
  const paths = new Paths()
  const prior = new Map<string, string>()
  for (const f of unique.values()) {
    if (f.priorPath?.toLowerCase().endsWith('.' + f.ext) && paths.reserve(f.priorPath)) {
      prior.set(f.sha256, f.priorPath)
      if (options.folders) paths.rememberFolders(f.priorPath, f)
    }
  }
  const suffixes = new Map<string, number>()
  return Array.from(unique.values(), (f, i) => {
    const saved = prior.get(f.sha256)
    if (saved) return { ...f, path: saved }
    let prefix = ''
    if (options.folders) {
      for (const value of folderValues(f)) prefix = paths.folder(prefix, value)
    }
    const base = prefix + stem(f, i + 1, options)
    let path = base + '.' + f.ext
    const key = fold(path)
    let suffix = suffixes.get(key) ?? 1
    while (paths.occupied(path)) path = base + '_' + ++suffix + '.' + f.ext
    suffixes.set(key, suffix)
    if (!paths.reserve(path)) throw new Error('Invalid delivery path')
    return { ...f, path }
  })
}
