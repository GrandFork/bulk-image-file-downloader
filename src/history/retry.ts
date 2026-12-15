import {complete} from '../delivery/complete.ts'
import {fetchClaims,safeRef} from '../files/fetch.ts'
import {bounded,expansionBudget} from '../input/size.ts'
import {pathParts} from '../input/validate.ts'
import type {Input,Ports,Result,Ref,Evidence} from '../model.ts'
import {digest} from '../reports/tables.ts'
import {resume} from '../state/journal.ts'
import {runKey,saveSnapshot} from '../state/receipts.ts'

const duplicate='previously_delivered'
const invalid=()=>Error('Invalid Standard retry history')
const validHash=(value:unknown):value is string=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
type Saved=Result & {deliveredHashes?:readonly string[]}

function cleanRef(source:Ref):Ref {
 if(!source || source.slot!==undefined)throw invalid()
 const {url,rowId,inputRow,fieldPath,userId,arrayIndex}=source
 if(typeof rowId!=='string'||!/^(?:ref-)?[1-9]\d{0,3}$/.test(rowId)||
    !Number.isSafeInteger(inputRow)||inputRow<1||inputRow>25000||
    typeof fieldPath!=='string'||typeof url!=='string'||
    (userId!==undefined&&typeof userId!=='string')||
    (arrayIndex!==undefined&&(!Number.isSafeInteger(arrayIndex)||arrayIndex<0||arrayIndex>12_000_000)))throw invalid()
 bounded(fieldPath,'Retry field',1024)
 bounded(url,'Retry URL',8192)
 if(userId!==undefined)bounded(userId,'Retry user ID')
 pathParts(fieldPath,true)
 if(fieldPath.includes('[]')!==(arrayIndex!==undefined))throw invalid()
 const ref=safeRef({url,rowId,inputRow,fieldPath,...(userId!==undefined&&{userId}),...(arrayIndex!==undefined&&{arrayIndex})})
 // Empty URLs are retained for previously redacted failures. Never restore secrets.
 if(url&&!ref.url)throw invalid()
 return ref
}

async function source(input:Input,p:Ports,id:string){
 const key=runKey(id)+'/history.json'
 if(input.inlineHistory!==undefined)throw invalid()
 const store=input.historyStoreId
 if(store!==undefined&&(!p.readHistory||typeof store!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(store)))throw invalid()
 // readHistory is the adapter's ownership-checked reader of a fixed history record.
 const bytes=store?await p.readHistory!(store):await p.storage.read(key)
 if(bytes.length>50_000_000)throw invalid()
 const saved=JSON.parse(bytes.toString())
 const base:Saved=saved?.result
 if(saved?.version!==1||base?.catalog||base?.resultId!==id||!Array.isArray(base.assignments)||
    !Array.isArray(base.failures)||base.failures.length+base.assignments.length>1000||
    !Array.isArray(base.delivery?.entries)||base.delivery.entries.length>1000)throw invalid()
 const outputs=new Set(base.delivery.entries.map(entry=>entry?.sha256))
 if(outputs.size!==base.delivery.entries.length||outputs.size!==base.files)throw invalid()
 const hashes=base.deliveredHashes??[...outputs]
 if(!Array.isArray(hashes)||hashes.length>1000||!hashes.every(validHash))throw invalid()
 const old=new Set(hashes)
 if(old.size!==hashes.length||[...outputs].some(hash=>!old.has(hash)))throw invalid()
 const assigned=new Set<string>()
 const ids=new Set<string>()
 const reserve=expansionBudget('Retry references')
 function original(ref:Ref){
  const clean=cleanRef(ref)
  if(ids.has(clean.rowId))throw invalid()
  ids.add(clean.rowId)
  reserve(clean)
  return clean
 }
 for(const a of base.assignments){
  if(!outputs.has(a?.evidence?.sha256))throw invalid()
  assigned.add(a.evidence.sha256)
  original(a.ref)
 }
 if(assigned.size!==outputs.size)throw invalid()
 const refs:{ref:Ref}[]=[]
 for(const failure of base.failures){
  if(!failure||typeof failure.reason!=='string')throw invalid()
  const ref=original(failure.ref)
  if(failure.reason===duplicate){
   const evidence=(failure as {evidence?:Evidence}).evidence
   if(!evidence||!old.has(evidence.sha256))throw invalid()
  }else refs.push({ref})
 }
 if(old.size+refs.length>1000)throw invalid()
 return {refs,old}
}

export async function retryStandard(input:Input,p:Ports){
 if(input.mode!=='standard'||input.operation!=='retry'||typeof input.sourceSnapshotId!=='string')throw Error('Standard retry requires a source')
 const {refs,old}=await source(input,p,input.sourceSnapshotId)
 const checkpoint=await resume(input,p,digest([refs,[...old]]))
 const id=checkpoint.resultId
 if(checkpoint.finished)return JSON.parse((await p.storage.read(runKey(id)+'/history.json')).toString()).result as Result
 p={...p,checkpoint}
 const r=await fetchClaims(refs,p,id,input.limits,undefined,[],checkpoint)
 const failures=[...r.failures,...r.assignments.filter(a=>old.has(a.evidence.sha256))
  .map(({ref,evidence})=>({ref,reason:duplicate,evidence}))]
 const usage={...r,checkpoint}
 const delivery=await complete(input,p,id,r.assignments.filter(a=>!old.has(a.evidence.sha256)),
   r.requests,undefined,undefined,failures,r.partial,usage)
 for(const entry of delivery.delivery.entries)old.add(entry.sha256)
 const result={...delivery,deliveredHashes:[...old]}
 await saveSnapshot(input,p,result)
 if(result.status==='complete')await checkpoint.finish()
 return result
}
