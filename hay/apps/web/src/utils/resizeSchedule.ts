// When to refit the terminal as its box changes size.
//
// A fit is a SIGWINCH: the agent redraws, and Antigravity reprints its
// conversation. So a drag must not fit on every frame. But waiting for the
// box to go still before fitting at all (the old 150 ms debounce) made every
// resize late, including the ones that are a single change: a panel opening,
// the rail collapsing, a rotation, a font change of the box.
//
// So:
//   - the first change after a still period fits at once (next task);
//   - while the box keeps changing, it fits at most every `dragFitMs`, so the
//     terminal follows a drag instead of freezing for its whole length;
//   - once the box has been still for `settleMs`, it fits the final size.
// A slow fit (reflowing a very long history) spaces fits out further, to a
// multiple of what the last one cost, so a drag never becomes back-to-back
// reflows.

export type ResizeScheduleOptions = {
  /** Least time between two fits while the box keeps changing. */
  dragFitMs?: number;
  /** Fit the final size once the box has been still this long. */
  settleMs?: number;
  /** A slow fit spaces fits out to this multiple of its cost. */
  slowFactor?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

export type ResizeSchedule = {
  /** The box changed size (call from a ResizeObserver). */
  changed(): void;
  /** Stop: no fit runs after this. */
  dispose(): void;
};

export const DRAG_FIT_MS = 100;
export const SETTLE_MS = 40;

export function createResizeSchedule(fit: () => void, options: ResizeScheduleOptions = {}): ResizeSchedule {
  const dragFitMs = options.dragFitMs ?? DRAG_FIT_MS;
  const settleMs = options.settleMs ?? SETTLE_MS;
  const slowFactor = options.slowFactor ?? 4;
  const now = options.now ?? (() => performance.now());
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => window.setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((id: unknown) => window.clearTimeout(id as number));

  let lastFitAt = -Infinity;
  let cost = 0;
  let pending = false;
  let soon: unknown = null;
  let still: unknown = null;
  let disposed = false;

  const cancel = () => {
    if (soon !== null) { clearTimer(soon); soon = null; }
    if (still !== null) { clearTimer(still); still = null; }
  };

  const run = () => {
    cancel();
    if (disposed || !pending) return;
    pending = false;
    const start = now();
    try {
      fit();
    } finally {
      const end = now();
      cost = end - start;
      lastFitAt = end;
    }
  };

  return {
    changed() {
      if (disposed) return;
      pending = true;
      if (still !== null) clearTimer(still);
      still = setTimer(() => { still = null; run(); }, Math.max(settleMs, cost * 2));
      if (soon !== null) return;
      const gap = Math.max(dragFitMs, cost * slowFactor);
      soon = setTimer(() => { soon = null; run(); }, Math.max(0, lastFitAt + gap - now()));
    },
    dispose() {
      disposed = true;
      cancel();
    }
  };
}
