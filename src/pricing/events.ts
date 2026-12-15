export type PriceEvent = Readonly<{ kind:'file'|'block'|'verdict'|'rebuild', id:string, quantity:number }>
export type Rates = Readonly<Record<PriceEvent['kind'],number>>
export const trial:Rates = Object.freeze({ file:2000, block:2000, verdict:1000, rebuild:10000 })
export const FILE_BLOCK_BYTES = 2_000_000
export const REBUILD_BLOCK_BYTES = 10_000_000

export function sameRates(saved:Rates,current:Rates=trial) {
    return (Object.keys(trial) as PriceEvent['kind'][]).every(kind=>saved?.[kind]===current[kind])
}

export function integer(value:number) {
    if (!Number.isSafeInteger(value) || value<0) throw Error('Expected nonnegative safe integer')
    return value
}

export function price(events:readonly PriceEvent[], rates=trial) {
    return events.reduce((sum,e)=>integer(sum+integer(e.quantity)*integer(rates[e.kind])),0)
}

export function startCost(on:boolean, memoryMb:number) {
    return on ? integer(50*Math.max(1,Math.ceil(integer(memoryMb)/1024))) : 0
}

type FileFact = {sha256:string,size:number,status?:string}
function fileEvents(id:string,size:number):PriceEvent[] {
    if (!integer(size) || size>25000000) throw Error('Invalid delivery size')
    const events:PriceEvent[]=[{kind:'file',id,quantity:1}]
    const blocks=Math.ceil(size/FILE_BLOCK_BYTES)-1
    if (blocks) events.push({kind:'block',id,quantity:blocks})
    return events
}

export function fileCost(size:number, rates=trial) {
    return price(fileEvents('',size),rates)
}

// Sum distinct carried-forward originals across all parts before rounding once.
export function rebuildEvent(id:string, bytes:number):PriceEvent|undefined {
    if (!integer(bytes)) return
    if (!id) throw Error('Missing rebuild ID')
    return {kind:'rebuild',id,quantity:Math.ceil(bytes/REBUILD_BLOCK_BYTES)}
}

// The caller supplies verified delivery facts and only finalized, scorable verdict IDs.
type DeliveryFacts = {files:readonly FileFact[], verified:boolean, operation:string, verdictIds:readonly string[]}
export function eligibleEvents(result:DeliveryFacts, previous:readonly {sha256:string}[]): PriceEvent[] {
    if (!result.verified) return []
    const seen=new Set(previous.map(f=>f.sha256))
    const events:PriceEvent[]=[]
    for (const {sha256,size,status} of result.files) {
        if ((status!==undefined && status!=='delivered') || seen.has(sha256) || !sha256) continue
        seen.add(sha256)
        events.push(...fileEvents(sha256,size))
    }
    if (result.operation==='full') {
        for (const id of new Set(result.verdictIds)) if (id) events.push({kind:'verdict',id,quantity:1})
    }
    return events
}

export function simulateDelivery(files:readonly FileFact[], previousHashes:readonly string[], verdictIds:readonly string[]) {
    const events=eligibleEvents({files,verified:true,operation:'full',verdictIds},previousHashes.map(sha256=>({sha256})))
    return {microUsd:price(events),events}
}
