import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GraphClusterLevel } from '../types/graph.ts'
import {
  INITIAL_LADDER_STATE,
  LADDER_PENDING_TIMEOUT_MS,
  altitudeFromCameraRatio,
  buildZoomLadder,
  stepLadder,
} from '../lib/zoomLadder.ts'
import type { LadderState } from '../lib/zoomLadder.ts'

interface ZoomGranularityParams {
  clusterLevels: GraphClusterLevel[]
  /** Off for the schema view, for a plain (unclustered) graph, and inside a drill. */
  enabled: boolean
}

/**
 * Camera zoom as cluster granularity: which cluster level the view should be showing right now.
 *
 * The machine lives in a REF, not in state. Camera moves arrive at pointer-event rates and only a
 * vanishing fraction of them mean anything — one React state write per RUNG CHANGE, zero per camera
 * event, is the whole point. `zoomLevel` is therefore the only reactive output, and it is `null`
 * on the base rung so App can keep calling the ordinary drill builder there (which produces exactly
 * the same graph as the coarsest ladder rung — see buildClusterLevelGraph) and a dormant ladder
 * changes nothing at all.
 */
export function useZoomGranularity({ clusterLevels, enabled }: ZoomGranularityParams) {
  const ladder = useMemo(() => buildZoomLadder(clusterLevels.map(level => level.level)), [clusterLevels])
  // Fewer than two rungs is nothing to zoom between.
  const active = enabled && ladder.levels.length >= 2

  const [level, setLevel] = useState<number | null>(null)
  const stateRef = useRef<LadderState>(INITIAL_LADDER_STATE)
  const pendingTimerRef = useRef(0)

  // A new hierarchy (or switching the ladder off) invalidates the rung outright: the level numbers
  // it indexes may not even exist any more.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    stateRef.current = INITIAL_LADDER_STATE
    window.clearTimeout(pendingTimerRef.current)
    pendingTimerRef.current = 0
    setLevel(null)
  }, [ladder, active])
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => () => { window.clearTimeout(pendingTimerRef.current) }, [])

  const publish = useCallback((next: LadderState) => {
    const prev = stateRef.current
    stateRef.current = next
    if (next.index === prev.index) return

    window.clearTimeout(pendingTimerRef.current)
    pendingTimerRef.current = 0
    if (next.phase === 'pending') {
      // The watchdog. 'pending' is released by the view telling us it landed; a kernel that never
      // cools (or a settle we somehow miss) would otherwise freeze the ladder there forever.
      pendingTimerRef.current = window.setTimeout(() => {
        pendingTimerRef.current = 0
        if (stateRef.current.phase === 'pending') {
          stateRef.current = { ...stateRef.current, phase: 'idle' }
        }
      }, LADDER_PENDING_TIMEOUT_MS)
    }

    if (import.meta.env.DEV) {
      console.debug('[useZoomGranularity] rung', {
        from: prev.index,
        to: next.index,
        level: ladder.levels[next.index],
        x: next.x,
      })
    }
    setLevel(next.index === 0 ? null : ladder.levels[next.index])
  }, [ladder])

  /**
   * Every camera move. Animating readings are dropped ENTIRELY — not even recorded — which is
   * load-bearing: `state.x` has to mean "the altitude the camera last came to REST at", and a zoom
   * animation's intermediate ratios are not that. The fork's camera only reports isAnimated() false
   * on an animation's final event, so one wheel notch yields exactly one reading.
   */
  const onCameraRatio = useCallback((ratio: number, animating: boolean) => {
    if (!active || animating) return
    publish(stepLadder(ladder, stateRef.current, { type: 'altitude', x: altitudeFromCameraRatio(ratio) }))
  }, [active, ladder, publish])

  const onViewSettled = useCallback(() => {
    if (!active) return
    publish(stepLadder(ladder, stateRef.current, { type: 'settled' }))
  }, [active, ladder, publish])

  return { zoomLevel: level, onCameraRatio, onViewSettled }
}
