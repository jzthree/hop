export const QUIET_MS = 20_000;
export const READING_MS = 15 * 60_000;
const POLL_MS = 60_000;
const TICK_MS = 5_000;

/**
 * Is something open here that a reload would take away: words not sent yet,
 * a view or a dialog on screen, dictation, or a place in Chat above its newest message?
 * (What is typed in a terminal is kept by hop itself.)
 */
export const midTask = (doc: Document = document): boolean => {
  const el = doc.activeElement as HTMLElement | null;
  if (el && !el.closest(".xterm") && (el.isContentEditable || (el as HTMLInputElement).value)) return true;
  for (const box of doc.querySelectorAll<HTMLTextAreaElement>("textarea")) if (box.value && !box.closest(".xterm")) return true;
  // (Frames stay loaded behind other pages; only one on screen counts.)
  for (const open of doc.querySelectorAll<HTMLElement>('[role="dialog"], iframe, video, [aria-label="Stop dictating"]')) if (open.checkVisibility?.() ?? true) return true;
  for (const feed of doc.querySelectorAll<HTMLElement>(".chat-feed")) {
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight > 80) return true;
  }
  return false;
};

/** Watches for a newer page than the one running and moves to it when that disturbs no one. */
export const watchPageUpdate = ({ loaded, reload }: { loaded: string; reload: () => void }) => {
  const mine = /(?:^|\/)(index-[^/?#]+\.js)(?:[?#]|$)/.exec(loaded)?.[1];
  if (!mine) return { check: () => {}, stop: () => {} }; // a development server swaps modules itself
  let stopped = false, stale = false, asking = false, touched = Date.now();
  const settle = () => {
    if (stopped || !stale) return;
    const quiet = Date.now() - touched;
    if (document.hidden || quiet > READING_MS || (quiet > QUIET_MS && !midTask())) {
      stopped = true;
      reload();
    }
  };
  const check = async () => {
    if (stopped || stale || asking) return settle();
    asking = true;
    try {
      const html = await (await fetch("/", { cache: "no-store" })).text();
      const now = /assets\/(index-[^"']+\.js)/.exec(html)?.[1];
      stale = !!now && now !== mine;
    } catch { /* offline: asked again when hop is back */ }
    asking = false;
    settle();
  };
  const touch = () => { touched = Date.now(); };
  const poll = window.setInterval(() => { void check(); }, POLL_MS);
  const tick = window.setInterval(settle, TICK_MS);
  const seen = () => { settle(); void check(); };
  const events = ["keydown", "pointerdown", "wheel", "touchstart"] as const;
  document.addEventListener("visibilitychange", seen);
  for (const ev of events) window.addEventListener(ev, touch, { passive: true, capture: true });
  return {
    check: () => { void check(); },
    stop: () => {
      stopped = true;
      window.clearInterval(poll);
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", seen);
      for (const ev of events) window.removeEventListener(ev, touch, { capture: true });
    }
  };
};
