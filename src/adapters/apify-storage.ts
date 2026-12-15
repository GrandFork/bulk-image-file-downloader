import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { Ports } from '../model.ts'
import { type Cloud, CatalogAccessError, checkInheritedAccess, id, throttled } from './apify-state.ts'

type Store={storeId:string,runId?:string}
type Part={name:string,size:number,sha256:string}
const sha=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
const absent=()=>Object.assign(Error('Stored result unavailable'),{code:'ENOENT'})
function contentType(key:string) {
  if(key.endsWith('.zip')) return 'application/zip'
  if(key.endsWith('.json')) return 'application/json; charset=utf-8'
  if(key.endsWith('.csv')) return 'text/csv; charset=utf-8'
  if(key.endsWith('.html')) return 'text/html; charset=utf-8'
  return 'application/octet-stream'
}
function runRecord(path:string) {
  if(/^originals\/[0-9a-f]{64}\.[a-z0-9]{1,12}$/.test(path)) return 'file-'+path.slice(10)
  if(path.startsWith('file-') || !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:csv|json|html|zip|txt)$/.test(path)
     ||path.length>200 ||path.includes('--')) throw Error('Invalid output record')
  return path.replaceAll('/','--')
}

export function storagePorts(cloud:Cloud, local:Ports['storage'], storeId:string) {
  const current:Store={storeId,runId:cloud.identity.runId}
  const locations=new Map<string,string>()
  const prior=(store:Store)=>store.storeId!==storeId && store.storeId!==cloud.current()?.registry
  async function open(store:Store) {
    const kv=cloud.client.keyValueStore(id(store.storeId))
    const meta=await throttled(()=>kv.get(),prior(store)?'prior store lookup':undefined)
    if(!meta) throw absent()
    const catalog=cloud.current()
    if(catalog && store.storeId===catalog.registry) {
      await cloud.named(meta,'registry',catalog.name,store.storeId)
    }else cloud.verifyStore(meta,{id:store.storeId,run:store.runId})
    return kv
  }
  async function inspect(store:Store,key:string,max:number,collect:boolean) {
    const kv=await open(store)
    const record=await throttled(()=>kv.getRecord(key,{stream:true}),prior(store)?'prior record read':undefined)
    if(!record) return
    const chunks:Buffer[]=[]
    const digest=createHash('sha256')
    let size=0
    for await(const chunk of record.value) {
      size+=chunk.byteLength
      if(size>max) throw Error('Stored object exceeds limit')
      digest.update(chunk)
      if(collect) chunks.push(Buffer.from(chunk))
    }
    return {size,sha256:digest.digest('hex'),value:Buffer.concat(chunks)}
  }
  async function get(store:Store,key:string,max=50_000_000) {
    return (await inspect(store,key,max,true))?.value
  }
  // The SDK is configured with retries disabled. Only a confirmed throttle
  // may reopen a stream, and even then first check for an accepted PUT.
  async function upload(store:Store,key:string,size:number,digest:string,body:()=>Buffer|ReturnType<typeof createReadStream>,privateRetry=false) {
    await throttled(async()=>{
      const kv=await open(store)
      await cloud.beforeWrite()
      if(privateRetry && !(await restrictedOutput())){
        throw new CatalogAccessError('The owner’s retry request requires restricted output storage.')
      }
      const value=body()
      let failure:unknown
      try {
        await kv.setRecord({key,value,contentType:contentType(key)},{doNotRetryTimeouts:true})
      } catch(e) {
        failure=e
      } finally {
        if(!Buffer.isBuffer(value)) value.destroy()
      }
      const saved=await inspect(store,key,Math.max(size,50_000_000),false)
      if(saved?.size===size&&saved.sha256===digest) return
      if(failure) throw failure
      throw Error('Stored content did not verify')
    })
  }
  async function put(store:Store,key:string,bytes:string|Uint8Array) {
    const value=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes)
    if(value.length>50_000_000) throw Error('Record exceeds limit')
    const privateRetry=key==='retry.json'&&Array.isArray(JSON.parse(value.toString()).catalogStoreIds)
    await upload(store,key,value.length,sha(value),()=>value,privateRetry)
  }
  async function mapStore(registry:Store,key:string) {
    const record=await get(registry,key,1024)
    if(!record) return
    const saved=JSON.parse(record.toString())
    if(saved.storeId===registry.storeId) throw Error('Storage ownership mismatch')
    return {storeId:id(saved.storeId),runId:id(saved.runId)}
  }

  // One Actor invocation produces a single private result. Prior results
  // can only be resolved through the active catalog's own locator records.
  let bound:Promise<void>|undefined
  let binding:string|undefined
  async function locate(result:string,write:boolean):Promise<Store> {
    id(result)
    const catalog=cloud.current()
    const label=JSON.stringify([catalog?.scope??null,result])
    const registry=catalog&&{storeId:catalog.registry}
    const key='locator-'+result+'.json'
    if(binding===label) {
      await bound
      return current
    }
    const existing=registry&&await mapStore(registry,key)
    if(existing && existing.storeId!==storeId) {
      if(write) throw Error('Prior results are read only')
      const priorMarker=await get(existing,'RUN-BINDING',1024)
      if(!priorMarker) throw absent()
      if(priorMarker.toString()!==label) throw Error('Prior result scope mismatch')
      locations.set(result,existing.storeId)
      return existing
    }
    const marker=await get(current,'RUN-BINDING',1024)
    if(!write) {
      if(marker?.toString()!==label) throw absent()
      return current
    }
    if((marker&&marker.toString()!==label) || (binding&&binding!==label)) throw Error('Run result mismatch')
    if(!bound) {
      binding=label
      bound=(async()=>{
        if(!marker) await put(current,'RUN-BINDING',label)
        if(registry&&!existing) await put(registry,key,JSON.stringify(current))
      })()
    }
    await bound
    return current
  }
  async function resolve(key:string,write:boolean) {
    local.path(key)
    const [kind,scope,...tail]=key.split('/')
    const file=tail.join('/')
    if(kind==='runs') return {name:runRecord(file),store:await locate(scope,write)}
    const catalog=cloud.current()
    if(!/^[a-f0-9]{64}$/.test(scope)|| !/^[a-zA-Z0-9_-]{1,150}\.json$/.test(file)) {
      throw Error('Invalid storage path')
    }
    if(kind==='catalog'&&catalog?.scope==='catalog/'+scope) {
      return {store:{storeId:catalog.registry},name:'state-'+file}
    }
    if(kind==='work') {
      const name='work-'+scope+'--'+file
      if(!catalog) return {store:current,name}
      const registry={storeId:catalog.registry}
      const link='work-'+sha(key)+'.json'
      const prior=await mapStore(registry,link)
      return {store:write?current:prior??current,name,
        link:write&&prior?.storeId!==storeId?{registry,key:link}:undefined}
    }
    throw Error('Catalog scope requires its own lease')
  }
  const candidate=(head:{version:number,hash:string})=>'head-'+head.version+'-'+head.hash+'.json'
  async function currentHead(store:Store) {
    const head=await cloud.current()!.journal.head()
    // Named queues may be deleted independently of their registry. Avoid
    // treating that case (or an old mutable pointer) as a new catalog.
    if(!head && (await get(store,'catalog-committed.json',32) || await get(store,'state-head.json'))) {
      throw Error('Missing catalog claims')
    }
    return head
  }
  async function readHead(store:Store) {
    const head=await currentHead(store)
    if(!head) throw absent()
    const bytes=await get(store,candidate(head))
    if(!bytes||sha(bytes)!==head.hash) throw Error('Catalog head failed verification')
    return bytes
  }
  async function writeHead(store:Store,bytes:string|Uint8Array) {
    const {journal}=cloud.current()!
    const parent=await currentHead(store)
    const next={version:(parent?.version??0)+1,hash:sha(bytes)}
    await put(store,candidate(next),bytes)
    await journal.commit(next)
    await cloud.beforeWrite()
    if(!parent) await put(store,'catalog-committed.json','true')
    // Only retire the previous compact index after observing the winning
    // claim. Versioned keys prevent delayed cleanup deleting a newer index.
    if(parent) {
      const kv=await open(store)
      await kv.deleteRecord(candidate(parent)).catch(()=>{})
    }
  }
  const storage:Ports['storage']={
    path:local.path,
    async read(key) {
      const {store,name}=await resolve(key,false)
      const original=/^file-[0-9a-f]{64}\./.test(name)
      const bytes=name==='state-head.json'&&store.storeId===cloud.current()?.registry
        ? await readHead(store)
        : await get(store,name,original?25_000_000:name.endsWith('.zip')?100_000_000:50_000_000)
      if(!bytes) throw absent()
      if(original&&sha(bytes)!==name.slice(5,69)) throw Error('Original hash mismatch')
      await local.write(key,bytes)
      return bytes
    },
    async write(key,bytes) {
      const {store,name,link}=await resolve(key,true)
      if(/^file-[0-9a-f]{64}\./.test(name)&&(Buffer.byteLength(bytes)>25_000_000 || sha(bytes)!==name.slice(5,69))) {
        throw Error('Invalid original')
      }
      if(name==='state-head.json'&&store.storeId===cloud.current()?.registry) await writeHead(store,bytes)
      else await put(store,name,bytes)
      if(link) await put(link.registry,link.key,JSON.stringify(current))
      await local.write(key,bytes)
    }
  }
  async function flushParts(result:string,expected?:readonly Part[]) {
    const store=await locate(result,true)
    const path=(name:string)=>local.path('runs/'+result+'/'+name)
    const parts:readonly Part[]=expected??JSON.parse(await readFile(path('zip-parts.json'),'utf8')).parts
    let total=0
    if(!Array.isArray(parts)) throw Error('Invalid ZIP index')
    for(const [i,part] of parts.entries()) {
      if(part.name!=='part-'+String(i+1).padStart(4,'0')+'.zip'||!Number.isSafeInteger(part.size)||
        part.size<=0 || part.size>100_000_000 || (total+=part.size)>500_000_000) throw Error('Invalid ZIP part')
      const digest=createHash('sha256')
      let size=0
      for await(const chunk of createReadStream(path(part.name))) {
        size+=chunk.length
        if(size>part.size) throw Error('ZIP size mismatch')
        digest.update(chunk)
      }
      if(size!==part.size||digest.digest('hex')!==part.sha256) throw Error('ZIP checksum mismatch')
      const existing=await inspect(store,part.name,100_000_000,false)
      if(existing?.sha256!==part.sha256) {
        await upload(store,part.name,size,part.sha256,()=>createReadStream(path(part.name)))
      }
    }
    const index={resultId:result,parts:parts.map(({name,size,sha256})=>({name,size,sha256})),
      count:parts.length,totalBytes:total,warnings:cloud.warnings,
      retention:'Save these records from Apify Console before your plan removes run storage.'}
    await storage.write('runs/'+result+'/downloads.json',JSON.stringify(index))
  }
  async function readHistory(storeId:string) {
    const bytes=await get({storeId},'history.json')
    if(!bytes) throw absent()
    return bytes
  }
  async function restrictedOutput(){
    const meta=await throttled(()=>cloud.client.keyValueStore(storeId).get())
    cloud.verifyStore(meta,{id:storeId,run:cloud.identity.runId})
    if(meta?.generalAccess==='FOLLOW_USER_SETTING'){
      try {await checkInheritedAccess('registry',storeId,cloud.signal);return true}
      catch {cloud.signal.throwIfAborted();return false}
    }
    return meta?.generalAccess==='RESTRICTED'
  }
  // Keep account-specific store references in the restricted owner's retry
  // request only. A user-supplied picker value never becomes a locator.
  async function catalogStores(generations:readonly string[]) {
    if(!binding||!cloud.current()||!(await restrictedOutput()))return
    const ids=new Set([storeId])
    for(const generation of generations){
      const source=locations.get(generation)
      if(source)ids.add(source)
    }
    return [...ids]
  }
  return {storage,flushParts,readHistory,catalogStores,check:()=>open(current),
    intent:async(result:string)=>{
      const store=await locate(result,true)
      return {
        async load() {
          const value=await get(store,'EXPORT-INTENT',1024)
          return value?JSON.parse(value.toString()):undefined
        },
        persist:(value:object)=>put(store,'EXPORT-INTENT',JSON.stringify(value))
      }
    }
  }
}
