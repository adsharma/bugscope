// The instanced EDGE ARROW HEAD program — the 3-vertex triangle at the target end of each edge
// (plan Part 3+4, E4 session 1).
//
// Fork source: `rendering/programs/edge-arrow-head/` —
// VERTEX_SHADER_SOURCE from vert.glsl.ts:1-58, FRAGMENT_SHADER_SOURCE from frag.glsl.ts:1-12, the
// attribute/uniforms/processVisibleItem body from index.ts:22-84. Ported VERBATIM modulo:
// `#ifdef PICKING_MODE` stripped, and the `a_id` attribute + `a_id` write (index.ts:79) dropped —
// 7 floats -> 6.
//
// INSTANCE STRIDE 6: [x2, y2, -n1, -n2, radius, packedColor] — note the fragment shader only needs
// the FLAT colour, so the instance is just the target position, the UPWARD-pointing arrow base
// normal (-n1, -n2; the head is a triangle whose tip is at x2,y2), the target radius, and colour
// (index.ts:64-80).
//
// CONSTANT attribute: a_barycentric (size 3) with the 3-vertex identity table
// (index.ts:43-52 CONSTANT_DATA [[1,0,0],[0,1,0],[0,0,1]]).
//
// UNIFORMS (index.ts:27-32): u_matrix, u_sizeRatio, u_correctionRatio, u_minEdgeThickness,
// u_lengthToThicknessRatio, u_widenessToThicknessRatio. setUniforms (index.ts:86-97) feeds the
// length/wideness ratios from the pinned settings (2.5 / 2). extremity is always 'target' (the
// app pin), so the source/target swap branch (index.ts:54-57) never runs.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { GlProgram, type EdgeEndpointData, type EdgeFillData, type GlProgramDefinition, type RenderParams } from '../glProgram.ts'
import { floatColor } from '../colors.ts'
import { EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO, EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO, EDGE_DEFAULT_SIZE } from '../settings.ts'

const FLOAT_GL = 0x1406
const UNSIGNED_BYTE_GL = 0x1401
const TRIANGLES_GL = 0x0004

// language=GLSL — edge-arrow-head/vert.glsl.ts:1-58, `#ifdef PICKING_MODE` branch + `a_id` stripped.
const VERTEX_SHADER_SOURCE = /*glsl*/ `
attribute vec2 a_position;
attribute vec2 a_normal;
attribute float a_radius;
attribute vec3 a_barycentric;

attribute vec4 a_color;

uniform mat3 u_matrix;
uniform float u_sizeRatio;
uniform float u_correctionRatio;
uniform float u_minEdgeThickness;
uniform float u_lengthToThicknessRatio;
uniform float u_widenessToThicknessRatio;

varying vec4 v_color;

const float bias = 255.0 / 254.0;

void main() {
  float minThickness = u_minEdgeThickness;

  float normalLength = length(a_normal);
  vec2 unitNormal = a_normal / normalLength;

  // These first computations are taken from edge.vert.glsl and
  // edge.clamped.vert.glsl. Please read it to get better comments on what's
  // happening:
  float pixelsThickness = max(normalLength / u_sizeRatio, minThickness);
  float webGLThickness = pixelsThickness * u_correctionRatio;
  float webGLNodeRadius = a_radius * 2.0 * u_correctionRatio / u_sizeRatio;
  float webGLArrowHeadLength = webGLThickness * u_lengthToThicknessRatio * 2.0;
  float webGLArrowHeadThickness = webGLThickness * u_widenessToThicknessRatio;

  float da = a_barycentric.x;
  float db = a_barycentric.y;
  float dc = a_barycentric.z;

  vec2 delta = vec2(
      da * (webGLNodeRadius * unitNormal.y)
    + db * ((webGLNodeRadius + webGLArrowHeadLength) * unitNormal.y + webGLArrowHeadThickness * unitNormal.x)
    + dc * ((webGLNodeRadius + webGLArrowHeadLength) * unitNormal.y - webGLArrowHeadThickness * unitNormal.x),

      da * (-webGLNodeRadius * unitNormal.x)
    + db * (-(webGLNodeRadius + webGLArrowHeadLength) * unitNormal.x + webGLArrowHeadThickness * unitNormal.y)
    + dc * (-(webGLNodeRadius + webGLArrowHeadLength) * unitNormal.x - webGLArrowHeadThickness * unitNormal.y)
  );

  vec2 position = (u_matrix * vec3(a_position + delta, 1)).xy;

  gl_Position = vec4(position, 0, 1);

  v_color = a_color;
  v_color.a *= bias;
}
`

// language=GLSL — edge-arrow-head/frag.glsl.ts:1-12, verbatim (no picking branch to strip).
const FRAGMENT_SHADER_SOURCE = /*glsl*/ `
precision mediump float;

varying vec4 v_color;

void main(void) {
  gl_FragColor = v_color;
}
`

/** The instanced arrow head program. */
export class ArrowHeadProgram extends GlProgram {
  getDefinition(): GlProgramDefinition {
    return {
      VERTICES: 3,
      VERTEX_SHADER_SOURCE,
      FRAGMENT_SHADER_SOURCE,
      METHOD: TRIANGLES_GL,
      UNIFORMS: [
        'u_matrix',
        'u_sizeRatio',
        'u_correctionRatio',
        'u_minEdgeThickness',
        'u_lengthToThicknessRatio',
        'u_widenessToThicknessRatio',
      ] as const,
      ATTRIBUTES: [
        { name: 'a_position', size: 2, type: FLOAT_GL },
        { name: 'a_normal', size: 2, type: FLOAT_GL },
        { name: 'a_radius', size: 1, type: FLOAT_GL },
        { name: 'a_color', size: 4, type: UNSIGNED_BYTE_GL, normalized: true },
      ],
      CONSTANT_ATTRIBUTES: [{ name: 'a_barycentric', size: 3, type: FLOAT_GL }],
      CONSTANT_DATA: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    }
  }

  /** :fp edge-arrow-head/index.ts:58-81 `processVisibleItem` — the 6-float instance write. The
   *  normal is written NEGATED (-n1, -n2) relative to the body so the head points along the edge
   *  toward the target; the `edgeIndex`/a_id write at :79 is gone. */
  processVisibleItem(index: number, source: EdgeEndpointData, target: EdgeEndpointData, data: EdgeFillData): void {
    const thickness = data.size || EDGE_DEFAULT_SIZE
    const x1 = source.x
    const y1 = source.y
    const x2 = target.x
    const y2 = target.y

    // Computing normals
    const dx = x2 - x1
    const dy = y2 - y1

    let len = dx * dx + dy * dy
    let n1 = 0
    let n2 = 0

    if (len) {
      len = 1 / Math.sqrt(len)
      n1 = -dy * len * thickness
      n2 = dx * len * thickness
    }

    this.writeInstance(index, x2, y2, -n1, -n2, target.size || 1, floatColor(data.color))
  }

  /**
   * The 6-float instance write with the (already NEGATED) normal and the packed colour.
   *
   * The caller passes `-n1, -n2` — the negation relative to the body's normal is the head's own
   * convention (the tip points along the edge toward the target), and it stays at the call site so
   * the shared geometry the frame assembly computes once can feed both programs unchanged. See
   * EdgeBodyProgram.writeInstance for why the split exists.
   */
  writeInstance(
    index: number,
    x2: number, y2: number,
    negN1: number, negN2: number,
    radius: number,
    packedColor: number,
  ): void {
    const base = index * this.stride
    this.array[base] = x2
    this.array[base + 1] = y2
    this.array[base + 2] = negN1
    this.array[base + 3] = negN2
    this.array[base + 4] = radius
    this.array[base + 5] = packedColor
  }

  /** :fp edge-arrow-head/index.ts:86-97 `setUniforms`. */
  setUniforms(params: RenderParams): void {
    const gl = this.gl as unknown as {
      uniform1f: (l: unknown, v: number) => void
      uniformMatrix3fv: (l: unknown, t: boolean, v: Float32Array) => void
    }
    if (gl.uniformMatrix3fv) gl.uniformMatrix3fv(this.uniform('u_matrix'), false, params.matrix)
    if (gl.uniform1f) {
      gl.uniform1f(this.uniform('u_sizeRatio'), params.sizeRatio)
      gl.uniform1f(this.uniform('u_correctionRatio'), params.correctionRatio)
      gl.uniform1f(this.uniform('u_minEdgeThickness'), params.minEdgeThickness)
      gl.uniform1f(this.uniform('u_lengthToThicknessRatio'), EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO)
      gl.uniform1f(this.uniform('u_widenessToThicknessRatio'), EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO)
    }
  }
}
