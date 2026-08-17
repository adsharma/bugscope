// WHAT KIND OF SWAP IS THIS? Every structural change to the displayed graph arrives at
// GraphView as the same event — a new graph object — but they are not the same event to the
// eye, and they want different treatment from the kernel and the camera. This module is that
// classification, kept pure so the policy table is a table and not a pile of conditions inside a
// layout effect.
//
// THE FOUR KINDS, and what makes them different:
//   fresh        A different WORLD: a new database, a new query, a search result explored. Nothing
//                on screen means anything in the incoming picture, so there is nothing to preserve
//                — cold Halton start, full energy, hard re-pin of the frame, camera re-fit.
//   drill        The same world seen down a different PATH: a cluster opened, a breadcrumb clicked.
//                The user asked to be taken somewhere, so the camera follows (fit armed).
//   morph        The same world at a different RUNG of the zoom ladder — a plateau showing a
//                different level, a band (two levels crossfading) mounting or unmounting, or one
//                band chaining into the next. The camera is the INPUT to this swap, so re-fitting
//                it would move the rung, which would swap again — the fit must stay disarmed or
//                the ladder never terminates. (Inside a band the presence value is ALSO a pure
//                function of the camera ratio, which is the same rule one level down: nothing a
//                morph does may write the camera.)
//   incremental  The same picture, edited: an expansion revealing nodes, or an in-place data edit
//                such as the LLM writing cluster names back onto the same node set. Most of the
//                picture is literally unchanged and must not move at all.
//
// WHY EVERY NON-FRESH KIND PRESERVES THE FRAME. Before warm-starting, the incoming picture began at
// a Halton lattice whose scale had nothing to do with the outgoing one, so the frame had to be
// re-pinned hard to make it visible at all. With the warm seed the incoming picture STARTS at the
// outgoing coordinates, so a hard re-pin is a gratuitous scale jump — the grow-only rule plus the
// settle ease carry the frame to the new extent continuously instead.

export type SwapClass = 'fresh' | 'drill' | 'morph' | 'incremental'

/**
 * The identity of a picture, split into the four things that can change independently.
 *
 * `world` and `expansion` are COUNTERS, not payload identities: they are bumped by the loads that
 * produce a genuinely new graph (world) and by an expansion (expansion), which is what lets an
 * in-place rewrite of the same node set — LLM cluster naming — be recognised for what it is instead
 * of looking exactly like a fresh load.
 */
export interface PictureKey {
  world: number
  expansion: number
  path: string
  /** The zoom ladder's view identity (lib/zoomLadder.ts zoomViewRungKey): null for the base
   *  plateau, `L{n}` for a plateau, `B{from}:{to}` for a band. Plateau <-> band and band <-> band
   *  crossings are rung changes like any other — the classification does not care which shape the
   *  rung string takes, only whether it moved. */
  rung: string | null
  /**
   * ANTIGRAVITY's spawn counter, bumped once per batch of committed hosts (0 out of mode, and 0
   * forever if nobody ever commits anything).
   *
   * It is a COUNTER for the same reason `world` and `expansion` are: a spawn rewrites the node set of
   * the same picture at the same path and the same rung, so payload identity cannot tell it from an
   * in-place edit. And it is deliberately ranked BELOW the expansion counter and ABOVE the path, so a
   * spawn classifies as `incremental` — which is exactly the policy a spawn wants (warm seed, alpha
   * scaled by the birth fraction, frame preserved, NO re-fit): the newborn ring is a handful of bodies
   * appearing around a parent the user is looking at, and the camera must not move for it.
   */
  disclosure: number
}

export interface SwapPolicy {
  /** Seed the incoming kernel from the picture on screen (survivors verbatim, newborns at parent). */
  warmSeed: boolean
  /** Initial kernel energy. 1 is a cold layout; a warm start needs only enough to relax the seams. */
  alpha: number
  /** Keep the pinned normalization frame instead of hard-resetting it to the incoming extent. */
  preserveFrame: boolean
  /** Re-arm the auto-fit, so the camera animates home when this picture first settles. */
  armFit: boolean
}

/**
 * Which kind of swap `prev -> next` is. FIRST MATCH WINS, coarsest change first: a new world is a
 * fresh start whatever else moved with it, and an expansion outranks the path/rung rewrites it
 * triggers (an expansion may legitimately move the drill path underneath itself).
 *
 * Two identical keys are `incremental`, not "no swap": the caller only asks when the graph object
 * really did change, and a changed graph under an unchanged key is exactly the in-place edit case.
 */
export function classifySwap(prev: PictureKey | null, next: PictureKey): SwapClass {
  if (!prev) return 'fresh'
  if (prev.world !== next.world) return 'fresh'
  if (prev.expansion !== next.expansion) return 'incremental'
  if (prev.disclosure !== next.disclosure) return 'incremental'
  if (prev.path !== next.path) return 'drill'
  if (prev.rung !== next.rung) return 'morph'
  return 'incremental'
}

/** Energy floor and ceiling for an incremental swap — see swapPolicy. */
export const INCREMENTAL_ALPHA_MIN = 0.1
export const INCREMENTAL_ALPHA_MAX = 0.4

/** Morph energy when the swap introduces kernel births (children fanning out of a parent)… */
export const MORPH_BIRTH_ALPHA = 0.3
/** …and when every kernel body is a survivor (e.g. mounting a band from its fine plateau: the
 *  bodies are the same nodes at the same coordinates, and stirring a settled picture the user is
 *  merely scrubbing over would make the hold state drift). */
export const MORPH_SURVIVOR_ALPHA = 0.1

/**
 * What the swap is allowed to do to the kernel, the frame and the camera.
 *
 * `birthFraction` is the share of the incoming KERNEL that is NEWBORN (0..1) — bodies the picture
 * on screen was not drawing. The incremental branch scales with it: an expansion that adds two
 * nodes to fifty needs barely any energy to absorb them, while one that doubles the graph needs
 * enough to open up real space. The clamp keeps both ends honest — never zero (the seams would
 * never relax) and never so hot that the surviving picture, which the user is looking at,
 * reshuffles underneath them. The morph branch reads it as a boolean: births need room to fan out
 * (0.3), a pure-survivor morph must barely stir (0.1).
 */
export function swapPolicy(kind: SwapClass, birthFraction: number): SwapPolicy {
  switch (kind) {
    case 'fresh':
      return { warmSeed: false, alpha: 1, preserveFrame: false, armFit: true }
    case 'drill':
      return { warmSeed: true, alpha: 0.3, preserveFrame: true, armFit: true }
    case 'morph':
      return {
        warmSeed: true,
        alpha: birthFraction > 0 ? MORPH_BIRTH_ALPHA : MORPH_SURVIVOR_ALPHA,
        preserveFrame: true,
        armFit: false,
      }
    case 'incremental':
      return {
        warmSeed: true,
        alpha: Math.min(INCREMENTAL_ALPHA_MAX, Math.max(INCREMENTAL_ALPHA_MIN, INCREMENTAL_ALPHA_MIN + birthFraction)),
        preserveFrame: true,
        armFit: false,
      }
  }
}
