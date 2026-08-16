import { useEffect, useMemo } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { ClusterPathItem, NormalizedGraphData } from '../types/graph.ts'
import {
  buildCommunityClusterLevels,
  getClusterLevel,
  getCoarsestClusterLevel,
} from '../graph/clusters.ts'

export interface ClusterBreadcrumb extends ClusterPathItem {
  label: string
  size: number | undefined
}

/**
 * The cluster hierarchy derived from the current graph, and the drill path through it.
 *
 * The path state itself lives in useGraphData (every loader resets it, and this hook
 * cannot run before the graph exists); it arrives here as an argument together with its
 * setter.
 */
export function useClusterNavigation(
  normalizedGraphData: NormalizedGraphData,
  clusterPath: ClusterPathItem[],
  setClusterPath: Dispatch<SetStateAction<ClusterPathItem[]>>,
) {
  const clusterLevels = useMemo(() => buildCommunityClusterLevels(normalizedGraphData), [normalizedGraphData])
  const coarsestClusterLevel = useMemo(() => getCoarsestClusterLevel(clusterLevels), [clusterLevels])
  const currentClusterLevel = useMemo(() => {
    const parent = clusterPath[clusterPath.length - 1]
    const currentLevelNumber = parent ? parent.level - 1 : coarsestClusterLevel?.level
    return currentLevelNumber === undefined ? null : getClusterLevel(clusterLevels, currentLevelNumber)
  }, [clusterLevels, clusterPath, coarsestClusterLevel])
  const clusterBreadcrumbs = useMemo<ClusterBreadcrumb[]>(() => clusterPath.map(pathItem => {
    const level = getClusterLevel(clusterLevels, pathItem.level)
    const cluster = level?.clusters.find(item => item.clusterId === pathItem.clusterId)
    return {
      ...pathItem,
      label: cluster?.label || `Cluster ${pathItem.clusterId}`,
      size: cluster?.size,
    }
  }), [clusterLevels, clusterPath])
  const visibleClusterPath = useMemo(() => (
    clusterPath.filter(pathItem => getClusterLevel(clusterLevels, pathItem.level))
  ), [clusterLevels, clusterPath])

  // Prunes drill-path entries whose level no longer exists in the current graph. The
  // guard is a length-only comparison on purpose — do not "fix" it to a deep compare.
  //
  // In App.tsx this effect carried an `/* eslint-disable react-hooks/set-state-in-effect */`
  // pair. The rule can only recognise a setState call when it can see the useState that
  // produced it, so with `setClusterPath` arriving as an argument the rule no longer
  // fires and ESLint reports the directive itself as unused. The directive is therefore
  // dropped; the effect body is unchanged and still sets state synchronously by design.
  useEffect(() => {
    if (clusterLevels.length === 0) {
      setClusterPath([])
      return
    }
    if (visibleClusterPath.length !== clusterPath.length) {
      setClusterPath(visibleClusterPath)
    }
  }, [clusterLevels.length, clusterPath, visibleClusterPath, setClusterPath])

  return {
    clusterLevels,
    coarsestClusterLevel,
    currentClusterLevel,
    clusterBreadcrumbs,
    visibleClusterPath,
  }
}
