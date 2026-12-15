import type { Assignment, Evidence, Ref, Rule } from '../model.ts'
import { positions, productKey, slotKey, type ExpandedCatalog, type Position } from './rules.ts'

export interface Decision {
  ref: Ref
  reason?: string
  evidence?: Evidence
}

export function resolveClaims(catalog: ExpandedCatalog, refs: readonly Ref[]): Decision[] {
  const products = new Set(catalog.products.map(productKey))
  const excluded = new Set(catalog.excluded?.map(productKey))
  const declared = new Set(catalog.slots.map(slotKey))
  const urls = new Map<string,string>()
  const disputed = new Set<string>()
  for (const { slot, url } of refs) {
    if (!slot || !url) continue
    const key = slotKey(slot)
    if (urls.has(key) && urls.get(key) !== url) disputed.add(key)
    urls.set(key,url)
  }
  return refs.map(ref => {
    const slot = ref.slot
    const reason = !slot ? 'missing_identity'
      : excluded.has(productKey(slot)) ? 'duplicate_master'
      : !products.has(productKey(slot)) ? 'unknown_product'
      : !declared.has(slotKey(slot)) ? 'undeclared_position'
      : disputed.has(slotKey(slot)) ? 'competing_claims'
      : !ref.url ? 'missing' : undefined
    return reason ? { ref, reason } : { ref }
  })
}

function validate(rule: Rule, file: Evidence) {
  if (!rule.types.includes(file.type)) return 'wrong_type'
  if ((file.width ?? 0) < (rule.minWidth ?? 0) || (file.height ?? 0) < (rule.minHeight ?? 0))
    return 'too_small'
}

export function assignFiles(catalog: ExpandedCatalog, claims: readonly Decision[],
  files: ReadonlyMap<string,Evidence>, protectedAssignments: readonly Assignment[] = []): Decision[] {
  const priority = [...positions(catalog)].sort((a,b) =>
    Number(b.slot.role === 'main') - Number(a.slot.role === 'main')
    || a.priority - b.priority || a.slot.position - b.slot.position)
  const declared = new Map(priority.map(p => [slotKey(p.slot),p]))
  const winners = new Map<string,string>()
  function duplicate(p: Position, file: Evidence) {
    if (!p.rule.distinctGroup) return false
    const key = JSON.stringify([productKey(p.slot),p.rule.distinctGroup,file.sha256])
    if (!winners.has(key)) winners.set(key,slotKey(p.slot))
    return winners.get(key) !== slotKey(p.slot)
  }
  for (const {ref,evidence} of protectedAssignments) {
    const p = ref.slot && declared.get(slotKey(ref.slot))
    if (p && !validate(p.rule,evidence)) duplicate(p,evidence)
  }
  const grouped = new Map<string,number[]>()
  const results = claims.map((claim,i): Decision => {
    if (claim.reason) return claim
    if (!claim.ref.slot) return { ref:claim.ref, reason:'missing_identity' }
    const key = slotKey(claim.ref.slot)
    if (!declared.has(key)) return { ref:claim.ref, reason:'undeclared_position' }
    if (!grouped.has(key)) grouped.set(key,[])
    grouped.get(key)!.push(i)
    return claim
  })
  for (const p of priority) {
    const indexes = grouped.get(slotKey(p.slot))
    if (!indexes) continue
    const evidence = files.get(claims[indexes[0]].ref.url)
    const reason = !evidence ? 'download_failed' : validate(p.rule,evidence)
      ?? (duplicate(p,evidence) ? 'duplicate_photo' : undefined)
    for (const i of indexes) results[i] = { ref:claims[i].ref, evidence, reason }
  }
  return results
}
