import { describe, it, expect } from 'vitest'
import { applyTweenPlan, applyTweenPlanFinal, compileTweenPlan } from './objectTween.ts'

describe('compileTweenPlan / applyTweenPlan', () => {
  it('captures from-values at compile time and interpolates numeric leaves', () => {
    const subject = { x: 10, nested: { y: -4 } }
    const plan = compileTweenPlan(subject, { x: 20, nested: { y: 4 } })
    applyTweenPlan(plan, 0)
    expect(subject).toEqual({ x: 10, nested: { y: -4 } })
    applyTweenPlan(plan, 0.25)
    expect(subject).toEqual({ x: 12.5, nested: { y: -2 } })
    applyTweenPlanFinal(plan)
    expect(subject).toEqual({ x: 20, nested: { y: 4 } })
  })

  it('the final apply writes target values verbatim, not computed', () => {
    const subject = { x: 0.1 }
    const plan = compileTweenPlan(subject, { x: 0.3 })
    applyTweenPlan(plan, 1) // the computed form may drift…
    applyTweenPlanFinal(plan) // …the final form may not
    expect(subject.x).toBe(0.3)
  })

  it('interpolates equal-length number arrays element-wise through the same array reference', () => {
    const arr = [0, 10, 100]
    const subject = { arr }
    const plan = compileTweenPlan(subject, { arr: [10, 0, 200] })
    applyTweenPlan(plan, 0.5)
    expect(subject.arr).toBe(arr)
    expect(subject.arr).toEqual([5, 5, 150])
  })

  it('unequal-length arrays snap at compile time, in place (reference survives, no aliasing)', () => {
    const arr = [1, 2, 3]
    const subject = { arr }
    const target = [7, 8]
    const plan = compileTweenPlan(subject, { arr: target })
    expect(subject.arr).toBe(arr) // resized in place, same reference
    expect(subject.arr).toEqual([7, 8])
    expect(subject.arr).not.toBe(target) // the target's array is never adopted
    expect(plan.holders.length).toBe(0) // a snap animates nothing
  })

  it('non-numeric target values snap at compile time and never interpolate', () => {
    const subject = { x: 0, label: 'before', flag: false }
    const plan = compileTweenPlan(subject, { x: 10, label: 'after', flag: true })
    expect(subject.label).toBe('after')
    expect(subject.flag).toBe(true)
    applyTweenPlan(plan, 0.5)
    expect(subject).toEqual({ x: 5, label: 'after', flag: true })
  })

  it('NaN on either side snaps instead of interpolating', () => {
    const subject = { a: NaN, b: 5 }
    const plan = compileTweenPlan(subject, { a: 10, b: NaN })
    expect(subject.a).toBe(10)
    expect(Number.isNaN(subject.b)).toBe(true)
    expect(plan.holders.length).toBe(0)
  })

  it('a target branch the subject lacks snaps on whole', () => {
    const subject: { x: number; nested?: { y: number } } = { x: 0 }
    const plan = compileTweenPlan(subject, { nested: { y: 3 } })
    expect(subject.nested).toEqual({ y: 3 })
    expect(plan.holders.length).toBe(0)
  })

  it('applying a plan allocates nothing and touches only planned leaves', () => {
    const subject = { x: 0, untouched: { z: 9 } }
    const untouched = subject.untouched
    const plan = compileTweenPlan(subject, { x: 100 })
    const holdersBefore = plan.holders
    for (let i = 0; i <= 10; i++) applyTweenPlan(plan, i / 10)
    expect(plan.holders).toBe(holdersBefore) // the plan itself is inert across ticks
    expect(subject.untouched).toBe(untouched)
    expect(subject.untouched.z).toBe(9)
  })
})
