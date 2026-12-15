import { buildCatalog, productKey, slotKey } from '../catalog/rules.ts'
import { score } from '../catalog/score.ts'
import { normalize } from '../input/mapping.ts'
import type { Assignment, Input, Ports, Ref, Result } from '../model.ts'
import { catalogKey, semantics, type Head } from '../state/receipts.ts'
import { matchMaster } from './recover.ts'

type StoredHead = Head & {scope?:string,ruleVersion?:string,semantics?:string,index:Head['index'] & {semantics?:string}}
type Fact = Head['index']['positions'][number] & {
  issue?:string, present?:boolean, type?:string, width?:number, height?:number
}
const invalid=()=>Error('The supplied master and rules do not match the current catalog proof.')

// Only reconstruct the private position map. The original feed, URLs and ZIP
// names cannot be recovered from the registry. Approval, availability checks
// and delivery belong to the normal recovery flow.
export async function recoverMaster(input:Input,p:Ports,h:StoredHead):Promise<Result>{
  const {index}=h
  if(input.mode!=='catalog' || !input.master || !input.rules || !h.full || h.id!==input.sourceSnapshotId ||
     index.resultId!==h.id || index.catalog!==catalogKey(input)) throw invalid()
  const batch=await normalize({...input,source:{kind:'json',rows:[]}},{sources:p.sources})
  if(!batch.complete) throw invalid()
  const master=buildCatalog(batch.master,{rules:input.rules,categoryRules:input.categoryRules})
  const slots=matchMaster(master,index,p)
  const rules=new Map(master.positions.map(pos=>[slotKey(pos.slot),pos.rule]))
  const present=new Set<string>()
  const assignments:Assignment[]=[]
  const failures:{ref:Ref,reason:string}[]=[]
  const files=new Set<string>()
  for(const item of index.positions as Fact[]){
    const slot=slots.get(item.id)
    if(!slot || item.role!==slot.role) throw invalid()
    slots.delete(item.id)
    if(item.present) present.add(productKey(slot))
    const ref:Ref={slot,rowId:item.id,inputRow:0,fieldPath:'',url:''}
    const reason=item.issue??(item.status==='pending'||item.status==='rejected'?item.status:undefined)
    if(reason && reason!=='missing') failures.push({ref,reason})
    if(item.status!=='accepted') continue
    const {generation,sha256,size,ext,width,height}=item
    if(!sha256 || !/^[0-9a-f]{64}$/.test(sha256) || !size || !Number.isSafeInteger(size) || size<1 || size>25_000_000 ||
       !ext || !/^[a-z0-9]{1,12}$/.test(ext) || (generation!==undefined&&!/^[a-zA-Z0-9_-]{1,80}$/.test(generation))) throw invalid()
    const key=(generation?'runs/'+generation+'/':'')+'originals/'+sha256+'.'+ext
    const types=rules.get(slotKey(slot))!.types
    const type=item.type??(types.length===1?types[0]:undefined)
    if(!type || !types.includes(type)) throw invalid()
    files.add(sha256)
    assignments.push({ref,evidence:{key,sha256,size,type,width,height}})
  }
  const catalog={...master,presentProducts:master.products.filter(product=>present.has(productKey(product)))}
  const audit=score(catalog,assignments,failures)
  if(slots.size || files.size!==index.files || audit.usable!==index.usable || audit.ready!==index.ready) throw invalid()
  const result:Result={resultId:h.id,lineage:h.full,catalog,audit,assignments,failures,status:'held',
    warning:'Restored catalog positions only. Supply public replacement URLs for unavailable files.',
    files:0,requests:0,newRows:0,microUsd:0,events:[],reused:0,delivery:{parts:[],entries:[],pending:[]}}
  const fingerprint=index.semantics??h.semantics
  const context={scope:input.scope??h.scope,ruleVersion:input.ruleVersion??h.ruleVersion}
  if(!fingerprint || fingerprint!==semantics({...input,...context},result)) throw invalid()
  return {...result,...context,semantics:fingerprint}
}
