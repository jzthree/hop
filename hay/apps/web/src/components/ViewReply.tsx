import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Prose } from "../utils/prose";
import { relativeTime } from "../utils/switcherModel";
import type { Proposal } from "../utils/viewBridge";

// As in the Mac pop-up, replies float over the view. Opening the view
// alone must neither resize it nor mark a folded answer as read.

export type ThreadCount = { n: number; unread: number; waiting: number };
type ThreadItem = {
  id: string; role: "user" | "agent"; text: string; at: number;
  status?: "queued" | "sent" | "answered" | "failed" | "cancelled";
  agent?: string | null; unread?: boolean;
};

// Half-written replies, kept while stepping between views.
const drafts = new Map<string, string>();
const POLL_MS = 3000;

const STATUS: Record<string, string> = {
  queued: "waiting for the agent to be free", sent: "sent, being worked on",
  failed: "not delivered: see the session's queue", cancelled: "taken back"
};

export const ViewReply = ({ session, name, to, onCount, proposal = null, reloadKey = 0 }: {
  session: string;
  name: string;
  /** Who it goes to, as they are called. */
  to: string;
  /** The conversation changed: what its card should say. */
  onCount?: (c: ThreadCount) => void;
  /** Words a button on the page wants sent: shown, and sent only from here. */
  proposal?: Proposal | null;
  /** Changes when the page sent one itself. */
  reloadKey?: number;
}) => {
  const key = `${session}/${name}`;
  const [items, setItems] = useState<ThreadItem[]>([]);
  const [text, setText] = useState(() => drafts.get(key) || "");
  const [expanded, setExpanded] = useState(false);
  const visible = expanded || !!proposal;
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef(false);
  const unread = items.filter((i) => i.unread).length;
  const lastReload = useRef(reloadKey);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const waiting = items.some((i) => i.role === "user" && (i.status === "queued" || i.status === "sent"));
  const countRef = useRef(onCount);
  countRef.current = onCount;

  const load = async () => {
    const q = new URLSearchParams({ session, name });
    const d = await fetch(`/api/views/threads?${q}`, { cache: "no-store", credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null) as { items?: ThreadItem[] } | null;
    return Array.isArray(d?.items) ? d!.items : null;
  };
  useEffect(() => {
    if (!items.length) return;
    countRef.current?.({ n: items.length, unread, waiting: items.filter((i) => i.status === "queued" || i.status === "sent").length });
    if (!visible || !unread) return;
    const seen = () => {
      if (document.visibilityState === "hidden") return;
      setItems((current) => current.map((i) => i.unread ? { ...i, unread: false } : i));
      void fetch("/api/views/threads/seen", {
        method: "POST", credentials: "same-origin", keepalive: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session, name })
      }).catch(() => { /* still marked new on the server */ });
    };
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [items, visible, unread, session, name]);

  useEffect(() => {
    let gone = false;
    if (reloadKey !== lastReload.current) {
      lastReload.current = reloadKey;
      setExpanded(true);
    }
    void load().then((l) => { if (!gone && l) setItems(l); });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reloadKey]);
  useEffect(() => {
    if (!waiting) return;
    let gone = false;
    const t = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void load().then((l) => { if (!gone && l) setItems(l); });
    }, POLL_MS);
    return () => { gone = true; window.clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, key]);

  const close = () => {
    proposal?.answer(null);
    restoreFocus.current = true;
    setExpanded(false);
  };
  useLayoutEffect(() => {
    if (!visible && restoreFocus.current) {
      restoreFocus.current = false;
      pillRef.current?.focus({ preventScroll: true });
    }
  }, [visible]);

  // The newest at the foot of the list; the box as tall as what is in it.
  useLayoutEffect(() => { const l = listRef.current; if (l) l.scrollTop = l.scrollHeight; }, [items.length, visible]);
  useLayoutEffect(() => {
    const b = boxRef.current;
    if (!b) return;
    b.style.height = "auto";
    if (b.scrollHeight) b.style.height = `${Math.min(b.scrollHeight + 2, 140)}px`;
  }, [text, visible]);

  // Resolves once hop has it; the error is on show either way.
  const post = (said: string, button: boolean): Promise<void> => {
    setSending(true);
    setError(null);
    return fetch("/api/views/reply", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session, name, text: said, ...(button ? { button: true } : {}) })
    }).then(async (r) => {
      const d = await r.json().catch(() => null) as { ok?: boolean; item?: ThreadItem; error?: string } | null;
      if (!r.ok || !d?.item) throw new Error(d?.error || "That didn't send. Try again.");
      const sent = d.item;
      if (button) setExpanded(true);
      setItems((cur) => [...cur.filter((i) => i.id !== sent.id), sent]);
    }).catch((x: Error) => {
      const why = x instanceof TypeError ? `hop didn't answer. ${button ? "Press it again to try again." : "Your reply is still here; try again."}` : x.message;
      setError(why);
      throw new Error(why);
    }).finally(() => setSending(false));
  };
  const send = () => {
    const said = text.trim();
    if (!said || sending) return;
    post(said, false).then(() => {
      if (drafts.get(key) === text) {
        drafts.delete(key);
        setText("");
      }
    }, () => { /* said above */ });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    // On a touch keyboard Enter is a new line, and the button sends.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    if (window.matchMedia?.("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    send();
  };

  return (
    <div className="views-reply">
      <button ref={pillRef} type="button" className={"views-reply-pill" + (unread ? " new" : "")}
              aria-expanded={visible} hidden={visible} onClick={() => setExpanded(true)}>
        {unread ? (unread === 1 ? "New answer" : `${unread} new answers`) : items.length ? `Reply (${items.length})` : "Reply"}
      </button>
      {visible && (
        <div className="views-reply-box" aria-label="Replies on this view" role="region">
          <div className="views-reply-top">
            <strong title={to}>{to}</strong>
            <button type="button" className="views-reply-close" aria-label="Close replies" onClick={close}>Close</button>
          </div>
          {items.length > 0 && (
            <div className="views-reply-list" ref={listRef}>
              {items.map((i) => (
                <div key={i.id} className={"views-reply-msg " + i.role}>
                  <div className="views-reply-who">
                    {i.role === "user" ? "You" : to} · {relativeTime(i.at, Date.now())}
                    {i.status && STATUS[i.status] && <span className={"views-reply-status " + i.status}> · {STATUS[i.status]}</span>}
                  </div>
                  {i.role === "user" ? <div className="views-reply-text">{i.text}</div>
                    : i.text ? <Prose text={i.text} />
                      : <div className="views-reply-text">The turn ended without words. Open the session to see what it did.</div>}
                </div>
              ))}
            </div>
          )}
          {error && <div className="views-share-error" role="alert">{error}</div>}
          {proposal && (
            <div className="views-reply-ask" role="alertdialog" aria-label="Send this?">
              <div className="views-reply-who">This page wants to send a message to {to}</div>
              <div className="views-reply-text">{proposal.text}</div>
              <div className="views-reply-row">
                <button type="button" className="views-share-btn primary" disabled={sending} onClick={() => proposal.answer(post(proposal.text, true))}>Send</button>
                <button type="button" className="views-share-btn quiet" autoFocus onClick={() => proposal.answer(null)}>Don't send</button>
              </div>
            </div>
          )}
          <div className="views-reply-row">
            <textarea autoFocus={!proposal} ref={boxRef} rows={1} value={text} aria-label={`Reply to ${to}`} placeholder={`Reply to ${to}`}
                      onChange={(e) => { setText(e.target.value); if (e.target.value) drafts.set(key, e.target.value); else drafts.delete(key); }}
                      onKeyDown={onKey} />
            <button type="button" className="views-share-btn primary" disabled={!text.trim() || sending} onClick={send}>
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
