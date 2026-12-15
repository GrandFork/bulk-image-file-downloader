import { createHash, randomUUID } from 'node:crypto'
import { open, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { bounded, openPublic, type Incoming, type Transport } from './http.ts'
import { makeBudget, type Budget, type Limits } from './limits.ts'
import { safeReason, SourceError } from './redact.ts'

type Ref = { readonly url: string }
interface Ports { tempDir: string; transport?: Transport; signal?:AbortSignal }

export interface Download {
  url: string
  aliases: string[]
  references: number
  attempts: number
  attemptedBytes: number
  wireBytes: number
  pending: boolean
  size: number
  path?: string
  sha256?: string
  reason?: string
}

function targets(refs: readonly Ref[]) {
  const groups = new Map<string, Download>()
  for (const {url} of refs) {
    const target = URL.parse(url)
    if (target) target.hash = ''
    const key = target?.href ?? url
    const group = groups.get(key)
    if (group) {
      group.references++
      if (!group.aliases.includes(url)) group.aliases.push(url)
    } else {
      groups.set(key, {url, aliases: [url], references: 1, attempts: 0,
        attemptedBytes: 0, wireBytes: 0, pending: false, size: 0})
    }
  }
  return groups.values()
}

function statusError(status: number): SourceError {
  switch (status) {
    case 401: case 403: return new SourceError('refused')
    case 404: return new SourceError('not_found')
    case 410: return new SourceError('expired')
    case 429: return new SourceError('throttled')
    case 408: case 425: case 500: case 502: case 503: case 504: return new SourceError('transient')
    default: return new SourceError('http_error')
  }
}

function retryAfter(value?: string): number {
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  return Math.max(0, Date.parse(value) - Date.now()) || 0
}

// A reset after a declared partial body is retriable and also evidence of truncation.
class Interrupted extends SourceError {
  constructor() { super('truncated') }
}

async function stream(response: Incoming, result: Download, budget: Budget, signal: AbortSignal, file?: FileHandle) {
  const hash = file && createHash('sha256')
  const iterator = response.body[Symbol.asyncIterator]()
  const length = Number(response.headers['content-length'])
  let size = 0
  while (true) {
    signal.throwIfAborted()
    const chunk = await bounded(iterator.next(), signal).catch(error => {
      if (file && size < length && safeReason(error) === 'transient') throw new Interrupted()
      throw error
    })
    if (chunk.done) break
    const data = chunk.value
    const admitted = budget.reserve(data.byteLength)
    result.attemptedBytes += admitted
    result.wireBytes += data.byteLength
    if (admitted !== data.byteLength) throw new SourceError('pending')
    size += data.byteLength
    if (size > budget.limits.maxFileBytes) throw new SourceError('oversized')
    if (file) {
      hash!.update(data)
      await file.writeFile(data).catch(() => { throw new SourceError('storage') })
    }
  }
  signal.throwIfAborted()
  if (file && response.headers['content-length'] !== undefined && size !== length) {
    throw new SourceError(size < length ? 'truncated' : 'http_error')
  }
  return {size, sha256: hash?.digest('hex')}
}

async function attempt(url: URL, result: Download, budget: Budget, ports: Ports, signal: AbortSignal) {
  const {maxRedirects, connectTimeoutMs, maxFileBytes} = budget.limits
  const discard = async (response: Incoming) => { await stream(response, result, budget, signal) }
  const response = await openPublic(url, {
    transport: ports.transport, signal, maxRedirects, connectTimeoutMs,
    acquire: budget.acquire.bind(budget), onRedirect: discard,
  })
  let path: string | undefined
  try {
    if (response.status !== 200) {
      await discard(response)
      return {error: statusError(response.status), wait: retryAfter(response.headers['retry-after'])}
    }
    if (Number(response.headers['content-length']) > maxFileBytes) throw new SourceError('oversized')
    if (response.headers['content-encoding'] && response.headers['content-encoding'].toLowerCase() !== 'identity') {
      throw new SourceError('encoding')
    }
    const name = join(ports.tempDir, randomUUID())
    const file = await open(name, 'wx', 0o600).catch(() => { throw new SourceError('storage') })
    path = name
    const data = await stream(response, result, budget, signal, file).finally(() => file.close())
    Object.assign(result, data, {path})
  } finally {
    response.close()
    if (path && !result.path) await rm(path, {force:true})
  }
}

async function download(result: Download, budget: Budget, ports: Ports, stop: AbortSignal): Promise<Download> {
  const url = URL.parse(result.url)
  if (!url) return {...result, reason:'invalid_url'}
  const {retries, timeoutMs} = budget.limits
  while (!stop.aborted && budget.remaining && budget.timeLeft && result.attempts <= retries) {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, stop])
    const left = budget.timeLeft
    const failure = new SourceError(left <= timeoutMs ? 'pending' : 'timeout')
    const timer = setTimeout(() => controller.abort(failure), Math.min(left, timeoutMs))
    result.attempts++
    let reason: string
    let wait = 0, interrupted = false
    try {
      const response = await attempt(url, result, budget, ports, signal)
      if (!response) return result
      reason = safeReason(response.error)
      wait = response.wait
    } catch (error) {
      interrupted = error instanceof Interrupted
      reason = safeReason(signal.aborted ? signal.reason : error)
    } finally {
      clearTimeout(timer)
    }
    if (result.attempts > retries || (!interrupted && !['timeout','transient','throttled'].includes(reason))) {
      return {...result, reason, pending: reason === 'pending'}
    }
    const delay = Math.max(wait, 100 * 2 ** (result.attempts - 1) + Math.floor(Math.random() * 100))
    if (!budget.remaining || delay >= budget.timeLeft) break
    await sleep(delay, undefined, {signal: stop}).catch(() => {})
  }
  return {...result, pending:true, reason:'pending'}
}

export async function* transfer(refs: readonly Ref[], budget: Budget, ports: Ports): AsyncGenerator<Download> {
  const queue = targets(refs)
  const stop = new AbortController()
  const signal=ports.signal ? AbortSignal.any([ports.signal,stop.signal]) : stop.signal
  const active = new Map<string, Promise<Download>>()
  try {
    for (;;) {
      signal.throwIfAborted()
      while (active.size < budget.limits.concurrency) {
        const next = queue.next()
        if (next.done) break
        active.set(next.value.url, download(next.value, budget, ports, signal))
      }
      if (!active.size) return
      const result = await Promise.race(active.values())
      active.delete(result.url)
      yield result
    }
  } finally {
    stop.abort(new SourceError('pending'))
    for (const outcome of await Promise.allSettled(active.values())) {
      if (outcome.status === 'fulfilled' && outcome.value.path) await rm(outcome.value.path, {force:true})
    }
  }
}

export async function* downloadBatch(refs: readonly Ref[], limits: Partial<Limits>, tempDir: string, transport?: Transport, signal?:AbortSignal) {
  yield* transfer(refs, makeBudget({limits}), {tempDir, transport, signal})
}
