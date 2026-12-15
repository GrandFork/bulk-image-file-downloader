import { price, integer, trial, type Rates, type PriceEvent } from './events.ts'
import { reserve } from './budget.ts'

type Ack = {counts:readonly number[], remainingMicroUsd?:number, stop?:boolean}
type Intent = {at:number,events:PriceEvent[],accepted:number[],receipts:Ack[]}
export type Ledger = {batches:Intent[],remainingMicroUsd:number,stop:boolean,rates:Rates}
export type BillingPorts = {
    read():Promise<Ledger|undefined>
    write(ledger:Ledger):Promise<void>
    verified:boolean
    remainingMicroUsd:number
    now?:()=>number
    rates?:Rates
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
    const l:Ledger=await p.read()??{batches:[],remainingMicroUsd:allowance,stop:false,rates:p.rates??trial}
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
    const known=new Map(l.batches.flatMap(b=>b.events.map(e=>[key(e),e.quantity] as const)))
    const groups=new Map<string,PriceEvent[]>()
    for (const e of events) {
        if (!integer(e.quantity) || !e.id) throw Error('Invalid event')
        if (known.has(key(e))) {
            if (known.get(key(e))!==e.quantity) throw Error('Event quantity conflict')
            continue
        }
        known.set(key(e),e.quantity)
        const id=(e.kind==='verdict'?'verdict:':'file:')+e.id
        if (!groups.has(id)) groups.set(id,[])
        groups.get(id)!.push(e)
    }
    const batch:Intent={at:p.now?.()??Date.now(),events:[],accepted:[],receipts:[]}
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
        ack=p.simulate ? await p.simulate(structuredClone(batch.events)) : {counts:batch.events.map(e=>e.quantity)}
    } catch { return evidence() }
    await acknowledge(batch,ack)
    return evidence()
}
