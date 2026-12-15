import { buildCatalog } from '../catalog/rules.ts'
import type { Rule } from '../model.ts'
import type { Input as BatchInput, Row, Source } from './types.ts'
import { record, validateInput } from './validate.ts'

const bounds = {
  maxFileBytes:25_000_000, maxTransferBytes:500_000_000, maxPartBytes:100_000_000,
  maxOutputBytes:500_000_000, concurrency:8, perHost:2, maxRedirects:5, retries:2,
  connectTimeoutMs:10_000, timeoutMs:60_000, deadlineMs:600_000,
}

export interface Input extends Omit<BatchInput,'source'|'operation'|'master'> {
  source: Source | {kind:'demo'}
  master?: Exclude<Source,{kind:'urls'}>
  operation: NonNullable<BatchInput['operation']>
  rules?: readonly Rule[]
  categoryRules?: Readonly<Record<string,readonly Rule[]>>
  naming?: {folders?:boolean,template?:string}
  limits?: Partial<Record<keyof typeof bounds,number>>
  maxSimulatedUsd?: number
  refresh?: string[]
  historyStoreId?: string
  inlineHistory?: Row
  sourceSnapshotId?: string
  catalogId?: string
  repairId?: string
  ruleVersion?: string
  scope?: string
  recoveryApproval?: string
  correctionSupplier?: string
}

const images = ['image/jpeg','image/png','image/webp','image/gif','image/bmp','image/tiff','image/avif']
export const presets = {
  main:['main'], gallery:['gallery'], manual:['manual'], specSheet:['specSheet'], warranty:['warranty'],
  photos:['main','gallery'], photosManual:['main','gallery','manual'],
  complete:['main','gallery','manual','specSheet','warranty'],
}
function preset(name:unknown) {
  if(typeof name !== 'string' || !Object.hasOwn(presets,name)) throw Error('Unknown role preset')
  return presets[name as keyof typeof presets].map(role=>role==='main'||role==='gallery'
    ? {role,required:1,types:[...images],distinctGroup:'photos'}
    : {role,required:1,types:['application/pdf']})
}

const texts = ['sourceSnapshotId','catalogId','repairId','ruleVersion','scope','recoveryApproval','correctionSupplier']
const flat = ['urls','csv','rows','datasetId','masterCsv','masterRows','masterDatasetId','fields','demo','preset','catalogStoreIds']
export const formKeys = [...flat,...texts,'mode','operation','source','master','mapping','masterMapping',
  'maxSimulatedUsd','defaultSupplier','rules','categoryRules','naming','limits','refresh','historyStoreId','inlineHistory']

function only(value:unknown, keys:string[]): asserts value is Row {
  if(!record(value) || Object.keys(value).some(key=>!keys.includes(key))) throw Error('Invalid or unknown input field')
}
function nonempty(value:unknown): value is string {
  return typeof value==='string' && !!value.trim()
}
function select(raw:Row, master:boolean) {
  const [nested,csv,rows,id] = master ? ['master','masterCsv','masterRows','masterDatasetId'] :
    ['source','csv','rows','datasetId']
  const choices = [nested,csv,rows,id,...(master?[]:['urls'])].filter(key=>Object.hasOwn(raw,key))
  if(choices.length>1) throw Error('Select only one '+nested)
  if(!choices.length) return
  switch(choices[0]){
    case 'urls':
      if(!nonempty(raw.urls)) throw Error('Paste one URL per line')
      return {kind:'urls',urls:raw.urls.split(/\r\n?|\n/).map(url=>url.trim()).filter(Boolean)}
    case csv: return {kind:'csv',text:raw[csv]}
    case rows: return {kind:'json',rows:raw[rows]}
    case id: return {kind:'dataset',id:raw[id]}
    default: {
      const value = raw[nested]
      if(!record(value) || !['csv','json','urls'].includes(String(value.kind)))
        throw Error('Use the declared picker for datasets')
      return value
    }
  }
}

export function parseForm(raw:unknown): Input {
  only(raw,formKeys)
  if(Buffer.byteLength(JSON.stringify(raw))>8_900_000) throw Error('Select a dataset for large inputs')
  const {mode='standard',operation='full',demo=false,naming,limits,refresh,inlineHistory,historyStoreId} = raw
  if(mode!=='standard' && mode!=='catalog') throw Error('Unknown mode')
  if(typeof demo!=='boolean') throw Error('Invalid demo selection')
  // The picker grants the run read access. Only verified catalog locators
  // select the records, so grants never change a repair or resume fingerprint.
  if('catalogStoreIds' in raw) {
    const ids=raw.catalogStoreIds
    if(mode!=='catalog'||!Array.isArray(ids)||new Set(ids).size!==ids.length||
      ids.some(v=>typeof v!=='string'||!/^[-a-zA-Z0-9_]{1,80}$/.test(v)))throw Error('Invalid catalog store selection')
  }
  if(raw.maxSimulatedUsd!==undefined && (typeof raw.maxSimulatedUsd!=='number' || !Number.isFinite(raw.maxSimulatedUsd) ||
    raw.maxSimulatedUsd<0 || raw.maxSimulatedUsd>1_000_000))throw Error('Invalid simulation ceiling')
  if(demo) {
    only(raw,['mode','operation','demo','catalogStoreIds','maxSimulatedUsd'])
    if(operation!=='full') throw Error('Demo requires full operation')
    return {mode,operation,source:{kind:'demo'},...(raw.maxSimulatedUsd!==undefined&&{maxSimulatedUsd:raw.maxSimulatedUsd})}
  }
  for(const key of texts) if(key in raw && !nonempty(raw[key])) throw Error('Invalid '+key)
  for(const key of ['datasetId','masterDatasetId','historyStoreId']){
    const id=raw[key]
    if(key in raw && (!nonempty(id)|| !/^[a-zA-Z0-9_-]+$/.test(id))) throw Error('Invalid storage ID')
  }
  if(inlineHistory!==undefined && (!record(inlineHistory)||historyStoreId!==undefined))
    throw Error('Select one history source')
  if(refresh!==undefined && (!Array.isArray(refresh)||!refresh.every(nonempty))) throw Error('Invalid refresh list')
  if(naming!==undefined){
    only(naming,['folders','template'])
    if(('folders' in naming && typeof naming.folders!=='boolean')||('template' in naming && !nonempty(naming.template)))
      throw Error('Invalid naming options')
  }
  if(limits!==undefined){
    only(limits,Object.keys(bounds))
    for(const [key,n] of Object.entries(limits)){
      const min = key==='retries'||key==='maxRedirects'?0:1
      if(typeof n!=='number'||!Number.isSafeInteger(n)||n<min||n>bounds[key as keyof typeof bounds])
        throw Error('Invalid limit '+key)
    }
  }
  const master = select(raw,true)
  const source = select(raw,false) ?? (operation==='retry'||operation==='recover'?{kind:'json',rows:[]}:undefined)
  if(operation!=='full' && !raw.sourceSnapshotId) throw Error('Provide the source snapshot ID')
  if(operation==='recover'&&mode!=='catalog')throw Error('Recovery requires a catalog')
  if(operation==='repair' && (mode!=='catalog'||!raw.repairId||!['csv','json'].includes(String(source?.kind))))
    throw Error('Repair requires Catalog, a repair ID and CSV or JSON corrections')
  if(mode==='standard' && ['masterMapping','rules','preset','categoryRules'].some(key=>key in raw))
    throw Error('Catalog settings require Catalog mode')
  const out:Record<string,unknown> = {...raw,mode,operation,source}
  for(const key of flat) delete out[key]
  if(master) out.master=master
  if(raw.fields!==undefined){
    if(raw.mapping!==undefined && (!record(raw.mapping)||'fields' in raw.mapping)) throw Error('Map URL fields once')
    out.mapping={...raw.mapping,fields:raw.fields}
  }
  // The batch validator expects an independent master on every catalog read.
  // Prior operations may restore it from history. Never return the placeholder.
  validateInput(mode==='catalog' && operation!=='full' && !master
    ? {...out,master:{kind:'json',rows:[]}} : out)
  if(raw.preset!==undefined){
    if(raw.rules!==undefined) throw Error('Choose a preset or custom rules')
    out.rules=preset(raw.preset)
  }
  const input = out as unknown as Input
  if(mode==='catalog'){
    if(operation==='full' && input.rules===undefined) throw Error('Choose a preset or specify rules')
    if(input.categoryRules!==undefined && !record(input.categoryRules)) throw Error('Invalid category rules')
    for(const rules of [input.rules===undefined?[]:input.rules,...Object.values(input.categoryRules??{})]){
      if(!Array.isArray(rules)) throw Error('Expected rule list')
      for(const rule of rules) only(rule,['role','types','required','optional','distinctGroup','minWidth','minHeight'])
    }
    buildCatalog([{supplier:'check',sku:'check'}],{rules:input.rules??[],categoryRules:input.categoryRules})
  }
  return input
}
