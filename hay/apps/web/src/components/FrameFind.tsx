import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { clearMatches, findRanges, firstFrom, MAX_MATCHES, showMatches } from "../utils/frameFind";

/**
 * ⌘F / Ctrl+F in a framed page hop can reach (a view it serves, a pinned app
 * such as the wiki): a find bar over the frame's corner. Enter and ⌘G go to
 * the next match, Shift with either to the one before, Esc closes.
 * `onLoad` goes on the frame (each page loaded in it gets the keys);
 * `bar` is drawn in a positioned box around the frame.
 */
export function useFrameFind(frameRef: RefObject<HTMLIFrameElement | null>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ index: number; total: number } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openRef = useRef(false);
  const queryRef = useRef("");
  const rangesRef = useRef<Range[]>([]);
  const indexRef = useRef(-1);
  const detachRef = useRef<(() => void) | null>(null);

  const frameWindow = useCallback(() => {
    try {
      const w = frameRef.current?.contentWindow ?? null;
      return w && w.document ? w : null;
    } catch { return null; }
  }, [frameRef]);

  // A page walled off from hop (lib/view-page.js) searches itself, and says
  // only whether it found one.
  const askPage = useCallback((q: string, dir: 0 | 1 | -1) => {
    if (!q.trim()) setFound(null);
    frameRef.current?.contentWindow?.postMessage({ hopView: 1, cmd: "find", q, dir, open: openRef.current }, "*");
  }, [frameRef]);
  const speaksRef = useRef(false);
  const onHello = useCallback(() => { speaksRef.current = true; }, []);
  const onFound = useCallback((hit: boolean) => {
    if (openRef.current && queryRef.current.trim()) setFound({ index: -1, total: hit ? 1 : 0 });
  }, []);

  const search = useCallback((q: string) => {
    const w = frameWindow();
    if (!w) { askPage(q, 0); return; }
    const ranges = q.trim() ? findRanges(w.document, q) : [];
    rangesRef.current = ranges;
    indexRef.current = firstFrom(w, ranges);
    if (q.trim()) showMatches(w, ranges, indexRef.current); else clearMatches(w);
    setFound(q.trim() ? { index: indexRef.current, total: ranges.length } : null);
  }, [frameWindow, askPage]);

  const step = useCallback((dir: 1 | -1) => {
    const w = frameWindow();
    if (!queryRef.current.trim()) return;
    if (!w) { askPage(queryRef.current, dir); return; }
    // A page that redrew itself (an app moving between its own pages) is searched again.
    if (!rangesRef.current.length || rangesRef.current.some((r) => !r.startContainer.isConnected)) { search(queryRef.current); return; }
    const n = rangesRef.current.length;
    indexRef.current = (indexRef.current + dir + n) % n;
    showMatches(w, rangesRef.current, indexRef.current);
    setFound({ index: indexRef.current, total: n });
  }, [frameWindow, search, askPage]);

  const show = useCallback(() => {
    openRef.current = true;
    // Drawn before it is focused, also when the key came by message (a walled-off page).
    flushSync(() => setOpen(true));
    window.setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); if (queryRef.current) search(queryRef.current); }, 0);
  }, [search]);

  const close = useCallback(() => {
    openRef.current = false;
    setOpen(false);
    const w = frameWindow();
    if (w) clearMatches(w); else askPage("", 0);
    rangesRef.current = [];
    try { frameRef.current?.focus({ preventScroll: true }); } catch { /* gone */ }
  }, [frameWindow, frameRef, askPage]);

  /** The find keys, wherever they are pressed: true when the key was one. */
  const onKey = useCallback((e: KeyboardEvent): boolean => {
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
    const k = e.key.toLowerCase();
    if (mod && !e.shiftKey && k === "f") { show(); return true; }
    if (!openRef.current) return false;
    if (mod && k === "g") { step(e.shiftKey ? -1 : 1); return true; }
    if (e.key === "Escape") { close(); return true; }
    return false;
  }, [show, step, close]);

  const onLoad = useCallback(() => {
    detachRef.current?.();
    detachRef.current = null;
    rangesRef.current = [];
    const w = frameWindow();
    if (!w) return;
    const handler = (e: KeyboardEvent) => { if (onKey(e)) { e.preventDefault(); e.stopPropagation(); } };
    w.addEventListener("keydown", handler, true);
    detachRef.current = () => { try { w.removeEventListener("keydown", handler, true); } catch { /* gone */ } };
    // A link followed with the bar open: the new page is searched for the same words.
    if (openRef.current && queryRef.current) window.setTimeout(() => search(queryRef.current), 50);
  }, [frameWindow, onKey, search]);

  // The same keys outside the page, while the frame (or the place it sits in) has the keyboard.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const frame = frameRef.current;
      if (!frame || frame.offsetParent === null || !(frameWindow() || speaksRef.current)) return;
      const active = document.activeElement;
      const host = frame.closest(".views-panel, .app-page") || frame.parentElement;
      if (!(active === frame || (active && host?.contains(active)))) return;
      if (onKey(e)) { e.preventDefault(); e.stopPropagation(); }
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [frameRef, frameWindow, onKey]);

  useEffect(() => () => { detachRef.current?.(); detachRef.current = null; const w = frameWindow(); if (w) clearMatches(w); }, [frameWindow]);

  const count = !found ? "" : found.total === 0 ? "No matches" : found.index < 0 ? "Found"
    : `${found.index + 1} of ${found.total}${found.total >= MAX_MATCHES ? "+" : ""}`;
  const bar = open ? (
    <div className="frame-find" role="search">
      <input
        ref={inputRef}
        className="frame-find-input"
        type="text"
        value={query}
        placeholder="Find in page"
        aria-label="Find in page"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => { queryRef.current = e.target.value; setQuery(e.target.value); search(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        }}
      />
      <span className={"frame-find-count" + (found && found.total === 0 ? " none" : "")} aria-live="polite">{count}</span>
      <button type="button" aria-label="Previous match" title="Previous (Shift+Enter)" disabled={!found?.total} onClick={() => step(-1)}>‹</button>
      <button type="button" aria-label="Next match" title="Next (Enter)" disabled={!found?.total} onClick={() => step(1)}>›</button>
      <button type="button" aria-label="Close find" title="Close (Esc)" onClick={close}>×</button>
    </div>
  ) : null;

  return { onLoad, bar, show, onKey, onFound, onHello };
}
