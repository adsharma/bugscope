// The instanced EDGE BODY program — the quad clamped short of the target node (plan Part 3+4,
// E4 session 1). Arrowhead fidelity is a verbatim GLSL port because the quad ends exactly where
// the target radius plus head length begins.
//
// Fork sources: VERTEX_SHADER_SOURCE from `edge-clamped/vert.glsl.ts:1-59`, FRAGMENT_SHADER_SOURCE
// from `edge-rectangle/frag.glsl.ts:1-24`, the attribute/uniforms/processVisibleItem body from
// `edge-clamped/index.ts:24-100`. Ported VERBATIM modulo: `#ifdef PICKING_MODE` stripped, `a_id`
// attribute dropped, and the `a_id` write (edge-clamped/index.ts:79) removed — 9 floats -> 8.
//
// INSTANCE STRIDE 8: [x1, y1, x2, y2, n1, n2, packedColor, radius]. Attribute offsets keep
// a_color as the normalized UNSIGNED_BYTE vec4 at byte 24 (a 4-byte slot), so the color rides in
// array slot 6 and radius in slot 7.
//
// CONSTANT attributes (edge-clamped/index.ts:47-58): a_positionCoef / a_normalCoef / a_radiusCoef
// with the 6-vertex CONSTANT_DATA table [[0,1,0],[0,-1,0],[1,1,1],[1,1,1],[0,-1,0],[1,-1,-1]].
//
// UNIFORMS (index.ts:27-35): u_matrix, u_zoomRatio, u_sizeRatio, u_correctionRatio, u_pixelRatio,
// u_feather, u_minEdgeThickness, u_lengthToThicknessRatio. setUniforms (index.ts:86-99) feeds the
// lengthToThicknessRatio from the pinned setting EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { GlProgram, type EdgeEndpointData, type EdgeFillData, type GlProgramDefinition, type RenderParams } from '../glProgram.ts'
import { floatColor } from '../colors.ts'
import { EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO, EDGE_DEFAULT_SIZE } from '../settings.ts'

const FLOAT_GL = 0x1406
const UNSIGNED_BYTE_GL = 0x1401
const TRIANGLES_GL = 0x0004

// language=GLSL — edge-clamped/vert.glsl.ts:1-59, `#ifdef PICKING_MODE` branch + `a_id` stripped.
const VERTEX_SHADER_SOURCE = /*glsl*/ `
attribute vec4 a_color;
attribute vec2 a_normal;
attribute float a_normalCoef;
attribute vec2 a_positionStart;
attribute vec2 a_positionEnd;
attribute float a_positionCoef;
attribute float a_radius;
attribute float a_radiusCoef;

uniform mat3 u_matrix;
uniform float u_zoomRatio;
uniform float u_sizeRatio;
uniform float u_pixelRatio;
uniform float u_correctionRatio;
uniform float u_minEdgeThickness;
uniform float u_lengthToThicknessRatio;
uniform float u_feather;

varying vec4 v_color;
varying vec2 v_normal;
varying float v_thickness;
varying float v_feather;

const float bias = 255.0 / 254.0;

void main() {
  float minThickness = u_minEdgeThickness;

  float radius = a_radius * a_radiusCoef;
  vec2 normal = a_normal * a_normalCoef;
  vec2 position = a_positionStart * (1.0 - a_positionCoef) + a_positionEnd * a_positionCoef;

  float normalLength = length(normal);
  vec2 unitNormal = normal / normalLength;

  // These first computations are taken from edge.vert.glsl. Please read it to
  // get better comments on what's happening:
  float pixelsThickness = max(normalLength, minThickness * u_sizeRatio);
  float webGLThickness = pixelsThickness * u_correctionRatio / u_sizeRatio;

  // Here, we move the point to leave space for the arrow head:
  float direction = sign(radius);
  float webGLNodeRadius = direction * radius * 2.0 * u_correctionRatio / u_sizeRatio;
  float webGLArrowHeadLength = webGLThickness * u_lengthToThicknessRatio * 2.0;

  vec2 compensationVector = vec2(-direction * unitNormal.y, direction * unitNormal.x) * (webGLNodeRadius + webGLArrowHeadLength);

  // Here is the proper position of the vertex
  gl_Position = vec4((u_matrix * vec3(position + unitNormal * webGLThickness + compensationVector, 1)).xy, 0, 1);

  v_thickness = webGLThickness / u_zoomRatio;

  v_normal = unitNormal;

  v_feather = u_feather * u_correctionRatio / u_zoomRatio / u_pixelRatio * 2.0;

  v_color = a_color;
  v_color.a *= bias;
}
`

// language=GLSL — edge-rectangle/frag.glsl.ts:1-24, `#ifdef PICKING_MODE` branch stripped.
const FRAGMENT_SHADER_SOURCE = /*glsl*/ `
precision mediump float;

varying vec4 v_color;
varying vec2 v_normal;
varying float v_thickness;
varying float v_feather;

const vec4 transparent = vec4(0.0, 0.0, 0.0, 0.0);

void main(void) {
  float dist = length(v_normal) * v_thickness;

  float t = smoothstep(
    v_thickness - v_feather,
    v_thickness,
    dist
  );

  gl_FragColor = mix(v_color, transparent, t);
}
`

// The instanced edge body (clamped quad) program. */
export class EdgeBodyProgram extends GlProgram {
  getDefinition(): GlProgramDefinition {
    return {
      VERTICES: 6,
      VERTEX_SHADER_SOURCE,
      FRAGMENT_SHADER_SOURCE,
      METHOD: TRIANGLES_GL,
      UNIFORMS: [
        'u_matrix',
        'u_zoomRatio',
        'u_sizeRatio',
        'u_correctionRatio',
        'u_pixelRatio',
        'u_feather',
        'u_minEdgeThickness',
        'u_lengthToThicknessRatio',
      ] as const,
      ATTRIBUTES: [
        { name: 'a_positionStart', size: 2, type: FLOAT_GL },
        { name: 'a_positionEnd', size: 2, type: FLOAT_GL },
        { name: 'a_normal', size: 2, type: FLOAT_GL },
        { name: 'a_color', size: 4, type: UNSIGNED_BYTE_GL, normalized: true },
        { name: 'a_radius', size: 1, type: FLOAT_GL },
      ],
      CONSTANT_ATTRIBUTES: [
        { name: 'a_positionCoef', size: 1, type: FLOAT_GL },
        { name: 'a_normalCoef', size: 1, type: FLOAT_GL },
        { name: 'a_radiusCoef', size: 1, type: FLOAT_GL },
      ],
      CONSTANT_DATA: [
        [0, 1, 0],
        [0, -1, 0],
        [1, 1, 1],
        [1, 1, 1],
        [0, -1, 0],
        [1, -1, -1],
      ],
    }
  }

  /** :fp edge-clamped/index.ts:63-84 `processVisibleItem` — the 8-float instance write (the
   *  `edgeIndex`/a_id write at :79 is gone). The normal is the unit vector perpendicular to the
   *  edge (dy, -dx flipped) scaled by the edge thickness; a zero-length edge zeroes it. */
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

    this.writeInstance(index, x1, y1, x2, y2, n1, n2, target.size || 1, floatColor(data.color))
  }

  /**
   * The 8-float instance write with the NORMAL and the PACKED COLOUR already computed.
   *
   * WHY IT IS SPLIT OUT (the one-loop frame assembly). The body and the head derive the SAME normal
   * from the same endpoints — `1/sqrt(dx²+dy²)` scaled by the same thickness — and packed the SAME
   * colour string. Called through `processVisibleItem` twice per edge that was two square roots and
   * two `floatColor` lookups per edge per frame (86k of each at the "thicc" fixture). The frame
   * assembly computes the geometry once and writes both programs from it; `processVisibleItem` above
   * is the same computation kept for the fork's signature, so there is still exactly one copy of
   * each formula.
   */
  writeInstance(
    index: number,
    x1: number, y1: number, x2: number, y2: number,
    n1: number, n2: number,
    radius: number,
    packedColor: number,
  ): void {
    const base = index * this.stride
    this.array[base] = x1
    this.array[base + 1] = y1
    this.array[base + 2] = x2
    this.array[base + 3] = y2
    this.array[base + 4] = n1
    this.array[base + 5] = n2
    this.array[base + 6] = packedColor
    this.array[base + 7] = radius
  }

  /** :fp edge-clamped/index.ts:86-99 `setUniforms`. */
  setUniforms(params: RenderParams): void {
    const gl = this.gl as unknown as {
      uniform1f: (l: unknown, v: number) => void
      uniformMatrix3fv: (l: unknown, t: boolean, v: Float32Array) => void
    }
    if (gl.uniformMatrix3fv) gl.uniformMatrix3fv(this.uniform('u_matrix'), false, params.matrix)
    if (gl.uniform1f) {
      gl.uniform1f(this.uniform('u_zoomRatio'), params.zoomRatio)
      gl.uniform1f(this.uniform('u_sizeRatio'), params.sizeRatio)
      gl.uniform1f(this.uniform('u_correctionRatio'), params.correctionRatio)
      gl.uniform1f(this.uniform('u_pixelRatio'), params.pixelRatio)
      gl.uniform1f(this.uniform('u_feather'), params.antiAliasingFeather)
      gl.uniform1f(this.uniform('u_minEdgeThickness'), params.minEdgeThickness)
      gl.uniform1f(this.uniform('u_lengthToThicknessRatio'), EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO)
    }
  }
}
