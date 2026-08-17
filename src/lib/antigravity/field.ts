import type { DisclosureReader } from './disclosure.ts'
import type { ParentOrbit } from './orbit.ts'

// DISCLOSURE → KERNEL. The one place q stops being a number and becomes forces.
//
// This module writes nothing but the three per-node arrays @sage/force already reads —
// `collideMul`, `chargeMul` and `radial{parentIndex, angle}` — so antigravity mode needs ZERO
// kernel changes. Every effect the mode has on the picture is a consequence of those arrays:
//
//   collideMul[host]  = lerp(S_self, S_pack, q)   the host's exclusion disk GROWS as it discloses,
//                                                 which is what pushes the rest of the graph out of
//                                                 the way — and, because applyRadial computes its
//                                                 ring radius as collideRadius·collideMul[parent]·
//                                                 ring, it is ALSO what carries the children
//                                                 outward. One number, both jobs.
//   collideMul[child] = q(parent)                 a dormant child claims no space at all (radius 0,
//                                                 no collision, invisible), and grows into its own
//                                                 disk exactly as fast as the parent opens.
//   chargeMul[child]  = q(parent)                 the SOURCE multiplier: a dormant child repels
//                                                 nobody. It still FEELS the parent (applyCharge is
//                                                 asymmetric — i feels j's multiplier), which is
//                                                 what keeps the pre-spawned bodies from piling up
//                                                 on top of it.
//   chargeMul[host]   = 1 + kick                  the EXPEL: the wheel's charge burst, decaying.
//                                                 Asymmetric, so a shoving parent pushes everyone
//                                                 else away without recoiling itself.
//   radial[child]     = (host, seat angle)        the ring slot. applyRadial reads the parent's
//                                                 LIVE position, so the ring tracks a moving host.
//
// Everything not named by an orbit keeps the kernel's defaults (1 / 1 / no radial parent), which
// reduce byte-identically to the un-multiplied forms.
//
// DENSE ORDER IS THE CONTRACT THAT BREAKS PORTS. Every array here is in `buildIndex` order —
// LEXICAL SORT of the node ids, NOT graph insertion order (core/graph.ts:13, and the essay in
// lib/forceSeam.ts). This module never derives that order itself: the caller hands in `indexOf`
// from the live kernel, which is the only mapping that cannot drift.
//
// COMPOSITION. A body can be both a seat on its parent's ring and the host of its own, so the
// writes are MULTIPLICATIVE accumulations onto a 1-filled buffer rather than assignments. A child
// that is itself disclosing gets collideMul = q_parent · lerp(S_self, S_pack, q_child) — its own
// footprint, gated by how far its parent has opened — and the result does not depend on the order
// the orbits are visited in, which an assignment-based writer could not promise.

/**
 * S_self — the footprint of a COLLAPSED host, in collideRadius units.
 *
 * It is 1: a collapsed parent is a leaf-like body claiming one unit disk, which is exactly what it
 * looks like on screen while its children are hidden. The alternative — S_self = computeNodeS(host),
 * the host's whole packed subtree — was rejected: it would have every collapsed parent already
 * shouldering aside enough room for a disclosure nobody has asked for, so the frontier would be
 * blown apart before a single wheel event arrived, and committing would then move nothing.
 *
 * The v1 limitation this pins down: a host with ALREADY-COMMITTED descendants also collapses back
 * to 1, so its grandchildren's space is not reserved while it is shut. That only matters once
 * multi-level commitment is live (A2), and the fix is to make S_self the pack over the host's
 * committed sub-orbits rather than a constant — the same lerp, a different left endpoint.
 */
export const ANTIGRAVITY_SELF_S = 1

/** Kernel defaults for the radial halo. The ring lever is global — see orbit.minRingForOrbit. */
export const ANTIGRAVITY_RADIAL_STRENGTH_DEFAULT = 0.6
export const ANTIGRAVITY_RING_DEFAULT = 1.4

/**
 * The three arrays, shaped exactly as `ForceParams` wants them (`radial.parentIndex` is an
 * Int32Array, `angle` a Float32Array — the kernel's declared types, verified against
 * lib/sage/force/core/types.ts). `count` is how many slots are meaningful; the buffers are
 * grow-only, so they may be LONGER than that and the tail beyond `count` is stale.
 */
export interface AntigravityField {
  count: number
  collideMul: Float32Array
  chargeMul: Float32Array
  radial: {
    parentIndex: Int32Array
    angle: Float32Array
    strength: number
    ring: number
  }
}

export interface AntigravityFieldInput {
  /** Kernel body count — `kernel.count`. */
  count: number
  /** The kernel's own id → dense slot mapping. −1 for an id the kernel does not hold. */
  indexOf: (id: string) => number
  /** Every ring currently in the picture, hosts included. */
  orbits: readonly ParentOrbit[]
  /** Where each host's disclosure has got to. */
  state: DisclosureReader
  /** applyRadial pull strength. */
  strength?: number
  /** Ring radius multiple: radius = collideRadius · collideMul[host] · ring. */
  ring?: number
  /** Collapsed-host footprint. Defaults to ANTIGRAVITY_SELF_S — see the essay there. */
  selfS?: number
}

/** An empty field, ready to be grown into. */
export function createAntigravityField(): AntigravityField {
  return {
    count: 0,
    collideMul: new Float32Array(0),
    chargeMul: new Float32Array(0),
    radial: {
      parentIndex: new Int32Array(0),
      angle: new Float32Array(0),
      strength: ANTIGRAVITY_RADIAL_STRENGTH_DEFAULT,
      ring: ANTIGRAVITY_RING_DEFAULT,
    },
  }
}

/**
 * Write the whole field. Reuses `out`'s buffers when they are big enough (the steady-state case:
 * this runs every frame a disclosure is live and must not allocate), and grows them when they are
 * not. Returns `out` — or a fresh field when none is handed in.
 */
export function buildAntigravityField(input: AntigravityFieldInput, out?: AntigravityField): AntigravityField {
  const field = out ?? createAntigravityField()
  const { count, indexOf, orbits, state } = input
  grow(field, count)
  field.count = count
  field.radial.strength = input.strength ?? ANTIGRAVITY_RADIAL_STRENGTH_DEFAULT
  field.radial.ring = input.ring ?? ANTIGRAVITY_RING_DEFAULT
  const selfS = input.selfS ?? ANTIGRAVITY_SELF_S

  const { collideMul, chargeMul } = field
  const { parentIndex, angle } = field.radial
  collideMul.fill(1, 0, count)
  chargeMul.fill(1, 0, count)
  parentIndex.fill(-1, 0, count)
  angle.fill(0, 0, count)

  for (const orbit of orbits) {
    const host = indexOf(orbit.hostId)
    // A ring whose host is not in the kernel has nothing to orbit; its seats keep the defaults
    // rather than becoming free-floating bodies with a gate but no anchor.
    if (host < 0 || host >= count) continue
    const q = clamp01(state.q(orbit.hostId))
    collideMul[host] *= selfS + (orbit.hostS - selfS) * q
    chargeMul[host] *= 1 + Math.max(0, state.kick(orbit.hostId))
    for (const seat of orbit.seats) {
      const slot = indexOf(seat.id)
      if (slot < 0 || slot >= count) continue
      collideMul[slot] *= q
      chargeMul[slot] *= q
      parentIndex[slot] = host
      angle[slot] = seat.angle
    }
  }
  return field
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}

/**
 * Grow-only reallocation. The `radial` OBJECT identity is deliberately preserved — a caller hands
 * it to `ForceParams.radial` once — but the typed arrays inside it are replaced, as are collideMul
 * and chargeMul. A caller that has published those arrays into ForceParams must re-publish them
 * after a growth (the kernel re-reads `p.collideMul` and destructures `p.radial` every step, so
 * re-publishing is all it takes).
 */
function grow(field: AntigravityField, count: number): void {
  if (field.collideMul.length >= count) return
  field.collideMul = new Float32Array(count)
  field.chargeMul = new Float32Array(count)
  field.radial.parentIndex = new Int32Array(count)
  field.radial.angle = new Float32Array(count)
}
