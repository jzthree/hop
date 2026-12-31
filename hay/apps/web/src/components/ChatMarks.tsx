import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

type Mark = { kind: "you" | "star" | "ask"; at: number; says: string };
const PICK = ":scope > .chat-msg.origin-you, .chat-star.on, .chat-for-you, .chat-ask-banner";
const LABEL = { you: "You", star: "Starred", ask: "Question for you" };
const rowOf = (el: Element) => el.matches(".chat-star") ? el.closest(".chat-msg")! : el;

/** Where the person's messages, stars and open questions are in the loaded
    chat, along its edge. Measured when the chat changes, never on scroll. */
export const ChatMarks = ({ feed, content, ask }: { feed: RefObject<HTMLElement | null>; content: unknown; ask: boolean }) => {
  const box = useRef<HTMLDivElement>(null);
  const rows = useRef<Element[]>([]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const later = useRef(() => {});

  useLayoutEffect(() => {
    const f = feed.current, edge = box.current;
    if (!f || !edge) return;
    let frame = 0;
    const measure = () => {
      if (!edge.offsetParent || !f.clientHeight) return; // Not shown on phones.
      edge.style.top = f.offsetTop + "px";
      edge.style.left = f.offsetLeft + f.offsetWidth - edge.offsetWidth + "px";
      edge.style.height = f.clientHeight + "px";
      const whole = f.scrollHeight, start = f.getBoundingClientRect().top - f.scrollTop;
      const found = whole > f.clientHeight + 2 ? Array.from(f.querySelectorAll(PICK)) : [];
      rows.current = found.map(rowOf);
      const next = found.map((el, i): Mark => {
        const kind = el.matches(".chat-star") ? "star" : el.matches(".origin-you") ? "you" : "ask";
        return { kind, at: Math.round((rows.current[i].getBoundingClientRect().top - start) / whole * 1000) / 10,
          says: kind === "you" ? el.querySelector(".chat-user-text")?.textContent?.trim().slice(0, 160) || LABEL.you : LABEL[kind] };
      });
      setMarks((prev) => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    };
    later.current = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const again = () => later.current();
    // Opening a folded row or a picture arriving moves what is below it.
    f.addEventListener("click", again);
    f.addEventListener("load", again, true);
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(again);
    sizes?.observe(f);
    return () => {
      cancelAnimationFrame(frame);
      f.removeEventListener("click", again);
      f.removeEventListener("load", again, true);
      sizes?.disconnect();
    };
  }, [feed]);
  useEffect(() => later.current(), [content, ask]);

  const go = (i: number) => {
    const f = feed.current, row = rows.current[i];
    if (f && row) f.scrollTop += row.getBoundingClientRect().top - f.getBoundingClientRect().top - 40;
  };
  // Chapters offers the same places to the keyboard and to a screen reader.
  return (
    <div className="chat-marks" ref={box} aria-hidden="true">
      {marks.map((m, i) => <button key={i} type="button" tabIndex={-1} className={m.kind} title={m.says}
        style={{ top: m.at + "%" }} onClick={() => go(i)} />)}
    </div>
  );
};
