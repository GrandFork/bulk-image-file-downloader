import { retainedBytes } from '../pricing/rebuild.ts'
import { withComparison, load } from '../state/receipts.ts'
import { recordEvents, type Ledger } from '../pricing/simulator.ts'
import { reserve } from '../pricing/budget.ts'
import { integer, price, rebuildEvent, sameRates, simulateDelivery, type PriceEvent } from '../pricing/events.ts'
import { packFiles } from './archive.ts'
import { productKey, score } from '../catalog/score.ts'
import { writeTables, digest, type Failure } from '../reports/tables.ts'
import type { Assignment, Catalog, Input, Ports, Result } from '../model.ts'

function confirmed(ledger?:Ledger) {
  const known=new Map<string,number>()
  if(ledger?.stop) return
  for(const batch of ledger?.batches??[]){
    const receipt=batch.receipts.at(-1)
    for(const [i,event] of batch.events.entries()){
      if(batch.accepted[i]!==event.quantity||receipt?.counts?.[i]!==event.quantity)return
      known.set(event.kind+':'+event.id,event.quantity)
    }
  }
  return known
}

// A deferred verdict does not invalidate a verified position or invent a missing file.
function deferVerdicts(audit:ReturnType<typeof score>,ids:Set<string>) {
  const suppliers=new Map(audit.suppliers.map(s=>[s.supplier,s]))
  audit.verdictIds=audit.verdictIds.filter(id=>!ids.has(id))
  for(const product of audit.products){
    if(!ids.has(productKey(product))) continue
    for(const totals of [audit,suppliers.get(product.supplier)!]){
      if(product.status==='needs_review')totals.needsReview--
      else if(product.status==='absent_from_feed')totals.absent--
      else if(product.status==='incomplete')totals.incomplete--
      else if(product.status==='ready')totals.ready--
      totals.pendingProducts++
      totals.provisional=true
    }
    product.status='pending'
    product.provisional=true
    product.reasons.push('verdict_pending')
  }
}

export async function complete(input:Input,ports:Ports,resultId:string,assignments:Assignment[],requests:number,
  catalog?:Catalog,base?:Result,failures:Failure[]=[],partial=false,
  usage:Pick<Result,'attemptedBytes'|'wireBytes'>={}):Promise<Result>{
  const cp=ports.checkpoint
  const prefix='runs/'+resultId+'/'
  const ledgerKey=cp?cp.prefix+'/ledger.json':''
  const ledger=cp?await load<Ledger>(ports,ledgerKey):undefined
  const billing=ports.billing?.mode??'simulation'
  const known=ledger&&(!sameRates(ledger.rates)||(ledger.mode??'simulation')!==billing)?undefined:confirmed(ledger)
  const allowance=integer(ports.remainingMicroUsd??Number.MAX_SAFE_INTEGER)
  const previouslyConfirmed=ledger&&known?price(ledger.batches.flatMap(b=>b.events),ledger.rates):0
  // Count confirmations from this run even if its SDK state is behind the ledger.
  // A new owner run inherits the delivery, but never the prior run's charge total.
  const runId=ports.identity?.runId
  const prior=runId&&ports.billing&&ledger?.mode===billing&&sameRates(ledger.rates)
    ?ledger.batches.filter(b=>b.runId===runId).flatMap(b=>b.events.flatMap((event,i)=>
        b.accepted[i]?[{...event,quantity:b.accepted[i]}]:[])):[]
  const priorFee=price(prior.filter(e=>e.kind==='rebuild'))
  // The run cap accounts for receipts already known to the SDK. The
  // optional input ceiling is cumulative for the entire resumed operation.
  let remaining=Math.min(Math.max(0,allowance-previouslyConfirmed),
    integer(ports.billing?.remainingMicroUsd??Number.MAX_SAFE_INTEGER),
    Math.max(0,integer(ports.billing?.maxMicroUsd??Number.MAX_SAFE_INTEGER)-price(prior)))
  const reservedLimit=remaining
  if(ledger&&known)ledger.remainingMicroUsd=remaining
  const seen=new Set<string>()
  let originals=assignments.filter(({evidence:e})=>!seen.has(e.sha256)&&seen.add(e.sha256))
  async function hold(warning:string,unresolved=false,newReceipts:PriceEvent[]=[]):Promise<Result>{
    const receipts=[...prior,...newReceipts]
    const amount=price(receipts)
    const fee=price(receipts.filter(e=>e.kind==='rebuild'))
    const result:Result={status:'held',resultId,requests,warning,events:receipts,microUsd:amount,rebuildBytes:0,rebuildMicroUsd:fee,files:0,reused:0,newRows:0,
      assignments:[],failures:[...failures,...assignments.map(({ref})=>({ref,reason:'pending'}))],
      delivery:{entries:[],parts:[],pending:[...seen]}}
    if(receipts.length)await ports.storage.write(prefix+'events.json',JSON.stringify(receipts))
    await ports.storage.write(prefix+'summary.json',JSON.stringify({resultId,status:'held',warning,requests,
      ...(unresolved&&{billingUnresolved:true}),
      files:0,pending:result.failures?.filter(f=>f.reason==='pending').length,microUsd:amount,rebuildBytes:0,rebuildMicroUsd:fee,billing}))
    return result
  }
  if(ports.billing&&!cp)throw Error('Missing billing checkpoint')
  if(!known||(!ledger&&cp?.progress.eventsDigest&&cp.progress.eventsDigest!==digest([])))
    return hold('A prior receipt is unresolved or priced differently. Reconcile the original run before resuming.',true)

  // Reserve in reference order, with every started size block in the same group.
  const old=new Set(base?.assignments.map(a=>a.evidence.sha256))
  const delivered=new Set(base?.deliveredHashes??old)
  const groups=new Map<string,PriceEvent[]>()
  const deferred=new Set<string>()
  for(const {evidence:e} of originals){
    if(delivered.has(e.sha256))continue
    const group=simulateDelivery([e],[],[]).events
    if(group.every(v=>known.get(v.kind+':'+v.id)===v.quantity))continue
    if(group.some(v=>known.has(v.kind+':'+v.id)))
      return hold('A prior file receipt conflicts with its size blocks. Reconcile the saved events.')
    if(!reserve(group,remaining)){deferred.add(e.sha256);continue}
    remaining-=price(group)
    groups.set(e.sha256,group)
  }
  if(base&&deferred.size)return hold('Insufficient budget for the combined delivery. Verified work remains staged.')
  // Reserve the whole repair before packing. A resumed repair may have a new
  // result ID, but its checkpoint owns exactly one confirmed rebuild.
  const bytes=base&&catalog&&!partial&&(input.operation==='repair'||input.operation==='recover')
    ?retainedBytes(base.assignments,assignments):0
  const rebuild=rebuildEvent(resultId,bytes)
  const priorRebuilds=ledger?.batches.flatMap(b=>b.events).filter(e=>e.kind==='rebuild')??[]
  if(priorRebuilds.length>1||(priorRebuilds.length&&priorRebuilds[0].quantity!==rebuild?.quantity))
    return hold('A prior rebuild receipt conflicts with the current delivery.')
  if(rebuild&&!priorRebuilds.length&&!reserve([rebuild],remaining))
    return hold('Insufficient budget for all files and the archive rebuild. Verified work remains staged.')
  // Retain known paths by hash. New files use the latest catalog's naming unless explicitly overridden.
  const naming=input.naming??base?.naming
  const oldPaths=new Map(base?.delivery.entries.map(e=>[e.sha256,e.path]))
  const delivery=await packFiles(originals.filter(a=>!deferred.has(a.evidence.sha256)).map(({evidence:e,ref})=>({
    source:ports.storage.path(e.key),sha256:e.sha256,size:e.size,ext:e.key.split('.').at(-1)!,
    rowId:ref.rowId,priorPath:oldPaths.get(e.sha256),...ref.slot})),
    ports.storage.path('runs/'+resultId),{...naming,...input.limits})
  for(const id of delivery.pending){
    remaining+=price(groups.get(id)??[])
    groups.delete(id)
  }
  delivery.pending.push(...deferred)
  if(delivery.pending.length){
    partial=true
    const pending=new Set(delivery.pending)
    failures=[...failures,...assignments.filter(a=>pending.has(a.evidence.sha256)).map(({ref})=>({ref,reason:'pending'}))]
    assignments=assignments.filter(a=>!pending.has(a.evidence.sha256))
    originals=originals.filter(a=>!pending.has(a.evidence.sha256))
  }
  const audit=catalog&&score(catalog,assignments,failures,partial)
  const events=partial&&base?[]:[...groups.values()].flat()
  const chargeRebuild=rebuild&&!partial&&!priorRebuilds.length
  if(chargeRebuild)events.push(rebuild)
  const unpaid=new Set<string>()
  if(audit&&input.operation==='full'){
    for(const id of audit.verdictIds){
      if(known.get('verdict:'+id)===1)continue
      const verdict:PriceEvent={kind:'verdict',id,quantity:1}
      if(!reserve([verdict],remaining)){unpaid.add(id);continue}
      remaining-=price([verdict])
      events.push(verdict)
    }
    if(unpaid.size){deferVerdicts(audit,unpaid);partial=true}
  }
  if((deferred.size||unpaid.size)&&!events.length&&!delivery.entries.length)
    return hold('Insufficient budget. No delivery or verdict was committed.')
  await cp?.record({parts:delivery.parts})
  await ports.flushParts?.(resultId,delivery.parts)
  const reported=[...prior,...events]
  const result=await withComparison(input,ports,{
    resultId,elapsedMs:ports.started?Math.round(performance.now()-ports.started):undefined,
    attemptedBytes:usage.attemptedBytes,wireBytes:usage.wireBytes,status:partial?'partial':'complete',requests,
    rebuildBytes:chargeRebuild||priorFee?bytes:0,rebuildMicroUsd:chargeRebuild?price([rebuild]):priorFee,
    assignments,catalog,audit,delivery,events:reported,microUsd:price(reported),failures,files:delivery.entries.length,
    reused:originals.filter(a=>old.has(a.evidence.sha256)).length,newRows:0,
    ...(unpaid.size&&{warning:'Some product decisions are pending due to the budget limit.'})
  },base)

  // The cloud storage adapter verifies each upload. Verify local reports and the dataset by reading them back.
  async function write(key:string,data:string|Uint8Array){
    await ports.storage.write(key,data)
    if(!ports.identity?.runId&&!(await ports.storage.read(key)).equals(Buffer.from(data)))
      throw Error('Unverified delivery output')
  }
  // Stage only previously confirmed receipts until reports, indexed parts and append-only rows all verify.
  const final=new Map<string,string|Uint8Array>()
  const storage={...ports.storage,async write(key:string,data:string|Uint8Array){
    if(key===prefix+'events.json'||key===prefix+'summary.json'){
      final.set(key,data)
      data=key.endsWith('/events.json')?JSON.stringify(prior):JSON.stringify({...JSON.parse(data.toString()),status:'held',microUsd:price(prior),rebuildBytes:priorFee?bytes:0,rebuildMicroUsd:priorFee})
    }
    await write(key,data)
  }}
  const {rows}=await writeTables(result,{...ports,storage},failures,input)
  await cp?.record({rowsDigest:digest(rows)})
  if(ports.publish)await ports.publish(rows,resultId)
  else await write(prefix+'dataset.json',JSON.stringify(rows))
  ports.signal?.throwIfAborted()
  if(cp&&events.length){
    const priorBatches=ledger?.batches.length??0
    let latest:Ledger|undefined
    const submit=ports.billing?.charge.bind(ports.billing,cp.prefix)
    const outcome=await recordEvents(events,{
      read:async()=>ledger,
      write:async data=>{await write(ledgerKey,JSON.stringify(data)); latest=data},
      remainingMicroUsd:reservedLimit,verified:true,runId:ports.identity?.runId,
      settle:submit?async(batch,progress)=>{
        await ports.beforePayment?.()
        return submit(batch,progress)
      }:undefined
    })
    if(outcome.stop||outcome.microUsd!==price(events)){
      const receipts=latest?.batches.slice(priorBatches).flatMap(batch=>
        batch.events.flatMap((event,i)=>batch.accepted[i]?[{...event,quantity:batch.accepted[i]}]:[]))
      return hold('Payment confirmation is incomplete. Review confirmed amounts and reconcile this run before retrying.',true,receipts)
    }
    await cp.record({eventsDigest:digest(reported)})
  }
  for(const [key,data] of final)await write(key,data)
  return {...result,newRows:rows.length,...(catalog&&naming&&{naming})}
}
