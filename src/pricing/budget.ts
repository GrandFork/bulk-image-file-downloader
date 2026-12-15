import { integer, price, trial, type PriceEvent } from './events.ts'

export function reserve(events:readonly PriceEvent[], remainingMicroUsd:number, rates=trial) {
    return price(events,rates)<=integer(remainingMicroUsd)
}
