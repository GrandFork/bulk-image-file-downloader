import { integer,price,startCost,type PriceEvent } from './events.ts'

type Operation='kvsWrites'|'kvsLists'|'kvsReads'|'datasetWrites'|'datasetReads'|'queueWrites'|'queueReads'
export type Usage={
    externalBytes:number,internalBytes:number,events:readonly PriceEvent[],
    memoryMb:number,elapsedMs:number,operations:Partial<Record<Operation,number>>,
    storageGBHours?:number,start?:boolean,free?:boolean
}
export type CostRates={
    retainedPercent:number,computeMicroPerCU:number,internalMicroPerGB:number,externalMicroPerGB:number,
    storageMicroPerGBHour:number,microPerThousand:Record<Operation,number>
}

function nonnegative(n:number) {
    if (!Number.isFinite(n)||n<0) throw Error('Invalid usage or rate')
    return n
}

// Model fractional usage at full precision, rounding each cost category to the nearest microdollar.
export function estimateCosts(u:Usage,r:CostRates) {
    const retained=integer(r.retainedPercent)/100
    if (!retained||retained>1||!integer(u.memoryMb)) throw Error('Invalid rate or allocation')
    const startMicro=startCost(!!u.start,u.memoryMb)
    const grossMicro=integer(price(u.events)+startMicro)
    const retainedMicro=Math.round(grossMicro*retained)
    const transferMicro=Math.round((integer(u.externalBytes)*integer(r.externalMicroPerGB)
        + integer(u.internalBytes)*integer(r.internalMicroPerGB))/1e9)
    const computeMicro=Math.round(Math.max(0,nonnegative(u.elapsedMs)-(u.start?5000:0))
        /3600000*u.memoryMb/1024*integer(r.computeMicroPerCU))
    const keys=Object.keys(r.microPerThousand) as Operation[]
    const missingCounters=keys.filter(k=>u.operations?.[k]===undefined)
    const operationsMicro=Math.round(keys.reduce((sum,k)=>
        sum+integer(u.operations?.[k]??0)*integer(r.microPerThousand[k]),0)/1000)
    const customerStorageMicro=Math.round(nonnegative(u.storageGBHours??0)*integer(r.storageMicroPerGBHour))
    const attributedMicro=integer(transferMicro+computeMicro+operationsMicro)
    const contributionMicro=u.free?null:retainedMicro-attributedMicro
    return {
        grossMicro,startMicro,retainedMicro,transferMicro,computeMicro,operationsMicro,customerStorageMicro,
        attributedMicro,contributionMicro,margin:contributionMicro===null||!grossMicro?null:contributionMicro/grossMicro,
        transferContributionMicro:u.free?null:retainedMicro-transferMicro,
        transferBreakEvenMicro:Math.ceil(transferMicro/retained),grossBreakEvenMicro:Math.ceil(attributedMicro/retained),
        missingCounters,excludedFromProfit:!!u.free,uncertain:true,negative:contributionMicro!==null&&contributionMicro<0
    }
}
export type CostBreakdown=ReturnType<typeof estimateCosts>

// Inputs are independently verified part facts. Members encode ordered path/hash pairs.
export type PartFact={path:string,manifest:string,members:readonly string[],checksum:string,
    available:boolean,bytes:number,expiresAt?:string}
export function planParts(saved:readonly PartFact[],current:readonly PartFact[]) {
    const index=current.map(part=>{
        const match=saved.find(old=>old.available && part.available && old.path===part.path &&
            old.bytes===part.bytes && old.checksum===part.checksum && old.manifest===part.manifest &&
            !!part.path && !!part.checksum && !!part.manifest && part.members.length>0 &&
            JSON.stringify(old.members)===JSON.stringify(part.members))
        return {...part,reuse:!!match,expiresAt:match?match.expiresAt:part.expiresAt}
    })
    return {index,rebuiltBytes:index.reduce((sum,p)=>sum+(p.reuse?0:integer(p.bytes)),0)}
}
