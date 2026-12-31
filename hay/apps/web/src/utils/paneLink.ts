import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

// Keeps agent chat level with the line it belongs to in the person's own chat,
// the way a document keeps comments beside their text. All of it is written
// straight to the page: scrolling must not render a conversation.

/** The line the reader is at. Near the end the mark slides down to reach the last one. */
export const lineAt = (count: number, top: (i: number) => number, height: number, rest: number) => {
  const mark = Math.max(height * 0.4, height - rest);
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (top(mid) <= mark) lo = mid + 1; else hi = mid;
  }
  return Math.max(0, lo - 1);
};

/** Where a stretch starts in the pane: level with its line, or higher when too little of it would show. */
export const levelWith = (line: number, stretch: number, height: number) =>
  Math.max(0, Math.min(line, height - Math.min(stretch, height * 0.6)));

const topOf = (el: Element) => el.getBoundingClientRect().top;

export const usePaneLink = ({ feed, list, flow, wire, scrolledUp, content, first, atEnd }: {
  feed: RefObject<HTMLElement | null>;
  list: RefObject<HTMLElement | null>;
  /** Holds one child for each line in the feed, in the same order. */
  flow: RefObject<HTMLElement | null>;
  wire: RefObject<SVGSVGElement | null>;
  /** Called as the reader scrolls the pane toward older messages. */
  scrolledUp: RefObject<(() => void) | null>;
  content: unknown;
  /** The oldest message in the pane: older ones arriving above change it. */
  first: string;
  /** Agent chat is the newest thing said, so its end is what to show. */
  atEnd: boolean;
}) => {
  // The stretch in view once the reader scrolls the pane on its own.
  const [apart, setApart] = useState<string | null>(null);
  const state = useRef({
    lines: [] as HTMLElement[], stretches: [] as HTMLElement[], marked: [] as Element[],
    // Set while the pane shows something other than the line being read: a
    // picked stretch, or wherever the reader scrolled it to (no run).
    hold: null as { at: string; run?: string } | null,
    moved: false, at: "", top: 0, height: 0, first: "", atEnd: false
  });

  const sync = useCallback(() => {
    const s = state.current, f = feed.current, l = list.current, svg = wire.current;
    if (!f || !l || !svg || !f.clientHeight || !l.clientHeight) return;
    const { lines, stretches } = s;
    const count = Math.min(lines.length, stretches.length);
    const ft = topOf(f), lt = topOf(l), height = l.clientHeight;
    let now = 0;
    if (count) {
      const rest = f.scrollHeight - f.clientHeight - f.scrollTop;
      now = lineAt(count, (i) => topOf(lines[i]) - ft, f.clientHeight, rest);
      s.at = lines[now].dataset.runId!;
      if (s.hold && s.moved && s.hold.at !== s.at) s.hold = null;
      if (s.hold && !s.hold.run) {
        now = lineAt(count, (i) => topOf(stretches[i]) - lt, height, Infinity);
      } else {
        const picked = s.hold ? lines.findIndex((r) => r.dataset.runId === s.hold!.run) : -1;
        if (picked >= 0 && picked < count) now = picked;
        if (!s.hold && s.atEnd && rest <= 2) {
          if (l.scrollHeight - height - l.scrollTop > 0.5) l.scrollTop = l.scrollHeight;
        } else {
          const box = stretches[now].getBoundingClientRect();
          const delta = box.top - lt - levelWith(topOf(lines[now]) - lt, box.height, height);
          if (Math.abs(delta) >= 0.5) l.scrollTop += delta;
        }
        s.top = l.scrollTop;
      }
    }
    setApart(s.hold && !s.hold.run ? stretches[now]?.dataset.runId ?? "" : null);

    const pair = count ? [lines[now], stretches[now]] : [];
    if (s.marked[0] !== pair[0] || s.marked[1] !== pair[1]) {
      for (const el of s.marked) el.classList.remove("beside");
      s.marked[0]?.firstElementChild?.removeAttribute("aria-current");
      for (const el of pair) el.classList.add("beside");
      pair[0]?.firstElementChild?.setAttribute("aria-current", "true");
      s.marked = pair;
    }
    let d = "";
    if (count) {
      const head = pair[0].firstElementChild!.getBoundingClientRect(), box = pair[1].getBoundingClientRect(), own = svg.getBoundingClientRect();
      const y = head.top + head.height / 2;
      if (y > ft && y < ft + f.clientHeight && box.bottom > lt && box.top < lt + height) {
        const from = Math.round(y - own.top);
        // Straight across wherever the stretch is beside the line already.
        const to = Math.round(Math.max(Math.max(box.top, lt) + 16, Math.min(y, Math.min(box.bottom, lt + height) - 8)) - own.top);
        const x = Math.round(head.right - own.left);
        d = `M${x} ${from}C${x / 2} ${from} ${x / 2} ${to} 0 ${to}`;
      }
    }
    const path = svg.firstElementChild!;
    if (path.getAttribute("d") !== d) path.setAttribute("d", d);
  }, [feed, list, wire]);

  const layout = useCallback(() => {
    const s = state.current, f = feed.current, l = list.current, inner = flow.current;
    if (!f || !l || !inner || !l.clientHeight) return;
    s.lines = Array.from(f.querySelectorAll<HTMLElement>(":scope > .chat-run"));
    s.stretches = Array.from(inner.children) as HTMLElement[];
    const count = Math.min(s.lines.length, s.stretches.length);
    const had = parseFloat(inner.style.paddingTop) || 0;
    // Room above the first stretch and below the last, so both can reach their lines.
    let lead = 0, tail = 0;
    if (count) {
      const lt = topOf(l), height = l.clientHeight;
      const a = s.stretches[0].getBoundingClientRect(), z = s.stretches[count - 1].getBoundingClientRect();
      const end = f.scrollHeight - f.clientHeight - f.scrollTop;
      lead = Math.max(0, Math.round(levelWith(topOf(s.lines[0]) + f.scrollTop - lt, a.height, height) - (a.top + l.scrollTop - lt - had)));
      if (!s.atEnd) tail = Math.max(0, Math.round(height - z.height - levelWith(topOf(s.lines[count - 1]) - end - lt, z.height, height)));
    }
    inner.style.paddingTop = lead + "px";
    inner.style.paddingBottom = tail + "px";
    if (s.hold && !s.hold.run && lead !== had) { l.scrollTop += lead - had; s.top = l.scrollTop; }
    s.height = l.scrollHeight;
    sync();
  }, [feed, list, flow, sync]);

  useLayoutEffect(() => {
    const s = state.current, l = list.current;
    s.atEnd = atEnd;
    // Older messages arrive above: stay on the line being read.
    if (l && s.hold && !s.hold.run && s.first && s.first !== first) { l.scrollTop += l.scrollHeight - s.height; s.top = l.scrollTop; }
    s.first = first;
    layout();
  }, [content, first, atEnd, layout, list]);

  useEffect(() => {
    const f = feed.current, l = list.current, inner = flow.current, s = state.current;
    const view = f?.parentElement;
    if (!f || !l || !inner || !view) return;
    let frame = 0;
    // Only the reader moving through the chat takes the pane along again, not
    // new messages arriving in it.
    const move = (e: Event) => {
      const at = e.target as Element;
      if (at.closest(".chat-pane") || (e.type === "keydown" && at.closest(".chat-input"))) return;
      s.moved = true;
      // Opening a folded row moves the lines below it without a scroll.
      if (e.type === "click") { cancelAnimationFrame(frame); frame = requestAnimationFrame(layout); }
    };
    const own = () => {
      if (Math.abs(l.scrollTop - s.top) > 1) {
        const up = l.scrollTop < s.top;
        s.top = l.scrollTop;
        s.hold = { at: s.at };
        s.moved = false;
        if (up) scrolledUp.current?.();
        // A scroll we issued in sync() already updated the marker and wire.
        sync();
      }
    };
    const kinds = ["wheel", "touchmove", "keydown", "pointerdown", "click"];
    for (const k of kinds) view.addEventListener(k, move, { passive: true });
    f.addEventListener("scroll", sync, { passive: true });
    l.addEventListener("scroll", own, { passive: true });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(layout);
    for (const el of [f, l, inner]) sizes?.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      for (const k of kinds) view.removeEventListener(k, move);
      f.removeEventListener("scroll", sync);
      l.removeEventListener("scroll", own);
      s.marked[0]?.firstElementChild?.removeAttribute("aria-current");
      for (const el of s.marked) el.classList.remove("beside");
      s.marked = [];
    };
  }, [feed, list, flow, scrolledUp, layout, sync]);

  /** Bring one stretch level with its line, or (no run) whichever the reader is at. */
  const show = useCallback((run?: string) => {
    const s = state.current;
    s.hold = run ? { at: s.at, run } : null;
    s.moved = false;
    sync();
  }, [sync]);

  /** Keep the reader's place in the pane, as if they had scrolled it. */
  const stay = useCallback(() => {
    const s = state.current;
    s.hold = { at: s.at };
    s.moved = false;
    sync();
  }, [sync]);

  return { apart, show, stay };
};
