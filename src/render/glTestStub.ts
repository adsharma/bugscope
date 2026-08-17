// A recording WebGL stub for the node tests. It satisfies the structural `GlLike` the render
// programs receive, records every call a program makes, and returns sentinel handles so the
// compile/link/bind path drives exactly like a real context. Two profiles:
//   * webgl2 (default): `drawArraysInstanced` present -> the divisor/draw WebGL2 path.
//   * webgl1: `drawArraysInstanced` absent -> `getExtension('ANGLE_instanced_arrays')` returns a
//     recording extension.
//   * webgl1 + `angleInstancedArrays: false`: the extension is unavailable, which a GlProgram must
//     treat as fatal at construction (silently drawing nothing is the worst failure mode there is).
//
// GLenum VALUES are the real WebGL constants (FLOAT 0x1406, UNSIGNED_BYTE 0x1401, TRIANGLES
// 0x0004, ARRAY_BUFFER 0x8892, STATIC_DRAW 0x88E4, DYNAMIC_DRAW 0x88E8, COMPILE_STATUS 0x8B81,
// LINK_STATUS 0x8B82, VERTEX_SHADER 0x8B31, FRAGMENT_SHADER 0x8B30). The programs reference them
// by value, so the stub exposes the same numbers.

export interface RecordingCall {
  name: string
  args: unknown[]
}

export function createRecordingGl(opts: { webgl2?: boolean; angleInstancedArrays?: boolean } = {}) {
  const webgl2 = opts.webgl2 !== false
  // The third profile: WebGL1 with NO ANGLE_instanced_arrays — the Tauri/WKWebView worst case a
  // GlProgram must refuse to construct on rather than silently draw nothing.
  const angle = opts.angleInstancedArrays !== false
  const calls: RecordingCall[] = []
  let attribCounter = 0
  const record = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args })
    return undefined as never
  }

  const extension = {
    vertexAttribDivisorANGLE: record('vertexAttribDivisorANGLE'),
    drawArraysInstancedANGLE: record('drawArraysInstancedANGLE'),
  }

  let lastDynamicData: Float32Array | null = null
  let lastStaticData: Float32Array | null = null
  let lastDraw: { method: number; first: number; count: number; instances: number } | null = null

  const gl = {
    // GLenums (WebGL values)
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    TRIANGLES: 0x0004,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    // Context-level state the RENDERER (not a program) drives: COLOR_BUFFER_BIT 0x4000,
    // BLEND 0x0BE2, ONE 1, ONE_MINUS_SRC_ALPHA 0x0303.
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,

    viewport: record('viewport'),
    clear: record('clear'),
    enable: record('enable'),
    blendFunc: record('blendFunc'),

    createShader: () => ({ type: 0 }),
    shaderSource: record('shaderSource'),
    compileShader: record('compileShader'),
    getShaderParameter: () => true,
    getShaderInfoLog: () => null,
    deleteShader: record('deleteShader'),
    createProgram: () => ({ shaders: [] as unknown[] }),
    attachShader: record('attachShader'),
    linkProgram: record('linkProgram'),
    getProgramParameter: () => true,
    getProgramInfoLog: () => null,
    deleteProgram: record('deleteProgram'),
    getUniformLocation: (_p: unknown, name: string) => `u:${name}`,
    getAttribLocation: () => attribCounter++,

    createBuffer: () => ({ id: 0 }),
    bindBuffer: record('bindBuffer'),
    bufferData(target: number, data: ArrayBufferView | ArrayBuffer, usage: number) {
      calls.push({ name: 'bufferData', args: [target, data, usage] })
      if (usage === 0x88e8) lastDynamicData = data instanceof Float32Array ? data : null
      else lastStaticData = data instanceof Float32Array ? data : null
      return undefined
    },
    deleteBuffer: record('deleteBuffer'),

    enableVertexAttribArray: record('enableVertexAttribArray'),
    disableVertexAttribArray: record('disableVertexAttribArray'),
    vertexAttribPointer: record('vertexAttribPointer'),
    vertexAttribDivisor: record('vertexAttribDivisor'),
    drawArraysInstanced: webgl2 ? ((method: number, first: number, count: number, instances: number) => {
      calls.push({ name: 'drawArraysInstanced', args: [method, first, count, instances] })
      lastDraw = { method, first, count, instances }
      return undefined as never
    }) : undefined,

    useProgram: record('useProgram'),
    uniform1f: record('uniform1f'),
    uniformMatrix3fv: record('uniformMatrix3fv'),

    getExtension: webgl2 || !angle ? () => null : () => extension,
  }

  return {
    gl,
    calls,
    get lastDynamicData() { return lastDynamicData },
    get lastStaticData() { return lastStaticData },
    get lastDraw() { return lastDraw },
    callsNamed(name: string) {
      return calls.filter(c => c.name === name)
    },
  }
}

export type RecordingView = ReturnType<typeof createRecordingGl>
