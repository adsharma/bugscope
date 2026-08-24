export interface Database {
  id: number
  name: string
  path: string
  relativePath: string
}

export interface GraphNode {
  id: string
  name: string
  label: string
  properties?: Record<string, string>
  tableId?: number
  rowid?: number
  community?: number
  pageRank?: number
  expansionKind?: 'node' | 'cluster'
  expandNodeId?: string
  offset?: number
  hiddenCount?: number
  colorKey?: string
}

export type GraphLinkEndpoint = string | { id?: string | number }

export interface GraphLink {
  source: GraphLinkEndpoint
  target: GraphLinkEndpoint
  label: string
}

export interface GraphCsr {
  indptr: number[]
  indices: number[]
  edgeIds?: number[] | null
}

export interface GraphCluster {
  clusterId: number
  label: string
  size: number
  parentClusterId?: number | null
}

export interface GraphClusterLevel {
  level: number
  membership: number[]
  clusters: GraphCluster[]
}

export interface ClusterPathItem {
  level: number
  clusterId: number
}

export interface GraphClusterDebug {
  enabled: boolean
  status: string
  message: string
  nodeCount: number
  edgeCount: number
  undirectedEdgeCount: number
  levels: number
  clusters: number
}

export interface GraphData {
  nodes: GraphNode[]
  links: GraphLink[]
  csr?: GraphCsr
  csrArrowIpc?: number[] | Uint8Array
  clusterLevels?: GraphClusterLevel[]
  clusterDebug?: GraphClusterDebug
}

export interface LlmClusterNamingConfig {
  accessToken: string
  endpoint?: string
  model?: string
  sampleSize: number
}

export interface LlmClusterNameRequest {
  key: string
  clusterId: number
  labels: string[]
}

export interface LlmClusterNameResult {
  key: string
  name?: string | null
  error?: string | null
}

export type GraphViewMode = 'data' | 'schema'

export interface NormalizedGraphLink {
  source: string
  target: string
  label: string
}

export interface NormalizedGraphData {
  nodes: GraphNode[]
  links: NormalizedGraphLink[]
  csr?: GraphCsr
  csrArrowIpc?: number[] | Uint8Array
  clusterLevels?: GraphClusterLevel[]
  clusterDebug?: GraphClusterDebug
}

export interface GraphCsrArrays {
  indptr: BigUint64Array
  indices: BigUint64Array
  edgeIds: BigUint64Array | null
}
