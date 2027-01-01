import { useEffect, useRef, useState } from "react";
import { relativeTime } from "../utils/switcherModel";
import { FIRST_RUN_NOTE, accountLine, actionText, creditInfo, meterNote, modelLabel, paidLine, RESET_GAPS, resetGapLabel, resetsLine, sameLogins, setupProgress, waitingLine, type Account, type AccountsOverview, type AgentKind } from "../utils/accounts";
import { STALE_MS } from "../utils/usage";
import { RemoveAccountAsk, RemoveAccountButton } from "./AccountRemove";
import { useAccountSetup } from "./AccountSetup";

// Settings → Agent accounts: every login the agents have on this machine
// (one per folder: Claude Code's and Codex's own setting, and hop's for
// Antigravity), how much of each one's limits is used — read from the
// agents' own CLIs, which costs nothing — and the rotation: a session that
// stops at its account's limit is moved to one with room and told to
// continue. Each folder has its own sign-in controls.

type Props = {
  onNotice: (text: string) => void;
  /** (Kept for callers; sign-ins now run on the page itself.) */
  onOpenNewSession?: (name: string) => void;
  now: number;
};

const AGENTS: Array<{ kind: AgentKind; title: string }> = [
  { kind: "claude", title: "Claude Code" },
  { kind: "codex", title: "Codex" },
  { kind: "antigravity", title: "Antigravity" }
];

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) as Record<string, unknown> }))
    .catch(() => ({ ok: false, data: {} as Record<string, unknown> }));

function AccountCredits({ account: a, now, reload, onNotice }: {
  account: Account; now: number; reload: () => void; onNotice: Props["onNotice"];
}) {
  const [editing, setEditing] = useState<{ unit: string; value: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const info = creditInfo(a.usage);
  if (!info) return null;
  const s = a.usage?.spend;
  const used = s?.used;
  const canEstimate = used && s.enabled && s.canPay && !s.balance && !s.empty && a.login?.org && a.login.email;
  const changed = editing && (editing.value !== used?.value || editing.unit !== used?.unit);
  const save = async (creditBalance: number | null) => {
    setSaving(true);
    const r = await post("/api/accounts/settings", {
      dir: a.dir, email: a.login?.email, org: a.login?.org, creditBalance, unit: used?.unit, used: used?.value
    });
    setSaving(false);
    if (r.ok) setEditing(null);
    else onNotice(String(r.data.error || "Could not save the balance"));
    reload();
  };
  return (
    <div className="acct-none">
      {info.detail}
      {a.usageAt && now - a.usageAt > STALE_MS ? ` · Last read ${relativeTime(a.usageAt, now)}` : null}
      {canEstimate && !editing && (
        <button type="button" className="set-btn quiet" onClick={() => setEditing(used)}>
          {s.estimate ? "Update balance" : "Estimate balance"}
        </button>
      )}
      {canEstimate && editing && (
        <form className="acct-setup-add" onSubmit={(e) => {
          e.preventDefault();
          if (changed) setEditing(used);
          else void save(Number(new FormData(e.currentTarget).get("balance")));
        }}>
          <label><span>Current credit balance ({used.unit})</span>
            <input name="balance" type="number" min="0.000000001" step="any" inputMode="decimal" required autoFocus />
          </label>
          <div className="acct-setup-folder">
            {changed ? "Spending changed. Recheck this login’s balance in " : "Enter this login’s balance from "}
            <a href="https://claude.ai/settings/usage" target="_blank" rel="noreferrer">Claude Settings → Usage</a>.
            Hop subtracts new spending this month. Update after a top-up or expiry.
          </div>
          <div className="acct-setup-add-actions">
            <button className="set-btn accent" disabled={saving}>{changed ? "Confirm new spending" : "Save estimate"}</button>
            {s.estimate && <button type="button" className="set-btn quiet" disabled={saving} onClick={() => void save(null)}>Clear estimate</button>}
            <button type="button" className="set-btn quiet" disabled={saving} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

export const AccountsSection = ({ onNotice, now }: Props) => {
  const [data, setData] = useState<AccountsOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // The account whose Remove is being asked about.
  const [removing, setRemoving] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = (refresh = false) => {
    setBusy(true);
    return fetch(`/api/accounts${refresh ? "?refresh=1" : ""}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!alive.current) return; if (d && d.agents) { setData(d); setFailed(false); } else setFailed(true); })
      .catch(() => { if (alive.current) setFailed(true); })
      .finally(() => { if (alive.current) setBusy(false); });
  };
  // Once on opening, then every minute while the page is up (the daemon
  // keeps each reading that long, so this asks the CLIs at most that often).
  useEffect(() => {
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => window.clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setup = useAccountSetup({ reload: load, onNotice });

  const setRotation = async (on: boolean) => {
    setData((d) => (d ? { ...d, autoSwitch: on } : d));
    const r = await post("/api/accounts/settings", { autoSwitch: on });
    if (!r.ok) onNotice("That didn't work");
    void load();
  };
  const setResetGap = async (hours: number) => {
    setData((d) => (d ? { ...d, resetGapHours: hours } : d));
    const r = await post("/api/accounts/settings", { resetGapHours: hours });
    if (!r.ok) onNotice("That didn't work");
    void load();
  };
  const setModelFallback = async (on: boolean) => {
    setData((d) => (d ? { ...d, modelFallback: on } : d));
    const r = await post("/api/accounts/settings", { modelFallback: on });
    if (!r.ok) onNotice("That didn't work");
    void load();
  };
  const setAgyModelFallback = async (on: boolean) => {
    setData((d) => (d ? { ...d, agyModelFallback: on } : d));
    const r = await post("/api/accounts/settings", { agyModelFallback: on });
    if (!r.ok) onNotice("That didn't work");
    void load();
  };
  const setPooled = async (a: Account, pooled: boolean) => {
    setData((d) => (d ? { ...d, agents: { ...d.agents, [a.agent]: d.agents[a.agent].map((x) => (x.dir === a.dir ? { ...x, pooled } : x)) } } : d));
    const r = await post("/api/accounts/settings", { dir: a.dir, pooled });
    if (!r.ok) { onNotice("That didn't work"); void load(); }
    else (window as { hopNative?: { post?: (m: unknown) => void } }).hopNative?.post?.({ type: "usage-refresh" });
  };
  const setSpendFirst = async (a: Account, spendFirst: boolean) => {
    setData((d) => (d ? { ...d, agents: { ...d.agents, [a.agent]: d.agents[a.agent].map((x) => (x.dir === a.dir ? { ...x, spendFirst } : x)) } } : d));
    const r = await post("/api/accounts/settings", { dir: a.dir, spendFirst });
    if (!r.ok) { onNotice("That didn't work"); void load(); }
  };
  const setKeepLast = async (a: Account, keepLast: boolean) => {
    const r = await post("/api/accounts/settings", { dir: a.dir, keepLast });
    if (!r.ok) onNotice("That didn't work");
    void load(); // the same login in another folder follows
  };
  const checked = data ? Math.max(0, ...Object.values(data.agents).flat().map((a) => a.usageAt || 0)) : 0;
  const waiting = data ? waitingLine(data.waiting, now) : "";
  const progress = data ? setupProgress(data.agents) : null;

  return (
    <section className="set-section" aria-labelledby="set-accounts" onPaste={setup.onPaste}>
      <h2 className="set-section-head" id="set-accounts">Agent accounts</h2>
      <div className="set-card">
        <div className="set-row">
          <div className="set-label">
            <span className="set-title">Keep going past a limit</span>
            <span className="set-note">
              When a session stops at its account's usage limit, hop moves it to an account with room and tells it to
              continue; an idle session on an account that has gone on to paid credits is moved before its next turn.
              Accounts marked "Use up first" get sessions first, and their banked resets are spent as soon as they are
              full. Other banked resets are spent only when no account has room. With nothing left, it continues when a
              limit resets.
            </span>
            {data?.autoSwitch && waiting && <span className="set-note acct-waiting">{waiting}</span>}
          </div>
          <div className="set-control">
            <span className="set-seg" role="radiogroup" aria-label="Keep going past a limit">
              {([["off", "Off"], ["on", "On"]] as const).map(([v, text]) => {
                const on = (data?.autoSwitch ? "on" : "off") === v;
                return (
                  <button key={v} type="button" role="radio" aria-checked={on} className={on ? "on" : ""} disabled={!data}
                          onClick={() => { if (!on) void setRotation(v === "on"); }}>{text}</button>
                );
              })}
            </span>
          </div>
        </div>

        {data?.autoSwitch && (data.agents.codex || []).length > 0 && (
          <div className="set-row">
            <div className="set-label">
              <span className="set-title">Spend banked resets</span>
              <span className="set-note">
                How often hop may spend one of Codex's banked resets when no account has room. With a pace set, a
                stopped session waits for the next one or for a limit to reset, whichever comes first. A reset about
                to expire is spent all the same.
              </span>
            </div>
            <div className="set-control">
              <span className="set-seg acct-reset-gaps" role="radiogroup" aria-label="Spend banked resets">
                {[...new Set<number>([...RESET_GAPS, data.resetGapHours || 0])].sort((x, y) => x - y).map((h) => {
                  const on = (data.resetGapHours || 0) === h;
                  return (
                    <button key={h} type="button" role="radio" aria-checked={on} className={on ? "on" : ""}
                            title={h > 0 ? `At most one every ${h} hours` : "As soon as one is needed"}
                            onClick={() => { if (!on) void setResetGap(h); }}>{resetGapLabel(h)}</button>
                  );
                })}
              </span>
            </div>
          </div>
        )}

        {data?.autoSwitch && data.fallbackTo && (data.agents.claude || []).length > 0 && (
          <div className="set-row">
            <div className="set-label">
              <span className="set-title">Continue on {modelLabel(data.fallbackTo)} when Fable runs out</span>
              <span className="set-note">
                Fable has a weekly limit of its own. When a Claude Code session on Fable stops and no account has Fable
                usage left, hop relaunches it on {modelLabel(data.fallbackTo)} where the plan's week still has room,
                and puts it back on Fable at its next stop once an account has Fable usage again.
                {data.bridged ? ` ${data.bridged} ${data.bridged === 1 ? "session is" : "sessions are"} on ${modelLabel(data.fallbackTo)} this way now.` : ""}
              </span>
            </div>
            <div className="set-control">
              <span className="set-seg" role="radiogroup" aria-label={`Continue on ${modelLabel(data.fallbackTo)} when Fable runs out`}>
                {([["off", "Off"], ["on", "On"]] as const).map(([v, text]) => {
                  const on = (data.modelFallback ? "on" : "off") === v;
                  return (
                    <button key={v} type="button" role="radio" aria-checked={on} className={on ? "on" : ""}
                            onClick={() => { if (!on) void setModelFallback(v === "on"); }}>{text}</button>
                  );
                })}
              </span>
            </div>
          </div>
        )}

        {data?.autoSwitch && data.agyFallbackTo && (data.agents.antigravity || []).length > 0 && (
          <div className="set-row">
            <div className="set-label">
              <span className="set-title">Continue on {modelLabel(data.agyFallbackTo)} when Gemini runs out</span>
              <span className="set-note">
                Antigravity counts its Claude models apart from Gemini. When an Antigravity session on Gemini stops and
                no account will have Gemini usage for two hours or more, hop relaunches the same conversation
                on {modelLabel(data.agyFallbackTo)} where that limit has room. It goes back on Gemini as soon as its
                own account has Gemini usage again, where it runs; when only another account has, at its next stop.
                {data.agyBridged ? ` ${data.agyBridged} ${data.agyBridged === 1 ? "session is" : "sessions are"} on ${modelLabel(data.agyFallbackTo)} this way now.` : ""}
              </span>
            </div>
            <div className="set-control">
              <span className="set-seg" role="radiogroup" aria-label={`Continue on ${modelLabel(data.agyFallbackTo)} when Gemini runs out`}>
                {([["off", "Off"], ["on", "On"]] as const).map(([v, text]) => {
                  const on = (data.agyModelFallback ? "on" : "off") === v;
                  return (
                    <button key={v} type="button" role="radio" aria-checked={on} className={on ? "on" : ""}
                            onClick={() => { if (!on) void setAgyModelFallback(v === "on"); }}>{text}</button>
                  );
                })}
              </span>
            </div>
          </div>
        )}

        {!data && <div className="set-row"><span className="set-note">{failed ? "The accounts could not be read." : "Reading each account's usage…"}</span></div>}

        {data && AGENTS.map(({ kind, title }) => {
          const list = data.agents[kind] || [];
          const duplicates = sameLogins(list);
          const job = setup.job?.agent === kind ? setup.job : null;
          if (!list.length && kind === "antigravity" && !job) return null;
          return (
            <div key={kind} className="set-row wide" role="group" aria-label={title}>
              <div className="set-label">
                <span className="set-title">{title}</span>
              </div>
              <div className="set-control">
                <div className="acct-list">
                  {list.map((a) => {
                    const out = a.login?.loggedIn === false;
                    const duplicate = duplicates.get(a.dir);
                    const signingIn = job?.dir === a.dir && setup.running;
                    return (
                      <div key={a.dir} className={"acct" + (out ? " out" : "")}>
                        <div className="acct-head">
                          <span className="acct-name" title={a.dir}>{a.isDefault ? "default" : a.label}</span>
                          <span className="acct-who">{accountLine(a) || (a.login ? "Signed in" : "Not checked yet")}</span>
                          <span className="acct-spacer" />
                          {a.sessions > 0 && <span className="acct-sessions">{a.sessions} {a.sessions === 1 ? "session" : "sessions"}</span>}
                        </div>
                        {duplicate && <div className="acct-none acct-waiting">Same login as {duplicate}</div>}
                        {!out && a.firstRun && <div className="acct-none acct-waiting">{FIRST_RUN_NOTE}</div>}
                        <div className="acct-head">
                          {!out && (list.length > 1 || a.pooled === false) && (
                            <label className="acct-pool" title="Whether a stopped session may be moved to this account">
                              <input type="checkbox" checked={a.pooled !== false} onChange={(e) => { void setPooled(a, e.target.checked); }} />
                              In rotation
                            </label>
                          )}
                          {!out && list.length > 1 && a.pooled !== false && (
                            <label className="acct-pool" title="Give sessions to this account only when no other has room, and move them off again once one does: for the login you work on yourself">
                              <input type="checkbox" checked={a.keepLast === true} onChange={(e) => { void setKeepLast(a, e.target.checked); }} />
                              Use last
                            </label>
                          )}
                          {!out && list.length > 1 && a.pooled !== false && (
                            <label className="acct-pool" title="Give sessions to this account before the others, and spend its banked resets first: for a plan you are about to cancel">
                              <input type="checkbox" checked={a.spendFirst === true} onChange={(e) => { void setSpendFirst(a, e.target.checked); }} />
                              Use up first
                            </label>
                          )}
                          <span className="acct-spacer" />
                          {!signingIn && removing !== a.dir && (
                            <span className="acct-actions">
                              <button type="button" className={"set-btn" + (out || duplicate ? " accent" : " quiet")}
                                      disabled={setup.disabled} onClick={() => { setRemoving(null); void setup.signIn(kind, a.dir); }}>
                                {out ? "Sign in" : duplicate ? "Sign in as someone else" : "Sign in again"}
                              </button>
                              <RemoveAccountButton account={a} disabled={setup.disabled} onAsk={() => setRemoving(a.dir)} />
                            </span>
                          )}
                        </div>
                        {job?.dir === a.dir && setup.card}
                        {removing === a.dir && (
                          <RemoveAccountAsk account={a} onNotice={onNotice} onCancel={() => setRemoving(null)}
                                            onRemoved={() => { setRemoving(null); void load(true); }} />
                        )}
                        {!out && a.usage && a.usage.meters.length > 0 && (
                          <div className="acct-meters">
                            {a.usage.meters.map((m) => {
                              const gone = m.resetsAt !== null && m.resetsAt <= now;
                              const pct = gone ? 0 : Math.min(100, Math.round(m.percent));
                              return (
                                <div key={m.id} className={"acct-meter" + (pct >= 100 ? " full" : pct >= 80 ? " high" : "")}
                                     title={m.models?.length ? m.models.join(", ") : undefined}>
                                  <span className="acct-meter-label">{m.label}</span>
                                  <span className="acct-bar" role="meter" aria-label={`${m.label} left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={100 - pct}>
                                    <span style={{ width: `${100 - pct}%` }} />
                                  </span>
                                  <span className="acct-meter-note">{meterNote(m, now)}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {!out && (!a.usage || a.usage.meters.length === 0) && (
                          <div className="acct-none">
                            {a.usage && a.usage.available === false ? "No plan limits on this sign-in (an API key, or no subscription)." : "Its usage could not be read."}
                          </div>
                        )}
                        {!out && resetsLine(a.usage, now) && <div className="acct-none">{resetsLine(a.usage, now)}</div>}
                        {!out && <AccountCredits key={JSON.stringify([a.login?.email, a.login?.org])}
                          account={a} now={now} reload={load} onNotice={onNotice} />}
                        {!out && paidLine(a.usage, now) && <div className="acct-none acct-paid">{paidLine(a.usage, now)}</div>}
                      </div>
                    );
                  })}
                  {!list.length && <div className="acct-none">Not set up on this machine.</div>}
                </div>
                {job && !list.some((a) => a.dir === job.dir) && setup.card}
                {setup.addControl(kind)}
              </div>
            </div>
          );
        })}

        {data && data.actions.length > 0 && (
          <div className="set-row wide">
            <div className="set-label"><span className="set-title">Lately</span></div>
            <div className="set-control">
              <div className="acct-log">
                {data.actions.map((x, i) => {
                  const t = actionText(x);
                  return (
                  <div key={`${x.at}-${i}`} className="acct-log-row" title={x.why || undefined}>
                    <span className="acct-log-what">{t.lead} <b>{t.name}</b>{t.rest}</span>
                    <span className="acct-log-when">{relativeTime(x.at, now)}</span>
                  </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {data && (
          <div className="set-row">
            <div className="set-label">
              <span className="set-note">
                {progress && progress.total > 0 ? `${progress.signedIn} of ${progress.total} signed in. ` : ""}
                Checking usage doesn’t count toward your limit.
                {checked ? ` Checked ${relativeTime(checked, now)}.` : ""}
              </span>
            </div>
            <div className="set-control">
              <button type="button" className="set-btn" disabled={busy} onClick={() => { void load(true); }}>{busy ? "Reading…" : "Refresh"}</button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
