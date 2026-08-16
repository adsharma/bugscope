import { describe, it, expect } from 'vitest'
import { createFrameInbox } from './frameInbox.ts'

interface Reading {
  ratio: number
  animating: boolean
}

const sameReading = (a: Reading, b: Reading) => a.ratio === b.ratio && a.animating === b.animating

describe('createFrameInbox', () => {
  it('takes null when nothing was ever posted', () => {
    const inbox = createFrameInbox<Reading>()
    expect(inbox.take()).toBeNull()
  })

  it('hands back the posted reading', () => {
    const inbox = createFrameInbox<Reading>()
    const reading: Reading = { ratio: 2, animating: true }
    inbox.post(reading)
    expect(inbox.take()).toBe(reading)
  })

  it('take consumes: a second take is empty until the next post', () => {
    const inbox = createFrameInbox<Reading>()
    inbox.post({ ratio: 1, animating: false })
    inbox.take()
    expect(inbox.take()).toBeNull()
    inbox.post({ ratio: 3, animating: false })
    expect(inbox.take()).toEqual({ ratio: 3, animating: false })
  })

  it('overwrites: many posts between takes collapse to the LATEST reading', () => {
    const inbox = createFrameInbox<Reading>()
    inbox.post({ ratio: 1, animating: true })
    inbox.post({ ratio: 2, animating: true })
    inbox.post({ ratio: 3, animating: false })
    expect(inbox.take()).toEqual({ ratio: 3, animating: false })
    expect(inbox.take()).toBeNull()
  })

  it('post into an empty inbox always counts as changed', () => {
    const inbox = createFrameInbox<Reading>(sameReading)
    expect(inbox.post({ ratio: 1, animating: false })).toBe(true)
    inbox.take()
    // The baseline does not survive a take: the consumer acted on it, so the next reading is
    // news to the next frame whatever its value.
    expect(inbox.post({ ratio: 1, animating: false })).toBe(true)
  })

  it('detects change against the unconsumed reading with a custom equality', () => {
    const inbox = createFrameInbox<Reading>(sameReading)
    inbox.post({ ratio: 1, animating: false })
    expect(inbox.post({ ratio: 1, animating: false })).toBe(false)
    expect(inbox.post({ ratio: 2, animating: false })).toBe(true)
    expect(inbox.post({ ratio: 2, animating: true })).toBe(true)
  })

  it('an equal post still overwrites (the latest object is what take returns)', () => {
    const inbox = createFrameInbox<Reading>(sameReading)
    const first: Reading = { ratio: 1, animating: false }
    const second: Reading = { ratio: 1, animating: false }
    inbox.post(first)
    expect(inbox.post(second)).toBe(false)
    expect(inbox.take()).toBe(second)
  })

  it('defaults to Object.is, so two distinct objects always read as changed', () => {
    const inbox = createFrameInbox<Reading>()
    const reading: Reading = { ratio: 1, animating: false }
    inbox.post(reading)
    expect(inbox.post(reading)).toBe(false)                          // same object: unchanged
    expect(inbox.post({ ratio: 1, animating: false })).toBe(true)    // equal by value: still changed
  })

  it('isEmpty tracks the slot without consuming it', () => {
    const inbox = createFrameInbox<Reading>()
    expect(inbox.isEmpty()).toBe(true)
    inbox.post({ ratio: 1, animating: false })
    expect(inbox.isEmpty()).toBe(false)
    expect(inbox.isEmpty()).toBe(false)   // still there — isEmpty must not consume
    inbox.take()
    expect(inbox.isEmpty()).toBe(true)
  })

  it('carries null-ish reading values faithfully (the flag, not the value, is the state)', () => {
    const inbox = createFrameInbox<string | null>()
    inbox.post(null)
    expect(inbox.isEmpty()).toBe(false)
    expect(inbox.take()).toBeNull()       // indistinguishable from empty BY VALUE, by design…
    expect(inbox.isEmpty()).toBe(true)    // …but the flag was honest while it was held
  })
})
