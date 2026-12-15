import type {Input,Result} from '../model.ts'
import {digest} from '../reports/tables.ts'
export function canonical(value:unknown):unknown {
 if(Array.isArray(value))return value.map(canonical)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)]))
 return value
}
export function snapshot(result:Result,input:Input){
 return {version:1,catalog:'catalog/'+digest(input.catalogId??'default'),result}
}
export type Snapshot=ReturnType<typeof snapshot>
