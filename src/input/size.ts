// Limits apply to UTF-8 bytes, including JSON escapes in expanded structures.
export function bounded(value: string, label: string, limit = 512): string {
  if (Buffer.byteLength(value)>limit) throw Error(label+' exceeds '+limit+' UTF-8 bytes')
  return value
}

export function expansionBudget(label: string) {
  const limit = 12_000_000
  let remaining = limit - 2
  return (representative: unknown, copies = 1) => {
    if (!copies) return
    // Include a separator even for the first item. Reject before allocating copies.
    remaining -= (Buffer.byteLength(JSON.stringify(representative))+1)*copies
    if (remaining<0) throw Error(label+' exceeds '+limit+' serialized bytes')
  }
}
