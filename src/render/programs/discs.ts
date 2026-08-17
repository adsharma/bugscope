// The instanced NODE DISC program (docs/sigma-ectomy-plan.md Part 3+4, E4 session 1).
//
// Fork source: `rendering/programs/node-circle/` —
// VERTEX_SHADER_SOURCE from vert.glsl.ts:1-38, FRAGMENT_SHADER_SOURCE from frag.glsl.ts:1-35, the
// attribute/uniforms/processVisibleItem body from index.ts:22-71. Ported VERBATIM modulo the two
// deliberate picks: the `#ifdef PICKING_MODE` block and the `a_id` attribute are STRIPPED (only
// the non-picking branch remains), and the node instance STRIDE drops from 5 to 4 floats by
// removing the `a_id` slot (see glProgram.ts module doc and plan Part 1a).
//
// The 5->4 stride is visible in processVisibleItem: the fork wrote x, y, size, color, nodeIndex
// (index.ts:46-51); ours writes x, y, size, color. The attribute layout keeps a_color as a
// normalized UNSIGNED_BYTE vec4 riding in one Float32 slot (a_color, index.ts:40), so a 4-float
// instance is [x, y, size, packedColor].
//
// CONSTANT attributes: a_angle (size 1) with the three disc-triangle corner angles
// (index.ts:24-26 ANGLE_1/2/3 = 0, 2π/3, 4π/3, CONSTANT_DATA index.ts:62-64).
//
// UNIFORMS (index.ts:21): u_sizeRatio, u_correctionRatio, u_matrix. setUniforms (index.ts:56-64)
// is verbatim: correctionRatio and sizeRatio are floats, u_matrix is the world matrix from
// viewTransform.worldMatrixFromFrame.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { GlProgram, type GlProgramDefinition, type RenderParams } from '../glProgram.ts'
import { floatColor } from '../colors.ts'

// WebGL1/WebGL2 constants the spec needs (FLOAT = 0x1406, UNSIGNED_BYTE = 0x1401, TRIANGLES =
// 0x0004). These are the WebGLRenderingContext enum VALUES (browser globals unavailable in node.
const FLOAT_GL = 0x1406
const UNSIGNED_BYTE_GL = 0x1401
const TRIANGLES_GL = 0x0004

// language=GLSL — node-circle/vert.glsl.ts:1-38, `#ifdef PICKING_MODE` branch + `a_id` stripped.
const VERTEX_SHADER_SOURCE = /*glsl*/ `
attribute vec4 a_color;
attribute vec2 a_position;
attribute float a_size;
attribute float a_angle;

uniform mat3 u_matrix;
uniform float u_sizeRatio;
uniform float u_correctionRatio;

varying vec4 v_color;
varying vec2 v_diffVector;
varying float v_radius;
varying float v_border;

const float bias = 255.0 / 254.0;

void main() {
  float size = a_size * u_correctionRatio / u_sizeRatio * 4.0;
  vec2 diffVector = size * vec2(cos(a_angle), sin(a_angle));
  vec2 position = a_position + diffVector;
  gl_Position = vec4(
    (u_matrix * vec3(position, 1)).xy,
    0,
    1
  );

  v_diffVector = diffVector;
  v_radius = size / 2.0;

  v_color = a_color;
  v_color.a *= bias;
}
`

// language=GLSL — node-circle/frag.glsl.ts:1-35, `#ifdef PICKING_MODE` branch stripped (the
// non-picking antialiased disc is the only mode left).
const FRAGMENT_SHADER_SOURCE = /*glsl*/ `
precision highp float;

varying vec4 v_color;
varying vec2 v_diffVector;
varying float v_radius;

uniform float u_correctionRatio;

const vec4 transparent = vec4(0.0, 0.0, 0.0, 0.0);

void main(void) {
  float border = u_correctionRatio * 2.0;
  float dist = length(v_diffVector) - v_radius + border;

  float t = 0.0;
  if (dist > border)
    t = 1.0;
  else if (dist > 0.0)
    t = dist / border;

  gl_FragColor = mix(v_color, transparent, t);
}
`

/** One node to fill into the disc instance array. `color` is a string, packed once via floatColor
 *  inside the fill (the same memoized discipline the fork's index.ts:46 uses). */
export interface NodeFillData {
  x: number
  y: number
  size: number
  color: string
}

/** The instanced node disc program. */
export class NodeDiscsProgram extends GlProgram {
  getDefinition(): GlProgramDefinition {
    return {
      VERTICES: 3,
      VERTEX_SHADER_SOURCE,
      FRAGMENT_SHADER_SOURCE,
      METHOD: TRIANGLES_GL,
      UNIFORMS: ['u_sizeRatio', 'u_correctionRatio', 'u_matrix'] as const,
      ATTRIBUTES: [
        { name: 'a_position', size: 2, type: FLOAT_GL },
        { name: 'a_size', size: 1, type: FLOAT_GL },
        { name: 'a_color', size: 4, type: UNSIGNED_BYTE_GL, normalized: true },
      ],
      CONSTANT_ATTRIBUTES: [{ name: 'a_angle', size: 1, type: FLOAT_GL }],
      CONSTANT_DATA: [[0], [(2 * Math.PI) / 3], [(4 * Math.PI) / 3]],
    }
  }

  /** :fp node-circle/index.ts:46-51 `processVisibleItem` — the 4-float instance write.
   *
   *  THE ONE COPY OF THE WRITE lives in `writeInstance`; this is the string-colour front door the
   *  fork's signature describes, kept for parity and for callers that hold a colour string. The
   *  frame-assembly pass calls `writeInstance` directly because it has already packed the colour
   *  (once per node, memoized on the string — see displayPipeline's colour-memo note): `floatColor`
   *  lowercases and Map-hashes its argument, and doing that twice per node per frame was ~3ms of a
   *  15k frame across nodes and edges. */
  processVisibleItem(index: number, data: NodeFillData): void {
    this.writeInstance(index, data.x, data.y, data.size, floatColor(data.color))
  }

  /** The 4-float instance write with the colour ALREADY PACKED (`floatColor`'s output). */
  writeInstance(index: number, x: number, y: number, size: number, packedColor: number): void {
    const base = index * this.stride
    this.array[base] = x
    this.array[base + 1] = y
    this.array[base + 2] = size
    this.array[base + 3] = packedColor
  }

  /** :fp node-circle/index.ts:56-64 `setUniforms`. */
  setUniforms(params: RenderParams): void {
    const gl = this.gl as unknown as {
      uniform1f: (l: unknown, v: number) => void
      uniformMatrix3fv: (l: unknown, t: boolean, v: Float32Array) => void
    }
    if (gl.uniform1f) {
      gl.uniform1f(this.uniform('u_correctionRatio'), params.correctionRatio)
      gl.uniform1f(this.uniform('u_sizeRatio'), params.sizeRatio)
    }
    if (gl.uniformMatrix3fv) gl.uniformMatrix3fv(this.uniform('u_matrix'), false, params.matrix)
  }
}
