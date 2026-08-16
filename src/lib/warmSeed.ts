// THE PICTURE THE INCOMING KERNEL STARTS FROM.
//
// A kernel built for a new graph starts every body on a global Halton lattice (core/init.ts): a
// deterministic, evenly spread, and completely UNRELATED arrangement. That is right for the first
// picture of a world and wrong for every other swap, because a node that is already on screen has a
// position the user is looking at. Measured on the clustered fixture before this existed: the frame
// after a swap teleported the average node 150 world units across a 404-unit picture.
//
// The seed below is what the kernel is warm-started with instead, and it has exactly two rules:
//
//   SURVIVOR -> its own drawn position, verbatim. Not its old resting position: the position it is
//   being PAINTED at right now, mid-ease and all, so the first frame after the swap is pixel-for-
//   pixel the last frame before it.
//
//   NEWBORN -> its parent's drawn position, offset onto a small ring. The offset is not decoration:
//   two bodies at EXACTLY the same coordinates are a permanent fixed point of this kernel — the
//   charge term computes `fx += dx * w` with dx === 0 and the link term `f * dx / r` likewise, so
//   both forces are exactly zero and coincident bodies never separate, however long the sim runs
//   (probe-verified). Children of one parent are therefore fanned around it at the golden angle,
//   which is the standard way to place n points on a ring without any two landing close together
//   and without a PRNG — the rank is taken from the child ids sorted, so the same swap always
//   produces the same picture.
//
// Anything else — a newborn whose parent is not on screen, a node the caller could not place — is
// simply OMITTED, which leaves the kernel's own Halton slot in charge. That is the honest fallback:
// a genuine enter has no continuity to preserve.

import type { MutablePosition } from './forceSeam.ts'

/**
 * Birth ring radius as a fraction of the link rest length, so it scales with whatever the view's
 * natural node spacing is: 6.0 world units in the data view (linkDistance 40), 22.5 in the schema
 * view (150). Small enough that a child is unmistakably born ON its parent, large enough that the
 * charge term has a real displacement to work with from the very first step.
 */
export const BIRTH_RING_FRACTION = 0.15

/** 2π/φ² — consecutive multiples never bunch up, for any number of children. */
export const GOLDEN_ANGLE = 2.399963229728653

export interface WarmSeedInput {
  /** Every node of the INCOMING picture, in any order. Nothing outside this list is seeded. */
  ids: readonly string[]
  /** Where each node of the OUTGOING picture is being drawn right now (survivors and parents). */
  drawnById: ReadonlyMap<string, MutablePosition>
  /** Newborn id -> the outgoing node it is born out of (graph/genealogy.resolveBirths). */
  parentById: ReadonlyMap<string, string>
  /** Birth ring radius in world units — BIRTH_RING_FRACTION × the view's linkDistance. */
  ring: number
}

/**
 * The seed plan: node id -> the world position the kernel should start that body at. Ids the plan
 * does not name keep their Halton slot.
 *
 * Positions are COPIED out of `drawnById`, never aliased: those are the live sigma attribute
 * objects, and they go on moving while the plan is in flight to the build effect.
 */
export function buildWarmSeed({ ids, drawnById, parentById, ring }: WarmSeedInput): Map<string, MutablePosition> {
  const seed = new Map<string, MutablePosition>()
  const childrenByParent = new Map<string, string[]>()
  const idSet = new Set(ids)

  for (const id of ids) {
    const drawn = drawnById.get(id)
    if (drawn) { seed.set(id, { x: drawn.x, y: drawn.y }); continue }
    const parentId = parentById.get(id)
    if (parentId === undefined || !drawnById.has(parentId)) continue
    const siblings = childrenByParent.get(parentId)
    if (siblings) siblings.push(id)
    else childrenByParent.set(parentId, [id])
  }

  for (const [parentId, siblings] of childrenByParent) {
    const parent = drawnById.get(parentId)
    if (!parent) continue
    // THE SINGLETON REFINEMENT: an only child of a parent that is NOT itself entering the kernel
    // (a dying cluster disc, a coarse band node) is placed exactly on it. The coincidence trap the
    // ring exists to defeat needs TWO kernel bodies on one point; the parent is not one here, so
    // the exact position is safe — and it is better than the ring, because the child then starts
    // precisely where the eye left the parent (and where the band's marriage lerp puts it at
    // p = 0). A surviving parent (e.g. an expander whose birth anchors at it) IS a kernel body, so
    // the singleton keeps its ring slot there.
    if (siblings.length === 1 && !idSet.has(parentId)) {
      seed.set(siblings[0], { x: parent.x, y: parent.y })
      continue
    }
    // Sorted by id, so the ring assignment depends on nothing but the two node sets — not on the
    // order the caller happened to iterate them in.
    siblings.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (let j = 0; j < siblings.length; j++) {
      const angle = j * GOLDEN_ANGLE
      seed.set(siblings[j], {
        x: parent.x + ring * Math.cos(angle),
        y: parent.y + ring * Math.sin(angle),
      })
    }
  }

  return seed
}
