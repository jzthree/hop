import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * Back and forward inside a framed page (a page in Views, a pinned app).
 *
 * The browser keeps one history for the window and its frames together, and
 * hop's own pages add to it, so the frame's `history.back()` could as well
 * undo a move in hop. hop keeps the frame's own list instead: every address
 * the frame shows (a followed link, a #place, a page's own pushState) is
 * noted, and Back loads the one before with `location.replace`, which adds
 * nothing to the browser's history.
 *
 * Works where hop can see into the frame: pages it serves itself (a view, a
 * `hop port` server). Another origin's page shows no buttons.
 */
export type Trail = { list: string[]; at: number };

export const emptyTrail = (): Trail => ({ list: [], at: -1 });

/**
 * The trail after the frame shows `href`. `replaced`: the page swapped its
 * address in place (replaceState). A move to the neighbour before or after
 * (hop's own Back/Forward, the browser's) steps along the trail; anything
 * else is a new place, and drops what was ahead.
 */
export function noteAddress(t: Trail, href: string, replaced = false): Trail {
  if (!href || href === "about:blank") return t;
  if (t.at < 0) return { list: [href], at: 0 };
  if (t.list[t.at] === href) return t;
  if (replaced) return { list: [...t.list.slice(0, t.at), href, ...t.list.slice(t.at + 1)], at: t.at };
  if (t.at > 0 && t.list[t.at - 1] === href) return { list: t.list, at: t.at - 1 };
  if (t.list[t.at + 1] === href) return { list: t.list, at: t.at + 1 };
  return { list: [...t.list.slice(0, t.at + 1), href].slice(-200), at: Math.min(t.at + 1, 199) };
}

export const canGo = (t: Trail, dir: 1 | -1) => (dir < 0 ? t.at > 0 : t.at >= 0 && t.at < t.list.length - 1);

/**
 * `onLoad` goes on the iframe. `seen`: hop can read the frame, so the
 * buttons mean something. `go(-1)` / `go(1)` move along the trail.
 */
export function useFrameHistory(frameRef: RefObject<HTMLIFrameElement | null>) {
  const trailRef = useRef<Trail>(emptyTrail());
  const [state, setState] = useState({ back: false, forward: false, seen: false });
  const detachRef = useRef<(() => void) | null>(null);

  const publish = useCallback((seen: boolean) => {
    const t = trailRef.current;
    const next = { back: canGo(t, -1), forward: canGo(t, 1), seen };
    setState((s) => (s.back === next.back && s.forward === next.forward && s.seen === next.seen ? s : next));
  }, []);

  const frameWindow = useCallback(() => {
    try {
      const w = frameRef.current?.contentWindow ?? null;
      return w && w.document ? w : null;
    } catch { return null; }
  }, [frameRef]);

  const onLoad = useCallback(() => {
    detachRef.current?.();
    detachRef.current = null;
    const w = frameWindow();
    if (!w) { publish(false); return; }
    const note = (replaced = false) => {
      try { trailRef.current = noteAddress(trailRef.current, w.location.href, replaced); } catch { return; }
      publish(true);
    };
    note();
    const onMove = () => note();
    w.addEventListener("hashchange", onMove);
    w.addEventListener("popstate", onMove);
    // A page that moves with pushState fires no event: hear the call itself.
    const h = w.history;
    const push = h.pushState, replace = h.replaceState;
    try {
      h.pushState = function (...a: Parameters<History["pushState"]>) { const r = push.apply(this, a); note(); return r; };
      h.replaceState = function (...a: Parameters<History["replaceState"]>) { const r = replace.apply(this, a); note(true); return r; };
    } catch { /* a page that froze its history: links and #places still count */ }
    detachRef.current = () => {
      try {
        w.removeEventListener("hashchange", onMove);
        w.removeEventListener("popstate", onMove);
        h.pushState = push; h.replaceState = replace;
      } catch { /* the page is gone */ }
    };
  }, [frameWindow, publish]);

  useEffect(() => () => { detachRef.current?.(); detachRef.current = null; }, []);

  const go = useCallback((dir: 1 | -1) => {
    const t = trailRef.current;
    const w = frameWindow();
    if (!w || !canGo(t, dir)) return;
    const href = t.list[t.at + dir];
    trailRef.current = { list: t.list, at: t.at + dir };
    publish(true);
    try { w.location.replace(href); } catch { /* navigated away to somewhere hop cannot reach */ }
  }, [frameWindow, publish]);

  return { ...state, go, onLoad };
}
