import { productKey, slotKey, type ExpandedCatalog } from '../catalog/rules.ts'
import type { Product, Result } from '../model.ts'

export interface Change extends Product {
  basis: 'previous_full' | 'corrected'
  kind: 'added' | 'removed' | 'persistent' | 'newly_missing' | 'resolved' | 'changed_bytes' | 'regression'
  role?: string
  position?: number
  previousSha256?: string
  currentSha256?: string
}

function index(result?: Result) {
  if (result?.status !== 'complete' || !result.catalog || !result.audit) return
  const catalog: ExpandedCatalog = result.catalog
  const hashes = new Map<string, string>()
  for (const { ref, evidence } of result.assignments) {
    if (ref.slot) hashes.set(slotKey(ref.slot), evidence.sha256)
  }
  return {
    products: new Map(catalog.products.map(p => [productKey(p), p])),
    excluded: new Set(catalog.excluded?.map(productKey)),
    slots: new Set(catalog.slots.map(slotKey)),
    issues: new Set(result.audit.issues.map(slotKey)),
    hashes,
  }
}

// The caller independently checks catalog, scope and rule compatibility for each basis.
export function compare(current: Result, previousFull?: Result, corrected?: Result): Change[] {
  const now = index(current)
  if (!now) return []
  const prior = index(previousFull)
  const repaired = index(corrected)
  const changes: Change[] = []
  if (prior) {
    for (const [id, product] of now.products) {
      if (!prior.products.has(id) && !prior.excluded.has(id))
        changes.push({ ...product, basis: 'previous_full', kind: 'added' })
    }
    for (const [id, product] of prior.products) {
      if (!now.products.has(id) && !now.excluded.has(id))
        changes.push({ ...product, basis: 'previous_full', kind: 'removed' })
    }
  }
  // Walk declared positions once, regardless of repeated claims for the same file.
  for (const slot of current.catalog!.slots) {
    const id = slotKey(slot)
    const currentSha256 = now.hashes.get(id)
    const missing = now.issues.has(id) && !currentSha256
    if (prior?.slots.has(id)) {
      const previousSha256 = prior.hashes.get(id)
      const wasMissing = prior.issues.has(id) && !previousSha256
      const kind = missing ? (wasMissing ? 'persistent' : 'newly_missing')
        : wasMissing && currentSha256 ? 'resolved'
        : previousSha256 && currentSha256 && previousSha256 !== currentSha256 ? 'changed_bytes'
        : undefined
      if (kind) changes.push({ ...slot, basis: 'previous_full', kind, previousSha256, currentSha256 })
    }
    const restored = repaired?.hashes.get(id)
    if (missing && restored)
      changes.push({ ...slot, basis: 'corrected', kind: 'regression', previousSha256: restored })
  }
  return changes
}
