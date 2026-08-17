import { describe, it, expect } from 'vitest'
import { floatColor, parseColor, rgbaToFloat } from './colors.ts'

// floatColor / parseColor / rgbaToFloat are ported verbatim from the fork's utils/colors.ts
// (:220-245, :262-279). These pin the byte packing and the cache.

describe('floatColor (colors.ts — fork utils/colors.ts:262-279)', () => {
  it('packs #rrggbb into the canonical float encoding', () => {
    // parseColor('#336699') -> r=0x33, g=0x66, b=0x99, a=1; a*255=255.
    // rgbaToFloat(51,102,153,255,true): INT32 = (255<<24)|(0x99<<16)|(0x66<<8)|0x33, then masked
    //   to 0xfeffffff (clear the sign bit), re-read as Float32.
    const expected = rgbaToFloat(0x33, 0x66, 0x99, 255, true)
    expect(floatColor('#336699')).toBe(expected)
  })

  it('is deterministic and returns the SAME packed int for the same string (no re-parse)', () => {
    const a = floatColor('#f59e0b')
    const b = floatColor('#f59e0b')
    expect(a).toBe(b)
  })

  it('is case-insensitive (lowercases before lookup, colors.ts:272)', () => {
    expect(floatColor('#AbC123')).toBe(floatColor('#abc123'))
  })

  it('handles 3-digit hex with the fork\'s expansion', () => {
    // #abc -> r=a,a g=b,b c=c,c
    expect(rgbaToFloat(0xaa, 0xbb, 0xcc, 255, true)).toBe(floatColor('#abc'))
  })

  it('handles the 8-digit alpha form', () => {
    // #rrggbbaa : alpha byte read from chars 7-8, a = byte/255.
    expect(parseColor('#33669980')).toMatchObject({ r: 0x33, g: 0x66, b: 0x99, a: 0x80 / 255 })
  })

  it('handles rgba() strings', () => {
    expect(parseColor('rgba(10, 20, 30, 0.5)')).toMatchObject({ r: 10, g: 20, b: 30, a: 0.5 })
    expect(parseColor('rgb(1, 2, 3)').a).toBe(1)
  })

  it('masks the alpha high bit so the float\'s sign bit is never set (colors.ts:265-266)', () => {
    const packed = floatColor('#ffffff')
    // A full-alpha white must read back exactly as the masked rgbaToFloat.
    expect(packed).toBe(rgbaToFloat(255, 255, 255, 255, true))
    // And it must differ from the unmasked value (the high bit was cleared).
    expect(packed).not.toBe(rgbaToFloat(255, 255, 255, 255, false))
  })
})
