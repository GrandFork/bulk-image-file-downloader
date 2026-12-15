import { parse } from 'csv-parse/sync'
import type { Inspection } from './inspect.ts'

const unknown = { type: 'application/octet-stream', ext: '' }
const unsupported = { ...unknown, reason: 'unsupported_type' }
const html = /<(?:!doctype\s+html|html|head|title|body|script|meta|h[1-6]|p|div|form|iframe)\b/i

// Limit JSON.parse allocation independently of source length. Leave syntax
// checking to the parser. Delimiters inside strings are ordinary text.
function boundedJson(text: string) {
  let quoted = false, depth = 0, tokens = 0
  for (let i = 0; i < text.length; ++i) {
    const c = text[i]
    if (c === '"') quoted = !quoted
    else if (quoted) {
      if (c === '\\') i++
    } else if (c === '[' || c === '{') {
      if (++depth > 512 || ++tokens > 1_000_000) return false
    } else if (c === ']' || c === '}') depth--
    else if (c === ',' && ++tokens > 1_000_000) return false
  }
  return true
}

function inspectCsv(text: string, declared: boolean): Inspection {
  const csv = { type: 'text/csv', ext: 'csv' }
  let rows = 0, columns = 0, fields = 0
  try {
    parse(text, {
      skip_empty_lines: true, max_record_size: 1_000_000,
      cast(field, context) {
        if (++fields > 1_000_000 || context.index >= 16_384) throw new Error('structure_limit')
        return field
      },
      on_record(row: string[]) { rows++; columns = row.length; return null },
    })
  } catch (error) {
    if (error instanceof Error && (error.message === 'structure_limit' || 'code' in error && error.code === 'CSV_MAX_RECORD_SIZE')) {
      return { ...csv, reason: 'structure_limit' }
    }
    return declared ? { ...csv, reason: 'corrupt' } : { ...unknown, reason: 'ambiguous_text' }
  }
  if (columns > 1 && (rows > 1 || declared)) return { ...csv, confidence: 'syntax' }
  return { ...unknown, reason: 'ambiguous_text' }
}

export function inspectText(data: Buffer, hint: string): Inspection {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    if (html.test(data.toString('latin1', 0, 8192))) return { type: 'text/html', ext: 'html', reason: 'html_response' }
    return unsupported
  }
  const start = text.trimStart()
  if (!start.length) return { ...unknown, reason: 'ambiguous_text' }
  if (start.startsWith('<')) {
    if (html.test(start)) return { type: 'text/html', ext: 'html', reason: 'html_response' }
    return unsupported
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return unsupported
  if (hint === 'json' || start.startsWith('{') || start.startsWith('[')) {
    const json = { type: 'application/json', ext: 'json' }
    if (!boundedJson(text)) return { ...json, reason: 'structure_limit' }
    try {
      JSON.parse(text)
      return { ...json, confidence: 'syntax' }
    } catch {
      if (hint !== 'txt') return { ...json, reason: 'corrupt' }
    }
  }
  if (hint === 'txt') return { type: 'text/plain', ext: 'txt', confidence: 'declared' }
  if (hint === 'csv' || text.includes(',')) return inspectCsv(text, hint === 'csv')
  return { ...unknown, reason: 'ambiguous_text' }
}
