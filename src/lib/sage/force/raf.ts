// Vendored from unstoppable@996723a — packages/force/src/raf.ts — verbatim
// RafHandle — the animation-loop seam. The sim never calls requestAnimationFrame
// itself and never reaches for a host store; useForce takes a handle and the host
// supplies one.
//
// Deliberately declared HERE rather than shared with @sage/field: the two packages
// have zero import edges between them, which is the whole point of the cut. This is
// four lines of structure — duplicating it is cheaper than coupling the sim to the
// stage, and any object satisfying one satisfies the other.
//
// Structural, not nominal: space-client's `useRAF()` pinia store satisfies this
// shape as-is, so callers pass it straight through with no adapter.
export interface RafHandle {
  /** Register a per-frame callback under a stable id. */
  add(fn: () => void, opts: { id: string }): void;
  /** Deregister by id. Must be safe to call for an id that isn't registered. */
  remove(id: string): void;
}
