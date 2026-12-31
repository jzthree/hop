import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

type Mark = { kind: "you" | "star" | "ask"; at: number; says: string };
const PICK = ":scope > .chat-msg.origin-you, .chat-star.on, .chat-for-you, .chat-ask-banner";
const LABEL = { you: "", star: "Starred", ask: "Question for you" };
// Its own words, with a space where one paragraph ends and the next begins.
const wordsOf = (el: Element | null) => {
  let text = "";
  for (const part of el?.children.length ? Array.from(el.children) : el ? [el] : []) {
    text += " " + (part.textContent ?? "");
    if (text.length > 400) break;
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 400 ? text.slice(0, 399) + "…" : text;
};
const rowOf = (el: Element) => el.matches(".chat-star") ? el.closest(".chat-msg")! : el;

/** Where the person's messages, stars and open questions are in the loaded
    chat, along its edge. Measured when the chat changes, never on scroll. */
export const ChatMarks = memo(({ feed, content, ask }: { feed: RefObject<HTMLElement | null>; content: unknown; ask: boolean }) => {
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
      const top = f.offsetTop, left = f.offsetLeft + f.offsetWidth - edge.offsetWidth, height = f.clientHeight;
      const whole = f.scrollHeight, start = f.getBoundingClientRect().top - f.scrollTop;
      const found = whole > height + 2 ? Array.from(f.querySelectorAll(PICK)) : [];
      rows.current = found.map(rowOf);
      const next = found.map((el, i): Mark => {
        const kind = el.matches(".chat-star") ? "star" : el.matches(".origin-you") ? "you" : "ask";
        return { kind, at: Math.round((rows.current[i].getBoundingClientRect().top - start) / whole * 1000) / 10,
          says: wordsOf(kind === "ask" ? el : rows.current[i].querySelector(".chat-user-text, .chat-assistant-body")) };
      });
      edge.style.top = top + "px";
      edge.style.left = left + "px";
      edge.style.height = height + "px";
      setMarks((prev) => prev.length === next.length && next.every((m, i) =>
        m.kind === prev[i].kind && m.at === prev[i].at && m.says === prev[i].says) ? prev : next);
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
      {marks.map((m, i) => <button key={i} type="button" tabIndex={-1} className={m.kind}
        style={{ top: m.at + "%" }} onClick={() => go(i)}>
        <span className={m.at < 12 ? "down" : m.at > 88 ? "up" : undefined}>{LABEL[m.kind] && <b>{LABEL[m.kind]}</b>}<span>{m.says}</span></span>
      </button>)}
    </div>
  );
});
