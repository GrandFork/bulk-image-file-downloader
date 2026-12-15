import {snapshot,canonical} from '../history/snapshot.ts'
import {compare} from '../history/compare.ts'
import {createIndex,restoreHistory,type RecoveryIndex} from '../history/recover.ts'
import type {Input,Ports,Result} from '../model.ts'
import {digest} from '../reports/tables.ts'
export const catalogKey=(input:Input)=>'catalog/'+digest(input.catalogId??'default')
export function runKey(id:string){
 if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw Error('Invalid snapshot ID')
 return 'runs/'+id
}
export async function load<T>(p:Ports,key:string):Promise<T|undefined>{
 try{return JSON.parse((await p.storage.read(key)).toString()) as T}
 catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return; throw e}
}
export type Receipt={sourceId:string,resultId:string,hash:string,usable?:number,ready?:number,files:number}
export type Head={semantics?:string,scope?:string,ruleVersion?:string,id:string,full:string,index:RecoveryIndex,receipt?:Receipt,receiptKey?:string}
export const receiptKey=(input:Input)=>catalogKey(input)+'/repair-'+digest(input.repairId)+'.json'
const indexKey=(input:Input,id:string)=>catalogKey(input)+'/proof-'+digest(id)+'.json'
export const head=(input:Input,p:Ports)=>load<Head>(p,catalogKey(input)+'/head.json')
export async function lookupReceipt(input:Input,p:Ports){
 const h=await head(input,p)
 if(!h)return
 const key=receiptKey(input)
 return h.receiptKey===key?h.receipt:load<Receipt>(p,key)
}
export async function saveSnapshot(input:Input,p:Ports,result:Result,receipt?:Receipt){
 const history=snapshot(result,input)
 await p.storage.write(runKey(result.resultId)+'/history.json',JSON.stringify(history))
 if(!result.catalog||result.status!=='complete')return
 const old=await head(input,p)
 const index=createIndex(history,p,old?.index)
 // The current proof and receipt move together in a single final pointer write.
 if(old){
  await p.storage.write(indexKey(input,old.id),JSON.stringify({...old.index,positions:[]}))
  if(old.receiptKey&&old.receipt)await p.storage.write(old.receiptKey,JSON.stringify(old.receipt))
 }
 const next:Head={semantics:result.semantics,scope:result.scope,ruleVersion:result.ruleVersion,id:result.resultId,full:result.lineage??result.resultId,index,receipt,receiptKey:receipt?receiptKey(input):undefined}
 p.signal?.throwIfAborted()
 await p.storage.write(catalogKey(input)+'/head.json',JSON.stringify(next))
}
export async function prior(input:Input,p:Ports,id:string){
 const h=await head(input,p)
 const index=h?.id===id?h.index:await load<RecoveryIndex>(p,indexKey(input,id))
 if(!h||!index||index.catalog!==catalogKey(input)||index.resultId!==id)throw Error('Missing snapshot proof. Start a new full baseline.')
 const bytes=id===input.sourceSnapshotId&&input.inlineHistory?Buffer.from(JSON.stringify(input.inlineHistory)):
   id===input.sourceSnapshotId&&input.historyStoreId&&p.readHistory?await p.readHistory(input.historyStoreId):
   await p.storage.read(runKey(id)+'/history.json')
 return restoreHistory(bytes,index,p).result
}
export function semantics(input:Input,r:Result){
 return digest(canonical([input.scope,input.ruleVersion,input.mapping,input.masterMapping,input.defaultSupplier,r.catalog?.rules,input.categoryRules]))
}
export async function withComparison(input:Input,p:Ports,r:Result,base?:Result):Promise<Result>{
 if(!r.catalog)return r
 if(base)return {...r,scope:base.scope,ruleVersion:base.ruleVersion,lineage:base.lineage??base.resultId,semantics:base.semantics}
 const scope=semantics(input,r)
 const current={...r,scope:input.scope,ruleVersion:input.ruleVersion,semantics:scope,lineage:r.resultId}
 const h=await head(input,p)
 const compatible=async(id:string)=>{
  try{
   const previous=await prior(input,p,id)
   if(previous.status==='complete'&&scope===previous.semantics)return previous
  }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
 }
 const eligible=r.status==='complete'&&h
 const full=eligible?await compatible(h.full):undefined
 const corrected=eligible&&h.id!==h.full?await compatible(h.id):full
 return {...current,comparisonAvailable:!!full,changes:compare(r,full,corrected),
  comparisonReason: !h?'first_baseline':!eligible?'partial':!full?'prior_full_expired_or_incompatible':!corrected?'corrected_unavailable':undefined}
}
