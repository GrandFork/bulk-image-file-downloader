import {resume} from './state/journal.ts'
import {digest} from './reports/tables.ts'
import {catalogKey,runKey} from './state/receipts.ts'
import {retryStandard} from './history/retry.ts'
import {fetchClaims} from './files/fetch.ts'
import { normalize } from './input/mapping.ts'
import { buildCatalog } from './catalog/rules.ts'
import { resolveClaims,assignFiles, type Decision } from './catalog/claims.ts'
import type { Catalog } from './model.ts'
import {applyPatch} from './history/repair.ts'
import {saveSnapshot} from './state/receipts.ts'
import {complete} from './delivery/complete.ts'
import { randomUUID } from 'node:crypto'
import { demoCatalog, demoRefs } from './input/demo.ts'
import type { Assignment, Input, Ports, Ref, Result } from './model.ts'

export async function download(ref: Ref, ports: Ports): Promise<Assignment> {
  const r=await fetchClaims([{ref}],ports,randomUUID())
  if(!r.assignments.length)throw Error(r.failures[0].reason)
  return r.assignments[0]
}

export async function run(input: Input, ports: Ports): Promise<Result> {
  const start={...ports,started:performance.now()}
  if(ports.withLease&&input.mode==='catalog')return ports.withLease(catalogKey(input),()=>execute(input,start))
  return execute(input,start)
}
async function execute(input:Input,ports:Ports):Promise<Result>{
  if(!input.operation)input={...input,operation:'full'}
  if(input.operation==='retry')return retryStandard(input,ports)
  if(input.operation==='repair'||input.operation==='recover')return applyPatch(input,ports)
  let catalog:Catalog|undefined,refs:readonly Ref[],partial=false
  if(input.source.kind==='demo'){
    catalog = input.mode==='catalog'?await demoCatalog():undefined
    refs=await demoRefs(input.mode)
  }else{
    const batch=await normalize({...input,source:input.source},{sources:ports.sources,beforeFeed(master){
      if(!input.rules?.length)throw Error('Provide catalog rules or select Standard mode')
      catalog=buildCatalog(master.map(p=>({...p})),{rules:input.rules,categoryRules:input.categoryRules})
    }})
    ports={...ports,originalRows:batch.rows}
    partial=!batch.complete
    if(catalog)catalog={...catalog,presentProducts:batch.presentProducts}
    refs=batch.refs.map((r,i)=>({...r,rowId:'ref-'+(i+1)}))
  }
  const claims: Decision[]=catalog?resolveClaims(catalog,refs):refs.map(ref=>({ref}))
  if(partial)for(const c of claims)c.reason='pending'
  const cp=await resume(input,ports,digest([catalog,refs,partial,ports.originalRows]))
  const id=cp.resultId
  if(cp.finished)return JSON.parse((await ports.storage.read(runKey(id)+'/history.json')).toString()).result
  ports={...ports,checkpoint:cp}
  const r=await fetchClaims(claims,ports,id,input.limits,catalog)
  const result=await complete(input,ports,id,r.assignments,r.requests,catalog,undefined,r.failures,partial||r.partial,r)
  await saveSnapshot(input,ports,result)
  if(result.status==='complete')await cp.finish()
  return result
}
