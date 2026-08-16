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

/** `#rgb` / `#rrggbb`, case-insensitive. Null for anything else — including named and rgba() colours,
 *  which this app never produces for a node or edge. */
function parseHex(color: string): { r: number; g: number; b: number } | null {
  const value = color.trim()
  if (value.charCodeAt(0) !== 35) return null                       // '#'
  if (value.length === 4) {
    const r = Number.parseInt(value[1], 16)
    const g = Number.parseInt(value[2], 16)
    const b = Number.parseInt(value[3], 16)
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
    return { r: r * 17, g: g * 17, b: b * 17 }                      // 0xf -> 0xff
  }
  if (value.length === 7) {
    const n = Number.parseInt(value.slice(1), 16)
    if (Number.isNaN(n)) return null
    return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
  }
  return null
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
  if (!a) return b ? toHex(b.r, b.g, b.b) : to
  if (!b) return toHex(a.r, a.g, a.b)
  const q = quantizeMix(t)
  return toHex(
    Math.round(a.r + (b.r - a.r) * q),
    Math.round(a.g + (b.g - a.g) * q),
    Math.round(a.b + (b.b - a.b) * q),
  )
}
