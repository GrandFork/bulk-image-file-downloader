import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { TLSSocket } from 'node:tls'
import { approveTarget, sameAddress, validateUrl } from './policy.ts'
import { safeReason, SourceError } from './redact.ts'

export interface Incoming {
  status: number
  headers: http.IncomingHttpHeaders
  body: AsyncIterable<Uint8Array>
  close(): void
}

export interface Request {
  protocol: string
  hostname: string
  port: number
  path: string
  headers: Record<string, string>
  address: string
  signal: AbortSignal
  connected(peer: string, authorized: boolean): void
}

export interface Transport {
  lookup(host: string, signal: AbortSignal): Promise<readonly string[]>
  request(options: Request): Promise<Incoming>
}

const direct: Transport = {
  async lookup(host) {
    return (await lookup(host, {all: true})).map(record => record.address)
  },
  request({protocol, hostname, address, port, path, headers, signal, connected}) {
    return new Promise((resolve, reject) => {
      const tls = protocol === 'https:'
      // A fresh connection to a literal vetted IP. Keep Host, SNI and TLS verification on the origin.
      const options = {
        hostname: address, port, path, headers, signal, agent: false as const,
        servername: isIP(hostname) ? '' : hostname, rejectUnauthorized: true,
      }
      const req = (tls ? https : http).request(options, response => {
        resolve({
          status: response.statusCode ?? 0, headers: response.headers,
          body: response, close() { response.destroy() },
        })
      })
      req.on('error', reject)
      req.on('upgrade', (_, socket) => { socket.destroy(); reject(new SourceError('http_error')) })
      req.once('socket', socket => {
        socket.once(tls ? 'secureConnect' : 'connect', () => {
          try {
            connected(socket.remoteAddress ?? '', !tls || (socket instanceof TLSSocket && socket.authorized))
            req.end()
          } catch (error) {
            req.destroy()
            reject(error)
          }
        })
      })
    })
  },
}

// Unlike socket inactivity timers this also bounds DNS and non-cooperative test streams.
export function bounded<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, {once:true})
    if (signal.aborted) abort()
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

interface Options {
  transport?: Transport
  maxRedirects?: number
  signal?: AbortSignal
  connectTimeoutMs?: number
  onRedirect?(response: Incoming): Promise<void>
  acquire?(host: string, signal: AbortSignal): Promise<() => void>
}

export async function openPublic(first: URL, options: Options): Promise<Incoming> {
  const {transport = direct, signal = AbortSignal.timeout(60_000)} = options
  let url = new URL(first)
  for (let hop = 0; ; hop++) {
    let release: (() => void) | undefined
    let response: Incoming | undefined
    let timer: NodeJS.Timeout | undefined
    const close = () => {
      clearTimeout(timer)
      response?.close()
      release?.()
      response = undefined
      release = undefined
    }
    try {
      const hostname = validateUrl(url)
      release = await options.acquire?.(hostname, signal)
      signal.throwIfAborted()
      const connect = new AbortController()
      const hopSignal = AbortSignal.any([signal, connect.signal])
      timer = setTimeout(() => connect.abort(new SourceError('timeout')), Math.min(options.connectTimeoutMs ?? 10_000, 10_000))
      const addresses = isIP(hostname) ? [hostname] : await bounded(transport.lookup(hostname, hopSignal), hopSignal)
      const [address] = approveTarget(url, addresses)
      signal.throwIfAborted()
      const tls = url.protocol === 'https:'
      let verified = false
      response = await bounded<Incoming>(transport.request({
        hostname, protocol: url.protocol, address, port: Number(url.port || (tls ? 443 : 80)),
        path: url.href.slice(url.origin.length).split('#')[0],
        headers: {host: url.host, 'accept-encoding': 'identity', connection: 'close'},
        signal: hopSignal,
        connected(peer, authorized) {
          clearTimeout(timer)
          hopSignal.throwIfAborted()
          if (!sameAddress(peer, address)) throw new SourceError('peer')
          if (tls && !authorized) throw new SourceError('tls')
          verified = true
        },
      }).then(incoming => {
        if (hopSignal.aborted) incoming.close()
        hopSignal.throwIfAborted()
        return incoming
      }), hopSignal)
      if (!verified) throw new SourceError('peer')
      if (![301, 302, 303, 307, 308].includes(response.status)) return {...response, close}
      const next = response.headers.location
      await options.onRedirect?.(response)
      close()
      if (!next || hop >= Math.min(5, options.maxRedirects ?? 5) || !URL.canParse(next, url)) {
        throw new SourceError('redirect')
      }
      url = new URL(next, url)
    } catch (error) {
      close()
      throw new SourceError(safeReason(error))
    }
  }
}
