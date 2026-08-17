// A recording CanvasRenderingContext2D stub for the node tests — the 2D twin of glTestStub.ts,
// and the same house pattern: it records every call the code under test makes, answers the few
// queries a painter asks (measureText, canvas.width/height), and is handed over through a cast at
// the call site because the real DOM type has ~100 members no test needs.
//
// WHY IT MEASURES TEXT THE WAY IT DOES: `drawSigmaLabel` and `drawSigmaEdgeLabel` size their
// boxes from `measureText(...).width`, and the edge painter ELLIPSISES in a `while` loop driven by
// it (draw.ts:161-166). A stub that answered 0 would make every box degenerate and the ellipsis
// loop unobservable, so width is a deterministic function of the string: 6px per character. Tests
// that care about exact geometry compute against the same 6.
//
// `canvas.width/height` are the BACKING-STORE dimensions on a real canvas (CSS px x dpr), which
// is precisely the mismatch drawSigmaLabel's box clamp trips over (draw.ts:64-65 reads them while
// x/y are CSS px). The stub therefore takes both, so that pre-existing quirk stays observable
// instead of being papered over.

export interface Recording2dCall {
  name: string
  args: unknown[]
}

export interface Recording2dOptions {
  /** CSS px. */
  width?: number
  /** CSS px. */
  height?: number
  /** Backing-store scale; canvas.width = width * pixelRatio. Defaults to 1. */
  pixelRatio?: number
  /** px per character for measureText. Defaults to 6. */
  charWidth?: number
}

export function createRecordingCtx2d(options: Recording2dOptions = {}) {
  const width = options.width ?? 800
  const height = options.height ?? 600
  const pixelRatio = options.pixelRatio ?? 1
  const charWidth = options.charWidth ?? 6

  const calls: Recording2dCall[] = []
  const record = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args })
    return undefined as never
  }

  const ctx = {
    canvas: { width: width * pixelRatio, height: height * pixelRatio },

    // State the painters set. Plain properties, so a test can read the LAST value written; the
    // interesting sequencing is captured by the call log instead.
    font: '',
    textBaseline: '' as CanvasTextBaseline,
    fillStyle: '' as string,
    strokeStyle: '' as string,
    shadowColor: '' as string,
    shadowBlur: 0,
    lineWidth: 0,

    clearRect: record('clearRect'),
    save: record('save'),
    restore: record('restore'),
    beginPath: record('beginPath'),
    closePath: record('closePath'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    quadraticCurveTo: record('quadraticCurveTo'),
    arc: record('arc'),
    fill: record('fill'),
    stroke: record('stroke'),
    scale: record('scale'),
    setTransform: record('setTransform'),
    fillText(text: string, x: number, y: number) {
      calls.push({ name: 'fillText', args: [text, x, y] })
    },
    measureText(text: string) {
      calls.push({ name: 'measureText', args: [text] })
      return { width: text.length * charWidth } as TextMetrics
    },
  }

  return {
    /** Hand this to code typed against the real context. */
    ctx: ctx as unknown as CanvasRenderingContext2D,
    /** The same object, untyped — for asserting on the recorded state properties. */
    raw: ctx,
    calls,
    charWidth,
    callsNamed(name: string) {
      return calls.filter(c => c.name === name)
    },
    /** Every string ever painted, in order. The cheapest oracle for "which labels were drawn". */
    texts() {
      return calls.filter(c => c.name === 'fillText').map(c => c.args[0] as string)
    },
    reset() {
      calls.length = 0
    },
  }
}

export type Recording2dView = ReturnType<typeof createRecordingCtx2d>
