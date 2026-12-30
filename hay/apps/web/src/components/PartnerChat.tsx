import { useEffect, useMemo, useRef, useState } from "react";
import { useChatDraft } from "../utils/chatDraft";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { MessageText, fmtTime } from "./MessagesPage";
import { partnerKey, partnerNote, type Partner } from "../utils/partnerRoster";
import { statusLine, type AgentMessage } from "../utils/messageThreads";
import { relativeTime } from "../utils/switcherModel";
import { ChatView } from "./ChatView";
import { SessionModeSwitch, type SessionMode } from "./SessionMode";
import { PartnerCalendar, PartnerPulse, PartnerScreen, PartnerViews, lookUrl } from "./PartnerLook";
import type { ITheme } from "@xterm/xterm";

// The screen is view-only. Terminal, Chat and Messages share a composer
// that sends through the partner queue with the sender marked by hop.
type SessionLite = { name: string; displayName?: string; internalName?: string; active?: boolean };
type Props = {
  partner: Partner | undefined;
  /** Their session, "<partner>/<name>". */
  id: string;
  sessions: SessionLite[];
  placement: "page" | "sheet";
  onClose: () => void;
  onOpenSession: (key: string) => void;
  /** Where partners are set up. */
  onOpenSettings: () => void;
  initial?: AgentMessage[];
  initialMode?: SessionMode;
  terminalTheme?: ITheme;
  fontSize?: number;
  dark?: boolean;
  now?: number;
};
const AGENT: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
type Tab = "terminal" | "chat" | "messages" | "views" | "calendar" | "pulse";
const TABS: [Tab, string][] = [["views", "Views"], ["calendar", "Calendar"], ["pulse", "Pulse"], ["messages", "Messages"]];
const POLL_MS = 5000;

export const PartnerChat = ({ partner, id, sessions, placement, onClose, onOpenSession, onOpenSettings, initial, initialMode = "terminal", terminalTheme, fontSize = 13, dark, now: fixedNow }: Props) => {
  const [partnerName, name] = [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
  const [messages, setMessages] = useState<AgentMessage[] | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [text, setText, beginSend] = useChatDraft(id);
  const [receipt, setReceipt] = useState("");
  const [as, setAs] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const now = fixedNow ?? Date.now();
  const them = partner?.sessions.find((s) => partnerKey(partnerName, s.name) === id);

  const [chosen, setTab] = useState<Tab>(initialMode);
  const [page, setPage] = useState<string | null>(null);
  const canView = partner?.paired && !partner.paused && partner.reachable && them?.view === true;
  const tab: Tab = canView ? chosen : "messages";

  const load = async () => {
    try {
      const r = await fetch(`/api/messages?with=${encodeURIComponent(id)}`, { cache: "no-store" });
      const d = r.ok ? await r.json() : null;
      if (!Array.isArray(d?.messages)) throw new Error();
      setMessages((cur) => (cur && JSON.stringify(cur) === JSON.stringify(d.messages) ? cur : d.messages));
      setFailed(false);
    } catch { setFailed(true); }
  };
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    if (window.matchMedia?.("(pointer: fine)").matches) composer.current?.focus({ preventScroll: true });
    if (initial) return;
    void load();
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "end" }); }, [messages?.length, tab]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !rootRef.current?.contains(document.activeElement)) return;
      e.preventDefault(); onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const nameOf = (key: string, fallback?: string | null) => {
    const s = sessions.find((x) => (x.internalName || x.name) === key);
    return s?.displayName || s?.name || fallback || key;
  };
  // Your sessions they can answer, those running first.
  const shared = useMemo(() => (partner?.shared || [])
    .filter((k) => sessions.some((s) => (s.internalName || s.name) === k && s.active !== false))
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b))), [partner?.shared, sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  // On a messages-only conversation keep an existing return address.
  // In Terminal and Chat the person can read the answer in place.
  const last = messages?.[messages.length - 1];
  const lastWith = last?.from === id ? last.to : last?.from;
  const from = as ?? (!canView && lastWith && shared.includes(lastWith) ? lastWith : "");
  const senderMissing = !!from && !shared.includes(from);
  const canSend = !!partner?.paired && !partner.paused && !!them;
  const send = async () => {
    const words = text.trim();
    if (!words || sending || !canSend || senderMissing) return;
    composer.current?.focus({ preventScroll: true });
    setSending(true); setError(null); setReceipt(""); setAs(from);
    const finish = beginSend();
    try {
      const r = await fetch("/api/sessions/send", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: id, text: words, ...(from ? { fromSession: from } : {}) })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(typeof d.error === "string" ? d.error : "No delivery confirmation");
      finish(true);
      setReceipt(d.status === "held" ? "Awaiting approval" : "Queued on their hop");
      void load();
    } catch (e) {
      finish(false);
      setError((e as Error).message || "Not sent");
    } finally { setSending(false); }
  };

  const note = partner ? partnerNote(partner) : null;
  const state = !partner ? "No longer a partner" : partner.paused || !partner.reachable ? note : !them ? "No longer shared with you" : them.presence === "busy" ? "Working" : them.waiting ? "Waiting on its owner" : them.presence === "free" ? "Idle" : "Not running";
  return (
    <div className={"place-page messages-page partner-chat" + (placement === "sheet" ? " sheet" : "")} role={placement === "sheet" ? "dialog" : "region"}
         aria-label={`${name}, on ${partnerName}'s hop`} tabIndex={-1} ref={rootRef}>
      <header className="topbar channel">
        <div className="channel-title">
          <div className="channel-name" title={them?.about || name}>{name}</div>
          <button type="button" className="hop-tag" title={`On ${partnerName}'s hop. Set up in Settings`} onClick={onOpenSettings}>{partnerName}</button>
        </div>
        {canView ? <>
          <SessionModeSwitch mode={tab === "terminal" || tab === "chat" ? tab : null} onChange={setTab} />
          <nav className="session-tabs" role="tablist" aria-label="Session">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k}
                      onClick={() => { setTab(k); if (k === "views") setPage(null); }}>{label}</button>
            ))}
          </nav>
        </> : <span className="msg-head-note">{[them?.agent && AGENT[them.agent], state, them && partner?.reachable && "Messages only"].filter(Boolean).join(" · ")}</span>}
        <button type="button" className="views-close" aria-label="Close conversation" onClick={onClose}>×</button>
      </header>
      {tab === "messages" && them?.about && <p className="partner-chat-about">{them.about}</p>}
      {tab === "terminal" && <PartnerScreen key={id} id={id} theme={terminalTheme} fontSize={fontSize} />}
      {tab === "chat" && <ChatView session={id} sessionLabel={name} placement="tab" fontSize={fontSize} readFrom={lookUrl(id, "chat")} pollMs={3000}
        onClose={onClose} onOpenTerminal={() => setTab("terminal")} onOpenView={(_s, n) => { setPage(n); setTab("views"); }} />}
      {tab === "views" && <div className="partner-look"><PartnerViews id={id} dark={!!dark} open={page} onOpen={setPage} /></div>}
      {tab === "calendar" && <div className="partner-look"><PartnerCalendar id={id} /></div>}
      {tab === "pulse" && <div className="partner-look"><PartnerPulse id={id} /></div>}
      {tab === "messages" && (
      <div className="partner-chat-body">
        {messages === null && !failed && <p className="msg-empty">Loading…</p>}
        {messages === null && failed && <p className="msg-empty">Couldn't load the messages. hop tries again in a few seconds.</p>}
        {messages?.length === 0 && (
          <div className="msg-empty">
            <p>No messages with {name} yet.</p>
            <p>It runs on {partnerName}'s hop. {canView ? "You can see it and write to it." : "You can send messages. Its screen and files stay on their hop."}</p>
          </div>
        )}
        <ol className="msg-items">
          {(messages || []).map((m, i, all) => {
            const mine = m.from !== id;
            const day = new Date(m.at).toDateString(), newDay = i === 0 || new Date(all[i - 1].at).toDateString() !== day;
            const side = mine ? m.from : m.to;
            const said = statusLine(m, (at) => fmtTime(at, now));
            return (
              <li key={m.id} className="msg-pair">
                {newDay && <div className="partner-chat-day">{day === new Date(now).toDateString() ? "Today" : new Date(m.at).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" })}</div>}
                <div className={`msg-item ${mine ? "right" : "left"} st-${m.status}`}>
                  <div className="msg-meta">
                    {mine
                      ? (side ? <button type="button" className="msg-who link" onClick={() => onOpenSession(side)} title="Open this session">{nameOf(side, m.fromName)}</button> : <span className="msg-who">You</span>)
                      : <><span className="msg-who">{name}</span>{side && <span>to <button type="button" className="msg-who link" onClick={() => onOpenSession(side)} title="Open this session">{nameOf(side, m.toName)}</button></span>}</>}
                    <time dateTime={new Date(m.at).toISOString()} title={relativeTime(m.at, now)}>{fmtTime(m.at, now)}</time>
                  </div>
                  <div className="msg-bubble"><MessageText text={m.text} /></div>
                  {said && <div className="msg-status">{said}</div>}
                </div>
              </li>
            );
          })}
        </ol>
        <div ref={endRef} />
      </div>
      )}
      {(tab === "messages" || tab === "terminal" || tab === "chat") && (
        <footer className="partner-chat-foot chat-composer-wrap" style={{ "--chat-size": `${fontSize}px` } as React.CSSProperties}>
          {error && <p className="partner-chat-error" role="alert">{error}</p>}
          {!canSend ? <p className="partner-chat-hint">{state}. Sending is unavailable.</p> : <>
            <div className="chat-composer direct-only">
              <AutoGrowTextarea ref={composer} className="chat-input" textSize={fontSize} value={text} maxHeight={200}
                placeholder={`Message ${name}…`} aria-label={`Message ${name}`}
                onChange={(e) => { setText(e.target.value); setReceipt(""); setError(null); setAs(from); }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  if (window.matchMedia?.("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
                  e.preventDefault(); void send();
                }} />
              <button type="button" className="chat-send-btn" disabled={!text.trim() || sending || senderMissing} onClick={() => void send()}>
                {sending ? "Sending…" : "Send"}
              </button>
            </div>
            <div className="partner-chat-as">
              <span title="The other session sees a partner message labeled with your hop.">Marked as external</span>
              {(shared.length > 0 || senderMissing) && <label>From{" "}
                <select value={from} onChange={(e) => { setAs(e.target.value); setReceipt(""); }} aria-label="Send from this session" disabled={sending}>
                  <option value="">You</option>
                  {senderMissing && <option value={from} disabled>{nameOf(from)} (unavailable)</option>}
                  {shared.map((k) => <option key={k} value={k}>{nameOf(k)}</option>)}
                </select>
              </label>}
              {senderMissing ? <span role="alert">Choose another sender</span>
                : receipt ? <span role="status">{receipt}</span>
                : !!from ? <span>Replies go to {nameOf(from)}</span>
                : !canView && <span>{shared.length ? "Choose a session for replies" : "Share a session to receive replies"}</span>}
            </div>
          </>}
        </footer>
      )}
    </div>
  );
};
