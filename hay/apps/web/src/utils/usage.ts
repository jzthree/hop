// The usage panel's numbers (⌘⇧U): one pie per limit family per account, as
// pellet drew them in the menu bar, so pellet can retire. Codex: the
// fullest of its windows. Claude: two — the fullest account-wide window
// (5-hour, week) and, apart from it, the fullest model-scoped one (Fable's
// week), never averaged. Antigravity: the fullest window of any model group.
// A window whose reset has passed is empty until something is spent in it.
// Pure, so it is tested without the page.

import { planName, type Account, type AccountsOverview, type AgentKind, type UsageMeter } from "./accounts";

export type PieKind = "overall" | "scoped";
export type Pie = { kind: PieKind; percent: number; label: string };
/** ok: read lately · stale: the last reading is old · unread: no usage known · out: signed out. */
export type MarkState = "ok" | "stale" | "unread" | "out";
export type AccountMark = {
  dir: string; agent: AgentKind; name: string; pies: Pie[]; state: MarkState;
  /** Some limit of it is spent. */
  full: boolean;
  /** For a hover: "claude2 · Team · 5-hour 27% · Week 25% · Fable week 9%". */
  title: string;
};

// Provider order, as pellet's mark: Codex, then Claude, then Antigravity.
export const AGENT_ORDER: AgentKind[] = ["codex", "claude", "antigravity"];
/** A reading older than this is shown as the last one, not the current one. */
export const STALE_MS = 15 * 60_000;

const live = (m: UsageMeter, now: number) => !m.idle && (m.resetsAt === null || m.resetsAt > now);
const used = (m: UsageMeter, now: number) => (live(m, now) ? Math.max(0, Math.min(100, m.percent)) : 0);
const isScoped = (m: UsageMeter) => !!(m.model || (m.models && m.models.length));

const fullest = (meters: UsageMeter[], now: number): { percent: number; meter: UsageMeter } | null =>
  meters.reduce<{ percent: number; meter: UsageMeter } | null>((best, m) => {
    const p = used(m, now);
    return !best || p > best.percent ? { percent: p, meter: m } : best;
  }, null);

export const accountName = (a: Account) => (a.isDefault ? "default" : a.label);

export function accountMark(a: Account, now: number, staleMs = STALE_MS): AccountMark {
  const name = accountName(a);
  const meters = a.usage?.meters || [];
  const pies: Pie[] = [];
  if (a.agent === "claude") {
    const overall = fullest(meters.filter((m) => !isScoped(m)), now);
    const scoped = fullest(meters.filter(isScoped), now);
    if (overall) pies.push({ kind: "overall", percent: overall.percent, label: overall.meter.label });
    if (scoped) pies.push({ kind: "scoped", percent: scoped.percent, label: scoped.meter.label });
  } else {
    const top = fullest(meters, now);
    if (top) pies.push({ kind: "overall", percent: top.percent, label: top.meter.label });
  }
  const out = a.login?.loggedIn === false;
  const state: MarkState = out ? "out" : !a.usage || !meters.length ? "unread"
    : !a.usageAt || now - a.usageAt > staleMs ? "stale" : "ok";
  const plan = planName(a.usage?.plan || a.plan);
  const parts = out ? ["signed out"] : meters.filter((m) => live(m, now) || m.idle).map((m) => `${m.label} ${m.idle ? "not started" : `${Math.round(used(m, now))}%`}`);
  return {
    dir: a.dir, agent: a.agent, name, pies, state,
    full: !out && pies.some((p) => p.percent >= 100),
    title: [name, plan, ...parts].filter(Boolean).join(" · ") + (state === "stale" ? " (last reading)" : "")
  };
}

/** Every account's mark in provider order; `limit` caps how many (the sidebar's mark holds nine). */
export function usageMarks(data: AccountsOverview | null, now: number, limit = Infinity): AccountMark[] {
  if (!data) return [];
  const out: AccountMark[] = [];
  for (const agent of AGENT_ORDER) for (const a of data.agents[agent] || []) out.push(accountMark(a, now));
  return out.slice(0, limit);
}

/** The pie wedge from 12 o'clock, clockwise, as an SVG path; "" for 0%, a full circle at 100%. */
export function wedgePath(cx: number, cy: number, r: number, percent: number): string {
  const p = Math.max(0, Math.min(100, percent));
  if (p <= 0) return "";
  if (p >= 100) return `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.001} ${cy - r} Z`;
  const a = (p / 100) * 2 * Math.PI;
  const x = cx + r * Math.sin(a), y = cy - r * Math.cos(a);
  const f = (n: number) => Math.round(n * 1000) / 1000;
  return `M ${cx} ${cy} L ${cx} ${cy - r} A ${r} ${r} 0 ${p > 50 ? 1 : 0} 1 ${f(x)} ${f(y)} Z`;
}

/** Rows × columns for n marks in a square mark: 1, 2 side by side, 2×2, 3×2, 3×3. */
export function markGrid(n: number): { cols: number; rows: number } {
  if (n <= 1) return { cols: 1, rows: 1 };
  if (n === 2) return { cols: 2, rows: 1 };
  if (n <= 4) return { cols: 2, rows: 2 };
  if (n <= 6) return { cols: 3, rows: 2 };
  return { cols: 3, rows: 3 };
}

// ---- Tokens: what the sessions spent (hop's session-usage index) ----------

/** cost: dollars at API list prices for the tokens of models with a listed price; unpriced: the tokens of models without one. */
export type TokenTotals = { input: number; output: number; cached: number; written: number; cost: number; unpriced?: number };
export type TokenSession = TokenTotals & {
  provider: "claude" | "codex"; id: string; dir: string; cwd?: string | null; project?: string | null;
  lastActive: number; models: string[]; hopSession?: { internalName: string; name: string } | null;
};
export type TokenPeriod = {
  days: number;
  totals: Array<TokenTotals & { provider: "claude" | "codex"; sessions: number }>;
  accounts: Array<TokenTotals & { provider: "claude" | "codex"; dir: string; sessions: number }>;
  sessions: TokenSession[];
  /** Everything run outside hop (`codex exec`, the agents' apps), summed. */
  outside?: TokenTotals & { sessions: number };
};
export type TokenReport = { checked: number; pending: number; errors: number; periods: TokenPeriod[]; running?: boolean };

/** 1234 → "1.2k", 4_560_000 → "4.6M", 2.1e9 → "2.1B". */
export const tokens = (n: number): string => {
  const v = Math.max(0, n || 0);
  if (v < 1000) return String(Math.round(v));
  const [d, s] = v >= 1e9 ? [1e9, "B"] : v >= 1e6 ? [1e6, "M"] : [1e3, "k"];
  const x = v / d;
  return `${x >= 100 ? Math.round(x) : Math.round(x * 10) / 10}${s}`;
};

/** An API-equivalent value: "$1,240", "$3.20", "<$0.01". */
export const dollars = (n: number): string => {
  const v = Math.max(0, n || 0);
  if (v === 0) return "$0";
  if (v < 0.01) return "<$0.01";
  if (v < 100) return `$${v.toFixed(2)}`;
  return `$${Math.round(v).toLocaleString("en-US")}`;
};

/** The account folder's short name: "~/.claude2" → "claude2", "~/.codex" → "default". */
export const folderName = (dir: string, accounts?: AccountsOverview | null): string => {
  for (const agent of AGENT_ORDER) {
    const a = accounts?.agents[agent]?.find((x) => x.dir === dir);
    if (a) return accountName(a);
  }
  const base = dir.split("/").filter(Boolean).pop() || dir;
  const m = /^\.(claude|codex|gemini)(?:[_-](.+))?$/.exec(base);
  return m ? (m[2] || "default") : base.replace(/^\./, "");
};

/**
 * A cost for a row: "$1,240"; "$1,240+" when some of its tokens have no
 * listed price; "—" when most have none (the newest models often are not in
 * the price list yet, and a sum of the rest would read as the whole).
 */
export const costText = (t: TokenTotals): string => {
  const all = Math.max(0, (t.input || 0) + (t.output || 0));
  const unpriced = Math.max(0, t.unpriced || 0);
  if (all > 0 && unpriced >= all / 2) return "—";
  return dollars(t.cost) + (unpriced > 0 ? "+" : "");
};

/** Under a total: "≈ $812 at API prices" or what is known of it. */
export const costLine = (t: TokenTotals): string => {
  const all = Math.max(0, (t.input || 0) + (t.output || 0));
  const unpriced = Math.max(0, t.unpriced || 0);
  if (!all) return "";
  if (!unpriced) return `≈ ${dollars(t.cost)} at API prices`;
  const share = Math.round((unpriced / all) * 100);
  if (unpriced >= all / 2) return `${share}% of these tokens are from models with no listed API price`;
  return `≈ ${dollars(t.cost)} at API prices, and ${share}% of tokens from models with no listed price`;
};

// ---- The limits table: one row per account, one column per limit ---------

/** An agent's limit columns, by label: the short windows first, then the weekly ones, each in the order first seen. */
export const meterColumns = (list: Account[]): string[] => {
  const seen: Array<{ label: string; window: string; i: number }> = [];
  for (const a of list) for (const m of a.usage?.meters || []) {
    if (!seen.some((x) => x.label === m.label)) seen.push({ label: m.label, window: m.window, i: seen.length });
  }
  const rank = (w: string) => (w === "5h" ? 0 : w === "week" ? 2 : 1);
  return seen.sort((a, b) => rank(a.window) - rank(b.window) || a.i - b.i).map((x) => x.label);
};

/** A table header's label: "Claude and GPT 5-hour" → "C+G 5h", "Fable week" → "Fable wk". */
export const shortLabel = (label: string): string =>
  label.replace(/^Claude and GPT\b/, "C+G").replace(/\b5-hour\b/, "5h").replace(/\bweek\b/i, (w) => (w === "Week" ? "Week" : "wk"));

/** A reset in a cell: "3:59p" today, "Tue" this week, "Dec 5" later; "" when unknown or passed. */
export const shortReset = (at: number | null, now: number): string => {
  if (!at || at <= now) return "";
  const d = new Date(at);
  if (at - now < 20 * 3600_000 && d.toDateString() === new Date(now).toDateString()) {
    const h = d.getHours(), m = d.getMinutes();
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "a" : "p"}`;
  }
  if (at - now < 6 * 86400_000) return d.toLocaleDateString("en-US", { weekday: "short" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
};
