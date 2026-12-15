import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { SourceError } from './redact.ts'

function isPublic(address: string): boolean {
  if (!isIP(address) || address.includes('%') || address === '168.63.129.16') return false
  const ip = ipaddr.parse(address)
  if (ip.range() !== 'unicast') return false
  if (ip instanceof ipaddr.IPv4) return true
  // Only assigned global-unicast space. Exclude special-purpose and documentation prefixes.
  return ip.match(ipaddr.IPv6.parse('2000::'), 3) &&
    !ip.match(ipaddr.IPv6.parse('2001::'), 23) && !ip.match(ipaddr.IPv6.parse('3fff::'), 20)
}

export function sameAddress(a: string, b: string): boolean {
  return !!isIP(a) && !!isIP(b) && ipaddr.parse(a).toString() === ipaddr.parse(b).toString()
}

export function validateUrl(url: URL): string {
  if (!['http:', 'https:'].includes(url.protocol) || url.port === '0') throw new SourceError('blocked')
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!isIP(host) && (!host.includes('.') || /(^|\.)(localhost|local|lan|internal|home\.arpa|metadata\.azure\.com)$/.test(host))) {
    throw new SourceError('blocked')
  }
  if (url.username || url.password) throw new SourceError('credential')
  // Some origins also accept semicolons as query delimiters. Inspect a copy only.
  for (const [key, val] of new URLSearchParams(url.search.replaceAll(';', '&'))) {
    const name = key.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (/(token|secret|signature|credential|apikey|accesskey|accesskeyid|password|passwd|authorization|sessionid)$/.test(name) ||
        /^(auth|sig|key|jwt|session|cookie|keypairid|policy|xamz.*|xgoog.*)$/.test(name) ||
        /^(bearer|basic)\s/i.test(val)) throw new SourceError('credential')
  }
  return host
}

export function approveTarget(url: URL, addresses: readonly string[]): readonly string[] {
  const host = validateUrl(url)
  if (!addresses.length || addresses.some(a => !isPublic(a) || (isIP(host) && !sameAddress(a, host)))) {
    throw new SourceError('blocked')
  }
  return addresses
}
