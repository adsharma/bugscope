import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type {
  ClusterPathItem,
  GraphClusterLevel,
  GraphData,
  LlmClusterNameRequest,
  LlmClusterNameResult,
  LlmClusterNamingConfig,
  NormalizedGraphData,
} from '../types/graph.ts'
import { buildLlmClusterConfig, invokeCommand } from '../services/ipc.ts'
import {
  getClusterLevel,
  isClusterNode,
  isExpanderNode,
  nodeMatchesClusterPath,
  parseClusterNodeId,
} from '../graph/clusters.ts'
import { getNodeClusterLabel, sampleLabels } from '../graph/display.ts'

/**
 * The LLM cluster-naming settings, plus the bookkeeping that decides which clusters have
 * already been asked about.
 *
 * Called early: useGraphData needs `currentLlmClusterConfig` and
 * `resetClusterNameRequests`. The effect that actually names clusters needs the drill
 * state that only exists further down the pipeline, so it is a second hook
 * (`useVisibleClusterNaming`) in this file that App calls last.
 */
export function useLlmClusterNaming(displayColumnsByLabel: Record<string, string>) {
  const [llmSettingsOpen, setLlmSettingsOpen] = useState(false)
  const [llmClusterConfig, setLlmClusterConfig] = useState<LlmClusterNamingConfig>({
    accessToken: '',
    endpoint: 'https://openrouter.ai',
    model: 'deepseek-v4-flash',
    sampleSize: 15,
  })
  const llmClusterConfigRef = useRef<LlmClusterNamingConfig>(llmClusterConfig)
  const requestedClusterNameKeysRef = useRef<Set<string>>(new Set())

  // The ref is written inside the updater, in the same call as the state write, so a
  // fetch fired from the same event already sees the new config.
  const updateLlmClusterConfig = (patch: Partial<LlmClusterNamingConfig>) => {
    setLlmClusterConfig(current => {
      const next = { ...current, ...patch }
      llmClusterConfigRef.current = next
      return next
    })
  }

  const currentLlmClusterConfig = useCallback(() => buildLlmClusterConfig(llmClusterConfigRef.current), [])

  const resetClusterNameRequests = useCallback(() => {
    requestedClusterNameKeysRef.current.clear()
  }, [])

  useEffect(() => {
    resetClusterNameRequests()
  }, [displayColumnsByLabel, resetClusterNameRequests])

  return {
    llmSettingsOpen,
    setLlmSettingsOpen,
    llmClusterConfig,
    updateLlmClusterConfig,
    currentLlmClusterConfig,
    resetClusterNameRequests,
    requestedClusterNameKeysRef,
  }
}

interface VisibleClusterNamingParams {
  clusterLevels: GraphClusterLevel[]
  clusterViewEnabled: boolean
  currentClusterLevel: GraphClusterLevel | null | undefined
  currentLlmClusterConfig: () => LlmClusterNamingConfig | null
  displayColumnsByLabel: Record<string, string>
  normalizedGraphData: NormalizedGraphData
  visibleClusterPath: ClusterPathItem[]
  visibleGraphData: NormalizedGraphData
  requestedClusterNameKeysRef: RefObject<Set<string>>
  setGraphData: Dispatch<SetStateAction<GraphData>>
}

/**
 * Names the clusters currently on screen, once per (level, cluster, drill path).
 */
export function useVisibleClusterNaming({
  clusterLevels,
  clusterViewEnabled,
  currentClusterLevel,
  currentLlmClusterConfig,
  displayColumnsByLabel,
  normalizedGraphData,
  visibleClusterPath,
  visibleGraphData,
  requestedClusterNameKeysRef,
  setGraphData,
}: VisibleClusterNamingParams) {
  useEffect(() => {
    const llmConfig = currentLlmClusterConfig()
    if (!llmConfig || !clusterViewEnabled || !currentClusterLevel) return

    // Each visible cluster node names ITS OWN level in its id. On a plateau every parse agrees
    // with currentClusterLevel, so nothing changes there — but inside a zoom band the picture
    // holds TWO levels at once, and keying (or sampling members for) a level-0 cluster against
    // the coarser level would name it from the wrong membership under the wrong key.
    const visibleClusters = visibleGraphData.nodes
      .filter(isClusterNode)
      .map(node => parseClusterNodeId(node.id))
      .filter((parsed): parsed is { level: number; clusterId: number } => parsed !== null)
    if (visibleClusters.length === 0) return

    const requests: LlmClusterNameRequest[] = []
    const currentPathKey = visibleClusterPath.map(item => `${item.level}:${item.clusterId}`).join('/')

    visibleClusters.forEach(({ level, clusterId }) => {
      const key = `${level}:${clusterId}:${currentPathKey}`
      if (requestedClusterNameKeysRef.current.has(key)) return
      const membership = getClusterLevel(clusterLevels, level)?.membership
      if (!membership) return

      const labels = normalizedGraphData.nodes
        .filter((node, index) => (
          !isExpanderNode(node)
          && membership[index] === clusterId
          && nodeMatchesClusterPath(clusterLevels, index, visibleClusterPath)
        ))
        .map(node => getNodeClusterLabel(node, displayColumnsByLabel))
      const sampledLabels = sampleLabels(labels, llmConfig.sampleSize)
      if (sampledLabels.length === 0) return

      requests.push({
        key,
        clusterId,
        labels: sampledLabels,
      })
    })

    if (requests.length === 0) return
    const cappedRequests = requests.slice(0, 24)
    requests.forEach(request => {
      requestedClusterNameKeysRef.current.add(request.key)
    })
    console.info('Visible cluster naming started', {
      requested: requests.length,
      sent: cappedRequests.length,
      level: currentClusterLevel.level,
      path: currentPathKey || 'root',
      model: llmConfig.model,
      endpoint: llmConfig.endpoint,
    })

    invokeCommand<LlmClusterNameResult[]>('name_visible_clusters', {
      llmConfig,
      clusters: cappedRequests,
    })
      .then(results => {
        const namesByKey = new Map(
          results
            .filter(result => result.name)
            .map(result => [result.key, result.name as string]),
        )
        console.info('Visible cluster naming finished', {
          requested: cappedRequests.length,
          named: namesByKey.size,
          errors: results.filter(result => result.error).length,
        })
        if (namesByKey.size === 0) return

        // Results are keyed per LEVEL, so the write-back matches each level's own clusters
        // against its own keys — which is what lets a band's request batch (two levels at once)
        // land on both. A level with no matching name comes back by reference, untouched.
        setGraphData(current => ({
          ...current,
          clusterLevels: current.clusterLevels?.map(level => {
            let changed = false
            const clusters = level.clusters.map(cluster => {
              const name = namesByKey.get(`${level.level}:${cluster.clusterId}:${currentPathKey}`)
              if (!name || name === cluster.label) return cluster
              changed = true
              return { ...cluster, label: name }
            })
            return changed ? { ...level, clusters } : level
          }),
        }))
      })
      .catch(err => {
        console.error('Visible cluster naming failed', err)
      })
  }, [
    clusterLevels,
    clusterViewEnabled,
    currentClusterLevel,
    currentLlmClusterConfig,
    displayColumnsByLabel,
    normalizedGraphData,
    visibleClusterPath,
    visibleGraphData.nodes,
    requestedClusterNameKeysRef,
    setGraphData,
  ])
}
