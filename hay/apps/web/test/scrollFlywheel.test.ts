import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { attachScrollFlywheel, batchWheelInput, isDiscreteWheel } from "../src/utils/scrollFlywheel";

describe("isDiscreteWheel", () => {
  it("line-mode deltas are always a real wheel (Firefox)", () => {
    expect(isDiscreteWheel({ deltaMode: 1, deltaY: 3 })).toBe(true);
  });
  it("recognizes common notch sizes without mistaking large integer pans for a wheel", () => {
    expect(isDiscreteWheel({ deltaMode: 0, deltaY: 64 })).toBe(false);
    expect(isDiscreteWheel({ deltaMode: 0, deltaY: 100 })).toBe(true);
    expect(isDiscreteWheel({ deltaMode: 0, deltaY: -120 })).toBe(true);
  });
  it("small or fractional pixel deltas are trackpad pans — native inertia", () => {
    expect(isDiscreteWheel({ deltaMode: 0, deltaY: 6 })).toBe(false);
    expect(isDiscreteWheel({ deltaMode: 0, deltaY: 83.3333 })).toBe(false);
  });
});

describe("attachScrollFlywheel", () => {
  const mkTerm = (type = "normal") => {
    let viewportY = 5000;
    return {
      scrolled: [] as number[],
      scrollLines(n: number) {
        this.scrolled.push(n);
        viewportY += n;
      },
      buffer: { active: { type, get viewportY() { return viewportY; } } }
    };
  };

  let el: HTMLElement;
  let rafCbs: FrameRequestCallback[];
  let now: number;

  beforeEach(() => {
    vi.useFakeTimers();
    el = document.createElement("div");
    document.body.appendChild(el);
    rafCbs = [];
    now = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (rafCbs.push(cb), rafCbs.length));
    vi.stubGlobal("cancelAnimationFrame", () => { rafCbs = []; });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    el.remove();
  });

  const wheel = (deltaY: number, timeStamp: number) => {
    const e = new Event("wheel") as WheelEvent;
    Object.defineProperties(e, {
      deltaY: { value: deltaY },
      deltaMode: { value: 1 }, // line mode: unambiguous discrete wheel
      timeStamp: { value: timeStamp }
    });
    el.dispatchEvent(e);
  };

  const pumpFrames = (frames: number) => {
    for (let i = 0; i < frames && rafCbs.length; i++) {
      const cb = rafCbs.shift()!;
      now += 16;
      cb(now);
    }
  };

  it("a sustained spin glides after the wheel goes idle, then decays to a stop", () => {
    const term = mkTerm();
    const dispose = attachScrollFlywheel(el, () => term, { linesPerNotch: 4, lineHeightPx: () => 16 });
    wheel(-3, 0); wheel(-3, 50); wheel(-3, 100); wheel(-3, 150); // spin up
    expect(term.scrolled.length).toBe(0); // waiting for the next display frame
    vi.advanceTimersByTime(90); // idle → glide starts
    pumpFrames(200);
    const glided = term.scrolled.reduce((a, b) => a + b, 0);
    expect(glided).toBeLessThan(-16); // beyond the four 4-line notches
    expect(glided).toBeGreaterThan(-34); // bounded coast
    expect(rafCbs.length).toBe(0); // and came to a stop on its own
    dispose();
  });

  it("a single notch never glides — precise nudges stay precise", () => {
    const term = mkTerm();
    const dispose = attachScrollFlywheel(el, () => term, { linesPerNotch: 4, lineHeightPx: () => 16 });
    wheel(1, 0);
    vi.advanceTimersByTime(200);
    pumpFrames(50);
    expect(term.scrolled.reduce((sum, n) => sum + n, 0)).toBe(4);
    expect(term.scrolled.length).toBeGreaterThan(1); // eased across frames
    expect(rafCbs.length).toBe(0);
    dispose();
  });

  it("alternate screen gets no momentum (inertia would spray arrow keys)", () => {
    const term = mkTerm("alternate");
    const dispose = attachScrollFlywheel(el, () => term, { linesPerNotch: 4, lineHeightPx: () => 16 });
    wheel(-3, 0); wheel(-3, 40); wheel(-3, 80); wheel(-3, 120);
    vi.advanceTimersByTime(200);
    pumpFrames(50);
    expect(term.scrolled.length).toBe(0);
    dispose();
  });

  it("a keypress kills the glide instantly", () => {
    const term = mkTerm();
    const dispose = attachScrollFlywheel(el, () => term, { linesPerNotch: 4, lineHeightPx: () => 16 });
    wheel(-3, 0); wheel(-3, 50); wheel(-3, 100); wheel(-3, 150);
    vi.advanceTimersByTime(90);
    pumpFrames(2);
    const before = term.scrolled.length;
    window.dispatchEvent(new Event("keydown"));
    pumpFrames(50);
    expect(term.scrolled.length).toBe(before);
    dispose();
  });
});

describe("app-owned trackpad panning", () => {
  // A term in the state every Claude session runs: alt screen + tracking.
  const mkAppTerm = () => ({
    scrolled: [] as number[],
    scrollLines() { /* app-owned: local scroll must never happen */ },
    buffer: { active: { type: "alternate", viewportY: 0 } },
    modes: { mouseTrackingMode: "drag" }
  });

  let el: HTMLElement;
  let rafCbs: FrameRequestCallback[];

  beforeEach(() => {
    vi.useFakeTimers();
    el = document.createElement("div");
    document.body.appendChild(el);
    rafCbs = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (rafCbs.push(cb), rafCbs.length));
    vi.stubGlobal("cancelAnimationFrame", () => { rafCbs = []; });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    el.remove();
  });

  const pan = (deltaY: number, timeStamp: number, extra: Partial<WheelEvent> = {}) => {
    const e = new Event("wheel", { cancelable: true }) as WheelEvent;
    Object.defineProperties(e, {
      deltaY: { value: deltaY },
      deltaX: { value: (extra as { deltaX?: number }).deltaX ?? 0 },
      ctrlKey: { value: (extra as { ctrlKey?: boolean }).ctrlKey ?? false },
      deltaMode: { value: 0 }, // pixel mode, small deltas: a trackpad
      timeStamp: { value: timeStamp },
      clientX: { value: 10 },
      clientY: { value: 10 }
    });
    el.dispatchEvent(e);
    return e;
  };

  const drainFrames = (frames: number, stepMs = 16) => {
    let t = performance.now();
    for (let i = 0; i < frames && rafCbs.length; i++) {
      const cbs = rafCbs;
      rafCbs = [];
      t += stepMs;
      for (const cb of cbs) cb(t);
    }
  };

  it("takes ownership of the raw stream and re-emits paced line steps", () => {
    const term = mkAppTerm();
    const dispose = attachScrollFlywheel(el, () => term as never, {
      linesPerNotch: 4,
      lineHeightPx: () => 20
    });

    // Synthetic (our own) wheel events reach the app; count them.
    let forwarded = 0;
    el.addEventListener("wheel", (e) => { if (!e.defaultPrevented) forwarded++; });

    // A fast flick: 30 raw events of 15px each (0.75 lines apiece).
    let cancelled = 0;
    for (let i = 0; i < 30; i++) {
      const e = pan(15, i * 8);
      if (e.defaultPrevented) cancelled++;
    }
    expect(cancelled).toBe(30); // every RAW event was consumed, none leaked
    // Count arrivals per drained frame to verify pacing.
    let inFrame = 0;
    let maxPerFrame = 0;
    el.addEventListener("wheel", (e) => { if (!e.defaultPrevented) inFrame++; });
    for (let f = 0; f < 40 && rafCbs.length; f++) {
      inFrame = 0;
      drainFrames(1);
      maxPerFrame = Math.max(maxPerFrame, inFrame);
    }

    // A burst delivered before a single display frame can only leave
    // two frames of pending input, even when the app answers immediately.
    expect(forwarded).toBe(11);
    const maxBurst = 5; // APP_MAX_BURST
    expect(maxPerFrame).toBeLessThanOrEqual(maxBurst);
    expect(term.scrolled.length).toBe(0); // and nothing scrolled locally
    dispose();
  });

  it("a slow precise drag lands exactly one step per line crossed", () => {
    const term = mkAppTerm();
    const dispose = attachScrollFlywheel(el, () => term as never, {
      linesPerNotch: 4,
      lineHeightPx: () => 20
    });
    let forwarded = 0;
    el.addEventListener("wheel", (e) => { if (!e.defaultPrevented) forwarded++; });

    // 5px at a time: three events accumulate 15px — under one line, nothing
    // moves; the fourth crosses 20px and yields exactly one step.
    pan(5, 0); pan(5, 30); pan(5, 60);
    drainFrames(4);
    expect(forwarded).toBe(0);
    pan(5, 90);
    drainFrames(4);
    expect(forwarded).toBe(1);
    dispose();
  });

  it("holds after two bursts and resumes when output arrives during the gesture", () => {
    const term = mkAppTerm();
    let lastOutput = 0;
    let clock = 1000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => clock);
    const dispose = attachScrollFlywheel(el, () => term, {
      linesPerNotch: 4, lineHeightPx: () => 20, lastOutputAt: () => lastOutput
    });
    let count = 0;
    el.addEventListener("wheel", e => { if (!e.defaultPrevented) count++; });
    pan(20, clock);
    expect(count).toBe(1); // the first line does not wait for a frame
    for (let i = 0; i < 10; i++) pan(20, ++clock);
    clock += 16;
    drainFrames(1);
    expect(count).toBe(6);
    clock += 48;
    drainFrames(3);
    expect(count).toBe(6);
    lastOutput = clock;
    drainFrames(1);
    expect(count).toBe(11);
    nowSpy.mockRestore();
    dispose();
  });

  it("expires silent-app movement, and a reversal can always send the next step", () => {
    const term = mkAppTerm();
    const dispose = attachScrollFlywheel(el, () => term, {
      linesPerNotch: 4, lineHeightPx: () => 20, lastOutputAt: () => 0
    });
    const reports: number[] = [];
    el.addEventListener("wheel", e => { if (!e.defaultPrevented) reports.push(Math.sign(e.deltaY)); });
    for (let i = 0; i < 20; i++) pan(-20, i * 4);
    drainFrames(1);
    expect(reports).toEqual(Array(6).fill(-1));
    pan(20, 90);
    expect(reports[6]).toBe(1);
    for (let i = 0; i < 20; i++) pan(20, 100 + i * 4);
    drainFrames(1);
    const sent = reports.length;
    vi.advanceTimersByTime(500);
    drainFrames(100);
    expect(reports.length).toBe(sent);
    expect(rafCbs.length).toBe(0);
    dispose();
  });

  it("keeps large integer deltas in the pan and never adds a second glide", () => {
    const term = mkAppTerm();
    const dispose = attachScrollFlywheel(el, () => term, { linesPerNotch: 4, lineHeightPx: () => 20 });
    let count = 0;
    el.addEventListener("wheel", e => { if (!e.defaultPrevented) count++; });
    [5, 53, 100, 62, 80].forEach((dy, i) => { pan(dy, 10 + i * 12); drainFrames(1); });
    expect(count).toBe(15);
    vi.advanceTimersByTime(120);
    drainFrames(50);
    expect(count).toBe(15);
    dispose();
  });

  it("drops queued reports when reconnecting or losing tracking", () => {
    const term = mkAppTerm();
    let socket = {};
    const dispose = attachScrollFlywheel(el, () => term, {
      linesPerNotch: 4, lineHeightPx: () => 20, connection: () => socket
    });
    let count = 0;
    el.addEventListener("wheel", e => { if (!e.defaultPrevented) count++; });
    pan(20, 1); pan(21, 2);
    socket = {};
    drainFrames(2);
    expect(count).toBe(1);
    pan(20, 4); pan(21, 5);
    term.modes.mouseTrackingMode = "none";
    drainFrames(2);
    expect(count).toBe(2);
    expect(pan(100, 10).defaultPrevented).toBe(false);
    expect(count).toBe(3); // only xterm's original, no synthetic arrows
    dispose();
  });

  it("leaves pinch-zoom and horizontal pans alone", () => {
    const term = mkAppTerm();
    const dispose = attachScrollFlywheel(el, () => term as never, {
      linesPerNotch: 4,
      lineHeightPx: () => 20
    });
    const zoom = pan(15, 0, { ctrlKey: true } as Partial<WheelEvent>);
    const sideways = pan(3, 20, { deltaX: 40 } as Partial<WheelEvent>);
    expect(zoom.defaultPrevented).toBe(false);
    expect(sideways.defaultPrevented).toBe(false);
    dispose();
  });

  it("local pans preserve fractional rows and coalesce within a frame", () => {
    let viewportY = 5000;
    const term = {
      scrolled: [] as number[],
      scrollLines(n: number) { this.scrolled.push(n); viewportY += n; },
      buffer: { active: { type: "normal", get viewportY() { return viewportY; } } }
    };
    const dispose = attachScrollFlywheel(el, () => term as never, {
      linesPerNotch: 4,
      lineHeightPx: () => 20
    });
    for (let i = 0; i < 10; i++) expect(pan(-2, i).defaultPrevented).toBe(true);
    expect(term.scrolled).toEqual([]);
    drainFrames(1);
    expect(term.scrolled).toEqual([-1]);
    pan(-48, 20); pan(-32, 28);
    drainFrames(5);
    expect(term.scrolled).toEqual([-1, -4]);
    pan(-12, 40); pan(12, 50);
    drainFrames(2);
    expect(term.scrolled).toEqual([-1, -4]); // fresh direction, no old remainder
    pan(8, 60);
    drainFrames(1);
    expect(term.scrolled).toEqual([-1, -4, 1]);
    dispose();
  });


  it("low-speed scrolling accumulates linearly — no dead zone", () => {
    // The regression: slow drags emit small deltas with LONG gaps, and the
    // accumulator was wiped both by a 250ms gap reset and by the gesture-
    // idle sweep — so low-speed scrolling moved nothing, ever. Friction
    // model: linear accumulation at any speed, one step per line crossed.
    const term = mkAppTerm();
    const dispose = attachScrollFlywheel(el, () => term as never, {
      linesPerNotch: 4,
      lineHeightPx: () => 20
    });
    let forwarded = 0;
    el.addEventListener("wheel", (e) => { if (!e.defaultPrevented) forwarded++; });

    // 5px every 300ms — a deliberate, slow, precise drag.
    for (let i = 0; i < 4; i++) {
      pan(5, i * 300);
      vi.advanceTimersByTime(300);
      drainFrames(2);
    }
    // 4 × 5px = 20px = exactly one line: exactly one step, not zero.
    expect(forwarded).toBe(1);
    dispose();
  });
});

describe("wheel transmission", () => {
  it("combines only wheel reports, preserving key and mouse click order", async () => {
    const sent: [string, boolean][] = [];
    const input = batchWheelInput((data, wheel) => sent.push([data, wheel]));
    const up = "\x1b[<64;11;2M", down = "\x1b[<65;11;2M", click = "\x1b[<0;11;2M";
    input(up); input(up); input("x"); input(click); input(down); input(down);
    await Promise.resolve();
    expect(sent).toEqual([[up + up, true], ["x", false], [click, false], [down + down, true]]);
  });
});
