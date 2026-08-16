import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

/**
 * Mirrors a value into a ref so callbacks that are registered once — renderer callbacks,
 * event listeners, timers — can read the current value without being re-registered.
 *
 * The mirror is written from an effect, so it lands *after* the commit that produced the
 * value. Do not use this where a caller has to observe the new value synchronously
 * within the same event: `customQueryRef` (read by the query debounce timer) and
 * `llmClusterConfigRef` (read by the very next fetch) are written inline for exactly
 * that reason and must stay that way.
 */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value)

  useEffect(() => {
    ref.current = value
  }, [value])

  return ref
}
