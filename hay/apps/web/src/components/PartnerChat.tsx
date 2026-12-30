import { useEffect, useMemo, useRef, useState } from "react";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { MessageText, fmtTime } from "./MessagesPage";
import { partnerKey, partnerNote, type Partner } from "../utils/partnerRoster";
import type { AgentMessage } from "../utils/messageThreads";
import { relativeTime } from "../utils/switcherModel";
import { ChatView } from "./ChatView";
import { SessionModeSwitch } from "./SessionMode";
import { PartnerCalendar, PartnerPulse, PartnerScreen, PartnerViews, lookUrl } from "./PartnerLook";
import type { ITheme } from "@xterm/xterm";

// A partner's session, opened from the list: what your agents and theirs
// said to each other, and a box to write to it. Where its person lets you see
// it, also what they see — terminal, conversation, views, calendar, pulse —
// and nothing here can act on it (PartnerLook.tsx).
//
// An agent there can answer a session, not a person, so what you write goes
// as one of your shared sessions and the answer arrives in that one.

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
  terminalTheme?: ITheme;
  fontSize?: number;
  dark?: boolean;
  now?: number;
};
const AGENT: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
type Tab = "terminal" | "chat" | "messages" | "views" | "calendar" | "pulse";
const TABS: [Tab, string][] = [["views", "Views"], ["calendar", "Calendar"], ["pulse", "Pulse"], ["messages", "Messages"]];
const drafts = new Map<string, string>();
const POLL_MS = 5000;

const statusOf = (m: AgentMessage, partner: string, mine: boolean): string => {
  if (!mine) return m.status === "waiting" ? "Waiting for your session's turn to end" : m.status === "failed" ? "Not delivered" : "";
  if (m.there === "held") return `Reached ${partner}'s hop, which lets a new sender in only after its person says yes`;
  return m.status === "delivered" ? `Reached ${partner}'s hop` : m.reason || "";
};

export const PartnerChat = ({ partner, id, sessions, placement, onClose, onOpenSession, onOpenSettings, initial, terminalTheme, fontSize, dark, now: fixedNow }: Props) => {
  const [partnerName, name] = [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
  const [messages, setMessages] = useState<AgentMessage[] | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState(() => drafts.get(id) || "");
  const [as, setAs] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const now = fixedNow ?? Date.now();
  const them = partner?.sessions.find((s) => partnerKey(partnerName, s.name) === id);

  const [chosen, setTab] = useState<Tab>("terminal");
  const [page, setPage] = useState<string | null>(null);
  const canView = them?.view === true;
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
  // The one that talked with it last goes on talking.
  const lastWith = [...(messages || [])].reverse().map((m) => (m.from === id ? m.to : m.from)).find((k) => !!k && shared.includes(k)) || null;
  const from = as && shared.includes(as) ? as : lastWith;

  const send = async () => {
    const words = text.trim();
    if (!words || sending || !from) return;
    setSending(true); setError(null);
    try {
      const r = await fetch("/api/sessions/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: id, text: words, fromSession: from }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Not sent (${r.status})`);
      setText(""); drafts.delete(id);
      await load();
    } catch (e) { setError((e as Error).message || "Not sent"); }
    finally { setSending(false); }
  };

  const note = partner ? partnerNote(partner) : null;
  const state = !partner ? "No longer a partner" : partner.paused || !partner.reachable ? note : !them ? "No longer shared with you" : them.presence === "busy" ? "Working" : them.presence === "free" ? "Free" : "Not running";
  const canSend = !!partner && partner.paired && !partner.paused && !!them;
  return (
    <div className={"place-page messages-page partner-chat" + (placement === "sheet" ? " sheet" : "")} role={placement === "sheet" ? "dialog" : "region"}
         aria-label={`${name}, on ${partnerName}'s hop`} tabIndex={-1} ref={rootRef}>
      <header className="place-head">
        <span className="place-title">{name}</span>
        <button type="button" className="hop-tag" title={`On ${partnerName}'s hop. Set up in Settings`} onClick={onOpenSettings}>{partnerName}</button>
        <span className="msg-head-note">{[them?.agent && AGENT[them.agent], state].filter(Boolean).join(" · ")}</span>
        <span className="place-spacer" />
        <button type="button" className="views-close" aria-label="Close conversation" onClick={onClose}>×</button>
      </header>
      {them?.about && <p className="partner-chat-about">{them.about}</p>}
      {canView && (
        <div className="partner-modes">
          <SessionModeSwitch mode={tab === "terminal" || tab === "chat" ? tab : null} onChange={setTab} />
          <div className="partner-tabs" role="tablist" aria-label={`What to see of ${name}`}>
            {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); if (k === "views") setPage(null); }}>{label}</button>)}
          </div>
        </div>
      )}
      {tab === "terminal" && <PartnerScreen key={id} id={id} theme={terminalTheme} />}
      {tab === "chat" && <ChatView session={id} sessionLabel={name} placement="tab" fontSize={fontSize} readFrom={lookUrl(id, "chat")} pollMs={3000}
        onClose={onClose} onOpenTerminal={() => setTab("terminal")} onOpenView={(_s, n) => { setPage(n); setTab("views"); }} />}
      {tab === "views" && <div className="partner-look"><PartnerViews id={id} dark={!!dark} open={page} onOpen={setPage} /></div>}
      {tab === "calendar" && <div className="partner-look"><PartnerCalendar id={id} /></div>}
      {tab === "pulse" && <div className="partner-look"><PartnerPulse id={id} /></div>}
      {tab === "messages" && (<>
      <div className="partner-chat-body">
        {messages === null && !failed && <p className="msg-empty">Loading…</p>}
        {messages === null && failed && <p className="msg-empty">Couldn't load the messages. hop tries again in a few seconds.</p>}
        {messages?.length === 0 && (
          <div className="msg-empty">
            <p>No messages with {name} yet.</p>
            <p>It runs on {partnerName}'s hop. {canView ? "You can see it and write to it." : "You can write to it; its screen and files stay there."}</p>
          </div>
        )}
        <ol className="msg-items">
          {(messages || []).map((m, i, all) => {
            const mine = m.from !== id;
            const day = new Date(m.at).toDateString(), newDay = i === 0 || new Date(all[i - 1].at).toDateString() !== day;
            const side = mine ? m.from : m.to;
            const said = statusOf(m, partnerName, mine);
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
      <footer className="partner-chat-foot">
        {error && <p className="partner-chat-error" role="alert">{error}</p>}
        {!canSend ? <p className="partner-chat-hint">{state}: nothing can be sent now.</p>
          : shared.length === 0 ? <p className="partner-chat-hint">Share one of your sessions with {partnerName} first (its menu, Share with): their agent answers a session, not a person.</p>
          : (<>
            <div className="partner-chat-box">
              <AutoGrowTextarea value={text} maxHeight={200} placeholder={`Message ${name}…`} aria-label={`Message ${name}`} disabled={sending}
                onChange={(e) => { setText(e.target.value); drafts.set(id, e.target.value); }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  // On a touch keyboard Return is a new line.
                  if (window.matchMedia?.("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
                  e.preventDefault(); void send();
                }} />
              <button type="button" className="set-btn accent" disabled={!text.trim() || sending || !from} onClick={() => void send()}>{sending ? "Sending…" : "Send"}</button>
            </div>
            <label className="partner-chat-as">Sent from
              <select value={from || ""} onChange={(e) => setAs(e.target.value || null)} aria-label="Send from this session">
                {!from && <option value="">choose a session…</option>}
                {shared.map((k) => <option key={k} value={k}>{nameOf(k)}</option>)}
              </select>
              <span>the answer arrives there, and here</span>
            </label>
          </>)}
      </footer>
      </>)}
    </div>
  );
};
