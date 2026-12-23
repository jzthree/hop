import { describe, expect, it } from "vitest";
import { createResizeSchedule } from "../src/utils/resizeSchedule";

// A hand-driven clock: timers fire only when the test advances time, and a
// fit can be given a cost (how long it takes) to check the slow-fit spacing.
function clock() {
  let t = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (id: unknown) => { timers.delete(id as number); },
    spend: (ms: number) => { t += ms; },
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | null = null;
        for (const e of timers) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
        if (!next) break;
        timers.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
      }
      t = Math.max(t, end);
    }
  };
}

function setup(fitCost = 0) {
  const c = clock();
  const fits: number[] = [];
  const s = createResizeSchedule(() => { fits.push(c.now()); c.spend(fitCost); }, { now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  return { c, fits, s };
}

describe("resize schedule: fit at once, follow a drag, fit the end", () => {
  it("fits a single change at once, not after a wait", () => {
    const { c, fits, s } = setup();
    s.changed();
    c.advance(1);
    expect(fits).toEqual([0]);
    c.advance(1000);
    expect(fits).toEqual([0]);
  });

  it("follows a drag about every 100 ms and fits its end once it stops", () => {
    const { c, fits, s } = setup();
    // A one-second drag: a change every 16 ms.
    for (let i = 0; i < 63; i++) { s.changed(); c.advance(16); }
    const dragEnd = c.now();
    c.advance(1000);
    // Following: never two fits closer than 100 ms while the box keeps changing.
    for (let i = 1; i < fits.length - 1; i++) expect(fits[i] - fits[i - 1]).toBeGreaterThanOrEqual(100);
    expect(fits.length).toBeGreaterThanOrEqual(9);
    expect(fits.length).toBeLessThanOrEqual(12);
    // The end: within 40 ms of the last change.
    expect(fits[fits.length - 1]).toBeLessThanOrEqual(dragEnd + 40);
    expect(fits[fits.length - 1]).toBeGreaterThanOrEqual(dragEnd - 16);
  });

  it("fits a change that lands right after a fit once the box is still", () => {
    const { c, fits, s } = setup();
    s.changed();          // a panel opens...
    c.advance(16);
    s.changed();          // ...and the frame after, a second adjustment
    c.advance(1000);
    expect(fits).toEqual([0, 56]);
  });

  it("spaces fits out when a fit is slow (a long history to reflow)", () => {
    const { c, fits, s } = setup(80);
    for (let i = 0; i < 63; i++) { s.changed(); c.advance(16); }
    c.advance(2000);
    // 80 ms fits: at least 4x that between fits while dragging.
    for (let i = 1; i < fits.length - 1; i++) expect(fits[i] - fits[i - 1]).toBeGreaterThanOrEqual(320);
    expect(fits.length).toBeLessThanOrEqual(5);
  });

  it("runs nothing after dispose", () => {
    const { c, fits, s } = setup();
    s.changed();
    s.dispose();
    c.advance(1000);
    s.changed();
    c.advance(1000);
    expect(fits).toEqual([]);
  });
});
