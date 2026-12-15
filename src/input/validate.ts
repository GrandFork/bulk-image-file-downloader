import type { Input, Row, Source } from './types.ts'

export function record(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function required(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

function source(value: unknown, master: boolean): asserts value is Source {
  if (record(value)) {
    const only = (...keys: string[]) => Object.keys(value).every(k => k === 'kind' || keys.includes(k))
    switch (value.kind) {
      case 'csv':
        if (only('text','delimiter') && required(value.text) &&
          (value.delimiter === undefined || typeof value.delimiter === 'string' && [',',';','\t','|'].includes(value.delimiter))) return
        break
      case 'urls':
        if (!master && only('urls') && Array.isArray(value.urls) && value.urls.every(required)) return
        break
      case 'json':
        if (only('rows') && Array.isArray(value.rows) && value.rows.every(record)) return
        break
      case 'dataset':
        if (only('id') && required(value.id)) return
    }
  }
  throw Error('Select one valid ' + (master ? 'master ' : '') + 'source')
}

export function pathParts(path: unknown, allowArray = false): string[] {
  if (required(path)) {
    const parts = path.split('.')
    if (parts.filter(p=>p.endsWith('[]')).length <= Number(allowArray) &&
      parts.every(p=>/^[^.\[\]]+(?:\[\])?$/.test(p) && p.trim() === p &&
        !['constructor','__proto__','prototype'].includes(p.replace(/\[\]$/,'')))) return parts
  }
  throw Error('Invalid mapping path')
}

function mapping(value: unknown, master: boolean) {
  if (value === undefined) return
  if (!record(value)) throw Error('Invalid mapping')
  const keys = ['supplier','sku','variant','category']
  if (!master) keys.push('id','role','position')
  const seen = new Set<string>()
  function add(path: unknown, array = false) {
    const key = pathParts(path,array).join('.').replace('[]','')
    if (seen.has(key)) throw Error('Ambiguous mapping path: ' + key)
    seen.add(key)
  }
  if (!master && value.fields === undefined) add('url')
  for (const [key,path] of Object.entries(value)) {
    if (keys.includes(key)) add(path)
    else if (!master && key === 'fields' && Array.isArray(path) && path.length) {
      for (const field of path) {
        if (!record(field) || Object.keys(field).some(k=>!['path','position','role'].includes(k)) ||
          (field.role !== undefined && (!required(field.role) || value.role !== undefined)) ||
          (field.position !== undefined && (value.position !== undefined ||
            !Number.isSafeInteger(field.position) || Number(field.position)<1))) throw Error('Invalid field mapping')
        add(field.path,true)
      }
    } else throw Error('Invalid mapping: '+key)
  }
}

export function validateInput(value: unknown): Input {
  if (!record(value) || (value.mode !== 'standard' && value.mode !== 'catalog'))
    throw Error('Select standard or catalog mode')
  if (value.operation !== undefined && (typeof value.operation !== 'string' ||
    !['full','repair','retry','recover'].includes(value.operation))) throw Error('Invalid operation')
  source(value.source,false)
  if (value.mode === 'catalog') source(value.master,true)
  else if (value.master !== undefined) throw Error('Master source requires catalog mode')
  if (value.defaultSupplier !== undefined && !required(value.defaultSupplier)) throw Error('Invalid default supplier')
  mapping(value.mapping,false)
  mapping(value.masterMapping,true)
  return value as unknown as Input
}
