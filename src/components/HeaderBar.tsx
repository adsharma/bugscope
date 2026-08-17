import type {
  ClusterPathItem,
  Database,
  GraphClusterLevel,
  GraphData,
  GraphViewMode,
  NormalizedGraphData,
} from '../types/graph.ts'
import type { ClusterBreadcrumb } from '../hooks/useClusterNavigation.ts'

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
  darkMode: boolean
  /** The one reactive zoom-scrub knob: per-notch zoom ratio (everything else derives from it). */
  wheelNotch: number
  onWheelNotchChange: (notch: number) => void
  onShowClusters: () => void
  onBreadcrumbClick: (index: number) => void
  onToggleClusterView: () => void
  onShowSchema: () => void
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
  darkMode,
  wheelNotch,
  onWheelNotchChange,
  onShowClusters,
  onBreadcrumbClick,
  onToggleClusterView,
  onShowSchema,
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
        <label className="zoom-notch" title="Wheel notch: how hard each wheel tick zooms (one reactive value; the cluster ladder's notches derive from it)">
          <span>zoom&nbsp;×</span>
          <select
            value={wheelNotch}
            onChange={e => onWheelNotchChange(Number(e.target.value))}
          >
            {WHEEL_NOTCH_OPTIONS.map(n => (
              <option key={n} value={n}>{n.toFixed(1)}</option>
            ))}
          </select>
        </label>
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

/** The presets the zoom-notch control offers. 1.7 is the fork/feel seam pin; the others let the
 *  reactive-pattern spike prove the whole chain (captor ratio + ladder lattice) moves together. */
const WHEEL_NOTCH_OPTIONS = [1.1, 1.2, 1.4, 1.7, 2.0, 2.5]
