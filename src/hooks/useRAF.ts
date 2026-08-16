import { useEffect } from 'react'
import { raf } from '../lib/rafLoop.ts'
import { useLatest } from './useLatest.ts'

/**
 * Lifecycle-bound registration on the app's single rAF store (lib/rafLoop.ts): the callback runs
 * once per frame under `id` while mounted and `enabled`, and deregisters on unmount/disable.
 *
 * - LATEST-FN: `fn` is read through a ref, so re-renders never re-register (the effect depends
 *   only on `id` and `enabled`). The registered wrapper always calls the newest render's closure.
 * - STRICTMODE-SAFE: the double-mount runs register → deregister → register; the store keys by id
 *   and replaces on re-add, so the net state is one registration either way.
 * - `id` must be stable and unique per consumer (React's useId is a good source). Changing it
 *   moves the registration atomically within one effect pass.
 *
 * SigmaGraphView deliberately does NOT use this hook: it registers and deregisters dynamically
 * (its frame parks itself by leaving the store). This hook is for consumers whose callback should
 * simply run for the whole mounted life.
 */
export function useRAF(id: string, fn: (dt: number, now: number) => void, enabled = true): void {
  const fnRef = useLatest(fn)
  useEffect(() => {
    if (!enabled) return
    raf.add((dt, now) => { fnRef.current(dt, now) }, { id })
    return () => { raf.remove(id) }
  }, [id, enabled, fnRef])
}
