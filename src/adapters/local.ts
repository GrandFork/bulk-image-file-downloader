import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { renameSync, statSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Ports } from '../model.ts'

type Claim = {withLease<T>(scope:string,work:()=>Promise<T>):Promise<T>}
export function localPorts(root: string): Ports & Claim {
  function path(key: string) {
    if (key.split('/').some(part => !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) {
      throw new Error('Invalid storage key')
    }
    return join(root, key)
  }
  const claim=new AsyncLocalStorage<()=>void>()
  // The process holds an OS-backed SQLite write reservation while work is
  // active. A crash releases it without a stale timestamp or timer takeover.
  async function withLease<T>(scope:string,work:()=>Promise<T>) {
    const { DatabaseSync }=await import('node:sqlite')
    const key=createHash('sha256').update(scope).digest('hex')
    const file=path('claims/'+key+'.sqlite')
    await mkdir(dirname(file),{recursive:true,mode:0o700})
    const db=new DatabaseSync(file)
    let live=true
    try {
      const initial=statSync(file)
      const verify=()=>{
        if(!live || !db.isTransaction) throw Error('Catalog lease lost')
        const current=statSync(file,{throwIfNoEntry:false})
        if(current?.dev!==initial.dev || current.ino!==initial.ino) throw Error('Catalog lease lost')
      }
      const deadline=performance.now()+15000
      for(;;){
        try { db.exec('BEGIN IMMEDIATE'); break }
        catch(error){
          if((error as {errcode?:number}).errcode!==5) throw error
          if(performance.now()>=deadline) throw Error('Catalog work in progress')
          await wait(20)
        }
      }
      verify()
      const output=await claim.run(verify,work)
      verify()
      return output
    } finally {
      live=false
      db.close()
    }
  }
  return {
    withLease,
    storage: {
      path,
      read: key => readFile(path(key)),
      async write(key, bytes) {
        const verify=claim.getStore()
        verify?.()
        const file = path(key)
        await mkdir(dirname(file), { recursive: true, mode:0o700 })
        const tmp = file + '.' + crypto.randomUUID() + '.tmp'
        try {
          await writeFile(tmp,bytes,{mode:0o600,flag:'wx'})
          verify?.()
          renameSync(tmp,file)
        } catch (error) {
          await rm(tmp,{force:true})
          throw error
        }
      },
    },
    transport: {
      async fetch(url) {
        const match = /^https:\/\/catalog\.example\/([a-z-]+\.(?:jpg|pdf))$/.exec(url)
        if (!match) throw new Error('Unknown offline URL')
        return readFile(new URL('../../examples/files/' + match[1], import.meta.url))
      },
    },
  }
}
