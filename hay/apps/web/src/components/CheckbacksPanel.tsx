import React, { useEffect, useRef, useState } from "react";
import { addDays, rruleOccurrences, startOfDay, triggerOccurrences, weekDays } from "../utils/calendar";
import {
  chipWhen, conditionLabel, dayHeading, describeRrule, describeState, describeTrigger, isTimed,
  nextOfTrigger, orderForAll, orderForSession, relative, timeOfDay, type Checkback, type CodexAutomation
} from "../utils/checkbackText";
import { menuIsOpen } from "./ContextMenu";
import { useSay } from "../utils/sessionNames";
import { SideHandle, SideScope, SideToggle, keyStartsInside } from "./SideColumn";

// A session's CALENDAR: a week, day by day, with everything timed on it —
// hop's check-backs and the Codex automations aimed at the same
// conversation, a repeat on every day it runs (a frequent one as a band,
// "every 30m", rather than a column of times), and what was sent on the
// days it went. Picking an entry reads it in full below the week. The ones
// waiting on something rather than a time (a job, a file, idle) have no
// day: they are listed under the week. hop's own can be cancelled here;
// scheduling stays with `hop checkback` and the agent's MCP tool, and
// Codex's automations with Codex.

// session "*" is every session at once: the same list, each row naming
// whose it is, the session's name opening it.
export const ALL_CHECKBACKS = "*";

type Props = {
  session: string;
  sessionName: string;
  onClose: () => void;
  // The wall's chip count comes from the session list; a cancel here should
  // show there without waiting for the next poll.
  onChanged?: () => void;
  onOpenSession?: (internalName: string) => void;
  // "page": the Calendar place beside the sidebar, every session. "tab": a
  // session's Calendar, under its header. "side": the column beside the
  // session (see SideColumn). Otherwise (no sidebar) the centred window.
  placement?: "modal" | "tab" | "page" | "side";
  /** Between the page (or tab) and the column. */
  onToggleSide?: () => void;
  onResizeSide?: (w: number | null) => void;
  /** In the column: the selected session, offered as the scope, and the way to switch. */
  scopeLabel?: string | null;
  onScope?: (all: boolean) => void;
};

// One entry on one day: at a time, or a band (at null) across the day.
const VIEW_KEY = "hop_calendar_view";
// Distinct, calm hues that read on light and dark paper.
const SERIES_COLORS = ["#7c3aed", "#0891b2", "#d97706", "#059669", "#db2777", "#2563eb", "#65a30d", "#dc2626", "#0d9488", "#9333ea", "#ca8a04", "#4f46e5"];

type Entry =
  | { key: string; source: "hop"; at: number | null; every?: number; cb: Checkback; past: boolean }
  | { key: string; source: "codex"; at: number | null; every?: number; auto: CodexAutomation; rule: string; past: boolean };

const every = (ms: number) => ms % 3_600_000 === 0 ? `every ${ms / 3_600_000}h` : `every ${Math.round(ms / 60_000)}m`;

export const CheckbacksPanel = ({ session, sessionName, onClose, onChanged, onOpenSession, placement = "modal", onToggleSide, onResizeSide, scopeLabel, onScope }: Props) => {
  const asTab = placement === "tab";
  const asPage = placement === "page";
  const asSide = placement === "side";
  // A tab takes the keyboard once, as it opens (Esc goes back).
  const panelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (asTab || asPage || asSide) panelRef.current?.focus(); }, [asTab, asPage, asSide]);
  const all = session === ALL_CHECKBACKS;
  const say = useSay();
  const [items, setItems] = useState<Checkback[] | null>(null);
  const [automations, setAutomations] = useState<CodexAutomation[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // The week shown starts here (local midnight); today by default.
  const [weekStart, setWeekStart] = useState(() => startOfDay(Date.now()));
  // The entry being read below the week.
  const [picked, setPicked] = useState<string | null>(null);
  // Week (a spread) or Agenda (the same days as readable rows).
  const [view, setView] = useState<"week" | "agenda">(() => { try { return localStorage.getItem(VIEW_KEY) === "agenda" ? "agenda" : "week"; } catch { return "week"; } });
  const chooseView = (v: "week" | "agenda") => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* per-browser only */ } };
  const now = Date.now();

  const load = () => {
    fetch(all ? "/api/checkbacks?queued=0" : `/api/checkbacks?queued=0&session=${encodeURIComponent(session)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        // The queue (messages waiting for a turn to end) has its own card above the terminal.
        setItems(Array.isArray(d?.items) ? d.items.filter((c: { queued?: boolean }) => !c.queued) : []);
        setAutomations(Array.isArray(d?.automations) ? d.automations : []);
        setFailed(false);
      })
      .catch(() => { setFailed(true); setItems([]); });
  };
  useEffect(() => { setPicked(null); load(); }, [session]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (menuIsOpen()) return;
      if (asSide && !keyStartsInside(panelRef.current, e)) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (picked) setPicked(null); else onClose(); return; }
      // ← → a week back / on, t today — from inside the calendar only.
      if (!panelRef.current?.contains(document.activeElement) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setWeekStart((w) => addDays(w, e.key === "ArrowLeft" ? -7 : 7)); }
      else if (e.key === "t") setWeekStart(startOfDay(Date.now()));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, picked, asSide]);

  const cancel = async (id: string) => {
    setBusy(id);
    try {
      await fetch("/api/checkbacks/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    } finally {
      setBusy(null);
      load();
      onChanged?.();
    }
  };

  const rows = items ? (all ? orderForAll(items) : orderForSession(items, session)) : [];
  const pending = rows.filter((c) => c.status === "pending");
  const past = rows.filter((c) => c.status !== "pending").slice(0, 12);
  // A one-shot Codex automation whose time has passed is not upcoming:
  // Codex keeps it ACTIVE whether or not it ran (some never arrive), so it
  // folds away under "Past due" instead of heading the list as "Overdue".
  const autoTimes = automations.map((auto) => ({ auto, r: describeRrule(auto.rrule, now) }));
  const isPastDue = (r: { next: number | null }, rule: string) => /COUNT=1/.test(rule) && r.next !== null && r.next < now;
  const activeAutos = autoTimes.filter(({ auto, r }) => auto.status === "ACTIVE" && !isPastDue(r, auto.rrule)).map(({ auto }) => auto);
  const pastDueAutos = autoTimes.filter(({ auto, r }) => auto.status === "ACTIVE" && isPastDue(r, auto.rrule));
  const pausedAutos = automations.filter((a) => a.status !== "ACTIVE");

  // The week: each day's entries, hop's and Codex's together, in time
  // order with bands first. Sent ones sit on the day they went; one due
  // but not yet typed (the agent was busy) stays on today until it goes.
  const today = startOfDay(now);
  const timedPending = pending.filter((c) => isTimed(c.trigger));
  const sent = rows.filter((c) => c.status === "delivered");
  const week = weekDays(weekStart).map((day) => {
    const from = day, to = addDays(day, 1);
    const list: Entry[] = [];
    for (const cb of timedPending) {
      const o = triggerOccurrences(cb.trigger, from, to);
      if (o.band) list.push({ key: `${cb.id}~${day}`, source: "hop", at: null, every: o.band, cb, past: false });
      for (const at of o.times) list.push({ key: `${cb.id}@${at}`, source: "hop", at, cb, past: false });
      const due = nextOfTrigger(cb.trigger);
      if (day === today && cb.trigger.kind === "at" && due !== null && due < today) list.push({ key: `${cb.id}@due`, source: "hop", at: due, cb, past: false });
    }
    for (const auto of activeAutos.concat(pastDueAutos.map(({ auto }) => auto))) {
      const o = rruleOccurrences(auto.rrule, from, to);
      const rule = describeRrule(auto.rrule, now).label;
      if (o.band) list.push({ key: `${auto.id}~${day}`, source: "codex", at: null, every: o.band, auto, rule, past: false });
      for (const at of o.times) list.push({ key: `${auto.id}@${at}`, source: "codex", at, auto, rule, past: at < now });
    }
    for (const cb of sent) {
      const at = cb.deliveredAt ?? cb.firedAt ?? nextOfTrigger(cb.trigger);
      if (at && at >= from && at < to) list.push({ key: `${cb.id}@sent`, source: "hop", at, cb, past: true });
    }
    list.sort((a, b) => (a.at ?? -1) - (b.at ?? -1));
    return { day, list };
  });
  const pickedEntry = picked ? week.flatMap((d) => d.list).find((e) => e.key === picked) ?? null : null;
  // One colour per task, so a repeat reads at a glance: a recurring
  // check-back or automation is one task; one-offs with the same words
  // (numbers aside — "S198", "S199") in the same session are one too.
  // Colours are dealt in order of first appearance this week.
  const seriesOf = (e: Entry) => e.source === "codex" ? `auto:${e.auto.id}`
    : e.cb.trigger.kind === "every" ? `cb:${e.cb.id}`
    : `msg:${e.cb.session}|${e.cb.message.split("\n")[0].replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase()}`;
  const seriesColor = new Map<string, string>();
  const seriesCount = new Map<string, number>();
  for (const { list } of week) for (const e of list) {
    const k = seriesOf(e);
    if (!seriesColor.has(k)) seriesColor.set(k, SERIES_COLORS[seriesColor.size % SERIES_COLORS.length]);
    seriesCount.set(k, (seriesCount.get(k) || 0) + 1);
  }
  // A day's repeats of one task are one entry: "6× 3:27 AM – 11:27 PM", not
  // six slivers. Every occurrence stays reachable from the reading pane.
  const groupsOf = (list: Entry[]) => {
    const groups = new Map<string, Entry[]>();
    for (const e of list) {
      const k = seriesOf(e) + (e.at === null ? "~band" : "");
      groups.set(k, [...(groups.get(k) || []), e]);
    }
    return [...groups.values()];
  };
  const groupWhen = (members: Entry[]) => {
    const e = members[0];
    if (e.at === null) return every(e.every!);
    if (members.length === 1) return timeOfDay(e.at);
    return `${members.length}× ${timeOfDay(e.at)} – ${timeOfDay(members[members.length - 1].at!)}`;
  };
  const pickedGroup = pickedEntry
    ? week.map(({ list }) => groupsOf(list)).flat().find((g) => g.some((m) => m.key === pickedEntry.key)) ?? [pickedEntry]
    : [];
  const entryText = (e: Entry) => (e.source === "hop" ? e.cb.message : `${say(e.auto.name)}\n${e.auto.prompt}`);
  const entryWho = (e: Entry) => (e.source === "hop" ? (all ? e.cb.sessionName || e.cb.session : "") : "Codex");
  const colorStyle = (e: Entry) => ({ ["--c" as string]: seriesColor.get(seriesOf(e)) }) as React.CSSProperties;
  const waiting = pending.filter((c) => !isTimed(c.trigger));
  const nothing = timedPending.length === 0 && waiting.length === 0 && activeAutos.length === 0;
  const rangeLabel = (() => {
    const a = new Date(weekStart), b = new Date(addDays(weekStart, 6));
    const md = (d: Date) => d.toLocaleDateString([], { month: "short", day: "numeric" });
    return a.getMonth() === b.getMonth() ? `${md(a)} – ${b.getDate()}` : `${md(a)} – ${md(b)}`;
  })();

  const message = (key: string, text: string) => (
    <div className={"sched-message" + (open === key ? " open" : "")}
         onClick={() => setOpen((o) => (o === key ? null : key))}
         title={open === key ? "" : "Click to read it all"}>{text}</div>
  );
  const who = (c: Checkback) => (c.createdBy === "agent" ? "the agent" : "you");
  // In the all-sessions list, whose it is — and the way there.
  const whose = (c: Checkback) => all ? (
    <button type="button" className="sched-session" onClick={() => onOpenSession?.(c.session)}>{c.sessionName || c.session}</button>
  ) : null;

  return (
    <>
      {!asTab && !asPage && !asSide && <div className="views-backdrop" onClick={onClose} />}
      <div className={"views-panel checkbacks-panel" + (asTab ? " page in-session" : asPage ? " page" : asSide ? " side" : "")} role={asTab ? "tabpanel" : asPage ? "region" : asSide ? "complementary" : "dialog"}
           aria-label={all ? "Calendar for every session" : `Calendar for ${sessionName}`} tabIndex={-1}
           ref={panelRef}>
        {asSide && onResizeSide && <SideHandle label="Resize Calendar" onResize={onResizeSide} />}
        <div className="views-head">
          <span className="views-badge">Calendar</span>
          {!asTab && !asPage && !asSide && <span className="checkbacks-session">{all ? "all sessions" : sessionName}</span>}
          {asSide && scopeLabel && onScope && <SideScope label={scopeLabel} all={all} onScope={onScope} />}
          {asSide && <span className="views-head-spacer" />}
          {asSide && onToggleSide && <SideToggle side onToggle={onToggleSide} />}
          {asSide && <button type="button" className="views-close" aria-label="Close" onClick={onClose}>×</button>}
          {/* In the column the week's controls are a line of their own. */}
          {asSide && <span className="place-break" />}
          <span className="cal-nav">
            <button type="button" aria-label="Previous week" title="Previous week (←)" onClick={() => setWeekStart((w) => addDays(w, -7))}>‹</button>
            <button type="button" className="cal-today" disabled={weekStart === today} title="This week (t)" onClick={() => setWeekStart(today)}>Today</button>
            <button type="button" aria-label="Next week" title="Next week (→)" onClick={() => setWeekStart((w) => addDays(w, 7))}>›</button>
            <span className="cal-range">{rangeLabel}</span>
          </span>
          <span className="views-scope-toggle" role="tablist" aria-label="Layout">
            <button type="button" role="tab" aria-selected={view === "week"} className={view === "week" ? "on" : ""} onClick={() => chooseView("week")}>Week</button>
            <button type="button" role="tab" aria-selected={view === "agenda"} className={view === "agenda" ? "on" : ""} onClick={() => chooseView("agenda")}>Agenda</button>
          </span>
          {!asSide && <span className="views-head-spacer" />}
          {!asSide && onToggleSide && <SideToggle side={false} onToggle={onToggleSide} />}
          {!asSide && <button type="button" className="views-close" aria-label="Close" onClick={onClose}>×</button>}
        </div>
        {items === null ? (
          <p className="checkbacks-empty">Loading…</p>
        ) : failed ? (
          <p className="checkbacks-empty">Could not load what is scheduled.</p>
        ) : (
          <div className="checkbacks-list">
            {nothing && <p className="checkbacks-empty">{all ? "Nothing scheduled." : "Nothing scheduled on this session."}</p>}

            <div className={"cal-body" + (pickedEntry ? " picked" : "")}>
            {view === "week" ? (
            <div className="cal-week" role="grid" aria-label={`Week of ${rangeLabel}`}>
              {week.map(({ day, list }) => {
                const d = new Date(day);
                return (
                  <div key={day} role="gridcell" className={"cal-day" + (day === today ? " today" : "") + (day < today ? " before" : "")}>
                    <div className="cal-day-head">
                      <span className="cal-dow">{d.toLocaleDateString([], { weekday: "short" })}</span>
                      <span className="cal-date">{d.getDate()}</span>
                    </div>
                    {groupsOf(list).map((g) => {
                      const e = g[0];
                      const who = entryWho(e);
                      return (
                        <button key={e.key} type="button"
                                className={"cal-entry " + e.source + (e.at === null ? " band" : "") + (g.every((m) => m.past) ? " past" : "") + (g.some((m) => m.key === picked) ? " on" : "")
                                  + (pickedEntry && seriesOf(pickedEntry) === seriesOf(e) ? " same" : "")}
                                style={colorStyle(e)} title={entryText(e)}
                                onClick={() => setPicked((p) => (g.some((m) => m.key === p) ? null : e.key))}>
                          <span className="cal-when">{groupWhen(g)}</span>
                          {who && <span className={e.source === "codex" ? "cal-src" : "cal-who"}>{who}</span>}
                          <span className="cal-what">{e.source === "hop" ? e.cb.message.split("\n")[0] : say(e.auto.name)}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            ) : (
            <div className="cal-agenda" aria-label={`Agenda for ${rangeLabel}`}>
              {week.every(({ list }) => !list.length) && <p className="checkbacks-empty">Nothing this week.</p>}
              {week.filter(({ list }) => list.length).map(({ day, list }) => {
                const d = new Date(day);
                return (
                  <section key={day} className={"cal-agenda-day" + (day === today ? " today" : "") + (day < today ? " before" : "")}>
                    <h3 className="cal-agenda-head">
                      {d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" })}{day === today ? " · Today" : ""}
                    </h3>
                    {groupsOf(list).map((g) => {
                      const e = g[0];
                      const who = entryWho(e);
                      return (
                        <button key={e.key} type="button"
                                className={"cal-row" + (g.every((m) => m.past) ? " past" : "") + (g.some((m) => m.key === picked) ? " on" : "")}
                                style={colorStyle(e)}
                                onClick={() => setPicked((p) => (g.some((m) => m.key === p) ? null : e.key))}>
                          <span className="cal-row-when">{groupWhen(g)}</span>
                          <span className="cal-row-body">
                            {who && <span className={e.source === "codex" ? "cal-src" : "cal-who"}>{who}</span>}
                            <span className="cal-row-what">{e.source === "hop" ? e.cb.message : `${say(e.auto.name)} — ${e.auto.prompt}`}</span>
                          </span>
                        </button>
                      );
                    })}
                  </section>
                );
              })}
            </div>
            )}

            {/* The picked entry, read in full beside the week. */}
            {pickedEntry && (
              <aside className="cal-detail-pane" aria-label="Scheduled message" style={colorStyle(pickedEntry)}>
                <div className="cal-detail-head">
                  <span className="cal-swatch" aria-hidden="true" />
                  <span>{(seriesCount.get(seriesOf(pickedEntry)) || 1) > 1 ? `Repeats ${seriesCount.get(seriesOf(pickedEntry))}× this week` : "Once this week"}</span>
                  <span className="views-head-spacer" />
                  <button type="button" className="views-close" aria-label="Close message" onClick={() => setPicked(null)}>×</button>
                </div>
                {pickedGroup.length > 1 && (
                  <div className="cal-occurrences" role="group" aria-label="This task that day">
                    {pickedGroup.map((m) => (
                      <button key={m.key} type="button" className={m.key === pickedEntry.key ? "on" : ""} onClick={() => setPicked(m.key)}>{timeOfDay(m.at!)}</button>
                    ))}
                  </div>
                )}
            {pickedEntry.source === "hop" ? (
              <div className={"sched-row cal-detail" + (pickedEntry.past ? " past" : "") + (pickedEntry.cb.firedAt && !pickedEntry.past ? " fired" : "")}>
                <div className="sched-time">{pickedEntry.at === null ? every(pickedEntry.every!) : timeOfDay(pickedEntry.at)}</div>
                <div className="sched-body">
                  {whose(pickedEntry.cb)}
                  <div className="sched-message open">{pickedEntry.cb.message}</div>
                  <div className="sched-meta">
                    {pickedEntry.past ? describeState(pickedEntry.cb, now)
                      : <>{pickedEntry.cb.trigger.kind === "every" ? describeTrigger(pickedEntry.cb.trigger, now) : chipWhen(nextOfTrigger(pickedEntry.cb.trigger) ?? now, now)}
                          {pickedEntry.cb.firedAt ? " · due, waiting for the agent to be idle" : ""}
                          {pickedEntry.cb.force ? " · typed even mid-turn" : ""} · by {who(pickedEntry.cb)}</>}
                  </div>
                </div>
                {!pickedEntry.past && (
                  <button type="button" className="checkback-cancel" disabled={busy === pickedEntry.cb.id}
                          onClick={() => { setPicked(null); void cancel(pickedEntry.cb.id); }}>Cancel</button>
                )}
              </div>
            ) : (
              <div className="sched-row codex cal-detail">
                <div className="sched-time">{pickedEntry.at === null ? every(pickedEntry.every!) : timeOfDay(pickedEntry.at)}</div>
                <div className="sched-body">
                  <div className="sched-title">{say(pickedEntry.auto.name)}</div>
                  <div className="sched-message open">{say(pickedEntry.auto.prompt)}</div>
                  <div className="sched-meta">Codex automation · {pickedEntry.rule}{pickedEntry.past ? " · past" : ""}</div>
                </div>
                <span className="sched-owner" title="Codex runs this one; manage it in Codex">Codex</span>
              </div>
            )}
              </aside>
            )}
            </div>

            {waiting.length > 0 && (
              <section className="sched-day">
                <div className="sched-day-head">When something happens — no day of its own</div>
                {waiting.map((c) => {
                  const cond = conditionLabel(c.trigger);
                  return (
                    <div key={c.id} className={"sched-row" + (c.firedAt ? " fired" : "")}>
                      <div className="sched-time tag">{cond.tag}</div>
                      <div className="sched-body">
                        {whose(c)}
                        {message(c.id, c.message)}
                        <div className="sched-meta">
                          <code className="sched-cond" title={cond.detail}>{cond.detail}</code>
                        </div>
                        <div className="sched-meta">
                          {c.firedAt ? "happened · waiting for the agent to be idle" : c.trigger.kind === "cmd" ? describeTrigger(c.trigger, now).replace(/^when `.*` succeeds · /, "") : "watching"}
                          {c.lastError && !c.firedAt ? ` · ${c.lastError}` : ""} · by {who(c)}
                        </div>
                      </div>
                      <button type="button" className="checkback-cancel" disabled={busy === c.id} onClick={() => cancel(c.id)}>Cancel</button>
                    </div>
                  );
                })}
              </section>
            )}

            {pastDueAutos.length > 0 && (
              <details className="sched-fold">
                <summary>Past due Codex automations ({pastDueAutos.length})</summary>
                <p className="checkbacks-hint">Codex still lists these as active, but a one-shot follow-up is not always delivered — check the session before counting on it.</p>
                {pastDueAutos.map(({ auto, r }) => (
                  <div key={auto.id} className="sched-row codex past">
                    <div className="sched-time tag">was due</div>
                    <div className="sched-body">
                      <div className="sched-title">{say(auto.name)}</div>
                      <div className="sched-meta">{r.next ? `${dayHeading(r.next, now) === "Due now" ? new Date(r.next).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : timeOfDay(r.next)} · ${relative(r.next, now)}` : r.label}</div>
                    </div>
                  </div>
                ))}
              </details>
            )}

            {pausedAutos.length > 0 && (
              <details className="sched-fold">
                <summary>Paused Codex automations ({pausedAutos.length})</summary>
                {pausedAutos.map((a) => (
                  <div key={a.id} className="sched-row codex past">
                    <div className="sched-time tag">paused</div>
                    <div className="sched-body">
                      <div className="sched-title">{say(a.name)}</div>
                      <div className="sched-meta">{describeRrule(a.rrule, now).label}</div>
                    </div>
                  </div>
                ))}
              </details>
            )}

            {past.length > 0 && (
              <details className="sched-fold">
                <summary>Recent ({past.length})</summary>
                {past.map((c) => (
                  <div key={c.id} className={"sched-row past " + c.status}>
                    <div className="sched-time tag">{c.status === "delivered" ? "sent" : "cancelled"}</div>
                    <div className="sched-body">
                      {whose(c)}
                      {message(c.id, c.message)}
                      <div className="sched-meta">{describeState(c, now)}</div>
                    </div>
                  </div>
                ))}
              </details>
            )}

            <p className="checkbacks-hint">
              hop types these into the session when they come due and the agent is idle. Schedule with <code>hop checkback</code> or
              the agent's <code>hop_checkback</code> tool; Codex automations are run by Codex.
            </p>
          </div>
        )}
      </div>
    </>
  );
};
