import { bounded, expansionBudget } from './size.ts'
import { readSource, PartialRead, snapshot } from './read.ts'
import { record, validateInput } from './validate.ts'
import type { Batch, IdentityMapping, Input, Ports, Product, Row } from './types.ts'

function get(row: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (!record(row) || !Object.hasOwn(row,key)) return undefined
    row = row[key]
  }
  return row
}

function string(value: unknown, field: string, limit = 512): string {
  if (value == null) return ''
  if (typeof value !== 'string') throw Error(field+' must be a string')
  return bounded(value.trim(),field,limit)
}

function identity(row: Row, map: IdentityMapping, fallback?: string): Product {
  const sku = string(get(row,map.sku ?? 'sku'),'sku')
  const supplier = string(get(row,map.supplier ?? 'supplier'),'supplier') || fallback?.trim()
  const variant = string(get(row,map.variant ?? 'variant'),'variant')
  if (!sku || !supplier) throw Error('Check supplier and sku mappings')
  return {supplier,sku,variant}
}

function position(value: unknown): number | undefined {
  if (value == null || value==='') return
  if ((typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) ||
    !Number.isSafeInteger(Number(value)) || Number(value)<1) throw Error('Invalid position')
  return Number(value)
}

function* cells(row: Row, path: string, seen: Set<string>, empty: Set<string>, populated: Set<string>) {
  const [head,tail] = path.split('[]')
  const value = get(row,head)
  if (tail === undefined) {
    if (value!==undefined) seen.add(path)
    yield {value,arrayIndex:undefined}
    return
  }
  if (value == null) return
  if (!Array.isArray(value)) throw Error('Expected array at path '+head)
  empty.add(path)
  for (const [arrayIndex,item] of value.entries()) {
    const child = tail ? get(item,tail.slice(1)) : item
    if (item!=null && item!=='') populated.add(path)
    if (child!==undefined) seen.add(path)
    yield {value:child,arrayIndex}
  }
}

function checkPaths(rows: Row[], map: IdentityMapping, master: boolean) {
  if (!rows.length) return
  for (const [key,path] of Object.entries(map)) {
    if (key==='fields' || (!master && key==='category')) continue
    if (!rows.some(row=>get(row,path)!==undefined)) throw Error('Missing mapped path '+path)
  }
}

export async function normalize(raw: Input, ports: Ports): Promise<Batch> {
  validateInput(raw)
  if (raw.defaultSupplier) bounded(raw.defaultSupplier.trim(),'Default supplier')
  const naming = (raw as Input & {naming?:{template?:string}}).naming
  if (naming?.template !== undefined) bounded(naming.template,'Naming template')
  for (const mapping of [raw.mapping,raw.masterMapping]) {
    for (const path of Object.values(mapping ?? {}))
      if (typeof path==='string') bounded(path,'Mapping path',1024)
  }
  for (const field of raw.mapping?.fields ?? []) {
    bounded(field.path,'URL field path',1024)
    if (field.role) bounded(field.role.trim(),'Role')
  }
  const reserve = expansionBudget('Expanded reference data')
  const input = {...raw, mapping:structuredClone(raw.mapping), masterMapping:structuredClone(raw.masterMapping),
    source:snapshot(raw.source), master:raw.master && snapshot(raw.master,5000)}
  const batch: Batch = {presentProducts:[],rows:[],refs:[],master:[],complete:false,boundaries:{}}
  const map = input.mapping ?? {}
  const fields = map.fields ?? [{path:'url'}]
  const seen = new Set<string>()
  const empty = new Set<string>()
  const populated = new Set<string>()
  const submitted = new Set<string>()
  const next = new Map<string,number>()
  try {
    if (input.master) {
      const masterMap = input.masterMapping ?? {}
      const originals: Row[] = []
      for await (const row of readSource(input.master,ports,b=>batch.boundaries.master=b,5000)) {
        originals.push(row)
        const product = identity(row,masterMap,input.defaultSupplier)
        const category = string(get(row,masterMap.category ?? 'category'),'category')
        if (category) product.category=category
        batch.master.push(product)
      }
      if (!batch.master.length) throw Error('Master must contain products')
      checkPaths(originals,masterMap,true)
      await ports.beforeFeed?.(structuredClone(batch.master))
    }
    for await (const row of readSource(input.source,ports,b=>batch.boundaries.source=b)) {
      const inputRow = batch.rows.push(row)
      const rowId = String(inputRow)
      const userId = string(get(row,map.id ?? 'id'),'id')
      const product = input.mode==='catalog' ? identity(row,map,input.defaultSupplier) : undefined
      if (product) {
        const key = JSON.stringify([product.supplier,product.sku,product.variant])
        if (!submitted.has(key)) batch.presentProducts.push(product)
        submitted.add(key)
      }
      for (const field of fields) {
        for (const {value,arrayIndex} of cells(row,field.path,seen,empty,populated)) {
          const url = string(value,'URL',8192)
          let slot
          if (product) {
            const {supplier,sku,variant} = product
            const role = field.role?.trim() ?? string(get(row,map.role ?? 'role'),'role')
            if (!role && url) throw Error('Missing role mapping')
            const key = JSON.stringify([supplier,sku,variant,role])
            const explicit = field.position ?? position(get(row,map.position ?? 'position'))
            if (input.operation==='repair' && url && explicit===undefined) throw Error('Repair requires explicit position')
            const index = explicit===undefined ? next.get(key) ?? 1 : explicit+(arrayIndex ?? 0)
            if (!Number.isSafeInteger(index)) throw Error('Position overflow')
            next.set(key,Math.max(next.get(key) ?? 1,index+1))
            slot = {supplier,sku,variant,role,position:index}
          }
          if (!url) continue
          if (batch.refs.length===1000) return batch
          const ref = {rowId,inputRow,fieldPath:field.path,url,...(slot && {slot}),
            ...(userId && {userId}),...(arrayIndex!==undefined && {arrayIndex})}
          reserve(ref)
          batch.refs.push(ref)
        }
      }
    }
  } catch (error) {
    if (error instanceof PartialRead) return batch
    throw error
  }
  const columns = batch.boundaries.source?.columns
  if (columns && !batch.rows.length) {
    const required = fields.map(field=>field.path)
    if (input.mode==='catalog') {
      required.push(map.sku ?? 'sku')
      if (!input.defaultSupplier) required.push(map.supplier ?? 'supplier')
      if (fields.some(f=>!f.role)) required.push(map.role ?? 'role')
    }
    for (const path of required) if (!columns.includes(path)) throw Error('Missing CSV path '+path)
    checkPaths([Object.fromEntries(columns.map(name=>[name,'']))],map,false)
  }
  checkPaths(batch.rows,map,false)
  for (const {path} of fields)
    if (batch.rows.length && !seen.has(path) && (!empty.has(path) || populated.has(path))) throw Error('Missing URL path '+path)
  batch.complete=true
  return batch
}
