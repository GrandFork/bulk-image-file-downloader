import { bounded, expansionBudget } from '../input/size.ts'
import type { Catalog, Product, Row, Rule, Slot } from '../model.ts'

export function productKey(p: Product): string {
  return JSON.stringify([p.supplier, p.sku, p.variant])
}
export function slotKey(s: Slot): string {
  return JSON.stringify([s.supplier, s.sku, s.variant, s.role, s.position])
}
export interface Position {
  slot: Slot
  rule: Rule
  required: boolean
  priority: number
}
export interface ExpandedCatalog extends Catalog {
  positions?: readonly Position[]
  excluded?: readonly Product[]
}
export function positions(catalog: ExpandedCatalog): readonly Position[] {
  if (catalog.positions) return catalog.positions
  const roles = new Map(catalog.rules.map((rule, priority) => [rule.role, { rule, priority }]))
  return catalog.slots.map(slot => {
    const role = roles.get(slot.role)
    if (!role) throw Error('Missing position definition')
    return { slot, ...role, required: slot.position <= role.rule.required }
  })
}

const supported = new Set([
  'image/jpeg','image/png','image/webp','image/gif','image/bmp','image/tiff','image/avif',
  'application/pdf','text/csv','text/plain','application/json','application/zip',
  'application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
])

function identifier(value: unknown, blank = false) {
  if (typeof value !== 'string' || (!blank && !value.trim())) throw Error('Invalid catalog identifier')
  return bounded(value.trim(),'Catalog identifier')
}
function validate(rules: readonly Rule[]) {
  if (!Array.isArray(rules)) throw Error('Expected role definitions')
  const roles = new Set<string>()
  for (const rule of rules as readonly Rule[]) {
    if (identifier(rule.role) !== rule.role || roles.has(rule.role)) throw Error('Conflicting role')
    roles.add(rule.role)
    if (rule.distinctGroup !== undefined && identifier(rule.distinctGroup) !== rule.distinctGroup)
      throw Error('Invalid distinct group')
    for (const n of [rule.required, rule.optional === undefined ? 0 : rule.optional]) {
      if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid position count')
    }
    if (!Array.isArray(rule.types) || !rule.types.length || rule.types.some(t => !supported.has(t)))
      throw Error('Unsupported rule type')
    for (const n of [rule.minWidth, rule.minHeight]) {
      if (n !== undefined && (!Number.isSafeInteger(n) || n < 1 || rule.types.some(t => !t.startsWith('image/'))))
        throw Error('Invalid minimum dimensions')
    }
  }
}

type Options = { rules: readonly Rule[], categoryRules?: Readonly<Record<string, readonly Rule[]>> }
export function buildCatalog(master: readonly (Row | (Product & {category?:string}))[], input: Options) {
  if (!master.length || master.length > 5000) throw Error('Invalid master size')
  const { rules, categoryRules = {} } = input
  validate(rules)
  if (!categoryRules || typeof categoryRules !== 'object' || Array.isArray(categoryRules))
    throw Error('Invalid category rules')
  const overrides = new Map<string, readonly Rule[]>()
  for (const [category, replacement] of Object.entries(categoryRules)) {
    if (identifier(category) !== category) throw Error('Invalid category')
    validate(replacement)
    const combined = new Map(rules.map(rule => [rule.role, rule]))
    for (const rule of replacement) combined.set(rule.role, rule)
    overrides.set(category, [...combined.values()])
  }
  const seen = new Set<string>(), duplicates = new Set<string>()
  const rows = master.map(row => {
    const product = {
      supplier: identifier(row.supplier), sku: identifier(row.sku),
      variant: identifier(row.variant === undefined ? '' : row.variant, true),
    }
    const key = productKey(product)
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
    const category = identifier(row.category === undefined ? '' : row.category, true)
    return { product, key, applied: overrides.get(category) ?? rules }
  })
  const excluded: Product[] = []
  let count = 0
  const reserve = expansionBudget('Expanded position data')
  const included = rows.filter(({ product, key, applied }) => {
    if (duplicates.has(key)) {
      excluded.push(product)
      return false
    }
    for (const rule of applied) {
      const copies = rule.required + (rule.optional ?? 0)
      count += copies
      if (count > 25000) throw Error('Catalog exceeds 25000 positions')
      // Use the largest position and priority, and the longer boolean spelling.
      const slot = { ...product, role:rule.role, position:copies }
      reserve({slot,rule,priority:applied.length,required:false},copies)
      reserve(slot,copies)
    }
    return true
  })
  const positions: Position[] = []
  for (const { product, applied } of included) {
    applied.forEach((rule, priority) => {
      for (let position = 1; position <= rule.required + (rule.optional ?? 0); position++) {
        const slot = { ...product, role:rule.role, position }
        positions.push({ slot, rule, priority, required:position <= rule.required })
      }
    })
  }
  return { products:included.map(r => r.product), slots:positions.map(p => p.slot), rules, positions, excluded }
}
