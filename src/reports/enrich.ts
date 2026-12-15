import { isIP } from 'node:net'
import { approveTarget, validateUrl } from '../files/policy.ts'
import type { Input, Row } from '../model.ts'
import type { manifest } from './tables.ts'

function get(value: unknown, path: string) {
  for (const part of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value,part)) return
    value=(value as Row)[part]
  }
  return value
}

function publicLink(value: unknown): string {
  if (typeof value!=='string' || !value.trim()) return ''
  try {
    const parsed=new URL(value)
    const host=validateUrl(parsed)
    if (isIP(host)) approveTarget(parsed,[host])
    return parsed.origin+parsed.pathname
  } catch {
    return ''
  }
}

type Rows=ReturnType<typeof manifest>
type Outcome=Partial<Rows[number]> & {fieldPath:string,url:string,path:string,status:string}
const key=(row:number,path:string,index?:number)=>JSON.stringify([row,path,index])

export function enriched(input: Input, original: readonly Row[], rows: Rows) {
  const map=input.mapping??{}
  const fields=map.fields??[{path:'url'}]
  const byCell=new Map(rows.filter(r=>r.inputRow>0).map(r=>[key(r.inputRow,r.fieldPath,r.arrayIndex),r]))
  const selected=[map.id??'id']
  for (const name of ['supplier','sku','variant','category','role','position'] as const) {
    if (map[name] || input.mode==='catalog') selected.push(map[name]??name)
  }
  // Bound repeated outcomes even when millions of array holes yield no manifest rows.
  let remaining=50_000_000
  return original.map((row,i)=>{
    const inputRow=i+1
    const values: [string,string|number][]=[]
    for (const path of selected) {
      const value=get(row,path)
      if (typeof value==='string' || typeof value==='number') values.push([path,value])
    }
    const id=get(row,map.id??'id')
    const outcomes: Outcome[]=[]
    function add(fieldPath:string,value:unknown,arrayIndex?:number) {
      const match=byCell.get(key(inputRow,fieldPath,arrayIndex))
      const outcome={...match,fieldPath,arrayIndex,url:publicLink(value),path:match?.path??'',
        status:match?.status??(typeof value==='string' && value.trim()?'pending':'blank')}
      remaining-=Buffer.byteLength(JSON.stringify(outcome))+1
      if (remaining<0) throw Error('Report budget exceeded')
      outcomes.push(outcome)
    }
    for (const {path} of fields) {
      const [head,tail]=path.split('[]')
      const value=get(row,head)
      if (tail===undefined) add(path,value)
      else if (Array.isArray(value)) {
        for (const [index,item] of value.entries()) add(path,tail?get(item,tail.slice(1)):item,index)
      }
    }
    const links=outcomes.filter(o=>o.status!=='blank')
    return {inputRow,userId:typeof id==='string'?id.trim():undefined,fields:Object.fromEntries(values),
      outcomes,path:links.length===1?links[0].path:''}
  })
}
