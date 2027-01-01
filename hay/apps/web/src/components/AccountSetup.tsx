import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { notifyAccountsChanged } from "../utils/accountsChanged";
import {
  AGENT_TITLE, accountFolder, accountSlug, signInStatus,
  type AgentKind, type SignInJob
} from "../utils/accounts";

// One host sign-in at a time. The agent's own form and the active job
// live inside the account list in Settings, including after a reload.
type Props = {
  reload: (refresh?: boolean) => Promise<void> | void;
  onNotice: (text: string) => void;
};

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) as Record<string, unknown> }))
    .catch(() => ({ ok: false, status: 0, data: {} as Record<string, unknown> }));

const copyText = async (text: string): Promise<boolean> => {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
};

export const useAccountSetup = ({ reload, onNotice }: Props) => {
  const [job, setJob] = useState<SignInJob | null>(null);
  const [adding, setAdding] = useState<AgentKind | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);
  const request = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // A sign-in already running on the host (from another browser, or before a reload).
  const fetchJob = async (initial = false) => {
    const seq = ++request.current;
    try {
      const r = await fetch("/api/accounts/signin", { cache: "no-store" });
      const d = r.ok ? await r.json() : null;
      if (!alive.current || request.current !== seq || !d) return;
      // Do not reopen a completed sign-in on every visit to Settings.
      if (!initial || d.job?.state === "running") setJob(d.job || null);
    } catch { /* the next poll tries again */ }
  };
  useEffect(() => { void fetchJob(true); }, []);

  // While one runs, follow it; when it ends, read the accounts again.
  const running = job?.state === "running";
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => { void fetchJob(); }, 1500);
    return () => window.clearInterval(t);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastState = useRef<string | null>(null);
  useEffect(() => {
    const s = job ? `${job.id}:${job.state}` : null;
    if (lastState.current && s !== lastState.current && job && job.state !== "running") { void reload(true); notifyAccountsChanged(); }
    lastState.current = s;
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

  const signIn = async (agent: AgentKind, dir: string, withEmail?: string) => {
    ++request.current;
    setBusy(true);
    setCode(""); setCopied(false);
    const r = await post("/api/accounts/signin", { agent, dir, email: withEmail || undefined });
    setBusy(false);
    const made = r.data.job as SignInJob | undefined;
    if (made) setJob(made);
    if (!r.ok) onNotice(typeof r.data.error === "string" ? r.data.error : "Could not start the sign-in");
  };
  const addAccount = async (agent: AgentKind) => {
    if (busy || running) return;
    const slug = accountSlug(name);
    if (!slug) { onNotice("A short name is needed: letters, digits, - or _"); return; }
    setBusy(true);
    const r = await post("/api/accounts/add", { agent, name: slug });
    const home = r.data.home as { dir?: string } | undefined;
    if (!r.ok || !home?.dir) { setBusy(false); onNotice(typeof r.data.error === "string" ? r.data.error : "Could not add the account"); return; }
    const mail = agent === "claude" ? email.trim() : "";
    setAdding(null); setName(""); setEmail("");
    await reload();
    notifyAccountsChanged();
    void signIn(agent, home.dir, mail);
  };

  const sendCode = async () => {
    if (!job || !code.trim()) return;
    const r = await post("/api/accounts/signin/input", { id: job.id, text: code.trim() });
    if (r.ok) { setCode(""); if (r.data.job) { ++request.current; setJob(r.data.job as SignInJob); } }
    else onNotice(typeof r.data.error === "string" ? r.data.error : "That didn't go through");
  };
  const choosePlan = async (plan: number) => {
    if (!job) return;
    const r = await post("/api/accounts/signin/input", { id: job.id, plan });
    if (r.data.job) { ++request.current; setJob(r.data.job as SignInJob); }
    if (!r.ok) onNotice(typeof r.data.error === "string" ? r.data.error : "That didn't go through");
  };
  const cancel = async () => {
    if (!job) return;
    ++request.current;
    const r = await post("/api/accounts/signin/cancel", { id: job.id });
    if (r.data.job) { ++request.current; setJob(r.data.job as SignInJob); }
  };

  const card = job && (
    <SignInCard key={job.id} job={job} code={code} setCode={setCode} copied={copied} codeRef={codeRef}
                onCopy={async () => { if (job.url && await copyText(job.url)) { setCopied(true); window.setTimeout(() => setCopied(false), 2000); } else onNotice("Could not copy — select the link instead"); }}
                onSend={() => { void sendCode(); }} onPlan={(n) => { void choosePlan(n); }} onCancel={() => { void cancel(); }}
                onAgain={() => { void signIn(job.agent, job.dir); }} onDismiss={() => setJob(null)} />
  );
  // A code pasted in Agent accounts (not into another box) is the code.
  const onPaste = (e: React.ClipboardEvent) => {
    if (!job || job.state !== "running" || !codeStepFor(job) || !codeRef.current) return;
    const t = e.target as HTMLElement;
    if (t === codeRef.current || t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    const text = e.clipboardData.getData("text").trim();
    if (!text) return;
    e.preventDefault();
    setCode(text);
    codeRef.current.focus({ preventScroll: true });
  };

  const addControl = (agent: AgentKind) => adding === agent ? (
    <form className="acct-setup-add" aria-label={`Add ${AGENT_TITLE[agent]} account`} onSubmit={(e) => { e.preventDefault(); void addAccount(agent); }}>
      <label>
        <span>Name</span>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="work, lab, personal…" maxLength={40}
               aria-describedby={`acct-setup-folder-${agent}`} />
      </label>
      {agent === "claude" && (
        <label>
          <span>Email (optional)</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="fills in the sign-in page" />
        </label>
      )}
      <span className="acct-setup-folder" id={`acct-setup-folder-${agent}`}>
        {accountSlug(name) ? <>Folder <code>{accountFolder(agent, accountSlug(name))}</code></> : " "}
      </span>
      {agent === "antigravity" && <span className="acct-setup-folder">Antigravity stores this login in its own folder, separate from the Mac keychain.</span>}
      <div className="acct-setup-add-actions">
        <button type="submit" className="set-btn accent" disabled={busy || running || !accountSlug(name)}>Add and sign in</button>
        <button type="button" className="set-btn quiet" disabled={busy} onClick={() => { setAdding(null); setName(""); setEmail(""); }}>Cancel</button>
      </div>
    </form>
  ) : (
    <button type="button" className="set-btn quiet acct-add" disabled={busy || running || !!adding}
            onClick={() => { setAdding(agent); setName(""); setEmail(""); }}>
      Add {agent === "antigravity" ? "an" : "a"} {AGENT_TITLE[agent]} account…
    </button>
  );

  return { job, running, disabled: busy || running || !!adding, signIn, card, addControl, onPaste };
};

type CardProps = {
  job: SignInJob; code: string; setCode: (s: string) => void; copied: boolean;
  codeRef: MutableRefObject<HTMLInputElement | null>;
  onCopy: () => void; onSend: () => void; onPlan: (n: number) => void; onCancel: () => void; onAgain: () => void; onDismiss: () => void;
};

/** Whether this sign-in may hand back a code: Codex finishes in the browser on this Mac; the others can hand one back. */
const codeStepFor = (job: SignInJob) => job.agent !== "codex" || job.wantsCode;

// Where the code goes, said for each agent.
const CODE_STEP: Record<AgentKind, { title: string; note: string }> = {
  antigravity: {
    title: "Copy the code Google shows, and paste it here",
    note: "After you choose your Google account, the page shows an authorization code. Antigravity is waiting for it."
  },
  claude: {
    title: "If the page shows a code, paste it here",
    note: "It does when the page cannot reach this Mac, as when you sign in on a phone."
  },
  codex: { title: "Paste the code it asks for", note: "" }
};

const SignInCard = ({ job, code, setCode, copied, codeRef, onCopy, onSend, onPlan, onCancel, onAgain, onDismiss }: CardProps) => {
  const running = job.state === "running";
  const codeStep = codeStepFor(job);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // Back from the sign-in page, or asked for the code: this is where to type.
  const [lookHere, setLookHere] = useState(false);
  const codeNow = running && codeStep && (job.agent === "antigravity" ? job.wantsCode || lookHere : lookHere);

  // A new sign-in comes into view under its account.
  useEffect(() => { cardRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [job.id]);

  const focusCode = () => {
    const el = codeRef.current;
    if (!el) return;
    const active = document.activeElement as HTMLElement | null;
    // Not from a box someone is typing in.
    if (active && active !== el && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  };
  // Antigravity asks for its code once the page is out: the cursor goes there.
  useEffect(() => { if (running && job.wantsCode && job.agent === "antigravity") focusCode(); }, [running, job.wantsCode, job.agent]); // eslint-disable-line react-hooks/exhaustive-deps
  // Coming back to hop from the sign-in page (a tab, the browser): the box, lit.
  useEffect(() => {
    if (!running || !codeStep || !job.url) return;
    let away = document.hidden || !document.hasFocus();
    const leave = () => { away = true; };
    const back = () => {
      if (document.hidden || !away) return;
      away = false;
      setLookHere(true);
      focusCode();
    };
    const vis = () => (document.hidden ? leave() : back());
    window.addEventListener("blur", leave);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [running, codeStep, job.url]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = CODE_STEP[job.agent];
  return (
    <div ref={cardRef} className={`acct-signin ${job.state}${job.duplicateOf ? " dupe" : ""}`} aria-live="polite">
      <div className="acct-signin-head">
        <span className="acct-signin-title">{AGENT_TITLE[job.agent]} · {job.label}</span>
        <span className="acct-signin-state">{signInStatus(job)}</span>
      </div>
      {job.state === "failed" && job.verifyUrl && (
        <div className="acct-signin-actions">
          <a className="set-btn accent" href={job.verifyUrl} target="_blank" rel="noreferrer">Verify the account with Google</a>
          <span className="set-note">Open it signed in as that Google account, finish, then sign in here again.</span>
        </div>
      )}
      {running && !!job.plans?.length && (
        <div className="acct-signin-actions plans">
          {job.plans.map((plan, n) => <button key={n} type="button" className="set-btn" onClick={() => onPlan(n)}>{plan}</button>)}
        </div>
      )}
      {running && !job.accepted && (
        <ol className="acct-signin-steps">
          <li className={job.url ? "" : "waiting"}>
            <span className="acct-signin-step-title">Open the sign-in page</span>
            {job.url ? (
              <span className="acct-signin-actions">
                <a className="set-btn accent" href={job.url} target="_blank" rel="noreferrer"
                   onClick={() => { if (codeStep) window.setTimeout(() => codeRef.current?.focus({ preventScroll: true }), 0); }}>Open sign-in page</a>
                <button type="button" className="set-btn" onClick={onCopy}>{copied ? "Copied" : "Copy link"}</button>
              </span>
            ) : <span className="set-note">Waiting for the sign-in link…</span>}
            {job.url && <span className="set-note">{job.agent === "codex" && "Finish in a browser on the Mac running Hop. "}To use another login, copy the link into a private window.</span>}
          </li>
          {codeStep && (
            <li className={codeNow ? "now" : ""}>
              <span className="acct-signin-step-title">{step.title}</span>
              {step.note && <span className="set-note">{step.note}</span>}
              <form className="acct-signin-code" onSubmit={(e) => { e.preventDefault(); onSend(); }}>
                <input ref={codeRef} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code here"
                       autoComplete="off" autoCapitalize="off" spellCheck={false} aria-label="Code from the sign-in page" />
                <button type="submit" className={"set-btn" + (code.trim() ? " accent" : "")} disabled={!code.trim()}>Send</button>
              </form>
            </li>
          )}
        </ol>
      )}
      {job.state === "done" && job.duplicateOf && (
        <p className="acct-signin-warn">
          This folder now holds the same login as <b>{job.duplicateOf}</b>, so it adds no room. Sign it in again with a different
          account — a private window keeps the browser from reusing the one it knows.
        </p>
      )}
      {job.lines.length > 0 && (
        <details className="acct-signin-log">
          <summary>What the sign-in says</summary>
          <pre>{job.lines.join("\n")}</pre>
        </details>
      )}
      <div className="acct-signin-foot">
        {running && <button type="button" className="set-btn quiet danger" onClick={onCancel}>Cancel</button>}
        {!running && (job.state !== "done" || job.duplicateOf) && <button type="button" className="set-btn" onClick={onAgain}>Try again</button>}
        {!running && <button type="button" className="set-btn quiet" onClick={onDismiss}>Close</button>}
      </div>
    </div>
  );
};
