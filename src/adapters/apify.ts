import { localPorts } from './local.ts'
import type { DatasetReader } from '../input/types.ts'
import { appendVerified } from '../state/export.ts'
import { bindCatalog, id, type Sdk, throttled } from './apify-state.ts'
import { storagePorts } from './apify-storage.ts'

export async function apifyPorts(sdk:Sdk,root:string) {
  const run=await throttled(()=>sdk.getCurrentRun())
  if(!run) throw Error('Missing Apify run identity')
  const identity={userId:id(run.userId),actId:id(run.actId),runId:id(run.id)}
  const stop=new AbortController()
  const client=sdk.newClient({maxRetries:0})
  const cloud=bindCatalog(client,identity,stop.signal)
  const local=localPorts(root)
  const files=storagePorts(cloud,local.storage,id(run.defaultKeyValueStoreId))
  const output=id(run.defaultDatasetId)
  const dataset=client.dataset(output)
  async function checkOutput() {
    const meta=await throttled(()=>dataset.get({signal:stop.signal}))
    cloud.verifyStore(meta,{id:output,run:identity.runId})
    return meta!.itemCount
  }
  await Promise.all([files.check(),checkOutput()])
  async function selected(key:string) {
    stop.signal.throwIfAborted()
    if(key===output) throw Error('Output dataset cannot be a source')
    const source=client.dataset(id(key))
    const meta=await throttled(()=>source.get())
    cloud.verifyStore(meta,{id:key,source:true})
    return {source,meta:meta!}
  }
  const sources:DatasetReader={
    async metadata(key) {
      const {meta}=await selected(key)
      return {total:meta.itemCount,version:meta.modifiedAt.toISOString()}
    },
    async page(key,offset,limit) {
      const {source}=await selected(key)
      const result=await throttled(()=>source.listItems({offset,limit}))
      if(result.offset!==offset) throw Error('Unexpected page offset')
      return result.items
    }
  }
  const pending=new Set<Promise<void>>()
  async function track(start:()=>Promise<void>) {
    stop.signal.throwIfAborted()
    const op=start()
    pending.add(op)
    try { await op } finally { pending.delete(op) }
  }
  async function drain() {
    stop.abort()
    await Promise.allSettled([...pending])
  }
  sdk.on('migrating',drain)
  sdk.on('aborting',drain)

  let publishing=false
  async function publish(rows:readonly object[],resultId:string) {
    if(publishing) throw Error('Dataset export in progress')
    publishing=true
    try {
      await track(async()=>appendVerified(rows,{
        ...await files.intent(resultId),
        signal:stop.signal,
        count:checkOutput,
        async list(offset,limit) {
          const page=await throttled(()=>dataset.listItems({offset,limit,signal:stop.signal}))
          if(page.offset!==offset) throw Error('Unexpected dataset offset')
          return page.items
        },
        append:async(json,start)=>{
          // A proxy may report throttling after the backend accepted the rows.
          // Let appendVerified reconcile the new prefix before any further POST.
          if(await checkOutput()!==start) return
          await cloud.beforeWrite()
          await dataset.pushItems(json)
        }
      }))
    } finally {
      publishing=false
    }
  }
  return {...local,identity,sources,publish,signal:stop.signal,warnings:cloud.warnings,
    withLease:cloud.withLease,readHistory:files.readHistory,catalogStores:files.catalogStores,
    storage:{...files.storage,write:(key:string,bytes:Uint8Array|string)=>track(()=>files.storage.write(key,bytes))},
    flushParts:(...args:Parameters<typeof files.flushParts>)=>track(()=>files.flushParts(...args))}
}
