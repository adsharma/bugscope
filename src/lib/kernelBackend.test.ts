import { describe, it, expect } from 'vitest'
import {
  chooseKernelBackend,
  detectKernelSupport,
  normalizeKernelBackendOverride,
  WASM_NODE_THRESHOLD,
} from './kernelBackend.ts'

// The whole policy is one function, so the whole policy is one matrix: availability x size x
// override. The interesting cases are the ones where two of those disagree.

const AVAILABLE = { hasWorker: true, hasWasm: true }

describe('chooseKernelBackend — the size threshold', () => {
  it('sends a graph at or above the threshold to the worker, and everything below to ts-bh', () => {
    expect(chooseKernelBackend({ nodeCount: WASM_NODE_THRESHOLD, ...AVAILABLE })).toBe('wasm')
    expect(chooseKernelBackend({ nodeCount: WASM_NODE_THRESHOLD - 1, ...AVAILABLE })).toBe('ts-bh')
  })

  it('holds across the fixture ladder: Small/Medium stay on the main thread, Large and up do not', () => {
    // The ladder's real sizes (src/fixtures/syntheticGraphs.ts) — the point of the threshold is
    // that it lands BETWEEN the pictures a person actually switches between.
    expect(chooseKernelBackend({ nodeCount: 25, ...AVAILABLE })).toBe('ts-bh')      // hand fixture
    expect(chooseKernelBackend({ nodeCount: 500, ...AVAILABLE })).toBe('ts-bh')     // medium
    expect(chooseKernelBackend({ nodeCount: 5_000, ...AVAILABLE })).toBe('wasm')    // large
    expect(chooseKernelBackend({ nodeCount: 15_000, ...AVAILABLE })).toBe('wasm')   // thicc
    expect(chooseKernelBackend({ nodeCount: 50_000, ...AVAILABLE })).toBe('wasm')   // massive
  })

  it('never picks wasm for an empty graph', () => {
    expect(chooseKernelBackend({ nodeCount: 0, ...AVAILABLE })).toBe('ts-bh')
  })
})

describe('chooseKernelBackend — availability', () => {
  it('falls back to ts-bh when either half of the wasm path is missing', () => {
    const big = { nodeCount: 50_000 }
    expect(chooseKernelBackend({ ...big, hasWorker: false, hasWasm: true })).toBe('ts-bh')
    expect(chooseKernelBackend({ ...big, hasWorker: true, hasWasm: false })).toBe('ts-bh')
    expect(chooseKernelBackend({ ...big, hasWorker: false, hasWasm: false })).toBe('ts-bh')
  })

  it('lets availability beat an explicit override — a QA flag cannot conjure a Worker', () => {
    expect(chooseKernelBackend({
      nodeCount: 50_000, hasWorker: false, hasWasm: true, override: 'wasm',
    })).toBe('ts-bh')
  })
})

describe('chooseKernelBackend — the QA override', () => {
  it("'wasm' forces the worker below the threshold", () => {
    expect(chooseKernelBackend({ nodeCount: 10, ...AVAILABLE, override: 'wasm' })).toBe('wasm')
  })

  it("'ts-bh' forces the main thread above it", () => {
    expect(chooseKernelBackend({ nodeCount: 50_000, ...AVAILABLE, override: 'ts-bh' })).toBe('ts-bh')
  })

  it("'auto' and an omitted override are the same policy", () => {
    for (const nodeCount of [0, 10, WASM_NODE_THRESHOLD - 1, WASM_NODE_THRESHOLD, 50_000]) {
      expect(chooseKernelBackend({ nodeCount, ...AVAILABLE, override: 'auto' }))
        .toBe(chooseKernelBackend({ nodeCount, ...AVAILABLE }))
    }
  })
})

describe('normalizeKernelBackendOverride', () => {
  it('passes the three legal values through', () => {
    expect(normalizeKernelBackendOverride('auto')).toBe('auto')
    expect(normalizeKernelBackendOverride('wasm')).toBe('wasm')
    expect(normalizeKernelBackendOverride('ts-bh')).toBe('ts-bh')
  })

  it("reads anything else — undefined, a typo, a number, a truthy object — as 'auto'", () => {
    for (const value of [undefined, null, '', 'WASM', 'tsbh', 'true', 1, {}, []]) {
      expect(normalizeKernelBackendOverride(value)).toBe('auto')
    }
  })
})

describe('detectKernelSupport', () => {
  it('reports no Worker under the node test environment, so no suite can ever spawn one', () => {
    // Load-bearing, not incidental: this is what makes every test in this repo run on ts-bh
    // without a single mock, and what keeps a stray KERNEL_BACKEND_OVERRIDE harmless in CI.
    expect(detectKernelSupport().hasWorker).toBe(false)
    expect(chooseKernelBackend({ nodeCount: 1e6, ...detectKernelSupport(), override: 'wasm' })).toBe('ts-bh')
  })
})
