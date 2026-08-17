import { describe, it, expect } from 'vitest'
import { COLOR_MIX_STEPS, createMixHexCache, mixHex, quantizeMix } from './colorMix.ts'

describe('quantizeMix', () => {
  it('lands on the grid and keeps both endpoints exact', () => {
    expect(quantizeMix(0)).toBe(0)
    expect(quantizeMix(1)).toBe(1)
    expect(quantizeMix(0.5)).toBe(0.5)
    expect(quantizeMix(0.05)).toBe(1 / COLOR_MIX_STEPS)   // 0.8 of a step rounds up to one
    expect(quantizeMix(0.01)).toBe(0)                     // …and a fifth of one rounds back down
  })

  it('clamps anything outside 0..1, NaN included', () => {
    expect(quantizeMix(-3)).toBe(0)
    expect(quantizeMix(9)).toBe(1)
    expect(quantizeMix(Number.NaN)).toBe(0)
  })
})

describe('mixHex', () => {
  it('is each endpoint exactly at t 0 and t 1', () => {
    expect(mixHex('#5a9bd5', '#1a1a1a', 0)).toBe('#5a9bd5')
    expect(mixHex('#5a9bd5', '#1a1a1a', 1)).toBe('#1a1a1a')
  })

  it('interpolates each channel', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#ff0000', '#0000ff', 0.5)).toBe('#800080')
  })

  it('expands #rgb shorthand (the reducer own fallback colour is one)', () => {
    expect(mixHex('#999', '#999', 0)).toBe('#999999')
    expect(mixHex('#000', '#fff', 1)).toBe('#ffffff')
  })

  it('emits at most COLOR_MIX_STEPS + 1 distinct strings over a whole transition', () => {
    // The cache-leak guard (sigma's FLOAT_COLOR_CACHE is unbounded and keyed by this string). 90
    // frames of an EMA is what a capped transition can produce at the very most.
    const seen = new Set<string>()
    let mix = 0
    for (let frame = 0; frame < 90; frame++) {
      mix += (1 - mix) * 0.18
      seen.add(mixHex('#1a1a1a', '#5a9bd5', mix))
    }
    expect(seen.size).toBeLessThanOrEqual(COLOR_MIX_STEPS + 1)
  })

  it('degrades to the usable endpoint rather than throwing on a colour it cannot parse', () => {
    expect(mixHex('rgba(0,0,0,0.5)', '#5a9bd5', 0.5)).toBe('#5a9bd5')
    expect(mixHex('#5a9bd5', 'transparent', 0.5)).toBe('#5a9bd5')
    expect(mixHex('nonsense', 'nonsense', 0.5)).toBe('nonsense')
  })
})

describe('createMixHexCache — the bounded per-frame memo (the hot-path diet, T4)', () => {
  it('answers exactly what mixHex answers, for every bucket and both orderings', () => {
    const cache = createMixHexCache()
    for (let step = 0; step <= COLOR_MIX_STEPS; step++) {
      const t = step / COLOR_MIX_STEPS
      expect(cache.mix('#1a1a1a', '#5a9bd5', t)).toBe(mixHex('#1a1a1a', '#5a9bd5', t))
      expect(cache.mix('#5a9bd5', '#1a1a1a', t)).toBe(mixHex('#5a9bd5', '#1a1a1a', t))
    }
    // Off-grid weights land on their bucket, same as mixHex's own quantization.
    expect(cache.mix('#000', '#fff', 0.51)).toBe(mixHex('#000', '#fff', 0.51))
  })

  it('is bounded by (pairs x steps): a whole transition adds no entries after the first pass', () => {
    const cache = createMixHexCache()
    let mix = 0
    for (let frame = 0; frame < 400; frame++) {
      mix += (1 - mix) * 0.18
      cache.mix('#1a1a1a', '#5a9bd5', mix)
      cache.mix('#5a9bd5', '#1a1a1a', mix)
    }
    expect(cache.pairs).toBe(2)
  })

  it('returns the SAME string instance on a hit — the point is not re-building it', () => {
    const cache = createMixHexCache()
    const first = cache.mix('#000000', '#ffffff', 0.5)
    expect(cache.mix('#000000', '#ffffff', 0.5)).toBe(first)
    // (An identical value built fresh is a different instance; `toBe` on strings compares value,
    // so assert the memo actually holds the slot instead.)
    expect(cache.pairs).toBe(1)
  })

  it('clear() empties it — the owner drops it with the palette that filled it', () => {
    const cache = createMixHexCache()
    cache.mix('#000', '#fff', 0.5)
    expect(cache.pairs).toBe(1)
    cache.clear()
    expect(cache.pairs).toBe(0)
    expect(cache.mix('#000', '#fff', 0.5)).toBe(mixHex('#000', '#fff', 0.5))
  })

  it('degrades the same way on an unparseable endpoint', () => {
    const cache = createMixHexCache()
    expect(cache.mix('rgba(0,0,0,0.5)', '#5a9bd5', 0.5)).toBe('#5a9bd5')
    expect(cache.mix('nonsense', 'nonsense', 0.5)).toBe('nonsense')
  })
})
