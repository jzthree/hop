import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { relativeTime } from "../utils/switcherModel";
import { actionText, creditInfo, meterNote, paidLine, resetsLine, waitingLine, type AccountsOverview, type AgentKind } from "../utils/accounts";
import { accountGroups, accountMark, accountOf, accountPlan, AGENT_ORDER, costLine, costText, folderLabel, meterColumns, shortLabel, shortReset, tokenAccounts, tokens, usageMarks, type TokenReport } from "../utils/usage";
import { AccountPie, UsageMark } from "./UsageMark";

// Usage, over whatever you are working on (⌘⇧U, or the pies in the sidebar
// or the top bar): every account's limits as the agents' own CLIs report
// them, what the rotation is doing, and what the sessions spent — pellet's
// menu, inside hop. Esc, a click outside, or the chord again closes it and
// the terminal has the keys back. Managing accounts stays in Settings.

type Props = {
  /** The panel as a whole page (`?usage=only`, hop for Mac's menu-bar popover). */
  page?: boolean;
  data: AccountsOverview | null;
  failed: boolean;
  busy: boolean;
  now: number;
  isMac: boolean;
  onReload: (refresh?: boolean) => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenSession?: (internalName: string) => void;
};

const TITLE: Record<AgentKind, string> = { codex: "Codex", claude: "Claude Code", antigravity: "Antigravity" };
type Tab = "limits" | "tokens";
const TAB_KEY = "hop_usage_tab";
const readTab = (): Tab => { try { return localStorage.getItem(TAB_KEY) === "tokens" ? "tokens" : "limits"; } catch { return "limits"; } };

export const UsagePanel = ({ page = false, data: overview, failed, busy, now, isMac, onReload, onClose, onOpenSettings, onOpenSession }: Props) => {
  const [tab, setTab] = useState<Tab>(readTab);
  const [days, setDays] = useState<1 | 7 | 30>(7);
  const [report, setReport] = useState<TokenReport | null>(null);
  const [reportFailed, setReportFailed] = useState(false);
  const [showOutside, setShowOutside] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { try { localStorage.setItem(TAB_KEY, tab); } catch { /* per-viewer nicety */ } }, [tab]);
  // Esc closes it; keys go back to whatever had them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    panelRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  // The sessions' spend: read when the tab is shown, and each minute while it is.
  useEffect(() => {
    if (tab !== "tokens") return;
    let alive = true;
    const load = () => fetch("/api/usage/sessions", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!alive) return; if (d && Array.isArray(d.periods)) { setReport(d); setReportFailed(false); } else setReportFailed(true); })
      .catch(() => { if (alive) setReportFailed(true); });
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, [tab]);

  // The menu bar lists only accounts in rotation. Filter folders before
  // combining logins so an excluded alias cannot supply a name or reading.
  const excluded = useMemo(() => new Set(page && overview
    ? Object.values(overview.agents).flat().filter((a) => a.pooled === false).map((a) => a.dir)
    : []), [page, overview]);
  const data = useMemo(() => {
    if (!overview || !excluded.size) return overview;
    const agents = { ...overview.agents };
    for (const kind of AGENT_ORDER) agents[kind] = (agents[kind] || []).filter((a) => !excluded.has(a.dir));
    return { ...overview, agents };
  }, [overview, excluded]);
  const marks = useMemo(() => usageMarks(data, now), [data, now]);
  const checked = data ? Math.max(0, ...Object.values(data.agents).flat().map((a) => a.usageAt || 0)) : 0;
  const waiting = data ? waitingLine(data.waiting, now) : "";
  const period = report?.periods.find((p) => p.days === days) || null;
  // Historical totals still include all sessions, even after a login leaves rotation.
  const spenders = useMemo(() => (period ? tokenAccounts(period.accounts.filter((a) => !excluded.has(a.dir)), data) : []), [period, data, excluded]);

  return (
    <>
      {!page && <div className="use-backdrop" onPointerDown={onClose} />}
      <div className={"use-panel" + (page ? " page" : "")} role={page ? "main" : "dialog"} aria-label="Usage" tabIndex={-1} ref={panelRef}>
        <div className="use-head">
          <span className="use-head-mark"><UsageMark marks={marks} size={22} /></span>
          <h3>Usage</h3>
          <div className="use-tabs" role="tablist">
            {(["limits", "tokens"] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
                {t === "limits" ? "Limits" : "Tokens"}
              </button>
            ))}
          </div>
          <span className="use-spacer" />
          {!page && <kbd className="use-chord">{isMac ? "⌘⇧U" : "Ctrl+Shift+U"}</kbd>}
          <button type="button" className="use-x" aria-label="Close" onClick={onClose}>×</button>
        </div>

        {tab === "limits" && (
          <div className="use-body">
            {!data && <p className="use-note">{failed ? "The accounts could not be read." : "Reading each account's usage…"}</p>}
            {data && busy && <p className="use-note use-updating">Showing the last reading{checked ? ` (${relativeTime(checked, now)})` : ""}; a new one is being read…</p>}
            {data && (
              <div className="use-grid">
                {page && !marks.length && <p className="use-note">No accounts in rotation. Choose accounts in Settings.</p>}
                {AGENT_ORDER.map((agent) => {
                  const list = data.agents[agent] || [];
                  if (!list.length) return null;
                  const cols = meterColumns(list);
                  return (
                    <section key={agent} className={`use-tbl use-${agent}`} style={{ "--use-n": Math.max(1, cols.length) } as CSSProperties}>
                      <div className="use-th use-th-name">{TITLE[agent]}</div>
                      {cols.length ? cols.map((c) => <div key={c} className="use-th" title={c}>{shortLabel(c)}</div>) : <div className="use-th" />}
                      {accountGroups(list).map((g) => {
                        // One row per login: the folders signed in to it share its limits.
                        const a = g.account;
                        const mark = accountMark(a, now);
                        const out = mark.state === "out";
                        const resets = typeof a.usage?.resets === "number" ? a.usage.resets : 0;
                        const paid = !out && paidLine(a.usage, now);
                        const credit = !out ? creditInfo(a.usage) : null;
                        const plan = out ? "" : accountPlan(a);
                        const labels = g.folders.map(folderLabel).join(", ");
                        // hop's own names for it (the rotation's lines below use them), unless that is all there is to show.
                        const under = [labels !== g.name ? labels : "", plan].filter(Boolean).join(" · ");
                        const who = [[g.name, plan].filter(Boolean).join(" · "), resetsLine(a.usage, now), credit?.detail, paid,
                          mark.state === "stale" && a.usageAt ? `last read ${relativeTime(a.usageAt, now)}` : "", ...g.folders.map((f) => f.dir)].filter(Boolean).join("\n");
                        return (
                          <div key={g.folders[0].dir} className={"use-tr" + (out ? " out" : "")}>
                            <div className="use-td use-td-name" title={who}>
                              <AccountPie mark={mark} size={18} />
                              <span className="use-acct-id">
                                <span className="use-acct-name">{g.name}</span>
                                <span className="use-acct-sub">
                                  {under && <span className="use-acct-who">{under}</span>}
                                  {g.sessions > 0 && <span className="use-chip" title={g.folders.length > 1 ? "Sessions running on it, in any of its folders" : "Sessions running on it"}>{g.sessions}</span>}
                                  {resets > 0 && <span className="use-chip resets" title={resetsLine(a.usage, now)}>↺{resets}</span>}
                                  {paid && <span className="use-chip paid" title={paid}>$</span>}
                                  {mark.state === "stale" && <span className="use-chip stale" title="The last reading: the new one has not come back">old</span>}
                                </span>
                                {credit?.show && <span className="use-credit" title={credit.detail}>{credit.label}</span>}
                              </span>
                            </div>
                            {out ? (
                              <div className="use-td use-td-wide" style={{ gridColumn: `span ${Math.max(1, cols.length)}` }}>
                                <button type="button" className="use-link" onClick={onOpenSettings}>Signed out — sign in…</button>
                              </div>
                            ) : !a.usage || !a.usage.meters.length ? (
                              <div className="use-td use-td-wide use-note" style={{ gridColumn: `span ${Math.max(1, cols.length)}` }}>
                                {a.usage && a.usage.available === false ? "No plan limits on this sign-in" : "Usage not read"}
                              </div>
                            ) : cols.map((c) => {
                              const m = a.usage!.meters.find((x) => x.label === c);
                              if (!m) return <div key={c} className="use-td" />;
                              const gone = m.idle || (m.resetsAt !== null && m.resetsAt <= now);
                              const pct = gone ? 0 : Math.min(100, Math.round(m.percent));
                              const scoped = !!(m.model || m.models?.length);
                              return (
                                <div key={c} className={"use-td use-cell" + (pct >= 100 ? " full" : pct >= 80 ? " high" : "") + (scoped && agent === "claude" ? " scoped" : "")}
                                     title={`${m.label}: ${meterNote(m, now)}${m.models?.length ? `\n${m.models.join(", ")}` : ""}`}>
                                  <span className="use-cell-text"><b>{m.idle ? "–" : `${100 - pct}%`}</b>{shortReset(m.resetsAt, now) && <i>{shortReset(m.resetsAt, now)}</i>}</span>
                                  <span className="use-bar" role="meter" aria-label={`${m.label} left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={100 - pct}><span style={{ width: `${100 - pct}%` }} /></span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                    </section>
                  );
                })}
              </div>
            )}
            {data && (
              <div className="use-rotation">
                <span className="use-rotation-state">
                  Keep going past a limit: <b>{data.autoSwitch ? "on" : "off"}</b>
                  {data.autoSwitch && waiting ? <> · {waiting}</> : null}
                </span>
                {data.actions.slice(0, 3).map((x, i) => {
                  const t = actionText(x);
                  return (
                    <span key={`${x.at}-${i}`} className="use-rotation-row" title={x.why || undefined}>
                      {t.lead} <b>{t.name}</b>{t.rest} <span className="use-when">{relativeTime(x.at, now)}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === "tokens" && (
          <div className="use-body">
            <div className="use-periods" role="radiogroup" aria-label="Period">
              {([1, 7, 30] as const).map((d) => (
                <button key={d} type="button" role="radio" aria-checked={days === d} className={days === d ? "on" : ""} onClick={() => setDays(d)}>
                  {d === 1 ? "24 hours" : `${d} days`}
                </button>
              ))}
              <span className="use-spacer" />
              {report && <span className="use-note">
                {report.running || report.pending > 0 ? "Still reading the sessions' history… " : ""}
                {report.checked ? `Counted ${relativeTime(report.checked, now)}.` : ""}
              </span>}
            </div>
            {!report && <p className="use-note">{reportFailed ? "The sessions' history could not be read." : "Counting what the sessions spent…"}</p>}
            {period && (
              <>
                <div className="use-totals">
                  {period.totals.map((t) => (
                    <div key={t.provider} className={`use-total use-${t.provider}`}>
                      <span className="use-total-name">{TITLE[t.provider]}</span>
                      <span className="use-total-big">{tokens(t.input + t.output)}</span>
                      <span className="use-note">tokens · {t.sessions} {t.sessions === 1 ? "session" : "sessions"}</span>
                      <span className="use-note">{tokens(t.input)} in ({tokens(t.cached)} from cache) · {tokens(t.output)} out</span>
                      <span className="use-note" title="What these tokens would cost at API list prices: the plan's own usage is not billed this way">{costLine(t)}</span>
                    </div>
                  ))}
                </div>
                {spenders.length > 1 && (
                  <div className="use-table">
                    <div className="use-table-head"><span>Account</span><span>Tokens</span><span>At API prices</span><span>Sessions</span></div>
                    {spenders.map((a) => {
                      const labels = a.folders.join(", ");
                      return (
                        <div key={a.key} className="use-table-row">
                          <span><i className={`use-dot use-${a.provider}`} />{a.name} <span className="use-note">{TITLE[a.provider]}{labels !== a.name ? ` · ${labels}` : ""}</span></span>
                          <span>{tokens(a.input + a.output)}</span><span>{costText(a)}</span><span>{a.sessions}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="use-table use-sessions">
                  <div className="use-table-head"><span>Session</span><span>Tokens</span><span>At API prices</span><span>Last active</span></div>
                  {(() => {
                    // Your hop sessions; then what ran outside hop, summed, opened on asking.
                    const row = (s: (typeof period.sessions)[number]) => {
                      const name = s.hopSession?.name || s.project || s.id.slice(0, 8);
                      const open = s.hopSession && onOpenSession ? () => onOpenSession(s.hopSession!.internalName) : undefined;
                      return (
                        <div key={s.provider + s.id + s.dir} className={"use-table-row" + (open ? " link" : "") + (s.hopSession ? "" : " outside")} onClick={open}
                             title={[s.cwd, s.models.join(", "), excluded.has(s.dir) ? TITLE[s.provider] : `${TITLE[s.provider]} · ${accountOf(s.dir, data)}`].filter(Boolean).join(" · ")}>
                          <span><i className={`use-dot use-${s.provider}`} />{name}</span>
                          <span>{tokens(s.input + s.output)}</span><span>{costText(s)}</span><span>{relativeTime(s.lastActive, now)}</span>
                        </div>
                      );
                    };
                    const mine = period.sessions.filter((s) => s.hopSession);
                    const rest = period.sessions.filter((s) => !s.hopSession);
                    const out = period.outside;
                    return (
                      <>
                        {mine.map(row)}
                        {out && out.sessions > 0 && (
                          <div className="use-table-row link outside-sum" onClick={() => setShowOutside((v) => !v)}
                               title="Runs hop did not start: `codex exec`, the Codex and Claude apps, a terminal elsewhere">
                            <span>{showOutside ? "▾" : "▸"} {out.sessions.toLocaleString()} {out.sessions === 1 ? "run" : "runs"} outside hop</span>
                            <span>{tokens(out.input + out.output)}</span><span>{costText(out)}</span><span />
                          </div>
                        )}
                        {showOutside && rest.slice(0, 60).map(row)}
                        {!period.sessions.length && <div className="use-note">Nothing spent in this period.</div>}
                      </>
                    );
                  })()}
                </div>
              </>
            )}
          </div>
        )}

        <div className="use-foot">
          <span className="use-note">
            {tab === "limits"
              ? <>Read from each agent's own command line; reading it uses none of the limit.{checked ? ` Checked ${relativeTime(checked, now)}.` : ""}</>
              : <>Counted from the sessions' own history on this Mac, by the account folder each ran in.</>}
          </span>
          <span className="use-spacer" />
          {tab === "limits" && <button type="button" className="set-btn" disabled={busy} onClick={() => onReload(true)}>{busy ? "Reading…" : "Refresh"}</button>}
          <button type="button" className="set-btn" onClick={onOpenSettings}>Accounts…</button>
        </div>
      </div>
    </>
  );
};
