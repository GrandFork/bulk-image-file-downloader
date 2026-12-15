import {existingSize,rebuildEstimate} from '../pricing/rebuild.ts'
import {recoverMaster} from './master-recovery.ts'
import {resume} from '../state/journal.ts'
import {createHash} from 'node:crypto'
import {createIndex} from './recover.ts'
import {snapshot} from './snapshot.ts'
import {randomUUID} from 'node:crypto'
import {canonical} from './snapshot.ts'
import type {Input,Ports,Ref,Result,Slot} from '../model.ts'
import {digest,slotId} from '../reports/tables.ts'
import {readCorrections} from '../reports/corrections.ts'
import {positions,productKey,slotKey} from '../catalog/rules.ts'
import {fetchClaims} from '../files/fetch.ts'
import {complete} from '../delivery/complete.ts'
import {catalogKey,head,load,lookupReceipt,saveSnapshot,prior,runKey} from '../state/receipts.ts'
import {estimateRecovery,validateApproval,type Recovery,type RecoveryIndex} from './recover.ts'

function changes(input:Input,source:Result) {
 const rows=input.source.kind==='json'?input.source.rows:
   input.source.kind==='csv'&&input.correctionSupplier?
     readCorrections(input.source.text,source.resultId,source.audit!.issues,input.correctionSupplier):undefined
 if(!rows||rows.length>1000)throw Error('Supply JSON corrections or a supplier and its CSV')
 const slots=new Map(source.catalog!.slots.map(s=>[slotKey(s),s]))
 const refresh=new Set(input.refresh)
 const edits=new Map<string,Ref>()
 for(const [i,row] of rows.entries()){
   const key=slotKey({...row,variant:row.variant??''} as Slot)
   const slot=slots.get(key)
   if(!slot||typeof row.url!=='string'||row.url.length>8192)throw Error('Invalid correction position or URL')
   if(!row.url.trim())continue
   const url=row.url.trim()
   const old=edits.get(key)
   if(old&&old.url!==url)throw Error('conflicting_corrections')
   if(!old)edits.set(key,{slot,url,rowId:digest([input.repairId,key]).slice(0,32),inputRow:i+1,fieldPath:'url'})
   refresh.delete(slotId(source.resultId,slot))
 }
 if(refresh.size)throw Error('Unknown refresh position')
 return [...edits.values()]
}
function groupFacts(result:Result){
 const evidence=new Map(result.assignments.map(a=>[slotKey(a.ref.slot!),[a.evidence.sha256,a.ref.url]]))
 const issues=new Map(result.audit!.issues.map(s=>[slotKey(s),s]))
 const groups=new Map<string,unknown[]>(), keys=new Map<string,string>()
 for(const {slot,rule} of positions(result.catalog!)){
   const key=slotKey(slot)
   const group=rule.distinctGroup?JSON.stringify([productKey(slot),rule.distinctGroup]):key
   if(!groups.has(group))groups.set(group,[])
   groups.get(group)!.push([key,evidence.get(key),issues.get(key)])
   keys.set(key,group)
 }
 const hashes=new Map([...groups].map(([key,facts])=>[key,digest(canonical(facts))]))
 return (key:string)=>hashes.get(keys.get(key)!)
}
export function validatePatch(refs:Ref[],source:Result,current:Result){
 if(!current.catalog||!source.catalog||current.semantics!==source.semantics||current.lineage!==source.lineage)
   throw Error('Incompatible catalog lineage. Use the latest correction sheet.')
 if(source.resultId===current.resultId)return
 const a=groupFacts(source), b=groupFacts(current)
 const stale=refs.filter(r=>a(slotKey(r.slot!))!==b(slotKey(r.slot!)))
 if(stale.length)throw Error('Stale correction group. Refresh positions '+stale.map(r=>slotId(current.resultId,r.slot!)).join(', '))
}
async function held(p:Ports,idx:RecoveryIndex,recovery?:Recovery,warning='Prior files unavailable. Review recovery before retrieval.',replay=false){
 const resultId=randomUUID()
 const r:Result={resultId,warning,recovery,replay,status:'held',files:0,requests:0,newRows:0,microUsd:0,rebuildBytes:0,rebuildMicroUsd:0,reused:0,events:[],
   assignments:[],delivery:{entries:[],parts:[],pending:[]}}
 const summary={...r,billing:p.billing?.mode??'simulation',sourceSnapshotId:idx.resultId,savedFiles:idx.files,savedUsable:idx.usable,savedReady:idx.ready}
 await p.storage.write(runKey(resultId)+'/summary.json',JSON.stringify(summary))
 await p.storage.write(runKey(resultId)+'/recovery.json',JSON.stringify(summary))
 return r
}
export async function applyPatch(input:Input,p:Ports):Promise<Result>{
 const recover=input.operation==='recover'
 if(input.mode!=='catalog'||!input.sourceSnapshotId||(!recover&&!input.repairId))throw Error('Repair needs a source snapshot and repair ID')
 const hash=digest(canonical([input.source,input.rules,input.categoryRules,input.mapping,input.masterMapping,input.correctionSupplier,input.refresh?.slice().sort(),input.scope,input.ruleVersion,input.naming]))
 const h=await head(input,p)
 if(!h)throw Error('Missing catalog proof. Start a new full baseline.')
 const saved=!recover&&await lookupReceipt(input,p)
 if(saved){
   if(saved.hash!==hash||![saved.sourceId,saved.resultId].includes(input.sourceSnapshotId))throw Error('repair_id_conflict')
   try{
    const result=await prior({...input,historyStoreId:undefined,inlineHistory:undefined},p,saved.resultId)
    const idx=h.id===result.resultId?h.index:createIndex(snapshot(result,input),p,h.index)
    const check=await estimateRecovery(idx,p)
    if(!check.downloadsAvailable)return held(p,idx,check,'Some previously delivered files expired.',true)
    for(const part of result.delivery.parts){
      const bytes=await p.storage.read(runKey(result.resultId)+'/'+part.name)
      if(bytes.length!==part.size||createHash('sha256').update(bytes).digest('hex')!==part.sha256)
        return held(p,idx,check,'Previously delivered ZIP failed verification.',true)
    }
    return {...result,requests:0,attemptedBytes:0,wireBytes:0,microUsd:0,rebuildBytes:0,rebuildMicroUsd:0,newRows:0,replay:true,events:[]}
   }catch(e){
    if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e
    const estimate=h.id===saved.resultId?await estimateRecovery(h.index,p):undefined
    return held(p,{...h.index,resultId:saved.resultId,files:saved.files,ready:saved.ready??0,usable:saved.usable??0},estimate,'Saved repair expired. Supply its verified history export.',true)
   }
 }
 let source:Result,base:Result
 try{
   source=await prior(input,p,input.sourceSnapshotId)
   base=h.id===source.resultId?source:await prior(input,p,h.id)
 }catch(e){
   if((e as NodeJS.ErrnoException).code!=='ENOENT'||input.sourceSnapshotId!==h.id)throw e
   if(input.master&&input.rules)source=base=await recoverMaster(input,p,h)
   else return held(p,h.index,await estimateRecovery(h.index,p,undefined,hash),'Run expired. Supply the matching saved history or master and rules.')
 }
 if(!base.catalog||!source.catalog)throw Error('Missing catalog')
 if((input.scope!==undefined&&input.scope!==source.scope)||(input.ruleVersion!==undefined&&input.ruleVersion!==source.ruleVersion)||
   (input.rules&&digest(canonical(input.rules))!==digest(canonical(source.catalog.rules)))||(input.categoryRules&&source.status!=='held'))
   throw Error('Incompatible scope or rules. Start a new full baseline.')
 let refs=changes(input,source)
 validatePatch(refs,source,base)
 const estimate=await estimateRecovery(h.index,p,undefined,hash)
 const missing=new Set(estimate.hashes)
 if(missing.size){
   if(!recover||!input.recoveryApproval)return held(p,h.index,estimate)
   validateApproval(estimate,input.recoveryApproval)
   const requested=new Map(refs.map(r=>[slotKey(r.slot!),r]))
   refs=base.assignments.filter(a=>missing.has(a.evidence.sha256)).map(a=>{
     const key=slotKey(a.ref.slot!)
     const replacement=requested.get(key)
     requested.delete(key)
     return replacement??a.ref
   })
   if(refs.some(ref=>!ref.url))throw Error('Provide a source for each unavailable position.')
   if(requested.size)throw Error('Unapproved recovery positions')
 }else if(recover)throw Error('No missing originals. Recheck the recovery request.')
 const priorFiles=new Map(base.assignments.map(a=>[slotKey(a.ref.slot!),a]))
 const failedUrls=new Set(base.failures?.filter(f=>f.ref.slot).map(f=>JSON.stringify([slotKey(f.ref.slot!),f.ref.url])))
 refs=refs.filter(r=>recover||input.refresh?.includes(slotId(source.resultId,r.slot!))||
   (priorFiles.get(slotKey(r.slot!))?.ref.url!==r.url&&!failedUrls.has(JSON.stringify([slotKey(r.slot!),r.url]))))
 const changed=new Set(refs.map(r=>slotKey(r.slot!)))
 const retained=base.assignments.filter(a=>!changed.has(slotKey(a.ref.slot!)))
 // Recovery approval binds the precise missing set and quote to its checkpoint.
 const cp=await resume(input,p,digest(recover?[base.resultId,refs,estimate.digest]:[base.resultId,refs]))
 p={...p,checkpoint:cp}
 // The catalog head can advance between a charge and the final repair receipt.
 // Under the catalog lease, bind a paid repair ID to exactly one checkpoint
 // in the restricted registry. Earlier run stores remain read-only.
 const billing=p.billing
 if(billing&&!recover){
   const key=catalogKey(input)+'/payment-'+digest(input.repairId)+'.json'
   const checkpoint=await load<string>(p,key)
   if(checkpoint!==undefined&&checkpoint!==cp.prefix)
     return held(p,h.index,undefined,'A prior payment used another checkpoint. Reconcile the original repair before continuing.')
   const storage=p.storage
   p={...p,async beforePayment(){
     // A verified resume needs no new charges. Never replace a missing
     // or incomplete ledger with a second payment for this repair.
     if(checkpoint!==undefined)throw Error('Existing repair payment')
     await storage.write(key,JSON.stringify(cp.prefix))
   }}
 }
 const id=cp.resultId
 const available=base.assignments.filter(a=>!missing.has(a.evidence.sha256))
 const quote=rebuildEstimate(refs.length?existingSize(available):0)
 await p.storage.write(runKey(id)+'/repair-estimate.json',JSON.stringify({...quote,billing:p.billing?.mode??'simulation'}))
 if(p.live)console.log(JSON.stringify({estimatedRebuildMaxMicroUsd:quote.maxMicroUsd}))
 const fetched=await fetchClaims(refs.map(ref=>({ref})),p,id,input.limits,base.catalog,retained,cp,available)
 const failures=(base.failures??[]).filter(f=>!f.ref.slot||!changed.has(slotKey(f.ref.slot)))
 for(const f of fetched.failures){
   const prior=priorFiles.get(slotKey(f.ref.slot!))
   if(prior&&!missing.has(prior.evidence.sha256)){
     retained.push(prior)
     failures.push({...f,reason:f.reason==='pending'?'pending':'replacement_failed'})
   }else failures.push(f)
 }
 // A fallback occupies its own place in the distinct-photo group. Return
 // any conflicting replacement to its previous state until no conflicts remain.
 const groups=new Map(positions(base.catalog).map(x=>[slotKey(x.slot),x.rule.distinctGroup]))
 for(;;){
   const occupied=new Set(retained.map(a=>JSON.stringify([productKey(a.ref.slot!),groups.get(slotKey(a.ref.slot!)),a.evidence.sha256])))
   const conflict=fetched.assignments.findIndex(a=>{
     const group=groups.get(slotKey(a.ref.slot!))
     return !!group&&occupied.has(JSON.stringify([productKey(a.ref.slot!),group,a.evidence.sha256]))
   })
   if(conflict===-1)break
   const [bad]=fetched.assignments.splice(conflict,1)
   const prior=priorFiles.get(slotKey(bad.ref.slot!))
   if(prior&&!missing.has(prior.evidence.sha256))retained.push(prior)
   failures.push({...bad,reason:prior?'replacement_failed':'duplicate_photo'})
 }
 const validBase={...base,deliveredHashes:[...new Set([...(base.deliveredHashes??[]),...base.assignments.map(a=>a.evidence.sha256)])],assignments:available}
 const partial=fetched.partial||recover&&fetched.failures.length>0
 const completed=await complete(input,p,id,[...retained,...fetched.assignments],fetched.requests,base.catalog,validBase,failures,partial,fetched)
 const result={...completed,deliveredHashes:[...new Set([...validBase.deliveredHashes,...completed.delivery.entries.map(e=>e.sha256)])]}
 await saveSnapshot(input,p,result,recover?undefined:{sourceId:source.resultId,resultId:id,hash,usable:result.audit?.usable,ready:result.audit?.ready,files:result.files})
 if(result.status==='complete')await cp.finish()
 return result
}
