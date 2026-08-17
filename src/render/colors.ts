// The owned colour<->float encoding, ported from the fork's utils/colors.ts (the three functions
// the rendering path needs: parseColor / rgbaToFloat / floatColor). Everything else in that file
// (HTML colour-name tables, extractPixel/indexToColor/colorToIndex/getPixelColor) belongs to the
// PICKING pipeline — deliberate casualty of the E4 pick retirement — or to label the app does not
// use, so it is NOT ported.
//
// CITATIONS: parseColor = colors.ts:220-245; rgbaToFloat = :262-266; floatColor = :268-279. The
// Map-like FLOAT_COLOR_CACHE semantics (same string -> same packed int, no re-parse) are kept; the
// fork uses a plain object keyed by lowercased string, ours uses a Map. The html-colour-name
// pre-seed is omitted on purpose: the app only ever hands the renderer hex strings (the palette
// and the expander/unknown pins), so the pre-seed buys nothing and the case-insensitive name path
// is not reachable.
//
// FLOAT ENCODING, BVBA (colors.ts:263-266): the four bytes are packed into an Int32 as
//   (a << 24) | (b << 16) | (g << 8) | r
// then the alpha high bit is masked off (`masking` -> & 0xfeffffff) so the float's sign bit is
// never set, and the Int32's bytes are reinterpreted as a Float32. The GL program reads those four
// bytes back as a normalized UNSIGNED_BYTE vec4 (a_color, size 4, normalized) — the canonical sigma
// float-colour round trip.
//
// The shared Int8/Int32/Float32 views over one 4-byte buffer are REQUIRED for correctness (they
// make the reinterpret exact), so they are module-level singletons exactly like the fork's
// (`INT8`/`INT32`/`FLOAT32`, colors.ts:229-231). This module is pure-node-testable.

const INT8 = new Int8Array(4)
const INT32 = new Int32Array(INT8.buffer, 0, 1)
const FLOAT32 = new Float32Array(INT8.buffer, 0, 1)

const RGBA_TEST_REGEX = /^\s*rgba?\s*\(/
const RGBA_EXTRACT_REGEX = /^\s*rgba?\s*\(\s*([0-9]*)\s*,\s*([0-9]*)\s*,\s*([0-9]*)(?:\s*,\s*(.*)?)?\)\s*$/

export interface RGBAColor {
  r: number // byte
  g: number // byte
  b: number // byte
  a: number // float
}

/** :fp colors.ts:220-245 — parseColor. Hex (#rgb / #rrggbb / #rrggbbaa) or rgba(...) strings. */
export function parseColor(val: string): RGBAColor {
  let r = 0
  let g = 0
  let b = 0
  let a = 1

  if (val[0] === '#') {
    if (val.length === 4) {
      r = parseInt(val.charAt(1) + val.charAt(1), 16)
      g = parseInt(val.charAt(2) + val.charAt(2), 16)
      b = parseInt(val.charAt(3) + val.charAt(3), 16)
    } else {
      r = parseInt(val.charAt(1) + val.charAt(2), 16)
      g = parseInt(val.charAt(3) + val.charAt(4), 16)
      b = parseInt(val.charAt(5) + val.charAt(6), 16)
    }
    if (val.length === 9) {
      a = parseInt(val.charAt(7) + val.charAt(8), 16) / 255
    }
  } else if (RGBA_TEST_REGEX.test(val)) {
    const match = val.match(RGBA_EXTRACT_REGEX)
    if (match) {
      r = +match[1]
      g = +match[2]
      b = +match[3]
      if (match[4]) a = +match[4]
    }
  }

  return { r, g, b, a }
}

/** :fp colors.ts:262-266 — rgbaToFloat with the masking flag. */
export function rgbaToFloat(r: number, g: number, b: number, a: number, masking?: boolean): number {
  INT32[0] = (a << 24) | (b << 16) | (g << 8) | r
  if (masking) INT32[0] = INT32[0] & 0xfeffffff
  return FLOAT32[0]
}

/** The Map-like cache: same lowercased string -> same packed float, no re-parse. */
const FLOAT_COLOR_CACHE = new Map<string, number>()

/** :fp colors.ts:268-279 — floatColor. Memoized; the fork's html-name pre-seed is dropped (see
 *  module doc). */
export function floatColor(val: string): number {
  val = val.toLowerCase()

  const cached = FLOAT_COLOR_CACHE.get(val)
  if (typeof cached !== 'undefined') return cached

  const parsed = parseColor(val)
  const { r, g, b } = parsed
  let { a } = parsed
  a = (a * 255) | 0

  const color = rgbaToFloat(r, g, b, a, true)

  FLOAT_COLOR_CACHE.set(val, color)
  return color
}
