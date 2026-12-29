import { useState, type ReactNode } from "react";
import type { Partner } from "../utils/partnerRoster";
import { usePartners } from "../utils/partnerRoster";

// Other people's hops, in Settings: pairing, pausing, and one place that says
// what each side can reach. Their sessions are in the session list and one of
// yours is shared from its own menu, so neither is done here.

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) as { error?: string; code?: string; name?: string; count?: number } }))
    .catch(() => ({ ok: false, data: { error: "hop did not answer" } as { error?: string; code?: string; name?: string; count?: number } }));

type Lite = { name: string; displayName?: string; internalName?: string };

const One = ({ p, sessions, act }: { p: Partner; sessions: Lite[]; act: (path: string, body: unknown, done: string) => Promise<void> }) => {
  const label = (k: string) => { const s = sessions.find((x) => (x.internalName || x.name) === k); return s?.displayName || s?.name || k; };
  const shared = [...p.shared].sort((a, b) => label(a).localeCompare(label(b)));
  const sees = shared.filter((k) => p.viewable?.includes(k));
  return (
    <div className="partner-set">
      <div className="set-item">
        <span className="set-item-main">{p.name}</span>
        <span className="set-item-meta">{!p.paired ? "waiting for them to accept" : p.paused ? "paused" : p.reachable ? "connected" : "not answering"}</span>
        <span className="partner-set-btns">
        {p.paired && <button type="button" className="set-btn quiet" onClick={() => void act("pause", { name: p.name, paused: !p.paused }, p.paused ? `${p.name}: messages on again` : `${p.name}: paused, nothing gets in`)}>{p.paused ? "Resume" : "Pause"}</button>}
        <button type="button" className="set-btn quiet danger" onClick={() => {
          if (window.confirm(`Remove ${p.name}? Their messages are refused from then on, and nothing stays shared with them. To pair again you need a new code.`)) void act("remove", { name: p.name }, `Removed ${p.name}`);
        }}>Remove</button></span>
      </div>
      {p.safety && <p className="partner-set-line">Safety number <code>{p.safety}</code>. Read it to them once by phone or in person: the same on both sides means nobody sits between you.</p>}
      {p.paired && (<>
        <details className="partner-set-line">
          <summary>They can message {shared.length === 0 ? "none of your sessions" : shared.length === 1 ? "1 of your sessions" : `${shared.length} of your sessions`}{shared.length > 0 && `, and view ${sees.length === 0 ? "none" : sees.length === shared.length ? "all" : sees.length} of them`}</summary>
          <p className="partner-set-line">Viewing shows them what you see: terminal, conversation, views, calendar and pulse. They can't type or change anything, and their agents can't look. hop hides what looks like a key or password in the terminal and conversation, but can't catch every one, and shows view files as they are.</p>
          <ul className="partner-set-list">
            {shared.map((k) => (
              <li key={k}><span className="partner-set-name">{label(k)}</span>
                <label className="partner-set-view"><input type="checkbox" checked={sees.includes(k)} aria-label={`${p.name} can view ${label(k)}`}
                  onChange={(e) => void act("view", { session: k, partner: p.name, on: e.target.checked }, e.target.checked ? `${p.name} can view ${label(k)}` : `${p.name} can no longer view ${label(k)}`)} />Can view</label>
                <button type="button" className="set-btn quiet" aria-label={`Stop sharing ${label(k)}`} onClick={() => void act("share", { session: k, partner: p.name, on: false }, `${label(k)} is no longer shared with ${p.name}`)}>Stop sharing</button></li>
            ))}
          </ul>
          <span className="partner-set-acts">
            <button type="button" className="set-btn" onClick={() => {
              if (window.confirm(`Share every running agent session with ${p.name}? Their agents can then send messages to each. Sessions you start later are not included.`)) void act("share", { all: true, partner: p.name, on: true }, `Shared your running sessions with ${p.name}`);
            }}>Share all running</button>
            {sees.length < shared.length && <button type="button" className="set-btn" onClick={() => {
              if (window.confirm(`Let ${p.name} view all ${shared.length} sessions shared with them, as you see them: terminal, conversation, views, calendar and pulse? Sessions you share later start with viewing off.`)) void act("view", { all: true, partner: p.name, on: true }, `${p.name} can view all ${shared.length} shared sessions`);
            }}>Let them view all</button>}
            {sees.length > 0 && <button type="button" className="set-btn" onClick={() => void act("view", { all: true, partner: p.name, on: false }, `${p.name} can view none of your sessions now`)}>Stop all viewing</button>}
            {shared.length > 0 && <button type="button" className="set-btn" onClick={() => {
              if (window.confirm(`Stop sharing all ${shared.length} sessions with ${p.name}?`)) void act("share", { all: true, partner: p.name, on: false }, `Nothing is shared with ${p.name} now`);
            }}>Stop sharing all</button>}
          </span>
        </details>
        <p className="partner-set-line">You can message {p.sessions.length === 0 ? "none of theirs yet" : `${p.sessions.length} of theirs: ${p.sessions.map((s) => s.name).join(", ")}`}</p>
      </>)}
    </div>
  );
};

export const PartnersSection = ({ sessions, say, copy, frame, onChanged }: {
  sessions: Lite[];
  say: (t: string) => void;
  copy: (t: string, what: string) => void;
  /** The settings page's own section and row. */
  frame: (title: string, note: string, children: ReactNode) => ReactNode;
  onChanged?: () => void;
}) => {
  const { partners, reload } = usePartners();
  const [name, setName] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [theirs, setTheirs] = useState("");
  const act = async (path: string, body: unknown, done: string) => {
    const r = await post(`/api/partners/${path}`, body);
    say(r.ok ? done : r.data.error || "That didn't work");
    await reload(); onChanged?.();
  };
  return <>{frame("People", "Another person's hop. Your agents and theirs can message the sessions each of you shares; seeing one is a separate choice, off until you turn it on. Their sessions are in your list with their hop's name; share one of yours from its menu.", (
    <div className="set-list partner-sets">
      {partners.length === 0 && <span className="set-item-meta">Nobody yet.</span>}
      {partners.map((p) => <One key={p.name} p={p} sessions={sessions} act={act} />)}
      <form className="set-name-edit" onSubmit={async (e) => {
        e.preventDefault();
        const r = await post("/api/partners/invite", { name });
        if (!r.ok || !r.data.code) { say(r.data.error || "That didn't work"); return; }
        setCode(r.data.code); setName(""); void reload();
      }}>
        <input value={name} maxLength={31} placeholder="a short name for them" aria-label="Name of the person to invite"
               onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} />
        <button type="submit" className="set-btn" disabled={!name.trim()}>Invite</button>
      </form>
      {code && (
        <div className="set-item">
          <span className="set-item-main">Send them this code. It works once.</span>
          <span className="set-item-meta"><code className="set-addr">{code}</code></span>
          <button type="button" className="set-btn" onClick={() => copy(code, "the code")}>Copy</button>
        </div>
      )}
      <form className="set-name-edit" onSubmit={async (e) => {
        e.preventDefault();
        const r = await post("/api/partners/accept", { code: theirs.trim() });
        say(r.ok ? `Paired with ${r.data.name || "them"}` : r.data.error || "That didn't work");
        if (r.ok) setTheirs("");
        void reload(); onChanged?.();
      }}>
        <input value={theirs} placeholder="a code they sent you: hopi_…" aria-label="A code you were sent" onChange={(e) => setTheirs(e.target.value)} />
        <button type="submit" className="set-btn" disabled={!theirs.trim()}>Pair</button>
      </form>
    </div>
  ))}</>;
};
