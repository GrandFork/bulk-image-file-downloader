import { rebuildEstimate } from '../pricing/rebuild.ts'
import {enriched} from './enrich.ts'
import {renderReview} from './review.ts'
import {thumbnailFile} from '../files/inspect.ts'
import {createHash} from 'node:crypto'
import type {Ports, Result, Slot, Assignment, Ref, Evidence,Input} from '../model.ts'
import {productKey,slotKey} from '../catalog/score.ts'

export function digest(value:unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export function cell(value:unknown) {
  const str=String(value ?? '')
  const safe=/^[\s\p{Cf}]*[=+\-@＝＋－＠]|^[\r\t\n]/u.test(str) ? "'"+str : str
  return '"'+safe.replaceAll('"','""')+'"'
}
export function table(rows:readonly object[],fallback:string[]=[]){
  const keys=Array.from(new Set([...fallback,...rows.flatMap(Object.keys)]))
  return [keys.map(cell).join(','),...rows.map(row=>keys.map(k=>cell((row as Record<string, unknown>)[k])).join(','))].join('\r\n')+'\r\n'
}
export const slotId=(snapshot:string,slot:Slot)=>digest([snapshot,slotKey(slot)]).slice(0,32)
export const identity=(s?:Slot)=>({supplier:s?.supplier??'',sku:s?.sku??'',variant:s?.variant??'',role:s?.role??'',position:s?.position??''})
export type Issue=Slot & {reason?:string}
export type Failure={ref:Ref,reason:string,evidence?:Evidence}
export function manifest(result:Result,failures:Failure[]=[]){
  const byHash=new Map(result.delivery.entries.map(e=>[e.sha256,e]))
  const seen=new Map<string,string>()
  const covered=new Set<string>()
  const row=(ref:Ref, a?:Assignment, reason='',rejected?:Evidence)=>{
    const e=a?.evidence??rejected
    const entry=a&&e&&byHash.get(e.sha256)
    const other=e&&seen.get(e.sha256)
    if(a&&e&&!other)seen.set(e.sha256,ref.rowId)
    if(ref.slot)covered.add(slotKey(ref.slot))
    return {slotId:ref.slot?slotId(result.resultId,ref.slot):undefined,rowId:ref.rowId,inputRow:ref.inputRow,fieldPath:ref.fieldPath,arrayIndex:ref.arrayIndex,userId:ref.userId,
      ...identity(ref.slot),status:entry?(other?'duplicate':'accepted'):reason==='previously_delivered'?'duplicate':reason==='pending'?'pending':reason==='missing'?'missing':'rejected',
      reason,type:e?.type,bytes:e?.size,width:e?.width,height:e?.height,sha256:e?.sha256,duplicateOf:other,part:entry?.part,path:entry?.path}
  }
  const rows=[...result.assignments.map(a=>row(a.ref,a)),...failures.map(f=>row(f.ref,undefined,f.reason,f.evidence))]
    .sort((a,b)=>a.inputRow-b.inputRow)
  for(const slot of result.audit?.issues??[]){
    if(!covered.has(slotKey(slot))) rows.push(row({rowId:slotId(result.resultId,slot),inputRow:0,fieldPath:'',url:'',slot},undefined,(slot as Issue).reason??'missing'))
  }
  return rows
}
export function correctionRows(snapshot:string,issues:readonly Issue[]){
  return issues.map(s=>({slotId:slotId(snapshot,s),...identity(s),reason:s.reason??'missing',replacementUrl:''}))
}
export async function writeTables(result:Result,ports:Ports,failures:Failure[]=[],input?:Input){
  let reportBytes=0
  const write=async(name:string,text:string)=>{
    reportBytes+=Buffer.byteLength(text)
    if(reportBytes>50_000_000)throw Error('Report budget exceeded')
    await ports.storage.write('runs/'+result.resultId+'/'+name,text)
  }
  const rows=manifest(result,failures)
  const a=result.audit
  const corrections:{supplier:string,name:string,count:number}[]=[]
  await write('manifest.csv',table(rows,['rowId','inputRow','fieldPath','arrayIndex','userId','supplier','sku','variant','role','position','status','reason','type','bytes','width','height','sha256','duplicateOf','part','path']))
  if(a){
    const marked=new Map<string,Set<string>>()
    for(const issue of a.issues){
      for(const key of [productKey(issue),'supplier:'+issue.supplier]){
        if(!marked.has(key))marked.set(key,new Set())
        marked.get(key)!.add(issue.role)
      }
    }
    const problemRoles=(key:string)=>[...(marked.get(key)??[])].join(' | ')
    const omitted=(result.catalog as import('../catalog/rules.ts').ExpandedCatalog)?.excluded??[]
    const excluded=Array.from(new Map(omitted.map(p=>[productKey(p),p])).values())
    const products=[...a.products.map(p=>({...p,problemRoles:problemRoles(productKey(p))})),
       ...excluded.map(p=>({...p,status:'needs_review',excluded:true,reasons:['duplicate_master']}))]
    const suppliers=a.suppliers.map(s=>({...s,problemRoles:problemRoles('supplier:'+s.supplier),coveragePercent:s.expected?+(100*s.usable/s.expected).toFixed(2):'unavailable'}))
    await write('products.csv',table(products,['supplier','sku','variant','status','usable','expected']))
    await write('suppliers.csv',table(suppliers,['supplier','usable','expected']))
    await write('missing.csv',table(a.issues.map(s=>({...identity(s),reason:(s as Issue).reason??'missing'})),['supplier','sku','variant','role','position','reason']))
    const groups=new Map<string,Issue[]>()
    for(const slot of a.issues){
      if(!groups.has(slot.supplier)) groups.set(slot.supplier,[])
      groups.get(slot.supplier)!.push(slot)
    }
    for(const [supplier,issues] of groups){
      const name='corrections-'+digest(supplier).slice(0,16)+'.csv'
      await write(name,table(correctionRows(result.resultId,issues)))
      corrections.push({supplier,name,count:issues.length})
    }
  }
  if(a)await write('comparison.csv',table(result.changes??[],['basis','kind','supplier','sku','variant','role','position']))
  const {catalog,changes,assignments,audit,events,delivery,failures:omitted,...counts}=result
  const distinct=new Map(assignments.map(a=>[a.evidence.sha256,a.evidence]))
  const entries=delivery.entries.map(entry=>({...entry,generation:distinct.get(entry.sha256)!.key.split('/')[1],record:ports.identity?'file-'+distinct.get(entry.sha256)!.key.split('/').at(-1):distinct.get(entry.sha256)!.key,bytes:distinct.get(entry.sha256)!.size}))
  const originalBytes=entries.reduce((n,e)=>n+e.bytes,0)
  const archiveBytes=delivery.parts.reduce((n,e)=>n+e.size,0)
  const thumbnails:Record<string,string>={}
  let remaining=10_000_000
  for(const e of distinct.values()){
    if(!e.type.startsWith('image/')||remaining<14000)continue
    const thumb=await thumbnailFile(ports.storage.path(e.key))
    if(thumb){
      const data='data:image/jpeg;base64,'+thumb.toString('base64')
      if(data.length<=remaining){thumbnails[e.sha256]=data;remaining-=data.length}
    }
  }
  await write('files.json',JSON.stringify({entries,parts:delivery.parts,retention:'Files depend on the retention policy of the source run. Save a private copy before expiry.'}))
  await write('errors.csv',table(rows.filter(r=>r.reason),['rowId','reason','inputRow','fieldPath']))
  await write('enriched.json',JSON.stringify(input&&ports.originalRows?enriched(input,ports.originalRows,rows):rows.filter(r=>r.inputRow).map(r=>({...r,path:r.path??''}))))
  const catalogStoreIds=catalog&&result.status==='complete'?
    await ports.catalogStores?.(entries.map(entry=>entry.generation)):undefined
  const retry=catalog?{catalogStoreIds,mode:'catalog',operation:'repair',catalogId:input?.catalogId,
    sourceSnapshotId:result.resultId,repairId:'repair-'+result.resultId,
    rows:(a?.issues??[]).map(slot=>({...identity(slot),url:''}))}:
    {mode:'standard',sourceSnapshotId:result.resultId,operation:'retry',rows:failures.filter(f=>f.reason!=='previously_delivered').map(f=>({...f.ref,reason:f.reason}))}
  await write('retry.json',JSON.stringify(retry))
  const summary={...counts,
    ...(catalog&&result.status==='complete'&&{nextRepairEstimate:rebuildEstimate(originalBytes)}),
    provisional:(a as {provisional?:boolean})?.provisional??result.status!=='complete',originalBytes,archiveBytes,duplicateReferences:assignments.length-distinct.size,
    failed:failures.filter(f=>f.reason!=='pending'&&f.reason!=='previously_delivered').length,pending:failures.filter(f=>f.reason==='pending').length,newRows:rows.length,successfulReferences:assignments.length,usable:a?.usable??null,expected:a?.expected??null,
    coverage:a?.expected?a.usable/a.expected:null,ready:a?.ready??null,products:a?.products.length??null,issues:a?.issues.length??null,
    parts:delivery.parts,corrections,billing:ports.billing?.mode??'simulation'}
  await write('events.json',JSON.stringify(events,null,2))
  await write('review.html',renderReview(summary,rows,thumbnails))
  await write('summary.json',JSON.stringify({...summary,reportBytesBeforeSummary:reportBytes},null,2))
  return {rows,summary}
}
