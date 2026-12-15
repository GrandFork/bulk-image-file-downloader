import type {Source as DataSource, Mapping, IdentityMapping, DatasetReader} from './input/types.ts'
export type Source=DataSource|{kind:'demo'}
export type Row=Readonly<Record<string,unknown>>
export interface Input {
  readonly maxSimulatedUsd?:number
  readonly refresh?:string[]
  readonly historyStoreId?:string
  readonly inlineHistory?:Row
  readonly recoveryApproval?:string
  readonly correctionSupplier?:string
  readonly mapping?:Mapping
  readonly masterMapping?:IdentityMapping
  readonly defaultSupplier?:string
  readonly categoryRules?:Readonly<Record<string,readonly Rule[]>>
  readonly scope?:string
  readonly ruleVersion?:string
  readonly catalogId?: string
  readonly sourceSnapshotId?: string
  readonly repairId?: string
  readonly naming?: {folders?:boolean,template?:string}
  readonly limits?: Partial<import("./files/limits.ts").Limits> & {maxPartBytes?:number,maxOutputBytes?:number}
  readonly mode: 'standard' | 'catalog'
  readonly operation: 'full' | 'repair' | 'retry' | 'recover'
  readonly source: Source
  readonly master?: Extract<Source, { kind: 'csv' | 'json' | 'dataset' }>
  readonly rules?: readonly Rule[]
}
export interface Product {
  readonly supplier: string
  readonly sku: string
  readonly variant: string
}
export interface Slot extends Product {
  readonly role: string
  readonly position: number
}
export interface Rule {
  readonly role: string
  readonly required: number
  readonly optional?: number
  readonly types: readonly string[]
  readonly distinctGroup?: string
  readonly minWidth?: number
  readonly minHeight?: number
}
export interface Ref {
  readonly rowId: string
  readonly inputRow: number
  readonly fieldPath: string
  readonly arrayIndex?: number
  readonly userId?: string
  readonly url: string
  readonly slot?: Slot
}
export interface Catalog {
  readonly presentProducts?: readonly Product[]
  readonly products: readonly Product[]
  readonly slots: readonly Slot[]
  readonly rules: readonly Rule[]
}
export interface Evidence {
  readonly sha256: string
  readonly key: string
  readonly size: number
  readonly type: string
  readonly width?: number
  readonly height?: number
}
export interface Assignment {
  readonly ref: Ref
  readonly evidence: Evidence
  readonly role?: string
}
export interface Coverage {
  readonly usable: number
  readonly expected: number
}
export interface ProductOutcome extends Product, Coverage {
  readonly status: 'ready' | 'incomplete' | 'absent_from_feed' | 'unscored' | 'pending' | 'needs_review'
}
export interface Audit extends Coverage {
  readonly ready: number
  readonly products: readonly ProductOutcome[]
  readonly suppliers: readonly (Coverage & {readonly supplier: string})[]
  readonly issues: readonly Slot[]
}
export interface Ports {
  readonly beforePayment?:()=>Promise<void>
  readonly billing?:import('./pricing/apify.ts').ApifyBilling
  readonly remainingMicroUsd?:number
  readonly started?:number
  readonly originalRows?:readonly Row[]
  readonly checkpoint?:import('./state/journal.ts').Checkpoint
  readonly identity?:{userId:string,actId:string,runId?:string}
  readonly catalogStores?:(generations:readonly string[])=>Promise<string[]|undefined>
  readonly readHistory?:(id:string)=>Promise<Buffer>
  readonly withLease?:<T>(scope:string,work:()=>Promise<T>)=>Promise<T>
  readonly flushParts?:(id:string,parts:readonly {name:string,size:number,sha256:string}[])=>Promise<void>
  readonly publish?:(rows:readonly object[],id:string)=>Promise<void>
  readonly live?:boolean
  readonly signal?:AbortSignal
  readonly sources?:DatasetReader
  readonly storage: {
    path(key:string): string
    read(key: string): Promise<Buffer>
    write(key: string, bytes: Uint8Array | string): Promise<void>
  }
  readonly transport: { fetch(url: string): Promise<Buffer> }
}
export interface Result {
  readonly naming?:Input['naming']
  readonly comparisonAvailable?:boolean
  readonly comparisonReason?:string
  readonly changes?:readonly import('./history/compare.ts').Change[]
  readonly recovery?:import('./history/recover.ts').Recovery
  readonly warning?:string
  readonly deliveredHashes?:readonly string[]
  readonly elapsedMs?:number
  readonly scope?:string
  readonly ruleVersion?:string
  readonly lineage?:string
  readonly semantics?:string
  readonly resultId: string
  readonly status: 'complete' | 'partial' | 'held'
  readonly files: number
  readonly microUsd: number
  readonly rebuildBytes?: number
  readonly rebuildMicroUsd?: number
  readonly reused: number
  readonly newRows: number
  readonly replay?: boolean
  readonly delivery: import('./delivery/archive.ts').Delivery
  readonly events: readonly import('./pricing/events.ts').PriceEvent[]
  readonly requests: number
  readonly failures?: readonly {ref:Ref,reason:string,evidence?:Evidence}[]
  readonly attemptedBytes?: number
  readonly wireBytes?:number
  readonly assignments: readonly Assignment[]
  readonly catalog?: Catalog
  readonly audit?: Audit
}
