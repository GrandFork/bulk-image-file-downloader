import { readFile } from 'node:fs/promises'
import { parse } from 'csv-parse/sync'
import type { Catalog, Input, Product, Ref, Rule } from '../model.ts'

const rules: readonly Rule[] = [
  { role: 'main', required: 1, types: ['image/jpeg'], distinctGroup: 'photos' },
  { role: 'gallery', required: 1, types: ['image/jpeg'], distinctGroup: 'photos' },
  { role: 'manual', required: 1, types: ['application/pdf'] },
]

export function demo(mode: Input['mode']): Input {
  return { mode, operation: 'full', source: { kind: 'demo' } }
}

async function rows<T>(file: 'master' | 'feed'): Promise<T[]> {
  const data = await readFile(new URL('../../examples/' + file + '.csv', import.meta.url))
  return parse(data, { columns: true, skip_empty_lines: true, trim: true })
}

export async function demoCatalog(): Promise<Catalog> {
  const products = await rows<Product>('master')
  const slots = products.flatMap(product => rules.flatMap(({ role, required }) =>
    Array.from({ length: required }, (_, i) => ({ ...product, role, position: i + 1 }))))
  return { products, slots, rules }
}

export async function demoRefs(mode: Input['mode']): Promise<Ref[]> {
  const feed = await rows<Product & { role: string; position: string; url: string }>('feed')
  return feed.map(({ role, position, url, ...product }, i) => ({
    rowId: String(i + 1), inputRow: i + 1, fieldPath: 'url', url,
    slot: mode === 'catalog' ? { ...product, role, position: Number(position) } : undefined,
  }))
}
