import type {
  ClusterPathItem,
  Database,
  GraphClusterLevel,
  GraphData,
  GraphViewMode,
  NormalizedGraphData,
} from '../types/graph.ts'
import type { ClusterBreadcrumb } from '../hooks/useClusterNavigation.ts'
import type { RendererKind } from '../hooks/useViewSettings.ts'

interface HeaderBarProps {
  displayedLoading: boolean
  displayedError: string | null
  graphViewMode: GraphViewMode
  graphData: GraphData
  schemaGraphData: GraphData
  visibleGraphData: NormalizedGraphData
  clusterViewEnabled: boolean
  clusterLevels: GraphClusterLevel[]
  currentClusterLevel: GraphClusterLevel | null | undefined
  clusterBreadcrumbs: ClusterBreadcrumb[]
  clusterPath: ClusterPathItem[]
  focusedNodeId: string | null
  databases: Database[]
  schemaLoading: boolean
  renderer: RendererKind
  darkMode: boolean
  onShowClusters: () => void
  onBreadcrumbClick: (index: number) => void
  onToggleClusterView: () => void
  onShowSchema: () => void
  onSelectRenderer: (renderer: RendererKind) => void
  onToggleTheme: () => void
}

export function HeaderBar({
  displayedLoading,
  displayedError,
  graphViewMode,
  graphData,
  schemaGraphData,
  visibleGraphData,
  clusterViewEnabled,
  clusterLevels,
  currentClusterLevel,
  clusterBreadcrumbs,
  clusterPath,
  focusedNodeId,
  databases,
  schemaLoading,
  renderer,
  darkMode,
  onShowClusters,
  onBreadcrumbClick,
  onToggleClusterView,
  onShowSchema,
  onSelectRenderer,
  onToggleTheme,
}: HeaderBarProps) {
  return (
    <div className="header">
      <div className="header-left">
        <span className="graph-stats">
          {displayedLoading
            ? 'Loading...'
            : graphViewMode === 'schema'
              ? `${schemaGraphData.nodes.length} schema tables, ${schemaGraphData.links.length} relationships`
            : clusterViewEnabled && clusterLevels.length > 0
              ? currentClusterLevel
                ? `${visibleGraphData.nodes.length} clusters at level ${currentClusterLevel.level}, ${visibleGraphData.links.length} aggregate edges`
                : `${visibleGraphData.nodes.length} nodes in cluster, ${visibleGraphData.links.length} edges`
              : `${graphData.nodes.length} nodes, ${graphData.links.length} edges`}
        </span>
        {graphViewMode === 'data' && focusedNodeId && <span className="focus-chip">Focused node {focusedNodeId}</span>}
        {displayedError && <span className="error-message">{displayedError}</span>}
      </div>

      <div className="header-right">
        {(clusterLevels.length > 0 || databases.length > 0) && (
          <div className="cluster-controls" aria-label="Clusters">
            {clusterLevels.length > 0 && (
              <>
                <button
                  className={graphViewMode === 'data' && clusterViewEnabled && clusterPath.length === 0 ? 'active' : ''}
                  onClick={onShowClusters}
                >
                  Clusters
                </button>
                {clusterBreadcrumbs.map((item, index) => (
                  <button
                    key={`${item.level}:${item.clusterId}`}
                    className="breadcrumb-btn"
                    onClick={() => onBreadcrumbClick(index)}
                    title={item.size === undefined ? item.label : `${item.label}, ${item.size} nodes`}
                  >
                    {item.label}
                  </button>
                ))}
                <button
                  className={graphViewMode === 'data' && !clusterViewEnabled ? 'active' : ''}
                  onClick={onToggleClusterView}
                >
                  {clusterViewEnabled ? 'All Nodes' : 'Cluster View'}
                </button>
              </>
            )}
            <button
              className={graphViewMode === 'schema' ? 'active' : ''}
              onClick={onShowSchema}
              disabled={schemaLoading || databases.length === 0}
            >
              Schema
            </button>
          </div>
        )}
        <div className="renderer-toggle" aria-label="Renderer">
          <button
            className={renderer === 'sigma' ? 'active' : ''}
            onClick={() => onSelectRenderer('sigma')}
          >
            Sigma
          </button>
          <button
            className={renderer === 'force' ? 'active' : ''}
            onClick={() => onSelectRenderer('force')}
          >
            Force
          </button>
        </div>
        <button
          className="theme-toggle"
          onClick={onToggleTheme}
        >
          {darkMode ? '☀️ Light' : '🌙 Dark'}
        </button>
      </div>
    </div>
  )
}
