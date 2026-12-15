import { createHash, randomUUID } from 'node:crypto'
import { canonical } from '../history/snapshot.ts'
import type { Evidence, Input, Ports } from '../model.ts'

type Storage = Ports & {identity?:{userId:string,actId:string,runId?:string}}
type Progress = {
  cursor?:number, requests?:number, attemptedBytes?:number, wireBytes?:number,
  parts?:readonly {name:string,size:number,sha256:string}[], rowsDigest?:string, eventsDigest?:string
}
type Header = {fingerprint:string, generation:string, run:string, resultId:string, finished:boolean, progress:Progress}
type Fact = {target:string,generation:string,evidence:Evidence}
export interface Checkpoint {
  readonly prefix:string
  readonly resultId:string
  readonly finished:boolean
  readonly resumed:boolean
  readonly progress:Progress
  stage(url:string,evidence:Evidence):Promise<void>
  staged(url:string):Promise<Evidence|undefined>
  record(progress:Progress):Promise<void>
  finish():Promise<void>
}

const hash=(data:string|Uint8Array)=>createHash('sha256').update(data).digest('hex')
const invalid=()=>Error('Invalid journal. Reconcile saved work before continuing.')
const target=(url:string)=>{
  const parsed=new URL(url)
  parsed.hash=''
  return hash(parsed.href)
}
async function read<T>(p:Ports,key:string):Promise<T|undefined>{
  let bytes:Buffer
  try {bytes=await p.storage.read(key)}
  catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT') return
    throw error
  }
  try {
    const {digest,data}=JSON.parse(bytes.toString())
    if(digest!==hash(JSON.stringify(data))) throw invalid()
    return data as T
  } catch { throw invalid() }
}
async function save(p:Ports,key:string,data:object){
  p.signal?.throwIfAborted()
  const digest=hash(JSON.stringify(data))
  try {await p.storage.write(key,JSON.stringify({digest,data}))}
  catch(error){
    const saved=await read(p,key)
    if(!saved || hash(JSON.stringify(saved))!==digest) throw error
  }
}
function verifyKey(e:Evidence){
  if(!e || !/^[0-9a-f]{64}$/.test(e.sha256) || !Number.isSafeInteger(e.size) || e.size<1 || e.size>25_000_000 ||
    !/^runs\/[a-zA-Z0-9_-]{1,80}\/originals\/[a-f0-9]{64}\.[a-z0-9]{1,12}$/.test(e.key) ||
    !e.key.includes('/originals/'+e.sha256+'.')) throw invalid()
}

export async function resume(input:Input,p:Storage,normalizedFingerprint?:string):Promise<Checkpoint>{
  if((input.source.kind==='dataset'||input.master?.kind==='dataset')&&!normalizedFingerprint)
    throw Error('A dataset fingerprint is required before resuming')
  const {limits,maxSimulatedUsd:_cap,recoveryApproval:_,...source}=input as Input & {recoveryApproval?:string}
  const run=p.identity?.runId??''
  const acrossRuns=input.operation==='repair'||input.operation==='recover'
  // These only select a verified snapshot. Changing its transport or the
  // ordering of explicit refresh positions cannot authorize another fee.
  const identity=acrossRuns?{...source,inlineHistory:undefined,historyStoreId:undefined,
    master:undefined,defaultSupplier:undefined,refresh:source.refresh?.slice().sort()}:source
  const fingerprint=hash(JSON.stringify(canonical([1,p.identity?.userId,p.identity?.actId,
    acrossRuns?'':run,identity,acrossRuns?undefined:limits?.maxFileBytes,normalizedFingerprint])))
  const pointer='work/'+fingerprint+'/current.json'
  const previous=await read<{generation:string}>(p,pointer)
  if(previous&&!/^[a-f0-9]{64}$/.test(previous.generation)) throw invalid()
  const old=previous&&await read<Header>(p,'work/'+previous.generation+'/journal.json')
  if(previous && (!old || old.fingerprint!==fingerprint || old.generation!==previous.generation)) throw invalid()
  const resumed=!!old && (!old.finished || (!!run&&run===old.run))
  const generation=resumed?old!.generation:hash(randomUUID())
  const prefix='work/'+generation
  const path=prefix+'/journal.json'
  let header:Header=resumed?{...old!,run,resultId:old!.run===run?old!.resultId:randomUUID()}
    :{fingerprint,generation,run,resultId:randomUUID(),finished:false,progress:{}}
  if(!resumed || old?.run!==run) await save(p,path,header)
  if(!resumed) await save(p,pointer,{generation})

  // A single record per target bounds checkpoint traffic even for large
  // batches. The raw URL and source rows are never saved to the journal.
  const saved=new Set<string>()
  const factKey=(key:string)=>prefix+'/file-'+key+'.json'
  async function staged(url:string){
    p.signal?.throwIfAborted()
    const key=target(url)
    if(!resumed&&!saved.has(key)) return
    const fact=await read<Fact>(p,factKey(key))
    if(!fact) return
    if(fact.target!==key||fact.generation!==generation) throw invalid()
    const e=fact.evidence
    verifyKey(e)
    // A different cap cannot create a second repair ledger. Recheck the
    // current size limit before reading an original staged under the old one.
    if(limits?.maxFileBytes!==undefined&&e.size>limits.maxFileBytes)
      throw Error('Staged file exceeds the current file size limit')
    const bytes=await p.storage.read(e.key)
    if(bytes.length!==e.size || hash(bytes)!==e.sha256) throw invalid()
    return e
  }
  return {
    prefix,resumed,resultId:header.resultId,staged,
    get finished(){return header.finished},
    get progress(){return header.progress},
    async stage(url,evidence){
      if(header.finished) throw invalid()
      verifyKey(evidence)
      if(!evidence.key.startsWith('runs/'+header.resultId+'/')) throw invalid()
      const key=target(url)
      await save(p,factKey(key),{target:key,generation,evidence})
      saved.add(key)
    },
    async record(progress){
      if(header.finished) throw invalid()
      const updated={...header,progress:{...header.progress,...progress}}
      await save(p,path,updated)
      header=updated
    },
    async finish(){
      if(header.finished) return
      const updated={...header,finished:true}
      await save(p,path,updated)
      header=updated
    }
  }
}
