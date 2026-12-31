import { useEffect, useRef, type RefObject } from "react";

const ROWS = ".chat-tool-head, .chat-activity-row, .chat-run-head";

/**
 * Browsers work out what the mouse is on when it moves. Rows that arrive
 * under a mouse at rest push the lit one away from it, still lit. After
 * `content` changes, light the row the mouse is really on until it moves.
 */
export const useHoverStays = (view: RefObject<HTMLElement | null>, content: unknown) => {
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const lit = useRef<Element | null>(null);
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const clear = () => {
      if (!el.hasAttribute("data-rows-moved")) return;
      el.removeAttribute("data-rows-moved");
      lit.current?.removeAttribute("data-under-mouse");
      lit.current = null;
    };
    const move = (e: PointerEvent) => { mouse.current = e.pointerType === "mouse" ? { x: e.clientX, y: e.clientY } : null; clear(); };
    const leave = () => { mouse.current = null; clear(); };
    el.addEventListener("pointermove", move, { passive: true });
    el.addEventListener("pointerleave", leave);
    el.addEventListener("wheel", clear, { passive: true });
    return () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerleave", leave); el.removeEventListener("wheel", clear); };
  }, [view]);
  useEffect(() => {
    if (!mouse.current) return;
    // Once the page has settled where it scrolls to.
    const frame = requestAnimationFrame(() => {
      const el = view.current, at = mouse.current;
      if (!el || !at) return;
      const under = document.elementFromPoint(at.x, at.y)?.closest(ROWS) ?? null;
      const shown = lit.current ?? el.querySelector(`:is(${ROWS}):hover`);
      if (under === shown) return;
      lit.current?.removeAttribute("data-under-mouse");
      el.setAttribute("data-rows-moved", "");
      under?.setAttribute("data-under-mouse", "");
      lit.current = under;
    });
    return () => cancelAnimationFrame(frame);
  }, [view, content]);
};
