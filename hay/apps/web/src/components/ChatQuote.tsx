import { useEffect, useState, type RefObject } from "react";
import { asQuote } from "../utils/chatReplyTo";

// Select part of a message and answer just that. Looked at when a selection
// ends, never while it grows or the page scrolls.
export const ChatQuote = ({ feed, onQuote }: { feed: RefObject<HTMLDivElement | null>; onQuote: (quote: string, picked: string, id: string | null) => void }) => {
  const [at, setAt] = useState<{ text: string; id: string | null; top: number; left: number } | null>(null);
  useEffect(() => {
    const el = feed.current;
    if (!el) return;
    const look = () => window.setTimeout(() => {
      const sel = document.getSelection();
      const text = sel && !sel.isCollapsed && sel.rangeCount ? sel.toString().trim() : "";
      const inside = text && el.contains(sel!.anchorNode) && el.contains(sel!.focusNode);
      const box = inside ? sel!.getRangeAt(0).getBoundingClientRect() : null;
      if (!box || !(box.width || box.height)) { setAt(null); return; }
      const view = el.getBoundingClientRect();
      const message = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest("[data-chat-id]")?.getAttribute("data-chat-id") ?? null;
      const id = message(sel!.anchorNode);
      setAt({ text, id: id === message(sel!.focusNode) ? id : null, top: Math.min(view.bottom - 44, Math.max(view.top + 6, box.bottom + 6)), left: Math.min(view.right - 90, Math.max(view.left + 8, box.left)) });
    }, 0);
    const clear = () => setAt(null);
    el.addEventListener("pointerup", look);
    el.addEventListener("keyup", look);
    el.addEventListener("scroll", clear, { passive: true });
    return () => {
      el.removeEventListener("pointerup", look);
      el.removeEventListener("keyup", look);
      el.removeEventListener("scroll", clear);
    };
  }, [feed]);
  return at && (
    <button type="button" className="chat-quote-btn" style={{ top: at.top, left: at.left }} onPointerDown={(e) => e.preventDefault()}
            onClick={() => { onQuote(asQuote(at.text), at.text, at.id); document.getSelection()?.removeAllRanges(); setAt(null); }}>Reply to this</button>
  );
};
