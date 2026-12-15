import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { LeaseLost, withCatalogLease } from '../state/lease.ts'

export type Sdk=typeof import('apify').Actor
export type Client=ReturnType<Sdk['newClient']>
export type Identity={userId:string,actId:string,runId:string}
type Metadata={id:string,userId?:string|null,actId?:string|null,actRunId?:string|null,
  generalAccess?:string|null,name?:string|null}

export function id(value:string) {
  if(typeof value!=='string'||!/^[-A-Za-z0-9_]{1,80}$/.test(value)) throw Error('Invalid storage identifier')
  return value
}

class CatalogAccessError extends Error {}

export async function throttled<T>(fn:()=>Promise<T>):Promise<T> {
  for(let attempt=0;;attempt++) {
    try {return await fn()}
    catch(e) {
      if(e instanceof LeaseLost || e instanceof CatalogAccessError) throw e
      if((e as {statusCode?:number})?.statusCode!==429 || attempt>=3) throw Error('Storage request failed')
      await sleep(250*2**attempt)
    }
  }
}

type Queue=ReturnType<Client['requestQueue']>
type Head={version:number,hash:string}

// Same ID derivation as the pinned Crawlee memory storage. Verify the platform's
// assigned ID and the unique key independently before trusting a claim.
function requestId(key:string) {
  return createHash('sha256').update(key).digest('base64').replace(/[+/=]/g,'').slice(0,15)
}

// One inert, handled request per committed version. A late writer can only
// compete for its original version, never replace that version's winner.
function journal(queue:Queue,digest:string,count:number,verify:()=>Promise<void>) {
  const key=(version:number)=>digest+'-head-'+version
  const prefix='https://grandfork.invalid/head/'
  async function read(version:number):Promise<Head|undefined> {
    const uniqueKey=key(version)
    const id=requestId(uniqueKey)
    const item=await throttled(()=>queue.getRequest(id))
    if(!item) return
    const hash=item.url.slice(prefix.length)
    if(item.id!==id || item.uniqueKey!==uniqueKey || !item.handledAt ||
      !item.url.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid catalog claim')
    return {version,hash}
  }
  let cached:Promise<Head|undefined>|undefined
  async function latest() {
    if(!Number.isSafeInteger(count)||count<0) throw Error('Invalid catalog queue')
    // The count is a starting hint. A lease can outlive queued metadata.
    let current=count?await read(count):undefined
    if(count&&!current) throw Error('Missing catalog claim')
    for(;;) {
      const next=await read((current?.version??0)+1)
      if(!next) return current
      current=next
    }
  }
  const head=()=>cached??=latest()
  async function commit(next:Head) {
    const uniqueKey=key(next.version)
    const claim=await throttled(async()=>{
      await verify()
      return queue.addRequest({uniqueKey,url:prefix+next.hash,handledAt:new Date()})
    })
    const winner=await read(next.version)
    if(claim.requestId!==requestId(uniqueKey)||winner?.hash!==next.hash) throw Error('Catalog commit conflict')
    cached=Promise.resolve(winner)
  }
  return {head,commit}
}

export function bindCatalog(client:Client,identity:Identity,signal:AbortSignal) {
  const warnings:string[]=[]
  const binding=new AsyncLocalStorage<{scope:string,registry:string,journal:ReturnType<typeof journal>,verify:()=>Promise<void>}>()
  function verifyStore(meta:Metadata|undefined, expected:{id?:string,run?:string,name?:string,private?:boolean,source?:boolean}) {
    if(!meta || meta.userId!==identity.userId || (!expected.source&&meta.actId!==identity.actId) ||
      (expected.id&&meta.id!==expected.id) || (expected.run&&meta.actRunId!==expected.run) ||
      (expected.name&&meta.name!==expected.name)) throw Error('Storage ownership mismatch')
    if(expected.private && meta.generalAccess!=='RESTRICTED') throw new CatalogAccessError('Restricted catalog storage required')
    if(meta.generalAccess!=='RESTRICTED' && !warnings.length) {
      warnings.push('Storage may be readable by others. Check general access in Apify Console before sharing.')
    }
    return id(meta.id)
  }
  async function beforeWrite() {
    signal.throwIfAborted()
    await binding.getStore()?.verify()
    signal.throwIfAborted()
  }
  async function withLease<T>(scope:string, work:()=>Promise<T>) {
    if(!/^catalog\/[a-f0-9]{64}$/.test(scope) || binding.getStore()) throw Error('Invalid catalog scope')
    signal.throwIfAborted()
    const digest=createHash('sha256').update(JSON.stringify([identity.userId,identity.actId,scope])).digest('hex')
    const name='gf-'+digest.slice(0,48)
    const queueName=name+'-lock'
    const queueMeta=await throttled(()=>client.requestQueues().getOrCreate(queueName))
    const queue=client.requestQueue(verifyStore(queueMeta,{name:queueName,private:true}),{clientKey:randomUUID().replaceAll('-','')})
    const request={url:'https://grandfork.invalid/lease',uniqueKey:digest}
    const {requestId}=await throttled(()=>queue.addRequest(request))
    const lockSecs=90
    const {items}=await throttled(()=>queue.listAndLockHead({lockSecs,limit:1}))
    const lock=items[0]
    if(!lock || lock.id!==requestId || lock.uniqueKey!==digest || lock.url!==request.url) {
      throw Error('Catalog lease unavailable')
    }
    return withCatalogLease({
      expiresAt:lock.lockExpiresAt.getTime(),
      renew:async()=> (await throttled(()=>queue.prolongRequestLock(requestId,{lockSecs}))).lockExpiresAt.getTime(),
      release:()=>queue.deleteRequestLock(requestId)
    },async verify=>{
      signal.throwIfAborted()
      const registry=verifyStore(await throttled(()=>client.keyValueStores().getOrCreate(name)),{name,private:true})
      return binding.run({scope,registry,verify,journal:journal(queue,digest,queueMeta.handledRequestCount,beforeWrite)},work)
    })
  }
  return {client,identity,warnings,verifyStore,withLease,beforeWrite,current:()=>binding.getStore()}
}
export type Cloud=ReturnType<typeof bindCatalog>
