// THE DISTILLED PROGRAM RUNTIME (docs/sigma-ectomy-plan.md Part 3 + 4, E4 session 1).
//
// Fork source for SHAPE: `rendering/program.ts` (the ANGLE/WebGL2
// fallback at :286-292 and :361-366), distilled for our own three programs. What is KEPT: the
// compile+link of the two GLSL sources, the instance-attribute/c onstant-attribute dichotomy with
// `vertexAttribDivisor` (WebGL2) or `ANGLE_instanced_arrays` (WebGL1), and the instanced draw via
// `drawArraysInstanced` (:361-366). What is DROPPED (deliberate, per the plan): the entire picking
// program/framebuffer half (program.ts:119-121, :334-353), the label/hover plumbing, and the
// generic `Renderer` reference — this runtime owns no Sigma, no framebuffer, no React. The GL
// context is INJECTED via the constructor, so a recording stub can drive the whole draw path.
//
// GROW-ONLY REALLOC (the field-layer discipline the plan borrows: InstancedDiscs / EdgeLines /
// DemoCanvas): `reallocate(capacity)` never shrinks the backing Float32Array — it only grows, and
// a higher-or-equal request is a no-op. The instance STRIDE is fixed per program from its
// attribute list; the pipeline writes interleaved records into `array` and `render(count)` draws
// exactly `count` instances.
//
// INSTANCE STRIDE, node 5->4 floats: the fork's node program stored a `a_id` (picking id) per
// node alongside position/size/color (node-circle/index.ts ATTRIBUTES) — a 5-float instance. With
// picking gone, `a_id` is dropped from the GLSL and from the attribute list, so the node instance
// is FOUR floats (x, y, size, packed-color), exactly as the plan's "node instance stride 5→4"
// dictates. The edge programs likewise drop `a_id` (edge-clamped 9→8, edge-arrow-head 7→6).
//
// The `gl` type is deliberately structural so any of WebGL2RenderingContext, a WebGL1 context, or
// a recording test stub satisfies it. WebGL2 is detected by the presence of `drawArraysInstanced`
// (the fork's `instanceof WebGL2RenderingContext` — program.ts:286-292 — cannot run in a node
// test environment where the browser global is absent).
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

type ExtensionLike = {
  vertexAttribDivisorANGLE?: (loc: number, d: number) => void
  drawArraysInstancedANGLE?: (method: number, f: number, c: number, i: number) => void
}

/** A per-attribute GL specification, mirroring the fork's ProgramAttributeSpecification
 *  (rendering/utils.ts). */
export interface GlAttributeSpec {
  name: string
  size: number
  type: number // GLenum
  normalized?: boolean
}

/** The static definition the fork's `getDefinition()` produced per program (program.ts:58-75),
 *  minus the per-frame/label members. */
export interface GlProgramDefinition {
  VERTICES: number
  VERTEX_SHADER_SOURCE: string
  FRAGMENT_SHADER_SOURCE: string
  UNIFORMS: readonly string[]
  ATTRIBUTES: readonly GlAttributeSpec[]
  METHOD: number
  CONSTANT_ATTRIBUTES: readonly GlAttributeSpec[]
  CONSTANT_DATA: readonly number[][]
}

export interface RenderParams {
  matrix: Float32Array
  zoomRatio: number
  sizeRatio: number
  correctionRatio: number
  pixelRatio: number
  minEdgeThickness: number
  antiAliasingFeather: number
}

/** A node's display record the edge fills read for their endpoints (source/target). */
export interface EdgeEndpointData {
  x: number
  y: number
  size: number
}

/** An edge's own display record. `color` string; `size` is the drawn thickness in sigma size
 *  units (the normals scale by it). */
export interface EdgeFillData {
  color: string
  size: number
}

/** The GL subset a program touches — structural so a stub easily satisfies it. */
export interface GlLike {
  // constants
  ARRAY_BUFFER?: number
  STATIC_DRAW?: number
  DYNAMIC_DRAW?: number
  TRIANGLES?: number
  COMPILE_STATUS?: number
  LINK_STATUS?: number
  FLOAT?: number
  UNSIGNED_BYTE?: number
  VERTEX_SHADER?: number
  FRAGMENT_SHADER?: number
  // shaders + program
  createShader?: (type: number) => unknown
  shaderSource?: (shader: unknown, src: string) => void
  compileShader?: (shader: unknown) => void
  getShaderParameter?: (shader: unknown, pname: number) => unknown
  getShaderInfoLog?: (shader: unknown) => string | null
  deleteShader?: (shader: unknown) => void
  createProgram?: () => unknown
  attachShader?: (prog: unknown, shader: unknown) => void
  linkProgram?: (prog: unknown) => void
  getProgramParameter?: (prog: unknown, pname: number) => unknown
  getProgramInfoLog?: (prog: unknown) => string | null
  deleteProgram?: (prog: unknown) => void
  getUniformLocation?: (prog: unknown, name: string) => unknown
  getAttribLocation?: (prog: unknown, name: string) => number
  // buffers
  createBuffer?: () => unknown
  bindBuffer?: (target: number, buffer: unknown) => void
  bufferData?: (target: number, data: ArrayBufferView | ArrayBuffer, usage: number) => void
  deleteBuffer?: (buffer: unknown) => void
  // attributes + instancing
  enableVertexAttribArray?: (loc: number) => void
  disableVertexAttribArray?: (loc: number) => void
  vertexAttribPointer?: (loc: number, size: number, type: number, normalized: boolean, stride: number, offset: number) => void
  vertexAttribDivisor?: (loc: number, divisor: number) => void
  drawArraysInstanced?: (method: number, first: number, count: number, instances: number) => void
  // program use + uniforms
  useProgram?: (prog: unknown) => void
  uniform1f?: (loc: unknown, v: number) => void
  uniformMatrix3fv?: (loc: unknown, transpose: boolean, value: Float32Array) => void
  // extensions
  getExtension?: (name: string) => { vertexAttribDivisorANGLE?: (loc: number, d: number) => void; drawArraysInstancedANGLE?: (method: number, f: number, c: number, i: number) => void } | null
}

/** bytes-per-element per GL type, from the fork's SIZE_FACTOR_PER_ATTRIBUTE_TYPE (program.ts:60-67).
 *  Only FLOAT/UNSIGNED_BYTE are reachable by our three programs. */
function sizeFactorOf(type: number): number {
  switch (type) {
    // WebGL2's FLOAT is 0x1406 = 5126; our programs only use FLOAT + UNSIGNED_BYTE.
    case 0x1406: return 4 // FLOAT
    case 0x1401: return 1 // UNSIGNED_BYTE
    default: throw new Error(`GlProgram: yet unsupported attribute type "${type}"`)
  }
}

/** Float-items an attribute contributes to the instance stride — `1` for a normalized byte
 *  attribute (its four bytes ride in one Float32Array slot), `size` otherwise. This is the fork's
 *  getAttributeItemsCount (rendering/utils.ts:73-75). */
function itemCountOf(attr: GlAttributeSpec): number {
  return attr.normalized ? 1 : attr.size
}

/** The fork detects WebGL2 via `instanceof` (program.ts:287); a node stub has no browser global,
 *  so we key off the method the spec guarantees only WebGL2 has. */
function isWebGL2(gl: GlLike): boolean {
  return typeof gl.drawArraysInstanced === 'function'
}

/**
 * The compiled GL program plus its two buffers and the grow-only instance array. A concrete
 * program subclass supplies the definition via `getDefinition()` and implements
 * `processVisibleItem`/`setUniforms` (the discs/edgeBody/arrowHead programs).
 */
export abstract class GlProgram {
  readonly vertices: number
  readonly method: number
  /** Instance stride in FLOATS (not bytes) — 4 for discs, 8 for edge body, 6 for arrow head. */
  readonly stride: number
  /** How many instances the backing array holds. Grow-only via reallocate/ensure. */
  capacity = 0
  /** How many instances the next render draws. Set by the pipeline's fill. */
  count = 0
  /** The interleaved instance buffer; the pipeline writes records into it in place. */
  array: Float32Array = new Float32Array(0)

  protected readonly gl: GlLike
  private readonly attributeSpecs: readonly GlAttributeSpec[]
  private readonly constantSpecs: readonly GlAttributeSpec[]
  private readonly constantItemsCount: number
  private readonly constantArray: Float32Array
  private readonly program: unknown
  private readonly instanceBuffer: unknown
  private readonly constantBuffer: unknown
  private readonly uniformLocations: Record<string, unknown> = {}
  private readonly attributeLocations: Record<string, number> = {}
  private readonly extension: ExtensionLike | null
  /** The constant (per-vertex) data never changes, so it is uploaded on the first render only. */
  private constantUploaded = false

  constructor(gl: GlLike) {
    this.gl = gl
    const def = this.getDefinition()
    this.vertices = def.VERTICES
    this.method = def.METHOD
    this.attributeSpecs = def.ATTRIBUTES
    this.constantSpecs = def.CONSTANT_ATTRIBUTES

    this.stride = 0
    for (const attr of def.ATTRIBUTES) this.stride += itemCountOf(attr)
    this.constantItemsCount = 0
    for (const attr of def.CONSTANT_ATTRIBUTES) this.constantItemsCount += itemCountOf(attr)

    if (def.CONSTANT_DATA.length !== this.vertices) {
      throw new Error(`GlProgram: expected ${this.vertices} constant vectors, got ${def.CONSTANT_DATA.length}`)
    }

    // Build the constant array from the constant data table (program.ts:131-143).
    this.constantArray = new Float32Array(def.CONSTANT_DATA.length * this.constantItemsCount)
    for (let i = 0; i < def.CONSTANT_DATA.length; i++) {
      const vector = def.CONSTANT_DATA[i]
      if (vector.length !== this.constantItemsCount) {
        throw new Error(`GlProgram: constant vector ${i} has ${vector.length} items instead of ${this.constantItemsCount}`)
      }
      for (let j = 0; j < vector.length; j++) this.constantArray[i * this.constantItemsCount + j] = vector[j]
    }

    // Compile + link, then cache uniform/attribute locations (program.ts:152-193).
    const vertexShader = this.loadShader(gl.VERTEX_SHADER!, def.VERTEX_SHADER_SOURCE)
    const fragmentShader = this.loadShader(gl.FRAGMENT_SHADER!, def.FRAGMENT_SHADER_SOURCE)
    const program = gl.createProgram!()
    gl.attachShader!(program, vertexShader)
    gl.attachShader!(program, fragmentShader)
    gl.linkProgram!(program)
    if (!gl.getProgramParameter!(program, gl.LINK_STATUS!)) {
      const info = gl.getProgramInfoLog!(program)
      gl.deleteProgram!(program)
      throw new Error(`GlProgram: error while linking the program: ${info}`)
    }
    gl.deleteShader!(vertexShader)
    gl.deleteShader!(fragmentShader)
    this.program = program

    for (const name of def.UNIFORMS) {
      const loc = gl.getUniformLocation!(program, name)
      // EXPLICIT null/undefined check, not truthiness: a real context returns a WebGLUniformLocation
      // OBJECT (always truthy) but the contract is "null when the uniform was optimised out", and a
      // stub is free to return any non-null handle — including a falsy-but-valid one (0, '').
      if (loc !== null && loc !== undefined) this.uniformLocations[name] = loc
    }
    for (const attr of def.ATTRIBUTES) {
      this.attributeLocations[attr.name] = gl.getAttribLocation!(program, attr.name)
    }
    for (const attr of def.CONSTANT_ATTRIBUTES) {
      this.attributeLocations[attr.name] = gl.getAttribLocation!(program, attr.name)
    }

    this.instanceBuffer = gl.createBuffer!()
    this.constantBuffer = gl.createBuffer!()
    // WebGL1 REQUIRES ANGLE_instanced_arrays — every one of our programs is instanced, so without
    // it `render()` can only draw nothing. The fork tolerates that (`if (ext)`, program.ts:271-275
    // and :361-366), which on the Tauri/WKWebView fallback path produces a permanently BLACK canvas
    // with no error anywhere: the worst possible failure mode. Fail loudly at construction instead.
    if (isWebGL2(gl)) {
      this.extension = null
    } else {
      const ext = gl.getExtension!('ANGLE_instanced_arrays') ?? null
      if (!ext || typeof ext.drawArraysInstancedANGLE !== 'function') {
        throw new Error(
          'GlProgram: WebGL1 context without the ANGLE_instanced_arrays extension — instanced '
          + 'rendering is impossible on this context and nothing would ever be drawn.',
        )
      }
      this.extension = ext
    }
  }

  /** The static definition (per-program). */
  abstract getDefinition(): GlProgramDefinition

  /** Idempotent grow-only realloc: only a larger request takes effect. Returns the new capacity
   *  (mirrors the fork's reallocate, program.ts:250-264, but NEVER shrinks). */
  reallocate(capacity: number): number {
    if (capacity <= this.capacity) return this.capacity
    this.capacity = capacity
    this.array = new Float32Array(capacity * this.stride)
    return this.capacity
  }

  /** Grow-only ensure for the instance count; the pipeline calls this each frame so a stable
   *  graph never reallocs and a growing graph only ever grows. */
  ensure(count: number): void {
    if (count > this.capacity) this.reallocate(count)
  }

  /** Zero `index`'s instance slot (hidden items draw nothing — rendering/node.ts:44-47). */
  zero(index: number): void {
    const base = index * this.stride
    for (let k = 0; k < this.stride; k++) this.array[base + k] = 0
  }

  /** Fill the vertex layout from a GLSL source (the fork's loadVertexShader/loadShader,
   *  rendering/utils.ts:90-119). */
  private loadShader(type: number, source: string): unknown {
    const shader = this.gl.createShader!(type)
    this.gl.shaderSource!(shader, source)
    this.gl.compileShader!(shader)
    if (!this.gl.getShaderParameter!(shader, this.gl.COMPILE_STATUS!)) {
      const infoLog = this.gl.getShaderInfoLog!(shader)
      this.gl.deleteShader!(shader)
      throw new Error(`GlProgram: error while compiling the shader:\n${infoLog}\n${source}`)
    }
    return shader
  }

  /** Point a vertex-attrib array at the currently bound buffer (program.ts:229-248). For
   *  instance attributes `setDivisor` is true -> divisor 1 (WebGL2 or ANGLE). */
  private bindAttribute(attr: GlAttributeSpec, buffer: unknown, strideBytes: number, offset: number, setDivisor: boolean): number {
    const location = this.attributeLocations[attr.name]
    if (location !== -1) {
      this.gl.enableVertexAttribArray!(location)
      this.gl.bindBuffer!(this.gl.ARRAY_BUFFER!, buffer)
      this.gl.vertexAttribPointer!(location, attr.size, attr.type, attr.normalized || false, strideBytes, offset)
      if (setDivisor) {
        // `extension` is non-null on every non-WebGL2 context (the constructor throws otherwise).
        if (isWebGL2(this.gl)) this.gl.vertexAttribDivisor!(location, 1)
        else this.extension!.vertexAttribDivisorANGLE!(location, 1)
      }
    }
    return attr.size * sizeFactorOf(attr.type)
  }

  /** Upload + point every instance attribute at the dynamic buffer, and every constant attribute
   *  at the static buffer, then bind + draw (program.ts:185-248, 361-366). */
  render(params: RenderParams): void {
    if (this.count === 0) return
    const { gl } = this

    gl.useProgram!(this.program)

    // Constant attributes (static buffer, divisor 0). The attribute POINTERS must be re-bound each
    // frame (they are context state, and the two buffers alternate), but the DATA is constant for
    // the program's whole life — the fork re-uploads it on every bindProgram (program.ts:216-221),
    // which is a pure waste of bus bandwidth per program per frame. Uploaded once here; STATIC_DRAW
    // is exactly the usage hint that says so.
    gl.bindBuffer!(gl.ARRAY_BUFFER!, this.constantBuffer)
    let offset = 0
    for (const attr of this.constantSpecs) {
      offset += this.bindAttribute(attr, this.constantBuffer, this.constantItemsCount * 4, offset, false)
    }
    if (!this.constantUploaded) {
      gl.bufferData!(gl.ARRAY_BUFFER!, this.constantArray, gl.STATIC_DRAW!)
      this.constantUploaded = true
    }

    // Instance attributes (dynamic buffer, divisor 1).
    gl.bindBuffer!(gl.ARRAY_BUFFER!, this.instanceBuffer)
    offset = 0
    for (const attr of this.attributeSpecs) {
      offset += this.bindAttribute(attr, this.instanceBuffer, this.stride * 4, offset, true)
    }
    gl.bufferData!(gl.ARRAY_BUFFER!, this.array, gl.DYNAMIC_DRAW!)

    gl.bindBuffer!(gl.ARRAY_BUFFER!, null as unknown as number)

    // Uniforms, then the instanced draw.
    this.setUniforms(params)
    if (isWebGL2(gl)) {
      gl.drawArraysInstanced!(this.method, 0, this.vertices, this.count)
    } else {
      this.extension!.drawArraysInstancedANGLE!(this.method, 0, this.vertices, this.count)
    }
  }

  /**
   * Release the vertex-attrib state this program's draw left enabled — the fork's `unbindProgram`
   * (program.ts:234-241) over `unbindAttribute` (program.ts:278-294): every attribute array is
   * DISABLED, and every instance attribute's divisor is reset to 0.
   *
   * WHY IT IS NOT OPTIONAL HERE (the fix-pass carryover): enabled attribute arrays and divisors
   * are per-CONTEXT state keyed by attribute LOCATION, not per-program. The owned renderer runs
   * TWO programs on the shared `edges` context — edgeBody (8 instance floats over 5 attributes)
   * and arrowHead (6 over 4) — whose linked programs hand out overlapping location numbers. A
   * location left enabled by the wider program, and not re-pointed by the narrower one, still
   * feeds the draw from whatever buffer/offset/divisor it was last given: garbage vertices, or a
   * GL error on a location whose buffer no longer covers the instance count. Unbinding after each
   * draw is exactly the fork's answer, and the reason it has one.
   *
   * The renderer calls this after each `render(params)`. It is intentionally NOT folded into
   * `render()` so the call sequence is observable (and asserted) at the renderer's level.
   */
  unbind(): void {
    for (const attr of this.constantSpecs) this.unbindAttribute(attr, false)
    for (const attr of this.attributeSpecs) this.unbindAttribute(attr, true)
  }

  /** :fp program.ts:278-294 — disable the array, then (instance attributes only) zero the divisor.
   *  The order is the fork's. A location of -1 means the linker optimised the attribute away. */
  private unbindAttribute(attr: GlAttributeSpec, unsetDivisor: boolean): void {
    const location = this.attributeLocations[attr.name]
    if (location === -1) return
    this.gl.disableVertexAttribArray!(location)
    if (unsetDivisor) {
      if (isWebGL2(this.gl)) this.gl.vertexAttribDivisor!(location, 0)
      else this.extension!.vertexAttribDivisorANGLE!(location, 0)
    }
  }

  /** A uniform is present only when the program resolved it (an unused uniform is skipped). */
  protected uniform(name: string): unknown {
    return this.uniformLocations[name]
  }

  kill(): void {
    const { gl } = this
    if (gl.deleteProgram && this.program) gl.deleteProgram(this.program)
    if (gl.deleteBuffer && this.instanceBuffer) gl.deleteBuffer(this.instanceBuffer)
    if (gl.deleteBuffer && this.constantBuffer) gl.deleteBuffer(this.constantBuffer)
  }

  abstract setUniforms(params: RenderParams): void
}
