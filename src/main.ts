import { apifyBilling } from './pricing/apify.ts'
import { usdCeiling } from './pricing/budget.ts'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseForm } from './input/form.ts'
import { run } from './run.ts'
import { localPorts } from './adapters/local.ts'
import { CatalogAccessError } from './adapters/apify-state.ts'
import { apifyPorts } from './adapters/apify.ts'
import type { Ports,Result } from './model.ts'

export async function main(ports:Ports,raw:unknown):Promise<Result>{
 const input=parseForm(raw)
 if(input.operation==='retry'&&ports.identity&&!input.historyStoreId)throw Error('Select a retry history store')
 const ceiling=input.maxSimulatedUsd===undefined?Number.MAX_SAFE_INTEGER:usdCeiling(input.maxSimulatedUsd)
 const remainingMicroUsd=Math.min(ceiling,ports.remainingMicroUsd??Number.MAX_SAFE_INTEGER)
 const demo=input.source.kind==='demo'
 const sampleId='grandfork-bundled-sample'
 if(!demo&&input.operation==='full'&&input.catalogId===sampleId)throw Error('Reserved sample catalog')
 return run(demo?{...input,catalogId:sampleId}:input,{...ports,remainingMicroUsd,live:!demo&&ports.live===true})
}

// Return only fixed guidance. Parser, network and storage errors may contain customer data.
export function diagnostic(e:unknown){
 if(e instanceof CatalogAccessError)return e.message
 const reason=e instanceof Error?e.message:''
 if((e as {status?:string}|null)?.status==='held')return 'Export held. Reconcile the existing dataset before retrying.'
 if(/master|preset|role definition|catalog rules/i.test(reason))return 'Supply an independent master and valid role rules, or use Standard for direct downloads.'
 if(/mapping|field|path|column|CSV/i.test(reason))return 'Check your mapping, field names, row format and CSV header.'
 if(/repair_id_conflict|conflicting_corrections/i.test(reason))return 'Resolve conflicting edits and use a new repair ID for changed input.'
 if(/stale|lineage|correction|refresh/i.test(reason))return 'Use the latest supplier sheet and check the source snapshot ID and refresh positions.'
 if(/recovery|proof|history|snapshot/i.test(reason))return 'Verify the source snapshot and history access. Review any recovery estimate before retrieval.'
 if(/pricing configuration/i.test(reason))return 'Pricing configuration mismatch. Check the four event names and rates before running.'
 if(/lease|catalog commit/i.test(reason))return 'Catalog update in progress or interrupted. Verify the latest saved result before retrying.'
 if(/limit|budget|exceeds/i.test(reason))return 'Check limits and split oversized batches into separate catalogs.'
 if(/storage|access/i.test(reason))return 'Verify restricted storage access, owner identity and file availability.'
 return 'Run failed. Check the JSON input, source selection, sample switch and storage permissions.'
}

async function start(){
 if(process.env.APIFY_IS_AT_HOME==='1'){
  const {Actor}=await import('apify')
  await Actor.init()
  const root=await mkdtemp(join(tmpdir(),'grandfork-'))
  let failed=false
  try{
    const ports=await apifyPorts(Actor,root)
    const billing=apifyBilling(Actor,ports.signal)
    const res=await main({...ports,live:true,billing},await Actor.getInput())
    const mode=billing?.mode??'simulation'
    const accepted=billing?Object.fromEntries(['file','block','verdict','rebuild'].map(kind=>
      [kind,Actor.getChargingManager().getChargedEventCount(kind)])):undefined
    for(const warning of ports.warnings)console.warn(warning)
    console.log(JSON.stringify({status:res.status,resultId:res.resultId,files:res.files,requests:res.requests,replay:res.replay,billing:mode,accepted,microUsd:res.microUsd,rebuildMicroUsd:res.rebuildMicroUsd}))
    if(res.replay&&!res.warning){
      await ports.storage.write('runs/'+crypto.randomUUID()+'/summary.json',JSON.stringify({
       status:res.status,resultId:res.resultId,files:res.files,usable:res.audit?.usable,ready:res.audit?.ready,
       replay:true,requests:0,newRows:0,microUsd:0,rebuildBytes:0,rebuildMicroUsd:0,billing:mode,notice:'Saved result. Open the original delivery in Console.'}))
    }
  }catch(e){
    failed=true
    console.error(diagnostic(e))
  }finally{
    await rm(root,{recursive:true,force:true})
    await Actor.exit({exitCode:failed?1:0})
  }
  return
 }
 const [file,root='storage',flag]=process.argv.slice(2)
 if(!file)throw Error('Provide a JSON input file and local output directory')
 const result=await main({...localPorts(root),live:flag!=='--offline'},JSON.parse(await readFile(file,'utf8')))
 console.log(JSON.stringify({status:result.status,resultId:result.resultId,files:result.files,
   usable:result.audit?.usable,expected:result.audit?.expected,requests:result.requests,simulatedMicroUsd:result.microUsd,rebuildMicroUsd:result.rebuildMicroUsd,
   replay:result.replay,warning:result.warning,recovery:result.recovery}))
}
if(import.meta.main)await start().catch(e=>{console.error(diagnostic(e));process.exitCode=1})
