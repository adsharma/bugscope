import { describe, it, expect } from 'vitest'
import { createRecordingCtx2d } from '../render/canvas2dTestStub.ts'
import {
  DEFAULT_HIGHLIGHT_GEOMETRY,
  HIGHLIGHT_GLOW_COLOR,
  HIGHLIGHT_GLOW_RADIUS,
  HIGHLIGHT_RING_COLOR,
  HIGHLIGHT_RING_OFFSET,
  HIGHLIGHT_RING_WIDTH,
  drawNode,
} from './draw.ts'
import type { LabelData } from './draw.ts'

// drawNode's highlight ring is the one lever-worthy find of the sweep that lives in this module
// (docs/magic-numbers.md): the glow disc and the stroked ring were literals until this pass, and
// `HighlightGeometry` is now the seam a lever panel drives. These tests are the byte-parity
// guarantee — untouched, the geometry argument must reproduce exactly what the hardcoded values
// used to draw — plus the wiring proof that a moved lever actually reaches the canvas calls.

const node: LabelData = { x: 10, y: 20, size: 5, color: '#123456' }

describe('the landed highlight constants', () => {
  it('are exactly what the geometry defaults to', () => {
    expect(HIGHLIGHT_GLOW_RADIUS).toBe(7)
    expect(HIGHLIGHT_RING_OFFSET).toBe(2)
    expect(HIGHLIGHT_RING_WIDTH).toBe(3)
    expect(DEFAULT_HIGHLIGHT_GEOMETRY).toEqual({
      glowRadius: HIGHLIGHT_GLOW_RADIUS,
      ringOffset: HIGHLIGHT_RING_OFFSET,
      ringWidth: HIGHLIGHT_RING_WIDTH,
    })
  })
})

describe('drawNode', () => {
  it('draws no glow and no ring when not highlighted, whatever geometry is passed', () => {
    const rec = createRecordingCtx2d()
    drawNode(rec.ctx, node, false, { glowRadius: 99, ringOffset: 99, ringWidth: 99 })
    expect(rec.callsNamed('arc').length).toBe(1) // the node disc itself, only
    expect(rec.callsNamed('stroke').length).toBe(0)
  })

  it('with no geometry argument, reproduces the pre-lever hardcoded call sequence exactly', () => {
    const rec = createRecordingCtx2d()
    drawNode(rec.ctx, node, true)
    const arcs = rec.callsNamed('arc')
    // glow disc, node disc, ring — in that order, the module's own documented sequence.
    expect(arcs.length).toBe(3)
    expect(arcs[0].args).toEqual([node.x, node.y, node.size + 7, 0, Math.PI * 2])
    expect(arcs[1].args).toEqual([node.x, node.y, node.size, 0, Math.PI * 2])
    expect(arcs[2].args).toEqual([node.x, node.y, node.size + 2, 0, Math.PI * 2])
    expect(rec.raw.lineWidth).toBe(3)
    expect(rec.raw.strokeStyle).toBe(HIGHLIGHT_RING_COLOR)
    // fillStyle is read at call time by the stub's plain-property recording, so only the LAST
    // write survives on `raw` — the glow write is asserted via the arc/fill call order instead.
    expect(rec.callsNamed('fill').length).toBe(2) // glow, then the node disc
  })

  it('a moved lever reaches every arc/stroke call, not just one of them', () => {
    const rec = createRecordingCtx2d()
    drawNode(rec.ctx, node, true, { glowRadius: 20, ringOffset: 9, ringWidth: 1.5 })
    const arcs = rec.callsNamed('arc')
    expect(arcs[0].args[2]).toBe(node.size + 20)
    expect(arcs[2].args[2]).toBe(node.size + 9)
    expect(rec.raw.lineWidth).toBe(1.5)
  })

  it('glow radius 0 still draws a (zero-extra-radius) glow disc — the lever does not special-case 0', () => {
    const rec = createRecordingCtx2d()
    drawNode(rec.ctx, node, true, { glowRadius: 0, ringOffset: 2, ringWidth: 3 })
    const arcs = rec.callsNamed('arc')
    expect(arcs[0].args[2]).toBe(node.size)
  })

  it('HIGHLIGHT_GLOW_COLOR/HIGHLIGHT_RING_COLOR stay fixed — colour is not part of the lever', () => {
    const rec = createRecordingCtx2d()
    drawNode(rec.ctx, node, true, { glowRadius: 1, ringOffset: 1, ringWidth: 1 })
    expect(HIGHLIGHT_GLOW_COLOR).toBe('rgba(245, 158, 11, 0.22)')
    expect(rec.raw.strokeStyle).toBe(HIGHLIGHT_RING_COLOR)
  })
})
