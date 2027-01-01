import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { attachTouchScroll } from "../src/utils/touchScroll";

describe("attachTouchScroll", () => {
  const mkTerm = (type = "normal", viewportY = 500, baseY = 1000) => ({
    scrolled: [] as number[],
    scrollLines(n: number) { this.scrolled.push(n); viewportY = Math.max(0, Math.min(baseY, viewportY + n)); },
    buffer: { active: { type, baseY, get viewportY() { return viewportY; } } }
  });
  const sum = (t: { scrolled: number[] }) => t.scrolled.reduce((a, b) => a + b, 0);

  let el: HTMLElement;
  let rafCbs: FrameRequestCallback[];
  let now: number;
  const frame = () => { const cbs = rafCbs; rafCbs = []; now += 16; cbs.forEach((cb) => cb(now)); };
  const touch = (type: string, points: [number, number][]) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, "touches", { value: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
    el.dispatchEvent(e);
    return e;
  };
  /** One finger from y0 to y1 (and x0 to x1) in steps, a frame apart; the events it made. */
  const drag = (y0: number, y1: number, x0 = 100, x1 = 100, steps = 8) => {
    const events = [touch("touchstart", [[x0, y0]])];
    for (let i = 1; i <= steps; i++) { now += 16; events.push(touch("touchmove", [[x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps]])); frame(); }
    return events;
  };

  beforeEach(() => {
    el = document.createElement("div");
    document.body.appendChild(el);
    rafCbs = [];
    now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (rafCbs.push(cb), rafCbs.length));
    vi.stubGlobal("cancelAnimationFrame", () => { rafCbs = []; });
  });
  afterEach(() => { el.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("a finger pulled down shows earlier lines, one line per line of travel, and the browser does not pan", () => {
    const term = mkTerm();
    attachTouchScroll(el, () => term, () => 10);
    const events = drag(100, 300);
    expect(sum(term)).toBe(-20);
    expect(events.slice(1).every((e) => e.defaultPrevented)).toBe(true);
    expect(events[0].defaultPrevented).toBe(false); // a tap or a long press is still the browser's
  });

  it("a flick keeps going after the finger lifts, then stops", () => {
    const term = mkTerm();
    attachTouchScroll(el, () => term, () => 10);
    drag(100, 300);
    const atLift = sum(term);
    touch("touchend", []);
    for (let i = 0; i < 400 && rafCbs.length; i++) frame();
    expect(sum(term)).toBeLessThan(atLift - 10);
    expect(rafCbs.length).toBe(0);
  });

  it("the next touch stops a coasting flick", () => {
    const term = mkTerm();
    attachTouchScroll(el, () => term, () => 10);
    drag(100, 300);
    touch("touchend", []);
    frame(); frame();
    touch("touchstart", [[100, 200]]);
    const held = sum(term);
    for (let i = 0; i < 20; i++) frame();
    expect(sum(term)).toBe(held);
  });

  it("a sideways drag is left to the browser, to pan a wide screen", () => {
    const term = mkTerm();
    attachTouchScroll(el, () => term, () => 10);
    const events = drag(100, 110, 100, 300);
    expect(term.scrolled).toEqual([]);
    expect(events.some((e) => e.defaultPrevented)).toBe(false);
  });

  it("a full-screen program has no scrollback: nothing is scrolled and the drag stays the browser's", () => {
    const term = mkTerm("alternate", 0, 0);
    attachTouchScroll(el, () => term, () => 10);
    const events = drag(100, 300);
    expect(term.scrolled).toEqual([]);
    expect(events.some((e) => e.defaultPrevented)).toBe(false);
  });

  it("at the newest line a finger pushed up is the browser's; at the oldest, one pulled down", () => {
    const bottom = mkTerm("normal", 1000, 1000), top = mkTerm("normal", 0, 1000);
    const off = attachTouchScroll(el, () => bottom, () => 10);
    expect(drag(300, 100).some((e) => e.defaultPrevented)).toBe(false);
    off();
    attachTouchScroll(el, () => top, () => 10);
    expect(drag(100, 300).some((e) => e.defaultPrevented)).toBe(false);
    expect(bottom.scrolled.concat(top.scrolled)).toEqual([]);
  });

  it("a box panned down pans back up before the scrollback moves", () => {
    const term = mkTerm();
    Object.defineProperty(el, "scrollTop", { value: 40, configurable: true });
    attachTouchScroll(el, () => term, () => 10);
    expect(drag(100, 300).some((e) => e.defaultPrevented)).toBe(false);
    expect(term.scrolled).toEqual([]);
  });

  it("two fingers are the browser's, and nothing is listened to once removed", () => {
    const term = mkTerm();
    const off = attachTouchScroll(el, () => term, () => 10);
    touch("touchstart", [[100, 100], [200, 100]]);
    expect(touch("touchmove", [[100, 200], [200, 200]]).defaultPrevented).toBe(false);
    off();
    drag(100, 300);
    expect(term.scrolled).toEqual([]);
  });
});
