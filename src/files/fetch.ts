import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { assignFiles, type Decision } from '../catalog/claims.ts'
import type { Assignment, Catalog, Evidence, Input, Ports, Ref } from '../model.ts'
import { inspectFile } from './inspect.ts'
import { validateUrl } from './policy.ts'
import { transfer } from './transfer.ts'
import { makeBudget } from './limits.ts'
import { positions, productKey, slotKey, type Position } from '../catalog/rules.ts'
import type { Transport } from './http.ts'

function offline(p:Ports):Transport {
 return {
  async lookup(){ return ['93.184.216.34'] },
  async request(req){
   req.connected(req.address,true)
   const data=await p.transport.fetch(req.protocol+'//'+req.headers.host+req.path)
   return {status:200,headers:{'content-length':String(data.byteLength)},close(){},
     body:(async function*(){yield data})()}
  }
 }
}
export function safeRef(ref:Ref) {
 try {
  const url=new URL(ref.url)
  validateUrl(url)
  return {...ref,url:ref.url.split('#')[0]}
 } catch {return {...ref,url:''}}
}
// Only a completed distinct group can be staged without giving the first
// network response priority over a main photo or protected repair.
function stagingGroups(catalog:Catalog,claims:Decision[],protect:readonly Assignment[],files:Map<string,Evidence>){
 type Group={positions:Position[],claims:Decision[],protected:Assignment[],pending:Set<string>}
 const groups=new Map<string,Group>(), slots=new Map<string,Group>()
 const waiting=new Map<string,Set<Group>>()
 const needed=new Set<string>()
 for(const {ref} of [...claims,...protect])if(ref.slot)needed.add(slotKey(ref.slot))
 for(const pos of positions(catalog)){
  const key=slotKey(pos.slot)
  if(!needed.has(key))continue
  const scope=pos.rule.distinctGroup?JSON.stringify([productKey(pos.slot),pos.rule.distinctGroup]):key
  if(!groups.has(scope))groups.set(scope,{positions:[],claims:[],protected:[],pending:new Set()})
  const group=groups.get(scope)!
  group.positions.push(pos)
  slots.set(key,group)
 }
 for(const a of protect)if(a.ref.slot)slots.get(slotKey(a.ref.slot))?.protected.push(a)
 for(const claim of claims){
  const {slot,url}=claim.ref
  const group=slot&&slots.get(slotKey(slot))
  if(!group||claim.reason)continue
  group.claims.push(claim)
  if(files.has(url))continue
  group.pending.add(url)
  if(!waiting.has(url))waiting.set(url,new Set())
  waiting.get(url)!.add(group)
 }
 return (aliases:string[])=>{
  const ready:Decision[]=[]
  for(const url of aliases)for(const group of waiting.get(url)??[]){
   group.pending.delete(url)
   if(group.pending.size===0){
    const subset={...catalog,positions:group.positions}
    ready.push(...assignFiles(subset,group.claims,files,group.protected))
   }
  }
  return ready
 }
}

export async function fetchClaims(claims:Decision[],p:Ports,id:string,limits:Input['limits']={},catalog?:Catalog,protect:readonly Assignment[]=[],cp=p.checkpoint,existing:readonly Assignment[]=protect){
 const previous=cp?.progress
 const spent=previous?.attemptedBytes??0, observed=previous?.wireBytes??spent, previousRequests=previous?.requests??0
 if(![spent,observed,previousRequests].every(n=>Number.isSafeInteger(n)&&n>=0)||observed<spent)
  throw Error('Invalid transfer checkpoint')
 const budget=makeBudget({limits})
 // The caller may lower the cap on a later invocation. Preserve the entire
 // prior debit in the journal even when it exceeds the new allowance.
 const carried=budget.reserve(Math.min(spent,budget.remaining))
 const temp=await mkdtemp(join(tmpdir(),'gf-download-'))
 const files=new Map<string,Evidence>(), reasons=new Map<string,string>(), paths=new Map<string,string>()
 let requests=0
 try {
  const refs:Ref[]=[]
  const saved=new Map(existing.map(a=>[a.evidence.sha256,a.evidence]))
  for(const claim of claims){
   if(claim.reason)continue
   const ref=claim.ref
   const prior=cp?.resumed&&URL.canParse(ref.url)?await cp.staged(ref.url):undefined
   if(prior){files.set(ref.url,prior);saved.set(prior.sha256,prior)}
   else refs.push(ref)
  }
  const staged=new Set<string>()
  async function save(url:string,e:Evidence){
   if(!saved.has(e.sha256)){
    const path=paths.get(e.sha256)!
    await p.storage.write(e.key,await readFile(path))
    await rm(path)
    saved.set(e.sha256,e)
   }
   const evidence={...e,key:saved.get(e.sha256)!.key}
   if(cp&&evidence.key.startsWith('runs/'+cp.resultId+'/')&&paths.has(e.sha256)){
    const target=new URL(url)
    target.hash=''
    if(!staged.has(target.href)){
     await cp.stage(target.href,evidence)
     staged.add(target.href)
    }
   }
   return evidence
  }
  const ready=cp&&catalog&&stagingGroups(catalog,claims,protect,files)
  let cursor=claims.length-refs.length
  const record=()=>cp?.record({cursor,requests:previousRequests+requests,
   attemptedBytes:spent+(budget.attemptedBytes-carried),wireBytes:observed+(budget.wireBytes-carried)})
  for await(const f of transfer(refs,budget,{tempDir:temp,transport:p.live?undefined:offline(p),signal:p.signal})){
   p.signal?.throwIfAborted()
   requests+=f.attempts
   cursor+=f.references
   // Include bytes already admitted on overlapping streams, even when a
   // finished transfer subsequently fails inspection or storage.
   if(f.attempts)await record()
   if(!f.path||!f.sha256){
    for(const key of f.aliases) reasons.set(key,f.reason??'download_failed')
   }else{
    const meta=await inspectFile(f.path,new URL(f.url).pathname)
    if(meta.reason||!meta.ext){
     for(const key of f.aliases) reasons.set(key,meta.reason??'unsupported')
     await rm(f.path)
    }else{
     const key='runs/'+id+'/originals/'+f.sha256+'.'+meta.ext
     if(!paths.has(f.sha256))paths.set(f.sha256,f.path)
     else await rm(f.path)
     for(const alias of f.aliases)files.set(alias,{sha256:f.sha256,key,size:f.size,type:meta.type,width:meta.width,height:meta.height})
    }
   }
   if(ready){
    for(const d of ready(f.aliases))if(!d.reason&&d.evidence)await save(d.ref.url,d.evidence)
   }else if(cp&&files.has(f.url))await save(f.url,files.get(f.url)!)
  }
  const resolved=claims.map(c=>({...c,reason:c.reason??reasons.get(c.ref.url)}))
  const decisions=catalog?assignFiles(catalog,resolved,files,protect):resolved.map(c=>({...c,evidence:files.get(c.ref.url)}))
  const assignments:Assignment[]=[], failures:{ref:Ref,reason:string,evidence?:Evidence}[]=[]
  for(const d of decisions){
   const ref=safeRef(d.ref)
   const e=d.evidence
   if(d.reason||!e){failures.push({ref,evidence:e,reason:d.reason??'download_failed'});continue}
   assignments.push({ref,evidence:await save(ref.url,e)})
  }
  if(cp&&cp.progress.cursor!==cursor)await record()
  const attemptedBytes=budget.attemptedBytes-carried, wireBytes=budget.wireBytes-carried
  return {assignments,failures,requests,attemptedBytes,wireBytes,partial:failures.some(f=>f.reason==='pending')}
 }finally{await rm(temp,{recursive:true,force:true})}
}
