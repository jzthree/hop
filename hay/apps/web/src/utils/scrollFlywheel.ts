// Trackpad deltas already include OS momentum. Carry fractional rows between
// events and only add inertia for a sustained spin of a physical wheel.
type TerminalLike = {
  scrollLines: (n: number) => void;
  buffer: { active: { type: string; viewportY: number } };
  modes?: { mouseTrackingMode?: string };
};

export type FlywheelOptions = {
  linesPerNotch: number;
  lineHeightPx: () => number;
  lastOutputAt?: () => number;
  connection?: () => unknown;
};

// Large integer deltas alone are common on Mac trackpads. Only recognize
// conventional notch sizes, and never reclassify a pan midway through it.
export const isDiscreteWheel = (e: { deltaMode: number; deltaY: number }): boolean => {
  const px = Math.abs(e.deltaY);
  return e.deltaMode === 1 || (e.deltaMode === 0 && px > 0 && (px % 100 === 0 || px % 120 === 0));
};

// xterm encodes one SGR mouse report per step. Send a synchronous burst as
// one websocket message. Flush before any other input to retain key order.
export const batchWheelInput = (send: (data: string, wheel: boolean) => void) => {
  let pending = "";
  const flush = () => {
    const data = pending;
    pending = "";
    if (data) send(data, true);
  };
  return (data: string) => {
    if (/^\x1b\[<6[45];\d+;\d+M$/.test(data)) {
      if (!pending) queueMicrotask(flush);
      pending += data;
    } else {
      if (pending) flush();
      send(data, false);
    }
  };
};

const APP_BURST = 5;
const APP_WINDOW = 2;
const MAX_AGE_MS = 120;
const PAN_GAP_MS = 180;

export const attachScrollFlywheel = (
  el: HTMLElement,
  getTerm: () => TerminalLike | null,
  opts: FlywheelOptions
): (() => void) => {
  let term: TerminalLike | null = null;
  let connection: unknown;
  let tracking = "none";
  let buffer = "";
  let frame = 0;
  let synthetic = false;
  let target: EventTarget | null = null;
  let x = 0;
  let y = 0;
  let direction = 0;
  let notches = 0;
  let lastEvent = -Infinity;
  let lastPan = -Infinity;
  let lastInput = 0;
  let fraction = 0;
  let pending = 0;
  let unacked = 0;
  let lastSend = 0;
  let lastFrame = 0;
  let speed = 0;
  let glide = 0;

  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    term = null;
    target = null;
    pending = fraction = unacked = direction = notches = speed = glide = 0;
    lastEvent = lastPan = -Infinity;
  };

  const sameSurface = () => term && term === getTerm() && connection === opts.connection?.()
    && term.buffer.active.type === buffer && (term.modes?.mouseTrackingMode ?? "none") === tracking;

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(tick);
  };

  const sendSteps = (now: number) => {
    if (!pending || !target) return;
    // Output is a hint that the app has caught up. Keep the time and size
    // of the queue bounded even at an edge, where there may be no repaint.
    if (!opts.lastOutputAt || opts.lastOutputAt() > lastSend) unacked = 0;
    if (unacked >= APP_WINDOW) return;
    const count = Math.min(Math.abs(pending), APP_BURST);
    pending -= count * direction;
    lastSend = now;
    unacked++;
    synthetic = true;
    try {
      for (let i = 0; i < count && target; i++) {
        // One whole line, encoded by xterm in the app's requested protocol.
        target.dispatchEvent(new WheelEvent("wheel", {
          deltaY: direction, deltaMode: 1, clientX: x, clientY: y, bubbles: true, cancelable: true
        }));
      }
    } finally {
      synthetic = false;
    }
  };

  const tick = (t: number) => {
    frame = 0;
    if (!sameSurface() || !term) return stop();
    const now = performance.now();
    if (tracking !== "none") {
      if (now - lastInput >= MAX_AGE_MS) { pending = unacked = 0; return; }
      sendSteps(now);
      if (pending) schedule();
      return;
    }

    // Local scrollback: one viewport change per display frame. Ease a
    // mouse notch over a few frames, but follow the trackpad directly.
    const dt = Math.min(50, Math.max(0, t - lastFrame));
    lastFrame = t;
    let lines = pending;
    if (notches) {
      if (now - lastInput > 600) return stop();
      const step = Math.max(1, Math.ceil(Math.abs(pending) * dt / 40));
      lines = direction * Math.min(Math.abs(pending), step);
      if (notches >= 3 && t - lastInput >= 65 && speed > 8) {
        glide += speed * dt / 1000;
        speed *= Math.exp(-dt / 150);
        lines += direction * Math.trunc(glide);
        glide %= 1;
      }
    }
    if (lines) {
      pending -= direction * Math.min(Math.abs(pending), Math.abs(lines));
      const before = term.buffer.active.viewportY;
      term.scrollLines(lines);
      if (before === term.buffer.active.viewportY) return stop();
    }
    if (pending || (notches >= 3 && speed > 8)) schedule();
  };

  const onWheel = (e: WheelEvent) => {
    if (synthetic) return;
    const current = getTerm();
    if (!current || !e.deltaY || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey
      || e.deltaMode === 2 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return stop();
    const mode = current.modes?.mouseTrackingMode ?? "none";
    // Without mouse tracking an alternate-screen wheel becomes cursor keys.
    // Never amplify it, coast, or replay it after an application switch.
    if (mode === "x10" || (mode === "none" && current.buffer.active.type !== "normal")) return stop();

    const now = performance.now();
    const at = e.timeStamp || now;
    const sign = Math.sign(e.deltaY);
    if (!sameSurface()) stop();
    const discrete = isDiscreteWheel(e) && (e.deltaMode === 1 || at - lastPan > PAN_GAP_MS);
    const gap = at - lastEvent;
    if (direction !== sign || gap > 2000 || discrete !== (notches > 0)) stop();
    if (now - lastInput > MAX_AGE_MS) pending = unacked = 0;
    term = current;
    connection = opts.connection?.();
    buffer = term.buffer.active.type;
    tracking = mode;
    direction = sign;
    lastInput = now;
    lastEvent = at;
    e.preventDefault();
    e.stopPropagation();

    if (discrete) {
      notches = gap > 180 ? 1 : notches + 1;
      const lines = tracking === "none" ? opts.linesPerNotch : 3;
      pending += direction * lines;
      speed = Math.min(100, 1000 * lines / Math.max(16, gap));
      glide = 0;
    } else {
      lastPan = at;
      fraction += e.deltaY / Math.max(1, opts.lineHeightPx());
      // Ten 0.1-row deltas sum to just under one in floating point.
      const whole = Math.trunc(fraction + direction * 1e-9);
      fraction -= whole;
      pending += whole;
    }

    if (!pending) return;
    if (tracking !== "none") {
      // Only fresh input can reopen a silent window. A timer must never
      // replay old steps after the fingers have lifted.
      if (now - lastSend >= MAX_AGE_MS) unacked = 0;
      target = e.target;
      x = e.clientX;
      y = e.clientY;
      pending = direction * Math.min(Math.abs(pending), APP_BURST * APP_WINDOW);
      // Respond inline on the leading edge, then group the rest by frame.
      if (!frame) sendSteps(now);
    }
    if (!frame) lastFrame = now;
    schedule();
  };

  el.addEventListener("wheel", onWheel, { capture: true, passive: false });
  el.addEventListener("mousedown", stop, true);
  window.addEventListener("keydown", stop, true);
  window.addEventListener("blur", stop);
  return () => {
    stop();
    el.removeEventListener("wheel", onWheel, true);
    el.removeEventListener("mousedown", stop, true);
    window.removeEventListener("keydown", stop, true);
    window.removeEventListener("blur", stop);
  };
};
