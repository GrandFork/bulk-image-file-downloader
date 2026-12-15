import { Readable } from 'node:stream'
import { parse } from 'csv-parse'
import type { Boundary, Ports, Row, Source } from './types.ts'
import { record } from './validate.ts'

export class PartialRead extends Error {}

const MAX_ROWS = 25_000
const MAX_BYTES = 12_000_000

function* chunks(text: string) {
  for (let start=0; start<text.length;) {
    let end = Math.min(start+8192,text.length)
    if (end<text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--
    yield Buffer.from(text.slice(start,end))
    start=end
  }
}

async function* csv(source: Extract<Source,{kind:'csv'}>, columns: string[]): AsyncIterable<Row> {
  const parser = parse({
    bom:true, delimiter:source.delimiter ?? ',', skip_empty_lines:true, max_record_size:MAX_BYTES,
    columns(names: string[]) {
      if (new Set(names).size !== names.length || names.some(n=>!n.trim() || n==='__proto__'))
        throw Error('Invalid or duplicate CSV header')
      for (const name of names) columns.push(name)
      return names
    }
  })
  const stream = Readable.from(chunks(source.text),{objectMode:false})
  try {
    yield* stream.pipe(parser)
  } catch (error) {
    if (record(error) && error.code==="CSV_MAX_RECORD_SIZE") throw new PartialRead("CSV row exceeds byte limit")
    throw error
  } finally {
    stream.destroy()
    parser.destroy()
  }
}

function measure(row: Row): number {
  return Buffer.byteLength(JSON.stringify(row))
}

// Snapshot just the bounded local prefix before awaiting any external hooks.
export function snapshot(source: Source, limit = MAX_ROWS): Source {
  if (source.kind!=='json' && source.kind!=='urls') return {...source}
  const values = source.kind==='json' ? source.rows : source.urls
  let bytes=0
  const rows: Row[] = []
  for (let i=0; i<Math.min(limit,values.length); i++) {
    const row = source.kind==='json' ? source.rows[i] : {url:source.urls[i]}
    bytes+=measure(row)
    if (bytes>MAX_BYTES) break
    rows.push(structuredClone(row))
  }
  const copy: Source = source.kind==='json' ? {kind:'json',rows} :
    {kind:'urls',urls:source.urls.slice(0,rows.length)}
  localTotals.set(copy,values.length)
  return copy
}
const localTotals = new WeakMap<Source,number>()

export async function* readSource(source: Source, ports: Ports,
  freeze?: (boundary:Boundary)=>void, maxRows=MAX_ROWS): AsyncIterable<Row> {
  let bytes=0
  function check(row: Row) {
    bytes+=measure(row)
    if (bytes>MAX_BYTES) throw new PartialRead('Source bytes exceeded')
    return row
  }
  const limitRows = Math.min(MAX_ROWS,maxRows)
  if (source.kind==='csv') {
    const columns: string[] = []
    const boundary: Boundary = {kind:'csv',total:0,columns}
    freeze?.(boundary)
    for await (const row of csv(source,columns)) {
      if (++boundary.total>limitRows) throw new PartialRead('Source rows exceeded')
      yield check(row)
    }
    return
  }
  if (source.kind!=='dataset') {
    const count = source.kind==='json' ? source.rows.length : source.urls.length
    const total = localTotals.get(source) ?? count
    freeze?.({kind:source.kind,total})
    for (let i=0; i<Math.min(count,limitRows); i++) {
      yield check(source.kind==='json' ? source.rows[i] : {url:source.urls[i]})
    }
    if (total>Math.min(count,limitRows)) throw new PartialRead('Local source truncated')
    return
  }
  const reader = ports.sources
  if (!reader) throw Error('Dataset reader required')
  const size = ports.pageSize ?? 500
  if (!Number.isSafeInteger(size) || size<1) throw Error('Invalid page size')
  const id = source.id
  try {
    const {total,version} = await reader.metadata(id)
    if (!Number.isSafeInteger(total) || total<0 || typeof version!=='string' || !version) throw new PartialRead()
    freeze?.({kind:'dataset',id,total,version})
    let offset = 0
    while (offset<total) {
      const limit = Math.min(total-offset,size,500,limitRows-offset)
      if (!limit) throw new PartialRead('Source rows exceeded')
      const rows = await reader.page(id,offset,limit)
      if (!rows.length || rows.length>limit || !rows.every(record)) throw new PartialRead()
      offset += rows.length
      for (const row of rows) yield structuredClone(check(row))
    }
    const end = await reader.metadata(id)
    if (end.total!==total || end.version!==version) throw new PartialRead()
  } catch (cause) {
    throw new PartialRead('Incomplete or changed dataset',{cause})
  }
}
