import { describe, it, expect } from 'vitest'
import {
  CLUSTER_SIZE_BASE_DEFAULT,
  CLUSTER_SIZE_CAP_DEFAULT,
  CLUSTER_SIZE_SCALE_DEFAULT,
  NODE_SIZE_LEVER_DEFAULTS,
  NODE_SIZE_MIN_DEFAULT,
  NODE_SIZE_RANGE_DEFAULT,
  clusterNodeSize,
  realNodeSize,
} from './nodeSizing.ts'
import type { NodeSizeLevers } from './nodeSizing.ts'

describe('realNodeSize', () => {
  it('defaults to the landed constants — byte parity with App.tsx\'s old inline formula', () => {
    // The formula this replaces: `4 + (degree / maxDegree) * 12`.
    expect(realNodeSize(0, 10)).toBe(NODE_SIZE_MIN_DEFAULT)
    expect(realNodeSize(10, 10)).toBe(NODE_SIZE_MIN_DEFAULT + NODE_SIZE_RANGE_DEFAULT)
    expect(realNodeSize(5, 10)).toBe(4 + (5 / 10) * 12)
  })

  it('floors a degenerate maxDegree at 1 instead of dividing by zero', () => {
    expect(realNodeSize(3, 0)).toBe(realNodeSize(3, 1))
    expect(Number.isFinite(realNodeSize(3, 0))).toBe(true)
  })

  it('reads every field from an explicit lever bag', () => {
    const levers: NodeSizeLevers = { ...NODE_SIZE_LEVER_DEFAULTS, nodeSizeMin: 2, nodeSizeRange: 20 }
    expect(realNodeSize(0, 10, levers)).toBe(2)
    expect(realNodeSize(10, 10, levers)).toBe(22)
  })
})

describe('clusterNodeSize', () => {
  it('defaults to the landed constants — byte parity with App.tsx\'s old inline formula', () => {
    // The formula this replaces: `Math.min(34, 5 + Math.sqrt(hiddenCount || 1) * 3)`.
    expect(clusterNodeSize(1)).toBe(CLUSTER_SIZE_BASE_DEFAULT + Math.sqrt(1) * CLUSTER_SIZE_SCALE_DEFAULT)
    expect(clusterNodeSize(100)).toBe(CLUSTER_SIZE_CAP_DEFAULT)
    expect(clusterNodeSize(9)).toBe(5 + Math.sqrt(9) * 3)
  })

  it('treats an absent or zero hiddenCount as 1, not as sqrt(0)', () => {
    expect(clusterNodeSize(0)).toBe(clusterNodeSize(1))
    expect(clusterNodeSize(undefined)).toBe(clusterNodeSize(1))
  })

  it('caps at clusterSizeCap however large the member count is', () => {
    expect(clusterNodeSize(1_000_000)).toBe(CLUSTER_SIZE_CAP_DEFAULT)
  })

  it('reads every field from an explicit lever bag', () => {
    const levers: NodeSizeLevers = {
      ...NODE_SIZE_LEVER_DEFAULTS, clusterSizeBase: 1, clusterSizeScale: 1, clusterSizeCap: 5,
    }
    expect(clusterNodeSize(4, levers)).toBe(3)     // 1 + sqrt(4)*1 = 3, under the cap
    expect(clusterNodeSize(100, levers)).toBe(5)   // capped
  })
})
