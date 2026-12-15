import { createHash } from 'node:crypto'
import timers from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'

interface Intent { digest:string, start:number, end:number }
interface ExportPort {
  signal?: AbortSignal
  count(): Promise<number>
  list(offset:number,limit:number): Promise<readonly object[]>
  append(json:string,start:number): Promise<void>
  load(): Promise<Intent|undefined>
  persist(intent:Intent): Promise<void>
}

// Apify's dataset counters can lag by five seconds. Count and page reads
// share a single retry budget per intent, with no wait on the normal path.
const retryDelays=[250,500,1000,1500,2000]

function held():never {
  throw Object.assign(Error('Dataset export held pending reconciliation'),{status:'held'})
}

// A timeout can mean a successful append. Never issue a second POST for an
// outstanding range, even if a restarted worker initially sees an empty page.
export async function appendVerified(rows:readonly object[], port:ExportPort):Promise<void> {
  const hash=createHash('sha256')
  const ids=new Set<string>()
  for (const row of rows) {
    const id=(row as {rowId?:unknown}).rowId
    if (typeof id!=='string'||!id||ids.has(id)) held()
    ids.add(id)
    const json=JSON.stringify(row)
    if(Buffer.byteLength(json)+2>=4_000_000) held()
    hash.update(json).update('\n')
  }
  const digest=hash.digest('hex')
  let cursor=0
  async function confirm(start:number,end:number) {
    for(let attempt=0;;attempt++) {
      port.signal?.throwIfAborted()
      const count=await port.count()
      if(!Number.isSafeInteger(count) || count<Math.max(start,cursor) || count>end) held()
      while(count===end && cursor<end) {
        port.signal?.throwIfAborted()
        const limit=Math.min(100,end-cursor)
        const page=await port.list(cursor,limit)
        if(!Array.isArray(page) || page.length>limit) held()
        if(!page.length) break
        for(const value of page) {
          if(!isDeepStrictEqual(value, JSON.parse(JSON.stringify(rows[cursor])))) held()
          cursor++
        }
      }
      port.signal?.throwIfAborted()
      if(cursor===end) return
      if(attempt===retryDelays.length) held()
      await timers.setTimeout(retryDelays[attempt],undefined,{signal:port.signal})
    }
  }
  try {
    port.signal?.throwIfAborted()
    const prior=await port.load()
    if(prior!==undefined && (!prior || prior.digest!==digest || !Number.isSafeInteger(prior.start) || prior.start<0 ||
        !Number.isSafeInteger(prior.end) || prior.end<=prior.start || prior.end>rows.length)) held()
    await confirm(prior?.start??0,prior?.end??0)
    while(cursor<rows.length) {
      const batch:string[]=[]
      let size=2
      for(let i=cursor;i<rows.length;i++) {
        const json=JSON.stringify(rows[i])
        size+=Buffer.byteLength(json)+(batch.length?1:0)
        if(size>=4_000_000) break
        batch.push(json)
      }
      if(!batch.length) held()
      const end=cursor+batch.length
      await port.persist({digest,start:cursor,end})
      port.signal?.throwIfAborted()
      try {
        await port.append('['+batch.join(',')+']',cursor)
      } catch {
        // Reconcile the persisted intent against the actual rows below.
      }
      await confirm(cursor,end)
    }
  } catch {
    held()
  }
}
