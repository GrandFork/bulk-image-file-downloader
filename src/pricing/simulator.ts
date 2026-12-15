import { price, integer, trial, sameRates, type Rates, type PriceEvent } from './events.ts'
import { reserve } from './budget.ts'

type Ack = {counts:readonly number[], remainingMicroUsd?:number, stop?:boolean}
type Intent = {at:number,runId?:string,events:PriceEvent[],accepted:number[],receipts:Ack[]}
export type Ledger = {mode?:'pay-per-event'|'simulation',batches:Intent[],remainingMicroUsd:number,stop:boolean,rates:Rates}
export type BillingPorts = {
    read():Promise<Ledger|undefined>
    write(ledger:Ledger):Promise<void>
    verified:boolean
    remainingMicroUsd:number
    now?:()=>number
    rates?:Rates
    runId?:string
    settle?:(events:readonly PriceEvent[],progress:(counts:readonly number[])=>Promise<void>)=>Promise<Ack>
    simulate?:(events:readonly PriceEvent[])=>Promise<Ack>
    reconcile?:(intent:Readonly<Intent>)=>Promise<Ack|undefined>
}
export type ChargeEvidence = {confirmed:number,microUsd:number,unresolvedIds:string[],
    remainingMicroUsd:number,stop:boolean,pending:string[]}

function key(e:PriceEvent) {return e.kind+':'+e.id}
function incomplete(b:Intent) {return b.events.filter((e,i)=>e.quantity!==b.accepted[i])}

// Single local writer. Adapters sharing storage between processes must also own the run lock.
let tail=Promise.resolve()
export function recordEvents(events:readonly PriceEvent[], ports:BillingPorts):Promise<ChargeEvidence> {
    const next=tail.then(()=>record(events,ports))
    tail=next.then(()=>{},()=>{})
    return next
}

async function record(events:readonly PriceEvent[], p:BillingPorts):Promise<ChargeEvidence> {
    const allowance=integer(p.remainingMicroUsd)
    const rates=p.rates??trial
    const mode=p.settle?'pay-per-event':'simulation'
    const l:Ledger=await p.read()??{batches:[],remainingMicroUsd:allowance,stop:false,rates,mode}
    if ((l.mode??'simulation')!==mode || !sameRates(l.rates,rates)) return {
        confirmed:0,microUsd:0,unresolvedIds:l.batches.flatMap(b=>incomplete(b).map(key)),
        remainingMicroUsd:Math.min(integer(l.remainingMicroUsd),allowance),stop:true,pending:events.map(key)
    }
    l.remainingMicroUsd=Math.min(integer(l.remainingMicroUsd),allowance)
    let confirmed=0, microUsd=0
    const pending:string[]=[]
    function evidence() {
        const unresolvedIds=l.batches.flatMap(b=>incomplete(b).map(key))
        return {confirmed,microUsd,unresolvedIds,remainingMicroUsd:l.remainingMicroUsd,
            stop:l.stop||!!unresolvedIds.length||!!pending.length,pending}
    }
    async function acknowledge(b:Intent, ack?:Ack) {
        if (!ack) return
        if (ack.stop) l.stop=true
        if (ack.remainingMicroUsd!==undefined) l.remainingMicroUsd=Math.min(l.remainingMicroUsd,integer(ack.remainingMicroUsd))
        // Counts are cumulative per identity. Ambiguous or contradictory evidence cannot release the hold.
        b.receipts.push(ack)
        if (Array.isArray(ack.counts) && ack.counts.length===b.events.length &&
            b.events.every((e,i)=>Number.isSafeInteger(ack.counts[i]) &&
                ack.counts[i]>=b.accepted[i] && ack.counts[i]<=e.quantity)) {
            b.events.forEach((e,i)=>{
                const quantity=ack.counts[i]-b.accepted[i]
                confirmed+=quantity
                microUsd+=price([{...e,quantity}],l.rates)
                b.accepted[i]=ack.counts[i]
            })
        }
        await p.write(l)
    }
    if (!p.verified) {
        pending.push(...events.map(key))
        return evidence()
    }
    for (const b of l.batches) if (incomplete(b).length) {
        await acknowledge(b,await p.reconcile?.(structuredClone(b)))
        if (incomplete(b).length) return evidence()
    }
    if (l.stop) return evidence()
    const recorded=l.batches.flatMap(b=>b.events)
    const known=new Map(recorded.map(e=>[key(e),e.quantity]))
    // A repair can resume in a fresh run with a new result ID but the same ledger.
    let rebuildQuantity=recorded.find(e=>e.kind==='rebuild')?.quantity
    const groups=new Map<string,PriceEvent[]>()
    for (const e of events) {
        if (!integer(e.quantity) || !e.id) throw Error('Invalid event')
        if (e.kind==='rebuild') {
            if (rebuildQuantity!==undefined) {
                if (rebuildQuantity!==e.quantity) throw Error('Event quantity conflict')
                continue
            }
            rebuildQuantity=e.quantity
        }
        if (known.has(key(e))) {
            if (known.get(key(e))!==e.quantity) throw Error('Event quantity conflict')
            continue
        }
        known.set(key(e),e.quantity)
        const id=e.kind==='block'?'file:'+e.id:key(e)
        if (!groups.has(id)) groups.set(id,[])
        groups.get(id)!.push(e)
    }
    // A rebuild and all new files form one delivery even when their event IDs differ.
    if (rebuildQuantity!==undefined && !reserve([...groups.values()].flat(),l.remainingMicroUsd,l.rates)) {
        pending.push(...groups.keys())
        return evidence()
    }
    const batch:Intent={runId:p.runId,at:p.now?.()??Date.now(),events:[],accepted:[],receipts:[]}
    for (const [id,group] of groups) {
        if (group.some(e=>e.kind==='block')&&!group.some(e=>e.kind==='file')) throw Error('Missing base event')
        if (!reserve(group,l.remainingMicroUsd,l.rates)) { pending.push(id); continue }
        l.remainingMicroUsd-=price(group,l.rates)
        batch.events.push(...group)
        batch.accepted.push(...group.map(()=>0))
    }
    if (!batch.events.length) return evidence()
    l.batches.push(batch)
    await p.write(l)
    let ack:Ack
    try {
        const submitted=structuredClone(batch.events)
        if (p.settle) ack=await p.settle(submitted,counts=>acknowledge(batch,{counts:[...counts]}))
        else ack=p.simulate ? await p.simulate(submitted) : {counts:batch.events.map(e=>e.quantity)}
    } catch { return evidence() }
    await acknowledge(batch,ack)
    return evidence()
}
