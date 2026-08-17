// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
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

  it('THROWS at construction on WebGL1 without ANGLE_instanced_arrays (no silent black canvas)', () => {
    // Every program here is instanced, so a WebGL1 context lacking the extension can only ever
    // draw nothing. The fork's `if (ext)` guards (program.ts:271-275, :361-366) turn that into a
    // black canvas with no error — on the Tauri/WKWebView fallback path that is undebuggable.
    const rec = createRecordingGl({ webgl2: false, angleInstancedArrays: false })
    expect(() => new NodeDiscsProgram(rec.gl)).toThrow(/ANGLE_instanced_arrays/)
    expect(() => new EdgeBodyProgram(rec.gl)).toThrow(/ANGLE_instanced_arrays/)
    expect(() => new ArrowHeadProgram(rec.gl)).toThrow(/ANGLE_instanced_arrays/)
  })

  it('uploads the CONSTANT buffer once, not on every render (the instance buffer every frame)', () => {
    const rec = createRecordingGl()
    const discs = new NodeDiscsProgram(rec.gl)
    discs.ensure(1)
    discs.count = 1
    discs.render(params)
    discs.render(params)
    discs.render(params)
    const uploads = rec.callsNamed('bufferData')
    expect(uploads.filter(c => c.args[2] === 0x88e4).length).toBe(1) // STATIC_DRAW: once
    expect(uploads.filter(c => c.args[2] === 0x88e8).length).toBe(3) // DYNAMIC_DRAW: every frame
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

// ---------------------------------------------------------------------------------------------
// unbind() — :fp program.ts:234-241 (unbindProgram) over :278-294 (unbindAttribute)
// ---------------------------------------------------------------------------------------------

describe('GlProgram.unbind (the shared-context discipline)', () => {
  it('disables every attribute array and resets every INSTANCE divisor to 0', () => {
    const rec = createRecordingGl()
    const discs = new NodeDiscsProgram(rec.gl)
    discs.ensure(1)
    discs.count = 1
    discs.processVisibleItem(0, { x: 0, y: 0, size: 1, color: '#000000' })
    discs.render(params)

    const enabled = rec.callsNamed('enableVertexAttribArray').map(c => c.args[0])
    const divisorsOn = rec.callsNamed('vertexAttribDivisor').filter(c => c.args[1] === 1).map(c => c.args[0])
    rec.calls.length = 0

    discs.unbind()

    // Every array the bind enabled comes back off, constant attributes included...
    expect(rec.callsNamed('disableVertexAttribArray').map(c => c.args[0]).sort()).toEqual([...enabled].sort())
    // ...and only the INSTANCE attributes (divisor 1) get their divisor zeroed (:fp program.ts:284-292).
    expect(rec.callsNamed('vertexAttribDivisor').map(c => c.args)).toEqual(divisorsOn.map(loc => [loc, 0]))
  })

  it('unbinds the constant attributes BEFORE the instance ones (the fork order)', () => {
    const rec = createRecordingGl()
    const head = new ArrowHeadProgram(rec.gl)
    rec.calls.length = 0
    head.unbind()

    const disables = rec.callsNamed('disableVertexAttribArray')
    const firstDivisorReset = rec.calls.findIndex(c => c.name === 'vertexAttribDivisor')
    const firstDisable = rec.calls.findIndex(c => c.name === 'disableVertexAttribArray')
    // The constant attribute (a_barycentric) is disabled with no divisor call at all, so the very
    // first recorded call is a disable, not a divisor reset.
    expect(disables.length).toBeGreaterThan(0)
    expect(firstDisable).toBeLessThan(firstDivisorReset)
  })

  it('routes divisor resets through ANGLE on a WebGL1 context', () => {
    const rec = createRecordingGl({ webgl2: false })
    const body = new EdgeBodyProgram(rec.gl)
    rec.calls.length = 0
    body.unbind()

    expect(rec.callsNamed('vertexAttribDivisor')).toHaveLength(0)
    const angle = rec.callsNamed('vertexAttribDivisorANGLE')
    expect(angle.length).toBeGreaterThan(0)
    expect(angle.every(c => c.args[1] === 0)).toBe(true)
  })
})
