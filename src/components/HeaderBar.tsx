import type {
  ClusterPathItem,
  Database,
  GraphClusterLevel,
  GraphData,
  GraphViewMode,
  NormalizedGraphData,
} from '../types/graph.ts'
import type { ClusterBreadcrumb } from '../hooks/useClusterNavigation.ts'
import type { AntigravityLevers } from '../lib/antigravity/mode.ts'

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
  /** Is antigravity mode live RIGHT NOW (the App gate, not just the toggle's own state)? */
  antigravity: boolean
  antigravityLevers: AntigravityLevers
  onAntigravityLeversChange: (levers: AntigravityLevers) => void
  onToggleAntigravity: () => void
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
  antigravity,
  antigravityLevers,
  onAntigravityLeversChange,
  onToggleAntigravity,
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
        <button
          className={antigravity ? 'antigravity-toggle active' : 'antigravity-toggle'}
          onClick={onToggleAntigravity}
          title="Antigravity: the wheel pushes instead of zooming — every parent is a bistable well, and pushing one past its barrier fans its children onto a ring. Suspends the zoom ladder."
        >
          Antigravity
        </button>
        {antigravity && (
          <div className="antigravity-controls" aria-label="Antigravity levers">
            {/* RELATIVE, and labelled that way on purpose. The wheel-unit constants these multiply
                (disclosure.ts escapeGain/kickGain) are first-guess scaffolding denominated in raw
                deltaY, so no option here may imply an absolute feel — 1x is "the module's default",
                and what the numbers between them mean is exactly what the first calibration session
                is for. */}
            <label className="zoom-notch" title="Escape gain: how much scrolling one commit costs, as a multiple of the physics module's placeholder default">
              <span>push&nbsp;x</span>
              <select
                value={antigravityLevers.escapeGain}
                onChange={e => onAntigravityLeversChange({ ...antigravityLevers, escapeGain: Number(e.target.value) })}
              >
                {RELATIVE_LEVER_OPTIONS.map(n => (
                  <option key={n} value={n}>{n}x</option>
                ))}
              </select>
            </label>
            <label className="zoom-notch" title="Kick gain: how hard a push expels the neighbourhood, as a multiple of the placeholder default">
              <span>kick&nbsp;x</span>
              <select
                value={antigravityLevers.kickGain}
                onChange={e => onAntigravityLeversChange({ ...antigravityLevers, kickGain: Number(e.target.value) })}
              >
                {RELATIVE_LEVER_OPTIONS.map(n => (
                  <option key={n} value={n}>{n}x</option>
                ))}
              </select>
            </label>
            <label className="zoom-notch" title="Seats per ring before the +N more remainder takes over">
              <span>seats</span>
              <select
                value={antigravityLevers.orbitCapacity}
                onChange={e => onAntigravityLeversChange({ ...antigravityLevers, orbitCapacity: Number(e.target.value) })}
              >
                {ORBIT_CAPACITY_OPTIONS.map(n => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className="zoom-notch" title="Apparent-size ease: how much a parent that already fills the screen lowers its own barrier (0 = ignore apparent size)">
              <span>ease</span>
              <select
                value={antigravityLevers.apparentEase}
                onChange={e => onAntigravityLeversChange({ ...antigravityLevers, apparentEase: Number(e.target.value) })}
              >
                {APPARENT_EASE_OPTIONS.map(n => (
                  <option key={n} value={n}>{n.toFixed(2)}</option>
                ))}
              </select>
            </label>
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

/** The relative presets both wheel levers offer. 1 is the physics module's own default, untouched. */
const RELATIVE_LEVER_OPTIONS = [0.25, 0.5, 1, 2, 3]
/** Seats per ring. Clamped to [2, 14] by orbit.ts whatever is chosen here. */
const ORBIT_CAPACITY_OPTIONS = [4, 6, 9, 12, 14]
/** How much apparent size eases the barrier. 0 — the default — ignores it entirely. */
const APPARENT_EASE_OPTIONS = [0, 0.25, 0.5, 0.75]

/** The presets the zoom-notch control offers. 1.7 is the fork/feel seam pin; the others let the
 *  reactive-pattern spike prove the whole chain (captor ratio + ladder lattice) moves together. */
const WHEEL_NOTCH_OPTIONS = [1.1, 1.2, 1.4, 1.7, 2.0, 2.5]
