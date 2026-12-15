import { rebuildEstimate } from '../pricing/rebuild.ts'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { positions, productKey, slotKey, type ExpandedCatalog } from '../catalog/rules.ts'
import type { Ports, Slot } from '../model.ts'
import { fileCost } from '../pricing/events.ts'
import { digest } from '../reports/tables.ts'
import { canonical, type Snapshot } from './snapshot.ts'

type Storage = Ports & {identity?:{userId:string,actId:string}}
type PositionRecord = {
  issue?:string,present?:boolean,type?:string,width?:number,height?:number,
  id:string, role:string, status:'accepted'|'missing'|'pending'|'rejected'|'optional',
  sha256?:string, size?:number, generation?:string, ext?:string
}

// The key and opaque index belong only to the private catalog registry.
// A receipt returned to a customer must omit the key and the locator fields.
export interface RecoveryIndex {
  version:1, owner:string, catalog:string, resultId:string, key:string, digest:string, master:string,
  usable:number, ready:number, files:number, positions:PositionRecord[]
}
export interface Recovery {
  rebuildEstimate?:ReturnType<typeof rebuildEstimate>, ids:string[], hashes:string[], indexedFiles:number, downloadsAvailable:boolean, knownBytes:number,
  unknowns:number, minMicroUsd:number, maxMicroUsd:number, digest:string
}

const owner = ({identity}:Storage) => digest(identity ? [identity.userId,identity.actId] : ['offline'])
const fingerprint = (value:unknown) => digest(canonical(value))
const opaque = (key:string, value:string) => createHmac('sha256',Buffer.from(key,'hex')).update(value).digest('hex')
const missingProof = () => Error('Missing or incompatible recovery proof. Start a new full baseline.')
function verify(index:RecoveryIndex|undefined,p:Storage): asserts index is RecoveryIndex {
  if(!index || index.version!==1 || index.owner!==owner(p) || !/^[a-f0-9]{64}$/.test(index.key)) throw missingProof()
}
function masterDigest(catalog:ExpandedCatalog,key:string) {
  return opaque(key,JSON.stringify([
    catalog.products.map(productKey).sort(), (catalog.excluded??[]).map(productKey).sort(),
    positions(catalog).map(p=>fingerprint([slotKey(p.slot),p.rule,p.required,p.priority])).sort(),
  ]))
}
export function matchMaster(catalog:ExpandedCatalog,index:RecoveryIndex,p:Storage):Map<string,Slot> {
  verify(index,p)
  if(masterDigest(catalog,index.key)!==index.master) throw missingProof()
  return new Map(catalog.slots.map(slot=>[opaque(index.key,slotKey(slot)),slot]))
}

function makeIndex(history:Snapshot,p:Storage,key:string):RecoveryIndex {
  const {result,catalog}=history
  if(history.version!==1 || !result.catalog) throw missingProof()
  const assignments=new Map(result.assignments.flatMap(a=>a.ref.slot?[[slotKey(a.ref.slot),a.evidence] as const]:[]))
  const issues=new Map(result.audit?.issues.map(s=>[slotKey(s),(s as Slot & {reason?:string}).reason]))
  const presentKeys=new Set(result.catalog.presentProducts?.map(productKey))
  const records=positions(result.catalog).map(({slot,required}):PositionRecord=>{
    const name=slotKey(slot)
    const id=opaque(key,name)
    const role=slot.role
    const present=presentKeys.has(productKey(slot))
    const evidence=assignments.get(name)
    if(!evidence){
      const issue=issues.get(name)
      const status=issue==='pending'?'pending':issue && issue!=='missing'?'rejected':required?'missing':'optional'
      return {id,role,status,present,issue}
    }
    const {sha256,size}=evidence
    const parts=/^(?:runs\/([a-zA-Z0-9_-]{1,80})\/)?originals\/([a-f0-9]{64})\.([a-z0-9]{1,12})$/.exec(evidence.key)
    if(!parts || parts[2]!==sha256 || !Number.isSafeInteger(size) || size<1 || size>25_000_000) throw missingProof()
    return {id,role,present,issue:issues.get(name),type:evidence.type,width:evidence.width,height:evidence.height,status:'accepted',sha256,size,generation:parts[1],ext:parts[3]}
  })
  return {version:1,owner:owner(p),catalog,resultId:result.resultId,key,digest:fingerprint(history),
    master:masterDigest(result.catalog,key),usable:result.audit?.usable??0,ready:result.audit?.ready??0,
    files:result.files,positions:records}
}
export function createIndex(history:Snapshot,p:Storage,prior?:RecoveryIndex):RecoveryIndex {
  if(prior){
    verify(prior,p)
    if(prior.catalog!==history.catalog) throw missingProof()
  }
  return makeIndex(history,p,prior?.key??randomBytes(32).toString('hex'))
}
function checkHistory(history:Snapshot,index:RecoveryIndex,p:Storage) {
  verify(index,p)
  if(history?.version!==1 || history.catalog!==index.catalog || history.result?.resultId!==index.resultId ||
     fingerprint(history)!==index.digest) throw missingProof()
}
export function restoreHistory(bytes:Uint8Array,index:RecoveryIndex|undefined,p:Storage):Snapshot {
  verify(index,p)
  if(bytes.byteLength>50_000_000) throw missingProof()
  try {
    const history:Snapshot=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
    checkHistory(history,index,p)
    return history
  } catch {
    // JSON parsing errors may contain private excerpts.
    throw missingProof()
  }
}

async function available(position:PositionRecord,p:Storage) {
  const {generation,sha256,ext,size}=position
  if((generation!==undefined&&!/^[a-zA-Z0-9_-]{1,80}$/.test(generation)) ||
    !sha256 || !/^[a-f0-9]{64}$/.test(sha256) || !ext || !/^[a-z0-9]{1,12}$/.test(ext)) throw missingProof()
  const path=(generation?'runs/'+generation+'/':'')+'originals/'+sha256+'.'+ext
  try {
    const bytes=await p.storage.read(path)
    return bytes.length===size && createHash('sha256').update(bytes).digest('hex')===sha256
  } catch(error) {
    if((error as NodeJS.ErrnoException)?.code==='ENOENT' || (error as Error)?.message==='Original hash mismatch') return false
    throw error
  }
}

// No outbound source requests. Recheck each distinct object, even after an
// earlier estimate, so storage expiry changes the scope of any approval.
export async function estimateRecovery(base:Snapshot|RecoveryIndex,p:Storage,index?:RecoveryIndex,payload?:unknown):Promise<Recovery> {
  if('result' in base){
    if(index) checkHistory(base,index,p)
    // An old receipt may retain the digest after its detailed index has rotated.
    index=makeIndex(base,p,index?.key??fingerprint([base.catalog,owner(p),fingerprint(base)]))
  }else index=base
  verify(index,p)
  const ids:string[]=[]
  const missing=new Map<string,number>()
  const checked=new Map<string,boolean>()
  const all=new Map<string,number>()
  for(const position of index.positions) {
    if(position.status!=='accepted') continue
    const {sha256,size,generation,ext}=position
    if(!sha256 || !size) throw missingProof()
    if(all.has(sha256)&&all.get(sha256)!==size) throw missingProof()
    all.set(sha256,size)
    const key=JSON.stringify([generation,sha256,ext,size])
    if(!checked.has(key)) checked.set(key,await available(position,p))
    if(!checked.get(key)){
      ids.push(position.id)
      missing.set(sha256,size)
    }
  }
  if(all.size!==index.files) throw missingProof()
  const hashes=[...missing.keys()]
  const knownBytes=[...missing.values()].reduce((sum,size)=>sum+size,0)
  // A replacement may fail, deduplicate or return a larger new file.
  const rebuild=rebuildEstimate(ids.length?[...all.values()].reduce((n,size)=>n+size,0)-knownBytes:0)
  const facts={ids,hashes,rebuildEstimate:rebuild,indexedFiles:all.size,downloadsAvailable:!ids.length,knownBytes,
    unknowns:ids.length,minMicroUsd:0,maxMicroUsd:ids.length*fileCost(25_000_000)+rebuild.maxMicroUsd}
  return {...facts,digest:fingerprint([index.owner,index.catalog,index.resultId,index.digest,facts,payload])}
}
export function validateApproval(estimate:Recovery,approval:string|undefined) {
  if(!estimate.ids.length || !approval || approval!==estimate.digest) throw Error('Recovery approval missing or stale')
}
