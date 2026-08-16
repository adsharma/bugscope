// Vendored from unstoppable@996723a — packages/field/src/lod/keyedTween.ts — deviations:
// (1) the `nearestWithin` import points at "./nearest" instead of "./cluster2d" (bugscope vendors
//     only that one helper out of cluster2d — see nearest.ts).
// (2) `ReconcileOpts.successorOf?: (key) => string | null | undefined` — an OPTIONAL, AUTHORITATIVE
//     answer to "which live sprite does this exiting one travel into?", consulted in the EXIT/merge
//     step in place of the spatial `nearestWithin(live, ..., mergeRadius)` search. Supplied ⇒ the
//     spatial fallback is skipped ENTIRELY: a returned live key is the travel target, and
//     null/undefined means fade in place. Omitted ⇒ every existing call site and test takes the
//     original spatial path unchanged.
// WHY: the host's two node sets come from a HIERARCHY, which knows exactly which node succeeds
// which — and the spatial guess disagreed with it more often than it agreed (measured on the
// bugscope fixture: 2 of 25 adoptions correct on a leaf drill, because the incoming layout's
// coordinates have nothing to do with the outgoing one's). The nearest LIVE sprite is a good guess
// only when no better answer exists; when one does, guessing is strictly worse. UPSTREAM CANDIDATE
// for unstoppable's packages/field.
// keyedTween — the keyed, EMA-tweened sprite layer behind the clustered overview
// rung (ForceCanvas Phase 2/3). Extracted VERBATIM from ForceCanvas.renderClusters
// so the reconcile lifecycle lives in one named, unit-tested, THREE-FREE unit — the
// seed of a future "coordinated layout" seam (the graph→timeline gravity morph will
// be the second consumer). This is a behavior-PRESERVING lift, not a redesign: it is
// deliberately fitted to the CURRENT consumer (clusters) and does NOT speculatively
// generalize channels/dimensions for the unbuilt morph — that generalization will be
// revealed when the morph is built.
//
// One persistent sprite per stable `key`, holding its DISPLAYED value (x/y/radius/
// count) eased toward the live target — so centroids GLIDE (not snap every frame)
// and count badges tween across cell-flip transients rather than jumping. Splits
// give children NEW keys; a child adopts the nearest DISAPPEARING sprite (its parent)
// and is born at its pos so the ease carries it OUT. A vanished sprite shrinks to
// nothing (radius→0), sliding into its nearest LIVE successor on a merge before it
// dies. THREE-FREE on purpose (like cluster2d / useGraphView) — pure arithmetic, so
// it never drags `three` into a chunk. The consumer projects the eased WORLD values
// into screen space and writes instance matrices / badges.

import { nearestWithin } from "./nearest";

// A live layout target for one frame: a stable `key`, its WORLD centroid, and the
// RESTING radius + count the sprite should ease toward. The consumer computes
// `radius` (it owns the count→radius conversion, which reads render props) so this
// layer stays render-agnostic — it only ever eases the numbers it's handed.
export interface TweenTarget {
  key: string;
  x: number;
  y: number;
  radius: number;
  count: number;
}

// A persistent sprite: DISPLAYED value eased toward `target*`. `seen` is true when
// the key is present in THIS frame's targets — the draw loop badges only `seen`
// sprites (an exiting merge-traveller drops its label to its live successor).
export interface Tweened {
  key: string;
  x: number; y: number; radius: number; count: number;
  targetX: number; targetY: number; targetRadius: number; targetCount: number;
  seen: boolean;
}

export interface ReconcileOpts {
  ease: number;        // EMA factor toward target each frame (0..1) — was CLUSTER_EASE
  adoptRadius: number; // ENTER adopts the nearest EXITING sprite within this world radius — was ADOPT_WORLD
  mergeRadius: number; // EXIT travels into the nearest LIVE sprite within this world radius — was MERGE_WORLD
  exitRadius: number;  // delete a vanished sprite once its eased radius drops below this — was the 0.5 literal
  // DEVIATION (2). The AUTHORITATIVE successor of an exiting key, when the consumer knows one: a
  // live key to travel into, or null/undefined to fade in place. Supplied ⇒ mergeRadius is not
  // consulted at all. Omitted ⇒ the original spatial merge.
  successorOf?: (key: string) => string | null | undefined;
}

export class KeyedTweenLayer {
  // One persistent sprite per stable key (insertion-ordered — the draw loop relies
  // on stable order for instance indices under the render pool cap).
  private sprites = new Map<string, Tweened>();
  private seen = new Set<string>();      // keys present THIS frame (cleared per reconcile)
  private _targets: TweenTarget[] = [];  // materialized target refs (reused; handles single-use iterables)
  private _live: Tweened[] = [];         // post-ease survivors to draw this frame (reused)

  /**
   * Reconcile the persistent sprites toward this frame's `targets`: ENTER-adopt new
   * keys / UPDATE existing toward their live target, EXIT-travel vanished sprites
   * into their nearest successor while fading, ease every sprite, and drop faded
   * exits. After this returns, `live` holds the sprites to draw. Mirrors exactly the
   * former ForceCanvas.renderClusters reconcile (steps 1–5).
   */
  reconcile(targets: Iterable<TweenTarget>, opts: ReconcileOpts): void {
    const { ease, adoptRadius, mergeRadius, exitRadius, successorOf } = opts;

    // Materialize targets once (may be a single-use iterable; we iterate twice).
    const T = this._targets;
    T.length = 0;
    for (const t of targets) T.push(t);

    // 1. Compute seenKeys (keys present THIS frame).
    this.seen.clear();
    for (let i = 0; i < T.length; i++) this.seen.add(T[i].key);

    // 2. Snapshot EXITING sprites (key vanished this frame) at their CURRENT eased
    //    world pos BEFORE any enter mutates the map — a stable adoption source for
    //    enters (their parent) and the travellers for merges.
    const exiting: Array<{ key: string; x: number; y: number }> = [];
    for (const [key, sp] of this.sprites) {
      if (!this.seen.has(key)) exiting.push({ key, x: sp.x, y: sp.y });
    }

    // 3. RECONCILE / ENTER-adopt — enter new cell keys / update existing, always
    //    toward the live target (WORLD centroid + resting radius + count).
    for (let i = 0; i < T.length; i++) {
      const s = T[i];
      let sp = this.sprites.get(s.key);
      if (!sp) {
        // ENTER. A split gives children NEW keys; born at their own centroid they'd
        // fade up in place (a pop). Instead adopt the nearest DISAPPEARING sprite
        // within adoptRadius (the parent) and be born at ITS pos, so the ease carries
        // the child OUT from where the parent was. No source in range → a genuine
        // enter, born at its own centroid (no origin-fly).
        const j = nearestWithin(exiting, s.x, s.y, adoptRadius);
        const bx = j >= 0 ? exiting[j].x : s.x;
        const by = j >= 0 ? exiting[j].y : s.y;
        sp = {
          key: s.key,
          x: bx, y: by, radius: s.radius, count: s.count,
          targetX: s.x, targetY: s.y, targetRadius: s.radius, targetCount: s.count,
          seen: true,
        };
        this.sprites.set(s.key, sp);
      }
      // UPDATE (also runs for a fresh ENTER — a no-op, targets already match).
      sp.targetX = s.x;
      sp.targetY = s.y;
      sp.targetRadius = s.radius;
      sp.targetCount = s.count;
      sp.seen = true;
    }

    // 4. EXIT / merge-travel — a vanished sprite shrinks to nothing (radius→0). On a
    //    merge it should SLIDE into its successor: retarget toward the nearest LIVE
    //    sprite's TARGET pos within mergeRadius (targets set in step 3) while fading.
    //    No successor in range → fade in place.
    //    DEVIATION (2): with `successorOf` supplied the successor is NAMED rather than
    //    searched for — same retarget onto its TARGET pos, no radius, no guess, and an
    //    unnamed (or not-live) key fades in place.
    const live: Array<{ key: string; x: number; y: number }> = [];
    for (const key of this.seen) {
      const sp = this.sprites.get(key);
      if (sp) live.push({ key, x: sp.targetX, y: sp.targetY });
    }
    for (const e of exiting) {
      const sp = this.sprites.get(e.key);
      if (!sp) continue;
      if (successorOf) {
        const key = successorOf(e.key);
        if (key !== null && key !== undefined && this.seen.has(key)) {
          const into = this.sprites.get(key);
          if (into) { sp.targetX = into.targetX; sp.targetY = into.targetY; }
        }
      } else {
        const j = nearestWithin(live, sp.x, sp.y, mergeRadius);
        if (j >= 0) { sp.targetX = live[j].x; sp.targetY = live[j].y; }
      }
      sp.targetRadius = 0;
      sp.seen = false;
    }

    // 5. EASE toward targets, drop faded exits, and collect the survivors for draw.
    //    A shrunk-away exit sprite is deleted. The consumer clamps to its render pool.
    const L = this._live;
    L.length = 0;
    for (const [key, sp] of this.sprites) {
      sp.x += (sp.targetX - sp.x) * ease;
      sp.y += (sp.targetY - sp.y) * ease;
      sp.radius += (sp.targetRadius - sp.radius) * ease;
      sp.count += (sp.targetCount - sp.count) * ease;
      if (!this.seen.has(key) && sp.radius < exitRadius) { this.sprites.delete(key); continue; } // exited + faded
      L.push(sp);
    }
  }

  /** The sprites to draw this frame (post-ease, non-deleted), in stable key order. */
  get live(): Tweened[] { return this._live; }

  /** Reset all sprite state — call on any graph/backend/count swap (was superSprites.clear()). */
  clear(): void {
    this.sprites.clear();
    this.seen.clear();
    this._live.length = 0;
    this._targets.length = 0;
  }
}
