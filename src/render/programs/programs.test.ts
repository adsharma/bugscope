// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect } from 'vitest'
import { NodeDiscsProgram } from './discs.ts'
import { EdgeBodyProgram } from './edgeBody.ts'
import { ArrowHeadProgram } from './arrowHead.ts'
import { createRecordingGl } from '../glTestStub.ts'
import { floatColor } from '../colors.ts'
import { EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO, EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO } from '../settings.ts'

const COLOR = '#336699'
const packed = floatColor(COLOR)

describe('NodeDiscsProgram.fill (node-circle/index.ts:46-51, stride 4)', () => {
  it('writes the 4-float instance record x/y/size/color', () => {
    const { gl } = createRecordingGl()
    const discs = new NodeDiscsProgram(gl)
    discs.ensure(1)
    discs.processVisibleItem(0, { x: 12.5, y: -3.25, size: 10, color: COLOR })
    expect(Array.from(discs.array)).toEqual([12.5, -3.25, 10, packed])
  })

  it('writes multiple records at their stride-aligned offsets', () => {
    const { gl } = createRecordingGl()
    const discs = new NodeDiscsProgram(gl)
    discs.ensure(3)
    discs.processVisibleItem(0, { x: 1, y: 1, size: 2, color: '#000000' })
    discs.processVisibleItem(1, { x: 2, y: 2, size: 4, color: '#111111' })
    discs.processVisibleItem(2, { x: 3, y: 3, size: 6, color: '#222222' })
    expect(discs.array[1 * 4]).toBe(2)
    expect(discs.array[1 * 4 + 3]).toBe(floatColor('#111111'))
    expect(discs.array[2 * 4 + 2]).toBe(6)
  })
})

// Hand math for the edge fills (both programs share the normal computation):
//   source (0,0), target (4,3), thickness 2 -> dx=4, dy=3, |d|^2=25, len=1/5=0.2
//   n1 = -dy*len*thickness = -3*0.2*2 = -1.2
//   n2 =  dx*len*thickness =  4*0.2*2 =  1.6
describe('EdgeBodyProgram.fill (edge-clamped/index.ts:63-84, stride 8)', () => {
  it('writes the 8-float record [x1,y1,x2,y2,n1,n2,color,radius]', () => {
    const { gl } = createRecordingGl()
    const body = new EdgeBodyProgram(gl)
    body.ensure(1)
    body.processVisibleItem(
      0,
      { x: 0, y: 0, size: 10 },
      { x: 4, y: 3, size: 8 },
      { color: COLOR, size: 2 },
    )
    expect(Array.from(body.array.subarray(0, 2))).toEqual([0, 0])
    expectArrayCloseTo(body.array, [0, 0, 4, 3, -1.2, 1.6, packed, 8])
  })

  it('zeroes the normal for a zero-length edge', () => {
    const { gl } = createRecordingGl()
    const body = new EdgeBodyProgram(gl)
    body.ensure(1)
    body.processVisibleItem(0, { x: 1, y: 2, size: 5 }, { x: 1, y: 2, size: 5 }, { color: COLOR, size: 2 })
    expect(body.array[4]).toBe(0)
    expect(body.array[5]).toBe(0)
    // positions + color + radius still recorded
    expect(body.array[0]).toBe(1)
    expect(body.array[2]).toBe(1)
    expect(body.array[6]).toBe(packed)
    expect(body.array[7]).toBe(5)
  })

  it('applies the edge default thickness when size is falsy (sigma.ts:97, size || 0.5)', () => {
    const { gl } = createRecordingGl()
    const body = new EdgeBodyProgram(gl)
    body.ensure(1)
    body.processVisibleItem(0, { x: 0, y: 0, size: 1 }, { x: 10, y: 0, size: 1 }, { color: COLOR, size: 0 })
    // thickness 0.5 -> dx=10,dy=0,len=0.1 -> n1=0, n2=10*0.1*0.5=0.5
    expect(body.array[5]).toBeCloseTo(0.5, 6)
  })
})

describe('ArrowHeadProgram.fill (edge-arrow-head/index.ts:58-81, stride 6)', () => {
  it('writes the 6-float record [x2,y2,-n1,-n2,radius,color]', () => {
    const { gl } = createRecordingGl()
    const head = new ArrowHeadProgram(gl)
    head.ensure(1)
    head.processVisibleItem(
      0,
      { x: 0, y: 0, size: 10 },
      { x: 4, y: 3, size: 8 },
      { color: COLOR, size: 2 },
    )
    expect(Array.from(head.array.subarray(0, 2))).toEqual([4, 3])
    expectArrayCloseTo(head.array, [4, 3, 1.2, -1.6, 8, packed])
  })

  it('zeroes the negated normal for a zero-length edge', () => {
    const { gl } = createRecordingGl()
    const head = new ArrowHeadProgram(gl)
    head.ensure(1)
    head.processVisibleItem(0, { x: 1, y: 2, size: 5 }, { x: 1, y: 2, size: 5 }, { color: COLOR, size: 2 })
    expect(head.array[2]).toBeCloseTo(0, 6) // -0 (negated 0) — accept the signed zero
    expect(head.array[3]).toBeCloseTo(0, 6)
    expect(head.array[0]).toBe(1)
    expect(head.array[4]).toBe(5)
  })

  it('applies the edge default thickness when size is falsy', () => {
    const { gl } = createRecordingGl()
    const head = new ArrowHeadProgram(gl)
    head.ensure(1)
    head.processVisibleItem(0, { x: 0, y: 0, size: 1 }, { x: 1, y: 0, size: 1 }, { color: COLOR, size: 0 })
    // thickness 0.5, dx=1,dy=0,len=1 -> n2=0.5; -n2 = -0.5
    expect(head.array[3]).toBeCloseTo(-0.5, 6)
  })
})

describe('GLSL verbatim fidelity (picking stripped only)', () => {
  it('the disc vert/frag contain no a_id and no PICKING_MODE (node instance stride 5->4)', () => {
    const { gl } = createRecordingGl()
    const discs = new NodeDiscsProgram(gl)
    const def = discs.getDefinition()
    for (const src of [def.VERTEX_SHADER_SOURCE, def.FRAGMENT_SHADER_SOURCE]) {
      expect(src).not.toContain('a_id')
      expect(src).not.toContain('PICKING_MODE')
    }
    for (const attr of def.ATTRIBUTES) expect(attr.name).not.toBe('a_id')
  })

  it('edge body + arrow head also strip a_id / PICKING_MODE', () => {
    const { gl } = createRecordingGl()
    for (const prog of [new EdgeBodyProgram(gl), new ArrowHeadProgram(gl)]) {
      const def = prog.getDefinition()
      for (const src of [def.VERTEX_SHADER_SOURCE, def.FRAGMENT_SHADER_SOURCE]) {
        expect(src).not.toContain('a_id')
        expect(src).not.toContain('PICKING_MODE')
      }
      for (const attr of def.ATTRIBUTES) expect(attr.name).not.toBe('a_id')
    }
  })

  it('preserves the fork\'s exact GLSL constants (bias 255/254, node vert size formula)', () => {
    const { gl } = createRecordingGl()
    const discs = new NodeDiscsProgram(gl).getDefinition()
    expect(discs.VERTEX_SHADER_SOURCE).toContain('const float bias = 255.0 / 254.0;')
    expect(discs.VERTEX_SHADER_SOURCE).toContain('float size = a_size * u_correctionRatio / u_sizeRatio * 4.0;')
    expect(new EdgeBodyProgram(gl).getDefinition().VERTEX_SHADER_SOURCE).toContain('u_lengthToThicknessRatio * 2.0')
  })

  it('exposes the arrow ratios via the settings seam (2.5 / 2, edge-arrow-head/index.ts:34-35)', () => {
    expect(EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO).toBe(2.5)
    expect(EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO).toBe(2)
  })
})

function expectArrayCloseTo(actual: ArrayLike<number>, expected: number[], precision = 6): void {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i], precision)
}
