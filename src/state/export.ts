import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

interface Intent { digest:string, start:number, end:number }
interface ExportPort {
  count(): Promise<number>
  list(offset:number,limit:number): Promise<readonly object[]>
  append(json:string,start:number): Promise<void>
  load(): Promise<Intent|undefined>
  persist(intent:Intent): Promise<void>
}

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
  async function confirm(end:number) {
    if (await port.count()!==end) held()
    while(cursor<end) {
      const limit=Math.min(100,end-cursor)
      const page=await port.list(cursor,limit)
      if(!page.length || page.length>limit) held()
      for(const value of page) {
        if(!isDeepStrictEqual(value, JSON.parse(JSON.stringify(rows[cursor])))) held()
        cursor++
      }
    }
  }
  try {
    const prior=await port.load()
    if(prior && (prior.digest!==digest || !Number.isSafeInteger(prior.start) || prior.start<0 ||
        !Number.isSafeInteger(prior.end) || prior.end<=prior.start || prior.end>rows.length)) held()
    await confirm(prior?.end??0)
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
      try {
        await port.append('['+batch.join(',')+']',cursor)
      } catch {
        // Reconcile the persisted intent against the actual rows below.
      }
      await confirm(end)
    }
  } catch {
    held()
  }
}
