import { useCallback, useEffect, useState } from "react";
import "./partnerApprovals.css";

// What only hop's person can say yes to about partners (another person's
// hop): pairing, sharing a session, and their first message (one yes for all
// their messages). An agent can ask for these from the command line; the answer is
// given here, by someone signed in.

export type PartnerApproval = {
  id: string;
  kind: "invite" | "pair" | "share" | "view" | "resume" | "message";
  partner: string;
  url?: string;
  session?: string;
  /** Several shared by one yes. */
  sessions?: string[];
  about?: string;
  from?: string | null;
  text?: string;
  at: number;
};

const POLL_MS = 5000;

const TITLE: Record<PartnerApproval["kind"], (a: PartnerApproval) => string> = {
  invite: (a) => `Invite ${a.partner}?`,
  pair: (a) => `Pair with ${a.partner}?`,
  share: (a) => `Share ${a.sessions ? `${a.sessions.length} sessions` : a.session} with ${a.partner}?`,
  view: (a) => `Let ${a.partner} view ${a.sessions?.length === 1 ? a.sessions[0] : `${a.sessions?.length} sessions`}?`,
  resume: (a) => `Take messages from ${a.partner} again?`,
  message: (a) => `Message from ${a.from ? `${a.partner}'s ${a.from}` : a.partner}`
};
const YES: Record<PartnerApproval["kind"], string> = { invite: "Invite", pair: "Pair", share: "Share", view: "Let them view", resume: "Resume", message: "Deliver" };

const Detail = ({ a }: { a: PartnerApproval }) => {
  if (a.kind === "invite") return <p>Makes a code for them that works once. They and their agents can message only the sessions you share.</p>;
  if (a.kind === "pair") return <p>Their hop is at <b>{a.url}</b>. They and their agents can message only the sessions you share.</p>;
  if (a.kind === "share" && a.sessions) return (
    <>
      <p>They and their agents can send labeled messages to every session below. Each keeps all the access it has now. Sessions you make later are not shared.</p>
      <pre className="partner-ask-text" tabIndex={0} aria-label="Sessions to share">{a.sessions.join("\n")}</pre>
    </>
  );
  if (a.kind === "share") return <p>They and their agents can send labeled messages to this session. It keeps all the access it has now, so share one made for the job.{a.about ? <> They see it as: “{a.about}”</> : null}</p>;
  if (a.kind === "view") return (
    <>
      <p>They will see what you see: terminal, conversation, views, calendar and pulse. They can send labeled messages. Terminal control stays with you. hop hides what looks like a key or password in the terminal and conversation, but can't catch every one, and shows view files as they are.</p>
      <pre className="partner-ask-text" tabIndex={0} aria-label="Sessions to view">{a.sessions?.join("\n")}</pre>
    </>
  );
  if (a.kind === "resume") return <p>They and their agents can message the sessions you share again.</p>;
  return (
    <>
      <p>For <b>{a.session}</b>. hop asks once: after this, messages from {a.partner} and their agents go straight to the sessions you share.</p>
      <pre className="partner-ask-text" tabIndex={0}>{a.text}</pre>
    </>
  );
};

// The app shows hop's public address in its own window, so it is asked to use the browser.
const openApprovals = (url: string | null) => {
  const app = (window as { hopNative?: { post?: (m: unknown) => void } }).hopNative;
  if (app?.post) app.post({ type: "open-in-browser" });
  else window.open(url || location.origin, "_blank", "noopener");
};

export const PartnerApprovals = () => {
  const [list, setList] = useState<PartnerApproval[]>([]);
  const [busy, setBusy] = useState(false);
  // The Mac app's own sign-in cannot answer: a browser its person signed in to can.
  const [elsewhere, setElsewhere] = useState<{ url: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/partners/approvals", { cache: "no-store" });
      const d = r.ok ? await r.json() : null;
      if (!Array.isArray(d?.approvals)) return;
      setList(d.approvals);
      setElsewhere(d.canAnswer === false ? { url: d.url || null } : null);
    } catch { /* the next look */ }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, POLL_MS);
    const onShow = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onShow); };
  }, [load]);

  const answer = async (a: PartnerApproval, yes: boolean) => {
    setBusy(true);
    const d = await fetch("/api/partners/answer", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: a.id, yes })
    }).then((r) => r.json()).catch(() => ({ error: "Could not reach hop" })) as { error?: string; name?: string; safety?: string };
    setBusy(false);
    setNote(d.error ?? (d.safety ? `Paired with ${d.name}. Safety number ${d.safety}: theirs should read the same.` : null));
    setList((l) => l.filter((x) => x.id !== a.id));
    void load();
  };

  const a = list[0];
  if (!a && !note) return null;
  return (
    <section className="partner-ask" role="region" aria-label="Partner requests" aria-live="polite">
      {note && (
        <div className="partner-ask-note">
          <span>{note}</span>
          <button type="button" className="partner-ask-btn" onClick={() => setNote(null)}>OK</button>
        </div>
      )}
      {a && (
        <>
          <h2>{TITLE[a.kind](a)}</h2>
          <Detail a={a} />
          {elsewhere && <p>Only you can answer this, so it needs a browser where you signed in to hop{elsewhere.url ? <>: <b>{elsewhere.url.replace(/^https:\/\//, "")}</b></> : null}.</p>}
          <div className="partner-ask-actions">
            {list.length > 1 && <span>{list.length - 1} more waiting</span>}
            {elsewhere ? (
              <button type="button" className="partner-ask-btn yes" onClick={() => openApprovals(elsewhere.url)}>Approve in browser</button>
            ) : (<>
            <button type="button" className="partner-ask-btn" disabled={busy} onClick={() => { void answer(a, false); }}>Decline</button>
            <button type="button" className="partner-ask-btn yes" disabled={busy} onClick={() => { void answer(a, true); }}>{YES[a.kind]}</button>
            </>)}
          </div>
        </>
      )}
    </section>
  );
};
