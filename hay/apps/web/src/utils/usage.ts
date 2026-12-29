// The usage panel's numbers (⌘⇧U): one pie per limit family per account, as
// pellet drew them in the menu bar, so pellet can retire. Codex: the
// fullest of its windows. Claude: two — the fullest account-wide window
// (5-hour, week) and, apart from it, the fullest model-scoped one (Fable's
// week), never averaged. Antigravity: the fullest window of any model group.
// A window whose reset has passed is empty until something is spent in it.
// Pure, so it is tested without the page.

import { creditInfo, planName, type Account, type AccountsOverview, type AgentKind, type UsageMeter } from "./accounts";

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

/** hop's own name for an account's folder: "default", "claude2". */
export const folderLabel = (a: Account) => (a.isDefault ? "default" : a.label);
const loginOf = (a: Account) => (a.login?.loggedIn !== false && a.login?.email ? a.login.email.trim() : "");
/** Who an account is: the login it is signed in to; its folder's name while that is not known. */
export const accountName = (a: Account) => loginOf(a) || folderLabel(a);
/** "Max 20x", "Team": the login's plan, or the one its usage reading names where the login says only "other". */
export const accountPlan = (a: Account) => planName(a.plan && a.plan !== "other" ? a.plan : a.usage?.plan || a.plan);

/**
 * An account as the usage view lists it. Two folders signed in to the same
 * login are the same limits, so they are one row: the latest of their
 * readings, every session on either.
 */
export type AccountGroup = {
  /** The folder whose reading is shown. */
  account: Account;
  folders: Account[];
  name: string;
  sessions: number;
};

export function accountGroups(list: Account[]): AccountGroup[] {
  const groups: Account[][] = [];
  for (const a of list) {
    const login = loginOf(a).toLowerCase();
    // The same login on another plan is another set of limits (a person's own plan, and their team's).
    const g = login ? groups.find((x) => loginOf(x[0]).toLowerCase() === login && x.every((b) =>
      (!a.plan || !b.plan || a.plan === b.plan) && (!a.login?.org || !b.login?.org || a.login.org === b.login.org))) : undefined;
    if (g) g.push(a); else groups.push([a]);
  }
  return groups.map((folders) => {
    const account = folders.filter((a) => a.usage && (a.usage.meters.length || a.usage.spend || a.usage.credits))
      .reduce<Account | null>((best, a) => (!best || (a.usageAt || 0) > (best.usageAt || 0) ? a : best), null) || folders[0];
    return { account, folders, name: accountName(folders[0]), sessions: folders.reduce((n, a) => n + (a.sessions || 0), 0) };
  });
}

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
  const plan = accountPlan(a);
  const parts = out ? ["signed out"] : meters.filter((m) => live(m, now) || m.idle).map((m) => `${m.label} ${m.idle ? "not started" : `${100 - Math.round(used(m, now))}% left`}`);
  const credit = out ? null : creditInfo(a.usage);
  if (credit?.show) parts.push(credit.label);
  return {
    dir: a.dir, agent: a.agent, name, pies, state,
    full: !out && pies.some((p) => p.percent >= 100),
    title: [name, plan, ...parts].filter(Boolean).join(" · ") + (state === "stale" ? " (last reading)" : "")
  };
}

/** Every account's mark in provider order, a login once; `limit` caps how many (one mark holds nine). */
export function usageMarks(data: AccountsOverview | null, now: number, limit = Infinity): AccountMark[] {
  if (!data) return [];
  const out: AccountMark[] = [];
  for (const agent of AGENT_ORDER) for (const g of accountGroups(data.agents[agent] || [])) out.push(accountMark(g.account, now));
  return out.slice(0, limit);
}

/**
 * How high water stands in a circle holding `fraction` of its area, as a
 * share of the diameter (0 empty, 1 full). Not the fraction itself: a
 * circle is narrow at the bottom and top, so half full is half way up but
 * a tenth full is about a fifth of the way. (The same holds for a half
 * circle cut top to bottom: each half holds half the water.)
 */
export function waterHeight(fraction: number): number {
  const f = Math.max(0, Math.min(1, fraction));
  if (f <= 0) return 0;
  if (f >= 1) return 1;
  // The segment below a chord at height t·r over the bottom, as a share of the disc.
  const share = (t: number) => (Math.acos(1 - t) - (1 - t) * Math.sqrt(Math.max(0, 2 * t - t * t))) / Math.PI;
  let lo = 0, hi = 2;
  for (let i = 0; i < 48; i++) { const mid = (lo + hi) / 2; if (share(mid) < f) lo = mid; else hi = mid; }
  return (lo + hi) / 4;
}

/**
 * The water in a circle as an SVG path: `percent` of its area, from the
 * bottom. `side` fills only the left or right half (two meters, one circle):
 * each half then holds `percent` of its own area. "" for none.
 */
export function waterPath(cx: number, cy: number, r: number, percent: number, side: "both" | "left" | "right" = "both"): string {
  const f = Math.max(0, Math.min(100, percent)) / 100;
  if (f <= 0) return "";
  const n = (v: number) => Math.round(v * 1000) / 1000;
  const bottom = `${n(cx)} ${n(cy + r)}`;
  if (f >= 1) {
    if (side === "left") return `M ${n(cx)} ${n(cy - r)} A ${r} ${r} 0 0 0 ${bottom} Z`;
    if (side === "right") return `M ${n(cx)} ${n(cy - r)} A ${r} ${r} 0 0 1 ${bottom} Z`;
    return `M ${n(cx)} ${n(cy - r)} A ${r} ${r} 0 1 1 ${n(cx - 0.001)} ${n(cy - r)} Z`;
  }
  const h = waterHeight(f) * 2 * r;
  const y = cy + r - h;
  const w = Math.sqrt(Math.max(0, r * r - (y - cy) * (y - cy)));
  if (side === "left") return `M ${n(cx)} ${n(y)} L ${n(cx - w)} ${n(y)} A ${r} ${r} 0 0 0 ${bottom} Z`;
  if (side === "right") return `M ${n(cx)} ${n(y)} L ${n(cx + w)} ${n(y)} A ${r} ${r} 0 0 1 ${bottom} Z`;
  return `M ${n(cx - w)} ${n(y)} A ${r} ${r} 0 ${h > r ? 1 : 0} 0 ${n(cx + w)} ${n(y)} Z`;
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

/** An account folder's short name from its path: "~/.claude2" → "claude2", "~/.codex" → "default". */
export const folderName = (dir: string): string => {
  const base = dir.split("/").filter(Boolean).pop() || dir;
  const m = /^\.(claude|codex|gemini)(?:[_-](.+))?$/.exec(base);
  return m ? (m[2] || "default") : base.replace(/^\./, "");
};

const groupOf = (dir: string, accounts?: AccountsOverview | null): AccountGroup | null => {
  for (const agent of AGENT_ORDER) {
    const g = accountGroups(accounts?.agents[agent] || []).find((x) => x.folders.some((f) => f.dir === dir));
    if (g) return g;
  }
  return null;
};

/** The account a folder is signed in to, by name; the folder's own name for one hop no longer has. */
export const accountOf = (dir: string, accounts?: AccountsOverview | null): string => groupOf(dir, accounts)?.name || folderName(dir);

export type TokenAccount = TokenTotals & { provider: "claude" | "codex"; key: string; name: string; folders: string[]; sessions: number };

/** What each account spent, the most first: the folders signed in to one login summed as that one account. */
export function tokenAccounts(rows: TokenPeriod["accounts"], accounts?: AccountsOverview | null): TokenAccount[] {
  const out = new Map<string, TokenAccount>();
  for (const r of rows) {
    const g = groupOf(r.dir, accounts);
    const key = `${r.provider}:${g ? g.folders[0].dir : r.dir}`;
    const label = g ? folderLabel(g.folders.find((f) => f.dir === r.dir)!) : folderName(r.dir);
    const t = out.get(key);
    if (!t) { out.set(key, { provider: r.provider, key, name: g?.name || label, folders: [label], sessions: r.sessions, input: r.input, output: r.output, cached: r.cached, written: r.written, cost: r.cost, unpriced: r.unpriced || 0 }); continue; }
    t.folders.push(label);
    t.sessions += r.sessions; t.input += r.input; t.output += r.output; t.cached += r.cached; t.written += r.written;
    t.cost += r.cost; t.unpriced = (t.unpriced || 0) + (r.unpriced || 0);
  }
  return [...out.values()].sort((a, b) => (b.input + b.output) - (a.input + a.output));
}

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
