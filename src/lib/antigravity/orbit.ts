// WHAT FITS ON A RING, AND WHAT DOESN'T.
//
// A committed parent fans its children onto an orbital ring around itself. Two questions follow
// immediately and this module answers both: how much SPACE does each body claim (so the ring can be
// sized and the collision radii set), and what happens when a parent has more children than a ring
// can legibly hold (so the picture degrades into something readable instead of a smear).
//
// SIZE — `computeNodeS`. The area-packing recurrence, ported in SHAPE from unstoppable's gravity
// compiler (packages/force/src/gravity/compile.ts, `packSizes`):
//   S_leaf = 1,  S_parent = sqrt(Σ_children S_child²) · pad
// Squares add because AREA is what has to fit; the sqrt turns the packed area back into a radius;
// pad (1.4) is the gap. The one deliberate divergence from the port: the depth cap here counts
// levels BELOW the node rather than depth from a root, which makes S a node-local pure function —
// the same subtree gets the same size no matter which query reached it first. (The compiler's
// root-relative cap is order-dependent in exactly the way a memo makes visible; it gets away with
// it because it always walks from roots, and this module cannot promise that.)
//
// CAPACITY — a ring has a legibility budget, not a geometric one. Nine is the default; the ceiling
// is fourteen, past which even perfectly packed slots are too fine to aim at. What overflows does
// NOT vanish: it goes behind a synthetic remainder body ("+N more") that claims exactly the space
// its contents would have claimed, and pushing THAT pages to the next batch. So the ring never
// lies about how much is in there, and there is always a way through.
//
// THE `__more__:` ID CONTRACT (mirrors `__cluster__:`/`__expand__:` in graph/clusters.ts):
//
//   `__more__:{parentId}:{page}`   built by getMoreNodeId, parsed by parseMoreNodeId
//
// `parentId` may itself contain colons (`__cluster__:1:3`, `{tableId}:{rowid}`), so the page is
// everything after the LAST colon — the same decode rule parseExpanderNodeId uses. The chain is
// FLAT, never nested: page 2's remainder is `__more__:X:2`, not a `__more__:` of a `__more__:`.
// It lives here rather than in graph/clusters.ts on purpose — clusters.ts is byte-protected by its
// tests, and a contract nobody outside antigravity mode can produce or consume yet has no business
// in the shared vocabulary. Consolidating the three parsers into clusters.ts is a later, separate
// change, flagged here so it is not forgotten.

export const MORE_PREFIX = '__more__:'

/** Default area-packing gap. Same value as the gravity compiler's `pack.pad`. */
export const ORBIT_PAD_DEFAULT = 1.4
/** How many levels below a node contribute to its packed size. */
export const ORBIT_DEPTH_DEFAULT = 3
/** Seats on one ring before the remainder takes over. */
export const ORBIT_CAPACITY_DEFAULT = 9
/** Past this a ring is unaimable however well it packs. */
export const ORBIT_CAPACITY_CEILING = 14
/** Below two, a page could never seat a real child AND a remainder — the chain would not advance. */
export const ORBIT_CAPACITY_FLOOR = 2

export function getMoreNodeId(parentId: string, page: number): string {
  return `${MORE_PREFIX}${parentId}:${page}`
}

export function parseMoreNodeId(nodeId: string): { parentId: string; page: number } | null {
  const match = /^__more__:(.+):(\d+)$/.exec(nodeId)
  if (!match) return null
  return { parentId: match[1], page: Number(match[2]) }
}

export function isMoreNode(nodeId: string): boolean {
  return parseMoreNodeId(nodeId) !== null
}

/**
 * The body a ring hangs off, and which page of its parent's ranking that ring shows. A real node
 * hosts page 0 of its own children; `__more__:X:2` hosts page 2 of X's.
 */
export function resolveOrbitHost(nodeId: string): { parentId: string; page: number } {
  return parseMoreNodeId(nodeId) ?? { parentId: nodeId, page: 0 }
}

export interface NodeSizeOptions {
  /** Area-packing gap. */
  pad?: number
  /** Levels below a node that contribute to its size. 0 ⇒ every node is a leaf. */
  depth?: number
}

/**
 * A memoized `sizeOf`, for callers that size a few nodes out of a large hierarchy and should not
 * walk all of it. Pure, memoized per (id, remaining budget), and terminating on a malformed/cyclic
 * hierarchy because the depth budget only ever decreases.
 */
export function createNodeSizer(
  childrenOf: (id: string) => readonly string[],
  options?: NodeSizeOptions,
): (id: string) => number {
  const pad = options?.pad ?? ORBIT_PAD_DEFAULT
  const depth = Math.max(0, Math.floor(options?.depth ?? ORBIT_DEPTH_DEFAULT))
  // One memo per remaining-depth budget: S(x, k) is a pure function of both, so keying on both is
  // what makes the result independent of the order the ids are asked for.
  const memo: Array<Map<string, number>> = []
  for (let k = 0; k <= depth; k++) memo.push(new Map())

  const sized = (id: string, budget: number): number => {
    if (budget <= 0) return 1
    const cached = memo[budget].get(id)
    if (cached !== undefined) return cached
    const children = childrenOf(id)
    if (children.length === 0) {
      memo[budget].set(id, 1)
      return 1
    }
    let sum = 0
    for (const child of children) {
      const s = sized(child, budget - 1)
      sum += s * s
    }
    const size = Math.sqrt(sum) * pad
    memo[budget].set(id, size)
    return size
  }

  return (id: string) => sized(id, depth)
}

/** Packed world size per id, bottom-up over the containment tree. The eager form of the sizer. */
export function computeNodeS(
  ids: Iterable<string>,
  childrenOf: (id: string) => readonly string[],
  options?: NodeSizeOptions,
): Map<string, number> {
  const sizeOf = createNodeSizer(childrenOf, options)
  const out = new Map<string, number>()
  for (const id of ids) out.set(id, sizeOf(id))
  return out
}

/** Pack a set of already-sized bodies into one footprint: the same recurrence, one level. */
export function packSize(sizes: Iterable<number>, pad = ORBIT_PAD_DEFAULT): number {
  let sum = 0
  let any = false
  for (const s of sizes) { sum += s * s; any = true }
  return any ? Math.sqrt(sum) * pad : 1   // nothing to pack ⇒ a leaf's own unit disk
}

export interface CapacityLevers {
  /** Global seats per ring. */
  capacity?: number
  /**
   * Per-TYPE overrides, keyed by the node's `label` — the existing type vocabulary that
   * graph/clusters.ts already stamps ('Cluster' at the coarsest level, `Cluster L{n}` below it,
   * a table name for a real node).
   */
  byType?: Readonly<Record<string, number>>
}

/** Seats for one host, clamped to [floor, ceiling] however the levers are set. */
export function orbitCapacity(type: string | undefined, levers?: CapacityLevers): number {
  const override = type !== undefined ? levers?.byType?.[type] : undefined
  const raw = override ?? levers?.capacity ?? ORBIT_CAPACITY_DEFAULT
  return Math.min(ORBIT_CAPACITY_CEILING, Math.max(ORBIT_CAPACITY_FLOOR, Math.floor(raw)))
}

export type OrbitRank = 'size' | 'degree'

export interface RankOptions {
  rank?: OrbitRank
  sizeOf: (id: string) => number
  degreeOf?: (id: string) => number
}

/**
 * Which children get a seat, most deserving first. The tie-break is the ID, and the ranking reads
 * NOTHING about the viewport — a child must not change ring position because the camera moved, or
 * the same graph would show two different pictures at two zoom levels.
 */
export function rankChildren(children: readonly string[], options: RankOptions): string[] {
  const { rank = 'size', sizeOf, degreeOf } = options
  const weight = rank === 'degree' && degreeOf ? degreeOf : sizeOf
  return [...children].sort((a, b) => {
    const wa = weight(a), wb = weight(b)
    if (wa !== wb) return wb - wa
    return a < b ? -1 : a > b ? 1 : 0
  })
}

export interface OrbitSeat {
  id: string
  /** Packed size of this body — its collision disk in `collideRadius` units. */
  nodeS: number
  /** Slot angle in radians, [0, 2π). */
  angle: number
  /** True for the synthetic "+N more" body. */
  isRemainder: boolean
}

export interface ParentOrbit {
  /** The body the ring hangs off: the parent for page 0, the page's remainder node above that. */
  hostId: string
  /** The real parent whose children this ring pages through. */
  parentId: string
  page: number
  /** Seated bodies in ranking order; the remainder, when there is one, is always LAST. */
  seats: OrbitSeat[]
  /** The synthetic body's id, or null when this page is the last one. */
  remainderId: string | null
  /** How many children are behind the remainder. */
  remainderCount: number
  /** The host's packed footprint once fully committed — collideMul[host] at q = 1. */
  hostS: number
  /** Where this page starts in the ranking. */
  offset: number
}

export interface ParentOrbitInput {
  parentId: string
  /** The parent's children, ALREADY ranked (rankChildren). */
  ranking: readonly string[]
  sizeOf: (id: string) => number
  capacity?: number
  pad?: number
  page?: number
}

/**
 * One page of one parent's ring.
 *
 * Page 0 seats the first C children — unless there are more than C, in which case it seats C−1 and
 * the last slot goes to `__more__:{parent}:1`. Page p ≥ 1 is that remainder's own ring: the next
 * C−1 of the SAME ranking plus a fresh remainder, or all that is left when it fits. Every page
 * therefore consumes at least one real child, so the chain always terminates.
 *
 * DERIVED-SIZE PACK: the remainder's size is the pack of everything behind it, so it claims exactly
 * the room its contents would have claimed. A ring with one big remainder and two small children
 * is honest about the shape of what is hidden, which is what makes "+N more" a place rather than a
 * button.
 */
export function buildParentOrbit(input: ParentOrbitInput): ParentOrbit {
  const { parentId, ranking, sizeOf } = input
  const pad = input.pad ?? ORBIT_PAD_DEFAULT
  const capacity = Math.min(ORBIT_CAPACITY_CEILING, Math.max(ORBIT_CAPACITY_FLOOR, Math.floor(input.capacity ?? ORBIT_CAPACITY_DEFAULT)))
  const page = Math.max(0, Math.floor(input.page ?? 0))
  const hostId = page === 0 ? parentId : getMoreNodeId(parentId, page)
  const offset = Math.min(ranking.length, page * (capacity - 1))
  const remaining = ranking.length - offset
  const overflows = remaining > capacity
  const seatCount = overflows ? capacity - 1 : remaining

  const seats: OrbitSeat[] = []
  for (let i = 0; i < seatCount; i++) {
    const id = ranking[offset + i]
    seats.push({ id, nodeS: sizeOf(id), angle: 0, isRemainder: false })
  }

  let remainderId: string | null = null
  let remainderCount = 0
  if (overflows) {
    remainderCount = remaining - seatCount
    remainderId = getMoreNodeId(parentId, page + 1)
    const hidden: number[] = []
    for (let i = offset + seatCount; i < ranking.length; i++) hidden.push(sizeOf(ranking[i]))
    seats.push({ id: remainderId, nodeS: packSize(hidden, pad), angle: 0, isRemainder: true })
  }

  writeSeatAngles(seats)
  return {
    hostId,
    parentId,
    page,
    seats,
    remainderId,
    remainderCount,
    hostS: packSize(seats.map(seat => seat.nodeS), pad),
    offset,
  }
}

/**
 * SIZE-PROPORTIONAL ANGLES:  θ_i = 2π·(Σ_{j<i} S_j + S_i/2) / Σ S_j
 *
 * Each body gets an arc proportional to its own size and sits in the MIDDLE of it, which is the
 * only spacing under which a ring of wildly different bodies has an even visual pitch. Uniform
 * ordinal angles (the kernel's documented default) put a huge remainder shoulder-to-shoulder with
 * a leaf and leave a hole on the other side.
 */
function writeSeatAngles(seats: OrbitSeat[]): void {
  let total = 0
  for (const seat of seats) total += seat.nodeS
  if (!(total > 0)) {
    for (let i = 0; i < seats.length; i++) seats[i].angle = seats.length ? (2 * Math.PI * i) / seats.length : 0
    return
  }
  let running = 0
  for (const seat of seats) {
    seat.angle = (2 * Math.PI * (running + seat.nodeS / 2)) / total
    running += seat.nodeS
  }
}

/**
 * The lower bound on `ring`: a child's disk must clear its parent's.
 *   ring ≥ 1 + S_child / S_parent
 * (ring radius = collideRadius·S_parent·ring; the two disks are collideRadius·S_parent and
 * collideRadius·S_child, so they separate exactly at this ring.)
 */
export function minRingForChild(sChild: number, sParent: number): number {
  return sParent > 0 ? 1 + sChild / sParent : Infinity
}

/**
 * The PITCH bound for N equal children:  pad·ring·sqrt(N)·sin(π/N) ≥ 1.
 * Returned as the margin (≥ 1 ⇒ neighbours clear each other), because a number says how close to
 * the edge a capacity choice is and a boolean does not. N < 2 has no neighbours ⇒ Infinity.
 */
export function ringPitchMargin(pad: number, ring: number, n: number): number {
  if (n < 2) return Infinity
  return pad * ring * Math.sqrt(n) * Math.sin(Math.PI / n)
}

/**
 * The smallest `ring` at which a REAL orbit clears itself — both bounds, against its actual mixed
 * sizes and proportional angles: every seat clears the HOST disk, and every adjacent pair clears
 * each OTHER (chord ≥ sum of radii). Both constraints are linear in `ring`, so the maximum over
 * them is exact rather than a search.
 *
 * A number rather than a boolean, because the number is the finding. With pad = 1.4 the answer is
 * ~1.24 for nine evenly-sized children but ~1.7 for a single child and ~1.6 for a ring dominated by
 * a fat remainder — i.e. the small and the lopsided cases need a WIDER ring than the even ones, and
 * a single global `ring` lever (which is all ForceParams.radial has) cannot satisfy every parent at
 * once. Callers pick the ring; this says what it costs.
 */
export function minRingForOrbit(orbit: ParentOrbit): number {
  const { seats, hostS } = orbit
  if (seats.length === 0 || !(hostS > 0)) return 0
  let ring = 0
  for (const seat of seats) ring = Math.max(ring, minRingForChild(seat.nodeS, hostS))
  if (seats.length < 2) return ring
  for (let i = 0; i < seats.length; i++) {
    const a = seats[i], b = seats[(i + 1) % seats.length]
    let delta = b.angle - a.angle
    if (delta <= 0) delta += 2 * Math.PI
    const chordPerRing = 2 * hostS * Math.sin(delta / 2)
    if (chordPerRing > 0) ring = Math.max(ring, (a.nodeS + b.nodeS) / chordPerRing)
  }
  return ring
}

/** Does this orbit clear itself at this ring? The predicate form of minRingForOrbit. */
export function orbitClears(orbit: ParentOrbit, ring: number): boolean {
  return ring >= minRingForOrbit(orbit)
}
