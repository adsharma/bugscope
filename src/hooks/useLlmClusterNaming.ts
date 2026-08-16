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
import { isClusterNode, isExpanderNode, nodeMatchesClusterPath } from '../graph/clusters.ts'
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

    const visibleClusterIds = visibleGraphData.nodes
      .filter(isClusterNode)
      .map(node => node.community)
      .filter((clusterId): clusterId is number => clusterId !== undefined)
    if (visibleClusterIds.length === 0) return

    const requests: LlmClusterNameRequest[] = []
    const currentPathKey = visibleClusterPath.map(item => `${item.level}:${item.clusterId}`).join('/')

    visibleClusterIds.forEach(clusterId => {
      const key = `${currentClusterLevel.level}:${clusterId}:${currentPathKey}`
      if (requestedClusterNameKeysRef.current.has(key)) return

      const labels = normalizedGraphData.nodes
        .filter((node, index) => (
          !isExpanderNode(node)
          && currentClusterLevel.membership[index] === clusterId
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

        setGraphData(current => ({
          ...current,
          clusterLevels: current.clusterLevels?.map(level => (
            level.level !== currentClusterLevel.level
              ? level
              : {
                  ...level,
                  clusters: level.clusters.map(cluster => {
                    const key = `${level.level}:${cluster.clusterId}:${currentPathKey}`
                    const name = namesByKey.get(key)
                    return name ? { ...cluster, label: name } : cluster
                  }),
                }
          )),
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
