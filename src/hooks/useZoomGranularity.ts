import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GraphClusterLevel } from '../types/graph.ts'
import {
  INITIAL_ZOOM_VIEW,
  altitudeFromCameraRatio,
  buildZoomLadder,
  resolveZoomView,
  sameZoomView,
  zoomViewRungKey,
} from '../lib/zoomLadder.ts'
import type { ZoomView } from '../lib/zoomLadder.ts'

interface ZoomGranularityParams {
  clusterLevels: GraphClusterLevel[]
  /** Off for the schema view, for a plain (unclustered) graph, and inside a drill. */
  enabled: boolean
  /** One wheel notch (the zoom multiply). THE single reactive value: the ladder derives its band
   *  geometry from it (buildZoomLadder { notch }), so scrubbing feel and the cluster rungs stay in
   *  lockstep — and it must match the captor's zoomingRatio for that lockstep to hold. */
  notch: number
}

/**
 * Camera zoom as cluster granularity: which view of the hierarchy the camera altitude says should
 * be on screen — a resting level (plateau), or a band where two adjacent levels crossfade.
 *
 * The current view lives in a REF, not in state. Camera moves arrive at pointer-event rates and
 * only a vanishing fraction of them mean anything — one React state write per VIEW CHANGE (a
 * plateau or band crossing), zero per camera event, is the whole point. The crossfade progress p
 * inside a band never touches React at all: it is a pure function of the camera ratio, computed
 * per frame inside GraphView. `zoomView` is therefore the only reactive output, and its base
 * plateau carries level `null` so App can keep calling the ordinary drill builder there (which
 * produces exactly the same graph as the coarsest ladder rung — see buildClusterLevelGraph) and a
 * dormant ladder changes nothing at all.
 *
 * There is no settle handshake any more. The old discrete ladder had to wait for the picture to
 * land before acting on an altitude (idle/pending phases, a watchdog, an onViewSettled prop chain
 * from the renderer's park branch) because a rung swap replayed the whole level. A band mounts
 * BOTH levels, so the only irreversible step left is the demotion back to a plateau — and
 * resolveZoomView already gates that on a resting reading. Everything else acts immediately.
 */
export function useZoomGranularity({ clusterLevels, enabled, notch }: ZoomGranularityParams) {
  const ladder = useMemo(
    () => buildZoomLadder(clusterLevels.map(level => level.level), { notch }),
    [clusterLevels, notch],
  )
  // Fewer than two rungs is nothing to zoom between.
  const active = enabled && ladder.levels.length >= 2

  const [zoomView, setZoomView] = useState<ZoomView>(INITIAL_ZOOM_VIEW)
  const viewRef = useRef<ZoomView>(INITIAL_ZOOM_VIEW)

  // A new hierarchy (or switching the ladder off) invalidates the view outright: the level numbers
  // and band edges it carries may not even exist any more.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    viewRef.current = INITIAL_ZOOM_VIEW
    setZoomView(INITIAL_ZOOM_VIEW)
  }, [ladder, active])
  /* eslint-enable react-hooks/set-state-in-effect */

  /**
   * Every camera move, animating readings included — a wheel notch's own 250ms zoom is exactly
   * what mounts a band mid-flight (the animation IS the crossfade). What an animating reading may
   * NOT do is demote a band to a plateau; resolveZoomView holds the band until a reading taken at
   * rest, which is guaranteed for the final `updated` event of any camera animation — originally
   * by the fork (Camera.animate nulled its frame before the final setState), now by our own
   * camera tween patch (GraphView's construction effect), which replicates that ordering
   * because this demotion gate depends on it.
   */
  const onCameraRatio = useCallback((ratio: number, animating: boolean) => {
    if (!active) return
    const prev = viewRef.current
    const next = resolveZoomView(ladder, altitudeFromCameraRatio(ratio), prev, !animating)
    if (sameZoomView(prev, next)) return
    viewRef.current = next
    if (import.meta.env.DEV) {
      console.debug('[useZoomGranularity] view', {
        from: zoomViewRungKey(prev),
        to: zoomViewRungKey(next),
        x: altitudeFromCameraRatio(ratio),
      })
    }
    setZoomView(next)
  }, [active, ladder])

  return { zoomView, onCameraRatio }
}
