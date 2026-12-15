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

// Only fixed descriptions and HTTP status numbers reach the run log.
export class CatalogAccessError extends Error {}
type Resource='queue'|'registry'
type Stage='prior store lookup'|'prior record read'|'queue lookup'|'registry lookup'|'queue request'|'queue lock'|'claim read'|'claim write'

export async function checkInheritedAccess(kind:Resource,resourceId:string,signal:AbortSignal) {
  // Apify lets named resources inherit the account policy. Confirm that the
  // exact, already owner-checked metadata requires authentication. Never send
  // credentials, request customer records, follow redirects or edit sharing.
  const path=kind==='queue'?'request-queues':'key-value-stores'
  const url='https://api.apify.com/v2/'+path+'/'+id(resourceId)
  try {
    const reply=await fetch(url,{redirect:'error',credentials:'omit',
      signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])})
    if(reply.status===401 || reply.status===403) {
      const data=await reply.json() as {error?:{type?:string}}
      if((reply.status===401&&data?.error?.type==='token-not-provided') ||
         (reply.status===403&&data?.error?.type==='insufficient-permissions')) return
    }else await reply.body?.cancel()
  }catch { signal.throwIfAborted() }
  throw new CatalogAccessError('Catalog '+kind+' requires confirmed restricted access. Check General access in Apify Console.')
}

export async function throttled<T>(fn:()=>Promise<T>,stage?:Stage):Promise<T> {
  for(let attempt=0;;attempt++) {
    try {return await fn()}
    catch(e) {
      if(e instanceof LeaseLost || e instanceof CatalogAccessError) throw e
      const status=(e as {statusCode?:unknown})?.statusCode
      if(status!==429 || attempt>=3) {
        const suffix=typeof status==='number'&&Number.isInteger(status)&&status>=400&&status<=599?' (HTTP '+status+')':''
        if(stage?.startsWith('prior ') && (status===401||status===403)){
          throw new CatalogAccessError('Prior delivery access denied'+suffix+'. For Catalog, select all required prior runs under Catalog stores. For Standard retry, select the History store.')
        }
        if(stage) throw new CatalogAccessError('Catalog '+stage+' failed'+suffix+'. Check storage access and retry.')
        throw Error('Storage request failed')
      }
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
    const item=await throttled(()=>queue.getRequest(id),'claim read')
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
    },'claim write')
    const winner=await read(next.version)
    if(claim.requestId!==requestId(uniqueKey)||winner?.hash!==next.hash) throw Error('Catalog commit conflict')
    cached=Promise.resolve(winner)
  }
  return {head,commit}
}

export function bindCatalog(client:Client,identity:Identity,signal:AbortSignal) {
  const warnings:string[]=[]
  const limited=process.env.ACTOR_PERMISSION_LEVEL==='LIMITED_PERMISSIONS'
  const binding=new AsyncLocalStorage<{scope:string,registry:string,name:string,
    journal:ReturnType<typeof journal>,verify:()=>Promise<void>}>()
  function verifyStore(meta:Metadata|undefined, expected:{id?:string,run?:string,source?:boolean,
      name?:string,kind?:Resource,inherited?:boolean}) {
    // Named storage often has no originating run. Only the scoped platform
    // client and the exact name derived below can use this exception.
    const unattributed=limited && expected.kind && expected.name && !expected.run &&
      meta?.actId==null && meta?.actRunId==null
    if(!meta || meta.userId!==identity.userId || (!expected.source&&!unattributed&&meta.actId!==identity.actId) ||
      (expected.id&&meta.id!==expected.id) || (expected.run&&meta.actRunId!==expected.run) ||
      (expected.name&&meta.name!==expected.name)) {
      if(expected.kind) throw new CatalogAccessError('Catalog '+expected.kind+' ownership mismatch. Verify the owner, Actor and storage name.')
      throw Error('Storage ownership mismatch')
    }
    if(expected.kind && meta.generalAccess!=='RESTRICTED' &&
      !(expected.inherited && meta.generalAccess==='FOLLOW_USER_SETTING')) {
      throw new CatalogAccessError('Catalog '+expected.kind+' requires restricted access. Check General access in Apify Console.')
    }
    if(!expected.kind && meta.generalAccess!=='RESTRICTED' && !warnings.length) {
      warnings.push('Storage may be readable by others. Check general access in Apify Console before sharing.')
    }
    return id(meta.id)
  }
  async function named(meta:Metadata,kind:Resource,name:string,expectedId?:string) {
    const inherited=meta.generalAccess==='FOLLOW_USER_SETTING'
    const resourceId=verifyStore(meta,{kind,name,inherited,id:expectedId})
    if(inherited) await checkInheritedAccess(kind,resourceId,signal)
    return resourceId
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
    const queueMeta=await throttled(()=>client.requestQueues().getOrCreate(queueName),'queue lookup')
    const queue=client.requestQueue(await named(queueMeta,'queue',queueName),{clientKey:randomUUID().replaceAll('-','')})
    const request={url:'https://grandfork.invalid/lease',uniqueKey:digest}
    const {requestId}=await throttled(()=>queue.addRequest(request),'queue request')
    const lockSecs=90
    const {items}=await throttled(()=>queue.listAndLockHead({lockSecs,limit:1}),'queue lock')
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
      const meta=await throttled(()=>client.keyValueStores().getOrCreate(name),'registry lookup')
      const registry=await named(meta,'registry',name)
      const checkCommit=async()=>{
        const current=await throttled(()=>queue.get(),'queue lookup')
        if(!current) throw new CatalogAccessError('Catalog queue no longer available.')
        await named(current,'queue',queueName,queueMeta.id)
        await beforeWrite()
      }
      return binding.run({scope,registry,name,verify,journal:journal(queue,digest,queueMeta.handledRequestCount,checkCommit)},work)
    })
  }
  return {client,identity,signal,warnings,verifyStore,named,withLease,beforeWrite,current:()=>binding.getStore()}
}
export type Cloud=ReturnType<typeof bindCatalog>
