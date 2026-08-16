// Vendored from unstoppable@996723a — demos/happy-path/src/rafLoop.ts — deviations: import path "@sage/force/raf" → "./sage/force/raf" (no workspace alias here). The shared singleton `raf` is the original's own export, unchanged.
import type { RafHandle } from "./sage/force/raf";

// The RafHandle neither package ships. @sage/force/raf.ts and @sage/field/raf.ts
// declare the interface twice and implement it zero times — on purpose: owning a
// scheduler is a HOST job, and a package that called requestAnimationFrame itself
// couldn't be driven by an app that already has a loop (space-client passes its
// pinia useRAF() store straight through this same shape).
//
// So the demo is the host, and this is the whole implementation. ONE loop, one
// Map, ids as keys — a callback re-added under an existing id replaces it rather
// than doubling up, which is what makes Field's random per-instance id and
// useForce's `force-sim-N` id safe to re-register across rebuilds.
//
// The loop is lazy in both directions: it starts on the first add() and stops
// itself when the last callback leaves, so a settled sim (useForce parks its own
// RAF at alphaMin) costs nothing until Field re-registers.
function createRafLoop(): RafHandle {
  const callbacks = new Map<string, () => void>();
  let frame = 0;

  function tick() {
    frame = requestAnimationFrame(tick);
    // Snapshot: a callback may add/remove during the frame (useForce's tick()
    // calls stop() the moment the sim settles), and mutating the Map mid-
    // iteration would skip its neighbour.
    for (const fn of [...callbacks.values()]) fn();
  }

  return {
    add(fn, opts) {
      callbacks.set(opts.id, fn);
      if (!frame) frame = requestAnimationFrame(tick);
    },
    remove(id) {
      callbacks.delete(id);
      if (callbacks.size === 0 && frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    },
  };
}

/** The demo's single loop — shared by useForce and every Field on the page. */
export const raf = createRafLoop();
