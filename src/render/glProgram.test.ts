import { describe, it, expect } from 'vitest'
import { NodeDiscsProgram } from './programs/discs.ts'
import { EdgeBodyProgram } from './programs/edgeBody.ts'
import { ArrowHeadProgram } from './programs/arrowHead.ts'
import { createRecordingGl } from './glTestStub.ts'
import { floatColor } from './colors.ts'
import { identity } from './viewTransform.ts'

const params = {
  matrix: identity(),
  zoomRatio: 1,
  sizeRatio: 1,
  correctionRatio: 1,
  pixelRatio: 1,
  minEdgeThickness: 1.7,
  antiAliasingFeather: 1,
}

describe('GlProgram GROW-ONLY realloc + recording-stub draw', () => {
  it('reallocate grows the backing array and NEVER shrinks (glProgram field-layer discipline)', () => {
    const { gl } = createRecordingGl()
    const discs = new NodeDiscsProgram(gl)
    expect(discs.stride).toBe(4) // node instance 5->4 floats (a_id dropped)
    expect(discs.capacity).toBe(0)
    discs.reallocate(10)
    expect(discs.capacity).toBe(10)
    expect(discs.array.length).toBe(10 * 4)
    discs.reallocate(5) // smaller: must be a no-op
    expect(discs.capacity).toBe(10)
    expect(discs.array.length).toBe(40)
    discs.reallocate(20)
    expect(discs.capacity).toBe(20)
    expect(discs.array.length).toBe(80)
  })

  it('ensure is a grow-only alias (stable graph never reallocs)', () => {
    const { gl } = createRecordingGl()
    const body = new EdgeBodyProgram(gl)
    expect(body.stride).toBe(8)
    body.ensure(4)
    const arr = body.array
    body.ensure(4) // same -> no realloc
    expect(body.array).toBe(arr)
    body.ensure(9)
    expect(body.array).not.toBe(arr)
  })

  it('discs have stride 4, edge body stride 8, arrow head stride 6', () => {
    const { gl } = createRecordingGl()
    expect(new NodeDiscsProgram(gl).stride).toBe(4)
    expect(new EdgeBodyProgram(gl).stride).toBe(8)
    expect(new ArrowHeadProgram(gl).stride).toBe(6)
  })

  it('render() uploads the constants + instance arrays and issues one instanced draw (WebGL2)', () => {
    const rec = createRecordingGl()
    const discs = new NodeDiscsProgram(rec.gl)
    discs.ensure(3)
    discs.processVisibleItem(0, { x: 1, y: 2, size: 10, color: '#336699' })
    discs.processVisibleItem(1, { x: 3, y: 4, size: 5, color: '#f59e0b' })
    discs.processVisibleItem(2, { x: 5, y: 6, size: 4, color: '#000000' })
    discs.count = 3
    discs.render(params)

    // The instance buffer upload, as recorded by bufferData(DYNAMIC_DRAW).
    const dyn = rec.lastDynamicData
    expect(dyn).not.toBeNull()
    expect(dyn!.length).toBe(3 * 4)
    expect(dyn![0]).toBe(1)
    expect(dyn![1]).toBe(2)
    expect(dyn![2]).toBe(10)
    expect(dyn![3]).toBe(floatColor('#336699'))

    // One instanced draw with VERTICES=3 and 3 instances (program.ts:361-366).
    const draws = rec.callsNamed('drawArraysInstanced')
    expect(draws.length).toBe(1)
    expect(draws[0].args).toEqual([0x0004, 0, 3, 3])
  })

  it('render() is a no-op when count is 0 (hasNothingToRender)', () => {
    const rec = createRecordingGl()
    const discs = new NodeDiscsProgram(rec.gl)
    discs.render(params)
    expect(rec.callsNamed('drawArraysInstanced').length).toBe(0)
  })

  it('sets the per-instance divisor to 1 on WebGL2 (program.ts:286-292)', () => {
    const rec = createRecordingGl()
    const discs = new NodeDiscsProgram(rec.gl)
    discs.ensure(1)
    discs.count = 1
    discs.render(params)
    const divisors = rec.callsNamed('vertexAttribDivisor')
    // a_position, a_size, a_color — each divisor 1; the constant a_angle gets none.
    expect(divisors.length).toBe(3)
    for (const c of divisors) expect(c.args[1]).toBe(1)
  })

  it('falls back to ANGLE_instanced_arrays on WebGL1 (program.ts:286-292, 361-366)', () => {
    const rec = createRecordingGl({ webgl2: false })
    const discs = new NodeDiscsProgram(rec.gl)
    discs.ensure(2)
    discs.processVisibleItem(0, { x: 0, y: 0, size: 4, color: '#abcdef' })
    discs.processVisibleItem(1, { x: 1, y: 1, size: 4, color: '#abcdef' })
    discs.count = 2
    discs.render(params)
    const draws = rec.callsNamed('drawArraysInstancedANGLE')
    expect(draws.length).toBe(1)
    expect(draws[0].args).toEqual([0x0004, 0, 3, 2])
    const divisors = rec.callsNamed('vertexAttribDivisorANGLE')
    expect(divisors.length).toBe(3)
    for (const c of divisors) expect(c.args[1]).toBe(1)
  })

  it('throws when compilation/linking fails (like loadShader/loadProgram)', () => {
    const { gl } = createRecordingGl()
    ;(gl.getShaderParameter as () => unknown) = () => false
    expect(() => new NodeDiscsProgram(gl)).toThrow(/compiling the shader/)
  })

  it('zero() blanks an instance slot so a hidden item draws nothing', () => {
    const { gl } = createRecordingGl()
    const discs = new NodeDiscsProgram(gl)
    discs.ensure(1)
    discs.processVisibleItem(0, { x: 7, y: 8, size: 9, color: '#111111' })
    expect(discs.array[0]).toBe(7)
    discs.zero(0)
    expect(discs.array[0]).toBe(0)
    expect(discs.array[1]).toBe(0)
    expect(discs.array[2]).toBe(0)
    expect(discs.array[3]).toBe(0)
  })
})

describe('CONSTANT attribute data (fork tables verbatim)', () => {
  it('edge body carries the 6-vertex clamped-quad table (edge-clamped/index.ts:49-58)', () => {
    const rec = createRecordingGl()
    const body = new EdgeBodyProgram(rec.gl)
    body.ensure(1)
    body.count = 1
    body.processVisibleItem(0, { x: 0, y: 0, size: 1 }, { x: 1, y: 0, size: 1 }, { color: '#000000', size: 1 })
    body.render(params)
    const c = rec.lastStaticData!
    expect(Array.from(c)).toEqual([
      0, 1, 0,
      0, -1, 0,
      1, 1, 1,
      1, 1, 1,
      0, -1, 0,
      1, -1, -1,
    ])
  })

  it('arrow head carries the 3-vertex barycentric identity table (edge-arrow-head/index.ts:45-52)', () => {
    const rec = createRecordingGl()
    const head = new ArrowHeadProgram(rec.gl)
    head.ensure(1)
    head.count = 1
    head.processVisibleItem(0, { x: 0, y: 0, size: 1 }, { x: 1, y: 0, size: 1 }, { color: '#000000', size: 1 })
    head.render(params)
    expect(Array.from(rec.lastStaticData!)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1])
  })

  it('discs carry the three corner angles 0 / 2π/3 / 4π/3 (node-circle/index.ts:24-26, 62-64)', () => {
    const rec = createRecordingGl()
    const discs = new NodeDiscsProgram(rec.gl)
    discs.ensure(1)
    discs.count = 1
    discs.processVisibleItem(0, { x: 0, y: 0, size: 1, color: '#000000' })
    discs.render(params)
    const c = Array.from(rec.lastStaticData!)
    expect(c[0]).toBe(0)
    expect(c[1]).toBeCloseTo((2 * Math.PI) / 3, 6)
    expect(c[2]).toBeCloseTo((4 * Math.PI) / 3, 6)
  })
})
