export type Row = Readonly<Record<string, unknown>>
export type Source =
  | { kind: 'csv', text: string, delimiter?: string }
  | { kind: 'urls', urls: string[] }
  | { kind: 'json', rows: Row[] }
  | { kind: 'dataset', id: string }

export interface IdentityMapping {
  supplier?: string
  sku?: string
  variant?: string
  category?: string
}
export interface Mapping extends IdentityMapping {
  id?: string
  fields?: { path: string, role?: string, position?: number }[]
  role?: string
  position?: string
}
export interface Input {
  mode: 'standard' | 'catalog'
  operation?: 'full' | 'repair' | 'retry' | 'recover'
  source: Source
  master?: Source
  mapping?: Mapping
  masterMapping?: IdentityMapping
  defaultSupplier?: string
}
export interface Product { supplier: string, sku: string, variant: string, category?: string }
export interface Ref {
  rowId: string
  inputRow: number
  fieldPath: string
  arrayIndex?: number
  userId?: string
  url: string
  slot?: { supplier: string, sku: string, variant: string, role: string, position: number }
}
export interface Boundary { kind: Source['kind'], id?: string, total: number, version?: string, columns?: string[] }
export interface Batch {
  refs: Ref[]
  presentProducts: Product[]
  master: Product[]
  rows: Row[]
  complete: boolean
  boundaries: { source?: Boundary, master?: Boundary }
}
export interface DatasetReader {
  metadata(id: string): Promise<{ total: number, version: string }>
  page(id: string, offset: number, limit: number): Promise<readonly Row[]>
}
export interface Ports {
  sources?: DatasetReader
  pageSize?: number
  beforeFeed?: (master: Product[]) => void | Promise<void>
}
