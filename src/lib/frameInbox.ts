// A latest-reading mailbox between input handlers and the frame loop.
//
// The pattern: an event handler (camera `updated`, drag `moveBody`) fires at pointer-event rates,
// inside the browser's input dispatch — the worst possible place to do real work. So the handler
// only RECORDS: it posts its reading here and wakes the loop. The frame then `take()`s at most one
// reading per tick and does everything downstream of it once, from the rAF callback. Intermediate
// readings are deliberately dropped — a coalescing consumer only ever wants the latest one, and
// the frame that consumes it repaints exactly once whatever the event rate was.
//
// Deliberately dumb: one slot, overwrite on post, consume on take. The inbox itself allocates
// nothing after construction — post/take/isEmpty touch two closure variables and nothing else
// (callers allocate their own small reading objects per event, which is theirs to decide).
// `isEmpty` exists for the loop's parking predicate: a reading posted after this frame's take
// (sigma can emit events synchronously from inside a render) must hold the loop open, not be
// lost to a park.

export interface FrameInbox<T> {
  /**
   * Record a reading, replacing any unconsumed one. Returns whether the reading CHANGED: true
   * when the inbox was empty, otherwise whatever the equality says about the reading it replaces.
   * (With the default `Object.is`, two distinct objects always count as changed — pass a custom
   * equality to get value semantics.)
   */
  post(reading: T): boolean
  /** Consume the latest reading, or null when nothing was posted since the last take. */
  take(): T | null
  /** Is there an unconsumed reading? For the parking predicate — does not consume. */
  isEmpty(): boolean
}

export function createFrameInbox<T>(equals: (a: T, b: T) => boolean = Object.is): FrameInbox<T> {
  // A separate flag rather than `reading !== null`, so T may itself contain null-ish values.
  let reading: T | null = null
  let hasReading = false

  return {
    post(next: T): boolean {
      const changed = !hasReading || !equals(reading as T, next)
      reading = next
      hasReading = true
      return changed
    },
    take(): T | null {
      if (!hasReading) return null
      const taken = reading as T
      reading = null
      hasReading = false
      return taken
    },
    isEmpty(): boolean {
      return !hasReading
    },
  }
}
