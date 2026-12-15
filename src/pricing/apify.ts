import { createHash } from 'node:crypto'
import type { Actor } from 'apify'
import { usdCeiling } from './budget.ts'
import { integer, price, trial, type PriceEvent } from './events.ts'

type Manager=Pick<ReturnType<typeof Actor.getChargingManager>,
  'getPricingInfo'|'getChargedEventCount'|'getMaxTotalChargeUsd'|'isMultiTenant'|'calculateMaxEventChargeCountWithinLimit'>
type ChargingActor={getChargingManager():Manager,charge:typeof Actor.charge}
type Receipt={counts:readonly number[],remainingMicroUsd:number,stop:boolean}
export type ApifyBilling={
  readonly mode:'pay-per-event'
  readonly maxMicroUsd:number
  readonly remainingMicroUsd:number
  charge(ledgerId:string,events:readonly PriceEvent[],progress?:(counts:readonly number[])=>Promise<void>):Promise<Receipt>
}

const kinds=Object.keys(trial) as PriceEvent['kind'][]

function validatePricing(manager:Manager,limit:number) {
  const info=manager.getPricingInfo()
  const rates=info.perEventPrices
  if (manager.isMultiTenant || info.pricingModel!=='PAY_PER_EVENT' || !info.isPayPerEvent ||
      info.maxTotalChargeUsd!==limit || manager.getMaxTotalChargeUsd()!==limit ||
      kinds.some(k=>rates[k]!==trial[k]/1e6) ||
      Object.entries(rates).some(([k,p])=>!Object.hasOwn(trial,k)&&p!==0))
    throw Error('Apify pricing configuration mismatch')
}

// Each request contains just one event category, its count and an opaque key.
// A rebuilt result can move to a new run ID while retaining the same ledger.
function batches(ledgerId:string,events:readonly PriceEvent[]) {
  const seen=new Set<string>()
  if (!ledgerId) throw Error('Missing charging ledger')
  for (const {kind,id,quantity} of events) {
    const key=kind==='rebuild'?kind:kind+':'+id
    if (!id || !Object.hasOwn(trial,kind) || !integer(quantity) || seen.has(key) ||
        ((kind==='file'||kind==='verdict')&&quantity!==1)) throw Error('Invalid charge event')
    seen.add(key)
  }
  for (const e of events) {
    if (e.kind==='block'&&!seen.has('file:'+e.id)) throw Error('Missing file event')
  }
  return kinds.flatMap(eventName=>{
    const indexes=events.flatMap((e,i)=>e.kind===eventName?[i]:[])
    if (!indexes.length) return []
    const count=indexes.reduce((n,i)=>integer(n+events[i].quantity),0)
    const facts=eventName==='rebuild'?[]:indexes.map(i=>[events[i].id,events[i].quantity]).sort()
    const idempotencyKey=createHash('sha256').update(JSON.stringify([ledgerId,eventName,count,facts])).digest('hex')
    return [{indexes,request:{eventName,count,idempotencyKey}}]
  })
}

export function apifyBilling(actor:ChargingActor,signal?:AbortSignal):ApifyBilling|undefined {
  const manager=actor.getChargingManager()
  const {isPayPerEvent,pricingModel}=manager.getPricingInfo()
  if (!manager.isMultiTenant && !isPayPerEvent && (pricingModel===undefined||pricingModel==='FREE')) return
  const limit=manager.getMaxTotalChargeUsd()
  validatePricing(manager,limit)
  const maxMicroUsd=limit===Infinity?Number.MAX_SAFE_INTEGER:usdCeiling(limit)
  const remaining=()=>Math.max(0,maxMicroUsd-kinds.reduce((sum,kind)=>
    integer(sum+integer(manager.getChargedEventCount(kind))*trial[kind]),0))
  const capacity=(kind:string)=>manager.calculateMaxEventChargeCountWithinLimit(kind)

  // The SDK keeps idempotency keys for only three minutes within a run.
  // The caller must durably record each intent first and hold uncertain ones.
  const issued=new Set<string>()
  let stopped=false
  return {
    mode:'pay-per-event',maxMicroUsd,
    get remainingMicroUsd(){return remaining()},
    async charge(ledgerId,events,progress) {
      const counts=events.map(()=>0)
      function hold(remainingMicroUsd=0) {
        stopped=true
        return {counts,remainingMicroUsd,stop:true}
      }
      if(stopped) return hold()
      try {
        validatePricing(manager,limit)
        const groups=batches(ledgerId,events)
        // Never ask the SDK for excess units, even one. Check all linked
        // categories together before the first request, then each before sending.
        if(price(events)>remaining() || groups.some(({request:r})=>
          issued.has(r.idempotencyKey)||!(r.count<=capacity(r.eventName)))) return hold(remaining())
        for(const [group,{request,indexes}] of groups.entries()) {
          const {eventName,count,idempotencyKey}=request
          validatePricing(manager,limit)
          if(signal?.aborted || !(count<=capacity(eventName)) || count*trial[eventName]>remaining()) return hold(remaining())
          const before=manager.getChargedEventCount(eventName)
          issued.add(idempotencyKey)
          const receipt=await actor.charge(request)
          const n=integer(receipt.chargedCount)
          if(n>count || manager.getChargedEventCount(eventName)!==before+n ||
             receipt.eventChargeLimitReached!==(capacity(eventName)===0) ||
             kinds.some(kind=>receipt.chargeableWithinLimit[kind]!==capacity(kind))) return hold()
          let left=n
          for(const i of indexes){
            counts[i]=Math.min(left,events[i].quantity)
            left-=counts[i]
          }
          if(n<count) return hold(remaining())
          if(group+1<groups.length) await progress?.([...counts])
        }
        return {counts,remainingMicroUsd:remaining(),stop:false}
      } catch {
        // An interrupted call may have reached Apify. Retain the earlier
        // confirmations, and never submit another category after ambiguity.
        return hold()
      }
    }
  }
}
