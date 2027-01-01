// A finger drags a view-only terminal through its own scrollback. xterm draws
// its rows over its viewport, so the browser cannot scroll it by touch. A
// session's own terminal has this in App.tsx, where a drag may also go to the
// program; from here nothing is ever sent, so a full-screen program (no
// scrollback) is left alone.
type TerminalLike = {
  scrollLines: (n: number) => void;
  buffer: { active: { type: string; baseY: number; viewportY: number } };
};

const FRICTION = 0.94; // as App.tsx: how long a flick coasts
const MIN_VELOCITY = 0.25; // px per frame

/**
 * `el` is the box the terminal sits in, which may itself pan (a screen wider
 * or taller than the window). A sideways drag, and an up-and-down one the
 * scrollback has no room for, stay the browser's.
 */
export const attachTouchScroll = (el: HTMLElement, getTerm: () => TerminalLike | null, lineHeightPx: () => number): (() => void) => {
  let lastX = 0, lastY = 0, lastAt = 0;
  let mine: boolean | null = null; // this drag: the scrollback's, the browser's, or not yet known
  let debt = 0; // px not yet a whole line; above zero is toward the newest line
  let samples: number[] = [];
  let velocity = 0;
  let applyId = 0, coastId = 0;

  const room = (t: TerminalLike, newer: boolean) => {
    const b = t.buffer.active;
    return b.type === "normal" && (newer ? b.viewportY < b.baseY : b.viewportY > 0);
  };
  const apply = () => {
    applyId = 0;
    const t = getTerm(), px = lineHeightPx();
    if (!t || !(px > 0)) { debt = 0; return; }
    const lines = Math.trunc(debt / px);
    if (!lines) return;
    debt -= lines * px;
    if (room(t, lines > 0)) t.scrollLines(lines); else debt = 0;
  };
  const coast = () => {
    coastId = 0;
    const t = getTerm();
    if (!t || Math.abs(velocity) < MIN_VELOCITY || !room(t, velocity > 0)) { velocity = 0; return; }
    debt += velocity;
    apply();
    velocity *= FRICTION;
    coastId = requestAnimationFrame(coast);
  };
  const still = () => {
    if (coastId) cancelAnimationFrame(coastId);
    coastId = 0; velocity = 0;
  };

  const onStart = (e: TouchEvent) => {
    still();
    mine = e.touches.length === 1 ? null : false;
    if (mine === false) return;
    lastX = e.touches[0].clientX; lastY = e.touches[0].clientY; lastAt = performance.now();
    debt = 0; samples = [];
  };
  const onMove = (e: TouchEvent) => {
    if (mine === false || e.touches.length !== 1) { mine = false; return; }
    const { clientX: x, clientY: y } = e.touches[0];
    const dy = lastY - y, now = performance.now();
    if (mine === null) {
      // Decided on the first move and kept: once the browser has begun to pan it cannot be stopped.
      const t = getTerm(), newer = dy > 0;
      mine = !!t && Math.abs(dy) >= Math.abs(lastX - x) && room(t, newer) && (newer || el.scrollTop <= 0);
      if (!mine) return;
    }
    if (e.cancelable) e.preventDefault();
    const dt = now - lastAt;
    if (dt > 0 && dt < 100) { samples.push(dy / dt); if (samples.length > 5) samples.shift(); }
    debt += dy;
    // touchmove comes faster than frames: one scroll, so one redraw, per frame.
    if (!applyId) applyId = requestAnimationFrame(apply);
    lastX = x; lastY = y; lastAt = now;
  };
  const onEnd = () => {
    // The fastest of the last moves: a finger slows as it lifts.
    if (mine && samples.length) {
      velocity = samples.reduce((a, v) => (Math.abs(v) > Math.abs(a) ? v : a), 0) * 16;
      if (Math.abs(velocity) >= MIN_VELOCITY) coastId = requestAnimationFrame(coast);
    }
    mine = null;
  };

  el.addEventListener("touchstart", onStart, { passive: true, capture: true });
  el.addEventListener("touchmove", onMove, { passive: false, capture: true });
  el.addEventListener("touchend", onEnd, { passive: true, capture: true });
  el.addEventListener("touchcancel", onEnd, { passive: true, capture: true });
  return () => {
    still();
    if (applyId) cancelAnimationFrame(applyId);
    applyId = 0;
    el.removeEventListener("touchstart", onStart, { capture: true });
    el.removeEventListener("touchmove", onMove, { capture: true });
    el.removeEventListener("touchend", onEnd, { capture: true });
    el.removeEventListener("touchcancel", onEnd, { capture: true });
  };
};
