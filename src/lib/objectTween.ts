// The object-tween plan: d3-interpolate-style smooth interpolation between nested numeric
// structures, hand-rolled for a zero-allocation hot path. This module is the pure half —
// compile a plan, apply a plan — and `raf.tween` (lib/rafLoop.ts) is the scheduling half:
// a tween IS a timed animation whose onTick applies the plan.
//
// WHY THIS EXISTS, DECISION BY DECISION:
//
// 1. MUTATE THE SUBJECT IN PLACE — no output object is ever produced. This is not a shortcut;
//    it is the codebase's architecture. Sigma retains the very attribute objects we hand it
//    (vendor survey: `nodeAttributes = nodes.map(n => n.attributes)`), and the entire render
//    path is "mutate the retained objects, then one refresh per frame". An interpolator that
//    returned fresh objects per tick would allocate at frame rate AND be unreadable by anything
//    holding the originals.
//
// 2. COMPILE ONCE PER START, ZERO ALLOCATIONS PER TICK. Starting a tween walks the target
//    against the subject ONCE and flattens every animated leaf into parallel arrays: the holder
//    object reference, the property key (or array index), a `from` Float64Array captured from
//    the subject's CURRENT values, and a `to` Float64Array. The per-tick apply is then a single
//    indexed loop writing `from[i] + (to[i] - from[i]) * eased` through `holder[key]` — no
//    recursion, no key iteration, no allocation, nothing for the GC on the hot path. Starts may
//    allocate (the plan; O(leaves), and a retarget recompiles — cheap and allowed); ticks never.
//
// 3. NUMERIC LEAVES ONLY. Animatable: numbers, nested objects of numbers, number arrays
//    (element-wise, holder = the array itself, key = the index). Everything else SNAPS: a
//    non-numeric target value, a NaN on either side, or a leaf whose current subject value is
//    not a finite number is assigned outright at compile time (t = 0) and never interpolated.
//    Arrays must be EQUAL LENGTH to interpolate; on mismatch the leaf snaps at start — the
//    subject array is resized and overwritten IN PLACE (same reference, no aliasing of the
//    target's array). This diverges from d3's min-length blend deliberately: mixed-length
//    blending has no honest visual meaning here, and snap is simpler to reason about.
//    Snapped non-numeric/object values are assigned as-is (by reference) — a snap is "set it",
//    not "blend it".
//
// 4. PARTIAL TARGETS. Only leaves present in the target animate; every other property of the
//    subject is untouched. This mirrors the sigma fork's Camera.animate(Partial<CameraState>)
//    merge semantics — animate what was named, leave the rest alone.
//
// 5. PING/PONG CONTINUITY is a property of WHERE `from` comes from: the subject's current,
//    possibly mid-flight values at compile time. Retargeting under the same id (rafLoop's
//    same-id-replaces rule) cancels the predecessor and compiles a fresh plan from wherever the
//    predecessor left the subject — so an interrupted toggle reverses smoothly from its exact
//    mid-flight position instead of jumping to either end. That continuity is the point of the
//    feature. The target's SHAPE may differ across retargets; each start compiles its own plan.
//
// 6. EXACT ENDPOINTS. The final tick (t === 1, guaranteed exact-once by the animation
//    primitive) writes `to[i]` VERBATIM via applyTweenPlanFinal — never the computed
//    `from + (to - from) * 1`, which is not bit-exact in floating point. A settled tween rests
//    on exactly the values asked for. (An easing that returns exactly 1 mid-flight would land
//    the interpolated write on computed-1 momentarily — benign for monotonic easings.)

/** The shape a tween target may take over a subject T: any subset of its numeric structure. */
export type TweenTargetOf<T> = {
  [K in keyof T]?: T[K] extends number ? number
    : T[K] extends readonly number[] ? readonly number[]
    : T[K] extends object ? TweenTargetOf<T[K]>
      : T[K]
}

/** A leaf holder: any object (or array) we write one numeric property/index into per tick. */
type LeafHolder = Record<string | number, number>

export interface TweenPlan {
  /** Parallel arrays, one entry per animated numeric leaf. */
  holders: LeafHolder[]
  keys: (string | number)[]
  from: Float64Array
  to: Float64Array
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && !Number.isNaN(value)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Walk `target` against `subject`, snap what cannot interpolate (see rules 3–4 above), and
 * collect every animatable numeric leaf. COMPILE IS ALSO THE t=0 SNAP APPLICATION: by the time
 * this returns, every snapped value is already on the subject.
 */
export function compileTweenPlan(subject: object, target: object): TweenPlan {
  const holders: LeafHolder[] = []
  const keys: (string | number)[] = []
  const from: number[] = []
  const to: number[] = []

  const visit = (holder: Record<string, unknown>, targetNode: Record<string, unknown>) => {
    for (const key of Object.keys(targetNode)) {
      const targetValue = targetNode[key]
      if (targetValue === undefined) continue // absent leaf: partial-target semantics, untouched
      const currentValue = holder[key]

      if (typeof targetValue === 'number') {
        if (isFiniteNumber(targetValue) && isFiniteNumber(currentValue)) {
          holders.push(holder as LeafHolder)
          keys.push(key)
          from.push(currentValue)
          to.push(targetValue)
        } else {
          holder[key] = targetValue // NaN on either side, or non-numeric current: snap
        }
        continue
      }

      if (Array.isArray(targetValue)) {
        const currentArray = holder[key]
        if (Array.isArray(currentArray) && currentArray.length === targetValue.length) {
          let allNumeric = true
          for (let i = 0; i < targetValue.length; i++) {
            if (!isFiniteNumber(targetValue[i]) || !isFiniteNumber(currentArray[i])) {
              allNumeric = false
              break
            }
          }
          if (allNumeric) {
            for (let i = 0; i < targetValue.length; i++) {
              holders.push(currentArray as unknown as LeafHolder)
              keys.push(i)
              from.push(currentArray[i] as number)
              to.push(targetValue[i] as number)
            }
            continue
          }
        }
        // Length mismatch (or non-numeric elements): snap IN PLACE — resize and overwrite the
        // subject's own array so its reference survives and the target's array is never aliased.
        if (Array.isArray(currentArray)) {
          currentArray.length = targetValue.length
          for (let i = 0; i < targetValue.length; i++) currentArray[i] = targetValue[i]
        } else {
          holder[key] = targetValue.slice()
        }
        continue
      }

      if (isPlainRecord(targetValue)) {
        if (isPlainRecord(currentValue)) {
          visit(currentValue, targetValue)
        } else {
          holder[key] = targetValue // subject lacks the structure: snap the branch on as-is
        }
        continue
      }

      holder[key] = targetValue // string, boolean, null, …: snap
    }
  }

  visit(subject as Record<string, unknown>, target as Record<string, unknown>)

  return {
    holders,
    keys,
    from: Float64Array.from(from),
    to: Float64Array.from(to),
  }
}

/** One interpolated write per leaf. The zero-allocation hot path — nothing here allocates. */
export function applyTweenPlan(plan: TweenPlan, eased: number): void {
  const { holders, keys, from, to } = plan
  for (let i = 0; i < holders.length; i++) {
    holders[i][keys[i]] = from[i] + (to[i] - from[i]) * eased
  }
}

/** The final tick: `to` values verbatim — exact endpoints, no floating-point drift at rest. */
export function applyTweenPlanFinal(plan: TweenPlan): void {
  const { holders, keys, to } = plan
  for (let i = 0; i < holders.length; i++) {
    holders[i][keys[i]] = to[i]
  }
}
