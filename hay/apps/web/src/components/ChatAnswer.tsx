import { useEffect, useRef, useState } from "react";
import { chatText } from "../utils/chatData";
import { chatTime } from "./ChatFind";

export type AskDialog = {
  sig: string; question: string; detail: string; multi: boolean; more: boolean;
  options: { n: number; label: string; note?: string; checked?: boolean; text?: boolean }[];
};
export type PendingAsk = { reason: string; at: number; type?: string; dialog?: AskDialog };

type Props = { session: string; ask: PendingAsk; title: string; approval: boolean; readOnly: boolean; onOpenTerminal: () => void; onAnswered: () => void };

// The question on the agent's screen, answered here. hop checks the screen
// before and after every key, so a choice can only reach the question shown.
export const ChatAnswer = ({ session, ask, title, approval, readOnly, onOpenTerminal, onAnswered }: Props) => {
  // What the agent asked next, until a poll brings the same news.
  const [next, setNext] = useState<{ dialog: AskDialog | null } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [words, setWords] = useState<string | null>(null);
  const dialog = readOnly ? null : next ? next.dialog : ask.dialog ?? null;
  const sig = dialog?.sig ?? "";
  const shownAt = useRef(0);
  useEffect(() => { setNext(null); }, [ask]);
  useEffect(() => { shownAt.current = performance.now(); setWords(null); }, [sig]);

  const answer = async (step: { op: "choose" | "next"; n?: number; text?: string }) => {
    // A press meant for the last question must not land on the one that replaced it.
    if (!dialog || busy !== null || performance.now() - shownAt.current < 350) return;
    setBusy(step.n ?? 0);
    setError("");
    try {
      const res = await fetch("/api/sessions/answer", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: session, sig, ...step }) });
      const d = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; dialog?: AskDialog | null };
      if (d.dialog !== undefined) setNext({ dialog: d.dialog });
      if (!d.ok) setError(d.error || "That didn't work. Answer in Terminal.");
      else setWords(null);
    } catch { setError("hop didn't answer. Check in Terminal whether it went through."); }
    setBusy(null);
    onAnswered();
  };

  return (
    <div className="chat-ask-banner" role="group" aria-label={title}>
      <div>
        <strong>{title}</strong>
        {ask.at > 0 && <time>{chatTime(ask.at)}</time>}
        {(dialog ? dialog.question : ask.reason) && <p>{dialog ? dialog.question : chatText(ask.reason)}</p>}
        {dialog?.detail && <pre className="chat-ask-detail" tabIndex={0}>{dialog.detail}</pre>}
      </div>
      {!readOnly && <button type="button" className={dialog ? "chat-ask-link" : "chat-ask-btn"} onClick={onOpenTerminal}>
        {dialog ? "Terminal" : approval ? "Review in Terminal" : "Answer in Terminal"}
      </button>}
      {dialog && (
        <div className="chat-ask-options" aria-busy={busy !== null}>
          {dialog.options.filter((o) => !(o.text && dialog.multi)).map((o) => o.text && words !== null ? (
            <form key={o.n} className="chat-ask-words" onSubmit={(e) => { e.preventDefault(); if (words.trim()) void answer({ op: "choose", n: o.n, text: words }); }}>
              <input autoFocus value={words} maxLength={2000} aria-label={o.label} placeholder={o.label} onChange={(e) => setWords(e.target.value)}
                     onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setWords(null); } }} />
              <button type="submit" className="chat-ask-btn" disabled={busy !== null || !words.trim()}>Answer</button>
            </form>
          ) : (
            <button key={o.n} type="button" className="chat-ask-option" disabled={busy !== null}
                    role={dialog.multi ? "checkbox" : undefined} aria-checked={dialog.multi ? !!o.checked : undefined}
                    onClick={() => o.text ? setWords("") : void answer({ op: "choose", n: o.n })}>
              <span className="chat-ask-n">{dialog.multi ? (o.checked ? "✓" : "") : o.n}</span>
              <span>{o.label}{o.text ? "…" : ""}{o.note && <small>{o.note}</small>}</span>
            </button>
          ))}
          {dialog.multi && <button type="button" className="chat-ask-btn" disabled={busy !== null} onClick={() => void answer({ op: "next" })}>Continue</button>}
        </div>
      )}
      {error && <p className="chat-ask-error" role="alert">{error}</p>}
    </div>
  );
};
