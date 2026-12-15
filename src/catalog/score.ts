import type { Assignment, Slot, ProductOutcome } from '../model.ts'
import type { Decision } from './claims.ts'
import { positions, productKey, slotKey, type ExpandedCatalog } from './rules.ts'
export { productKey, slotKey }

type Status = ProductOutcome['status'] | 'pending' | 'needs_review'
type Issue = Slot & { reason:string }
function counts() {
  return { usable:0, expected:0, missing:0, invalid:0, duplicate:0, pending:0, unresolved:0 }
}
function totals() {
  return { ...counts(), ready:0, absent:0, incomplete:0, needsReview:0, pendingProducts:0,
    eligible:0, unscored:0, excluded:0 }
}
function coverage(c: ReturnType<typeof counts>) {
  return c.expected ? c.usable / c.expected : null
}
export function score(catalog: ExpandedCatalog, assignments: readonly Assignment[],
  decisions: readonly Decision[] = [], partial = false) {
  const claimed = new Set<string>()
  for(const product of catalog.presentProducts??[])claimed.add(productKey(product))
  const filled = new Set<string>()
  for (const { ref: { slot } } of assignments) {
    if (!slot) continue
    claimed.add(productKey(slot))
    filled.add(slotKey(slot))
  }
  const failures = new Map<string,string>()
  for (const { ref:{slot}, reason } of decisions) {
    if (!slot) continue
    claimed.add(productKey(slot))
    if (reason) failures.set(slotKey(slot),reason)
  }

  const issues: Issue[] = []
  const states = new Map(catalog.products.map(product => [
    productKey(product), { count:counts(), review:false, reasons:new Set<string>() },
  ]))
  for (const { slot, required } of positions(catalog)) {
    const state = states.get(productKey(slot))!
    const { count } = state
    const key = slotKey(slot)
    const valid = filled.has(key)
    if (required) {
      count.expected++
      if (valid) count.usable++
    }
    const reason = failures.get(key) ?? (!valid && required ? partial ? 'pending' : 'missing' : undefined)
    if (!reason || (valid && reason === 'missing')) continue
    issues.push({ ...slot, reason })
    state.reasons.add(reason)
    count.unresolved++
    if (reason === 'pending') count.pending++
    if (!required) continue
    if (reason === 'competing_claims' || reason === 'replacement_failed') state.review = true
    if (valid || reason === 'pending') continue
    if (reason === 'missing') count.missing++
    else if (reason === 'duplicate_photo') count.duplicate++
    else count.invalid++
  }

  const all = totals()
  const suppliers = new Map<string,ReturnType<typeof totals>>()
  function supplierCounts(supplier:string) {
    if (!suppliers.has(supplier)) suppliers.set(supplier,totals())
    return suppliers.get(supplier)!
  }
  const verdictIds: string[] = []
  const products = catalog.products.map(product => {
    const id = productKey(product)
    const { count, review, reasons } = states.get(id)!
    const { usable, expected } = count
    const status: Status = !expected ? 'unscored'
      : count.pending ? 'pending'
      : review ? 'needs_review'
      : !claimed.has(id) ? 'absent_from_feed'
      : usable < expected ? 'incomplete' : 'ready'
    if (status !== 'unscored' && status !== 'pending') verdictIds.push(id)
    for (const target of [supplierCounts(product.supplier),all]) {
      for (const key of Object.keys(count) as (keyof typeof count)[]) target[key] += count[key]
      if (expected) target.eligible++
      if (status === 'pending') target.pendingProducts++
      else if (status === 'needs_review') target.needsReview++
      else if (status === 'absent_from_feed') target.absent++
      else target[status]++
    }
    return { ...product, ...count, status, reasons:[...reasons], coverage:coverage(count), provisional:partial || !!count.pending }
  })
  const excluded = new Set<string>()
  for (const product of catalog.excluded ?? []) {
    if (excluded.has(productKey(product))) continue
    excluded.add(productKey(product))
    supplierCounts(product.supplier).excluded++
    all.excluded++
  }
  function summary(c: ReturnType<typeof totals>) {
    return { ...c, coverage:coverage(c), provisional:partial || !!c.excluded || !!c.pending }
  }
  return {
    ...summary(all), products, suppliers:[...suppliers].map(([supplier,c]) => ({supplier,...summary(c)})),
    issues, verdictIds, referenceSuccesses:assignments.length,
    distinctHashes:new Set(assignments.map(a => a.evidence.sha256)).size,
  }
}
