import { integer, price, trial, type PriceEvent } from './events.ts'

export function reserve(events:readonly PriceEvent[], remainingMicroUsd:number, rates=trial) {
    return price(events,rates)<=integer(remainingMicroUsd)
}

// Compare in the caller's units to preserve whole microdollars such as 1.001 USD.
export function usdCeiling(usd:number) {
    if (!Number.isFinite(usd)||usd<0) throw Error('Invalid USD ceiling')
    const candidate=Math.min(Number.MAX_SAFE_INTEGER,Math.round(usd*1e6))
    return candidate/1e6>usd?candidate-1:candidate
}
