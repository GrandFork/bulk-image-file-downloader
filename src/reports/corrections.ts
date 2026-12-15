import { parse } from 'csv-parse/sync'
import { cell, correctionRows, type Issue } from './tables.ts'

type Edit = {supplier:string, sku:string, variant:string, role:string, position:number, url:string}
const fields = ['slotId','supplier','sku','variant','role','position','reason','replacementUrl'] as const

function displayMatches(name: string, actual: string, expected: string) {
  if (actual === expected) return true
  // A spreadsheet may retain the CSV formula guard, or discard it on save.
  if (cell(expected) === '"' + actual.replaceAll('"','""') + '"') return true
  return name === 'sku' && /^0[0-9]+$/.test(expected) && actual === expected.replace(/^0+(?=\d)/, '')
}

export function readCorrections(csv:string, sourceId:string, issues:readonly Issue[], supplier:string): Edit[] {
  let records: string[][]
  try {
    records = parse(csv, {bom:true, skip_empty_lines:true, max_record_size:65_536})
  } catch {
    // The parser's diagnostic may include private row data.
    throw new Error('Malformed correction CSV')
  }
  const header = records.shift()
  if (!header || header.length !== fields.length || !fields.every(key => header.includes(key))) {
    throw new Error('Unexpected correction columns')
  }
  const allowed = issues.filter(issue => issue.supplier === supplier)
  const rows = correctionRows(sourceId, allowed)
  const known = new Map(rows.map((display, i) => [display.slotId, {display, issue:allowed[i]}]))
  const edits: Edit[] = []
  for (const values of records) {
    const value = (name: typeof fields[number]) => values[header.indexOf(name)]
    const id = value('slotId')
    const match = known.get(id)
    if (!match || !known.delete(id)) throw new Error('Unknown or repeated correction position')
    for (const name of fields) {
      if (name !== 'replacementUrl' && !displayMatches(name, value(name), String(match.display[name]))) {
        throw new Error('Correction identity or reason changed')
      }
    }
    const url = value('replacementUrl').trim()
    if (!url) continue
    // This is syntax validation only. Every URL still passes the transport's target policy.
    const parsed = URL.parse(url)
    if (!/^https?:\/\//i.test(url) || !parsed || parsed.username || parsed.password || /[\s\\\p{Cc}]/u.test(url)) {
      throw new Error('Invalid replacement URL')
    }
    const {sku, variant, role, position} = match.issue
    edits.push({supplier, sku, variant, role, position, url})
  }
  return edits
}
