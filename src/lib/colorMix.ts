// Colour interpolation for the transition's two colour channels (edges in T7, nodes in T8).
//
// WHY IT QUANTIZES. Sigma converts every colour STRING it is handed into a packed float, memoized
// in a module-level `FLOAT_COLOR_CACHE` keyed by that string (utils/colors.ts:213). The cache is
// never pruned. A continuous EMA would therefore hand it a new key on every frame of every
// transition and leak an entry per frame, forever. Rounding the mix to a fixed number of steps
// caps it instead: for any pair of endpoints there are at most COLOR_MIX_STEPS + 1 distinct
// strings, and the transition reuses them.
//
// 16 steps is chosen against the eye, not the cache: over a ~22-frame transition it is finer than
// one step per frame at the start (where an EMA moves fastest) and the banding at the tail is
// below the threshold of a colour difference anyone can see.

/** Mix steps. The mix weight is rounded to a multiple of 1/16 ⇒ at most 17 distinct values. */
export const COLOR_MIX_STEPS = 16

/** Round a 0..1 mix weight onto the quantization grid, clamping anything outside it. */
export function quantizeMix(t: number): number {
  if (!(t > 0)) return 0                      // also catches NaN
  if (t >= 1) return 1
  return Math.round(t * COLOR_MIX_STEPS) / COLOR_MIX_STEPS
}

/** What `parseHex` answers for anything it cannot read. A packed 0xRRGGBB is always >= 0. */
const UNPARSEABLE = -1

/** `#rgb` / `#rrggbb`, case-insensitive, packed into one 0xRRGGBB integer. `UNPARSEABLE` for
 *  anything else — including named and rgba() colours, which this app never produces for a node or
 *  edge. Returns a NUMBER rather than an {r,g,b} record on purpose: this is called from the
 *  per-frame colour passes, and an object per call per node is exactly the kind of allocation the
 *  frame cannot afford. */
function parseHex(color: string): number {
  const value = color.trim()
  if (value.charCodeAt(0) !== 35) return UNPARSEABLE                // '#'
  if (value.length === 4) {
    const r = Number.parseInt(value[1], 16)
    const g = Number.parseInt(value[2], 16)
    const b = Number.parseInt(value[3], 16)
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return UNPARSEABLE
    return ((r * 17) << 16) | ((g * 17) << 8) | (b * 17)            // 0xf -> 0xff
  }
  if (value.length === 7) {
    const n = Number.parseInt(value.slice(1), 16)
    if (Number.isNaN(n)) return UNPARSEABLE
    return n & 0xffffff
  }
  return UNPARSEABLE
}

function toHex(r: number, g: number, b: number): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`
}

/**
 * `from` at t=0, `to` at t=1, quantized in between, always emitted as `#rrggbb`.
 *
 * Straight sRGB interpolation, which is what "fade toward the background" means here: both colour
 * channels this serves are fades to or from the stage colour, and a perceptual space would only
 * change how they get there, not where.
 *
 * An unparseable endpoint degrades to the other one rather than throwing — a colour is decoration,
 * and a transition must never be able to take the render path down.
 */
export function mixHex(from: string, to: string, t: number): string {
  const a = parseHex(from)
  const b = parseHex(to)
  if (a === UNPARSEABLE) return b === UNPARSEABLE ? to : toHex((b >> 16) & 0xff, (b >> 8) & 0xff, b & 0xff)
  if (b === UNPARSEABLE) return toHex((a >> 16) & 0xff, (a >> 8) & 0xff, a & 0xff)
  const q = quantizeMix(t)
  const ar = (a >> 16) & 0xff, ag = (a >> 8) & 0xff, ab = a & 0xff
  const br = (b >> 16) & 0xff, bg = (b >> 8) & 0xff, bb = b & 0xff
  return toHex(
    Math.round(ar + (br - ar) * q),
    Math.round(ag + (bg - ag) * q),
    Math.round(ab + (bb - ab) * q),
  )
}

/**
 * A BOUNDED MEMO over `mixHex`, for the per-frame colour passes.
 *
 * WHY (the hot-path diet, T4). `applyColorFrame` and `applyBandEdgeFrame` call `mixHex` once per
 * faded item per frame — at the "thicc" fixture that is up to 43,000 calls, each of them parsing
 * two hex strings and BUILDING a new one, on any frame where the quantized bucket moved. But the
 * quantization already guarantees the answer comes from a set of at most `COLOR_MIX_STEPS + 1`
 * values per endpoint pair, and the endpoint pairs come from a palette: the whole reachable
 * answer set is (palette size) x 17 strings, computed once and then looked up.
 *
 * NO KEY STRINGS. A `${from}|${to}|${q}` cache key would allocate per call and defeat the point,
 * so the memo is a two-level Map into a 17-slot array indexed by the bucket. Three lookups and an
 * array index, no allocation on a hit.
 *
 * LIFETIME. Bounded by construction but not self-pruning, so the owner holds one per band/transition
 * and drops it with the plan — `clear()` is there for a reuse that outlives its palette.
 */
export interface MixHexCache {
  /** Deliberately a closure, not a method: callers hoist it out of their loop as a bare function
   *  reference (`const mixOf = cache ? cache.mix : mixHex`), so it must never depend on `this` —
   *  binding it per frame would put an allocation back into the frame this exists to de-allocate. */
  mix(from: string, to: string, t: number): string
  clear(): void
  /** How many distinct (from, to) pairs are held — the bound, observable for tests. */
  readonly pairs: number
}

export function createMixHexCache(): MixHexCache {
  const byFrom = new Map<string, Map<string, (string | undefined)[]>>()
  let pairs = 0
  return {
    mix(from, to, t) {
      const q = quantizeMix(t)
      const slot = Math.round(q * COLOR_MIX_STEPS)
      let byTo = byFrom.get(from)
      if (!byTo) {
        byTo = new Map()
        byFrom.set(from, byTo)
      }
      let steps = byTo.get(to)
      if (!steps) {
        steps = new Array<string | undefined>(COLOR_MIX_STEPS + 1)
        byTo.set(to, steps)
        pairs += 1
      }
      const held = steps[slot]
      if (held !== undefined) return held
      const mixed = mixHex(from, to, q)
      steps[slot] = mixed
      return mixed
    },
    clear() {
      byFrom.clear()
      pairs = 0
    },
    get pairs() {
      return pairs
    },
  }
}
