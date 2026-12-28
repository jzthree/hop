import { useEffect, useRef, type RefObject } from "react";

// What the reader saw of a view: how long it was on screen (this tab in
// front) and how far down it was scrolled, told to hop as it goes, so Views
// can say what is still unread (lib/views-read.js has the rule).

export type ReadState = "unread" | "skimmed" | "likely_read";
type Seen = { session: string; name: string; mtime?: number };

const TICK_MS = 1000;
const REPORT_MS = 10_000;

/** How far down the open result has been shown, 0–100; null when that can't be told (another site's page, a sandboxed one). */
export const shownPct = (box: HTMLElement | null): number | null => {
  if (!box) return null;
  const down = (el: Element, height: number) => (el.scrollHeight <= height + 4 ? 100 : Math.min(100, ((el.scrollTop + height) / el.scrollHeight) * 100));
  const pdf = box.querySelector(".pdf-scroll");
  if (pdf) return pdf.scrollHeight > 0 && pdf.childElementCount ? down(pdf, pdf.clientHeight) : 0;
  const frame = box.querySelector("iframe");
  // A picture, a recording: whole at once.
  if (!frame) return 100;
  try {
    const doc = frame.contentDocument;
    // Walled off: it says so itself (utils/viewBridge).
    if (!doc) return frame.dataset.shownPct ? Number(frame.dataset.shownPct) : null;
    if (doc.readyState !== "complete" || doc.location.href === "about:blank") return 0;
    const el = doc.scrollingElement || doc.documentElement;
    return down(el, frame.contentWindow?.innerHeight || el.clientHeight);
  } catch { return null; }
};

export const postRead = (view: Seen, seen: Record<string, unknown>): Promise<ReadState | null> =>
  fetch("/api/views/read", {
    method: "POST", credentials: "same-origin", keepalive: true, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session: view.session, name: view.name, mtime: view.mtime, ...seen })
  }).then((r) => (r.ok ? r.json() : null)).then((d: { state?: ReadState } | null) => d?.state || null).catch(() => null);

/** While `view` is open in `box`: watch it, and report. */
export const useViewReading = (view: Seen | null, box: RefObject<HTMLElement | null>, onState: (view: Seen, state: ReadState) => void) => {
  const told = useRef(onState);
  told.current = onState;
  const key = view ? `${view.session}/${view.name}:${view.mtime}` : null;
  useEffect(() => {
    if (!view) return;
    let ms = 0, pct: number | null = 0, last = Date.now(), sentAt = last;
    const report = (more: Record<string, unknown> = {}) => {
      if (!ms && !more.opened) return;
      const seen = { visibleMs: ms, scrollPct: pct, ...more };
      ms = 0;
      sentAt = Date.now();
      void postRead(view, seen).then((s) => { if (s) told.current(view, s); });
    };
    const tick = () => {
      const now = Date.now(), spent = now - last;
      last = now;
      if (document.visibilityState !== "visible") return;
      // A gap is the machine asleep, not someone reading.
      ms += Math.min(spent, TICK_MS * 2);
      const shown = shownPct(box.current);
      pct = shown === null ? pct || null : Math.max(pct || 0, shown);
      if (now - sentAt >= REPORT_MS) report();
    };
    const onHide = () => { if (document.visibilityState === "hidden") report(); else last = Date.now(); };
    report({ opened: true });
    const t = window.setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
      report();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
};
