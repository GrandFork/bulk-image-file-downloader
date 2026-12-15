import {SourceError} from './redact.ts'

export const ceilings = Object.freeze({
  maxFileBytes: 25_000_000, maxTransferBytes: 500_000_000,
  concurrency: 8, perHost: 2, maxRedirects: 5, retries: 2,
  connectTimeoutMs: 10_000, timeoutMs: 60_000, deadlineMs: 600_000,
})
export type Limits = { -readonly [K in keyof typeof ceilings]: number }

export function makeBudget(input: {limits?: Partial<Limits>}): Budget {
  const limits = {...ceilings} as Limits
  for (const key of Object.keys(ceilings) as (keyof Limits)[]) {
    const value = input.limits?.[key]
    if (value === undefined) continue
    if (!Number.isSafeInteger(value) || value < (key === 'retries' || key === 'maxRedirects' ? 0 : 1) || value > ceilings[key]) {
      throw new RangeError('Invalid transfer limit ' + key)
    }
    limits[key] = value
  }
  return new Budget(limits)
}

export class Budget {
  readonly limits: Limits
  readonly deadline: number
  attemptedBytes = 0
  wireBytes = 0
  private active = new Map<string, number>()
  private waiting = new Set<() => void>()
  constructor(limits: Limits) {
    this.limits = Object.freeze(limits)
    this.deadline = performance.now() + limits.deadlineMs
  }
  get remaining() { return this.limits.maxTransferBytes - this.attemptedBytes }
  get timeLeft() { return Math.max(0, Math.ceil(this.deadline - performance.now())) }

  // Reserve the actual chunk synchronously before writing, even if a later validation fails.
  // No Content-Length based hold: an idle socket never strands another reader's allowance.
  reserve(bytes: number): number {
    this.wireBytes += bytes
    const admitted = Math.min(this.remaining, bytes)
    this.attemptedBytes += admitted
    return admitted
  }

  async acquire(host: string, signal: AbortSignal): Promise<() => void> {
    while ((this.active.get(host) ?? 0) >= this.limits.perHost) {
      signal.throwIfAborted()
      await new Promise<void>(resolve => {
        const wake = () => {
          this.waiting.delete(wake)
          signal.removeEventListener('abort', wake)
          resolve()
        }
        this.waiting.add(wake)
        signal.addEventListener('abort', wake, {once:true})
      })
    }
    signal.throwIfAborted()
    if (!this.timeLeft || !this.remaining) throw new SourceError('pending')
    this.active.set(host, (this.active.get(host) ?? 0) + 1)
    return () => {
      const count = this.active.get(host)! - 1
      if (count) this.active.set(host, count)
      else this.active.delete(host)
      for (const wake of this.waiting) wake()
    }
  }
}
