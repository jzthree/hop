// The Accounts page's words: who an account is, how full a limit is and when
// it resets, and what the rotation is waiting for. Pure, so it is tested
// without the page.

export type AgentKind = "claude" | "codex" | "antigravity";
export type UsageMeter = {
  id: string; label: string; window: string; percent: number; resetsAt: number | null;
  model?: string | null; models?: string[] | null; idle?: boolean;
};
type Amount = { value: number; unit: string };
export type AccountUsage = {
  plan?: string | null; available?: boolean; meters: UsageMeter[];
  /** Codex's banked "full resets", and when they expire (ms, soonest first). */
  resets?: number | null; resetsExpire?: number[] | null;
  /** Codex: whether the plan's own usage may be used now; its paid credits past the limit. */
  ordinaryAllowed?: boolean | null; reached?: string | null;
  credits?: { has: boolean; unlimited: boolean; balance: number | null } | null;
  /** Claude: extra usage, paid for past the plan's limits. */
  extra?: { enabled: boolean; reached: boolean } | null;
  spend?: {
    enabled: boolean; reached: boolean; canPay: boolean | null; empty: boolean;
    balance: Amount | null; used: Amount | null; limit: Amount | null;
    estimate?: Amount & { asOf: number };
  };
};
export type Account = {
  agent: AgentKind; dir: string; label: string; isDefault: boolean;
  /** `org`: which workspace (Codex) or organization (Claude) the login is in; one email can hold several. */
  login: { loggedIn: boolean; email: string | null; org?: string | null } | null;
  plan: string | null; usage: AccountUsage | null; usageAt: number | null;
  /** Whether a stopped session may be moved here; null where there is no rotation. */
  pooled: boolean | null;
  /** Antigravity has yet to ask its first-run questions there, so hop moves nothing to it by itself. */
  firstRun?: boolean;
  /** Its usage and banked resets go before the others' (a plan about to end). */
  spendFirst?: boolean;
  /** Used only when no other account has room (the login its person works on otherwise). */
  keepLast?: boolean;
  sessions: number;
};
export type AccountWaiting = {
  session: string; name: string; agent: string; reason: string; until: number | null;
  /** When the pace set for banked resets lets hop spend the next one (then `until` is no later). */
  held?: number | null;
};
export type AccountAction = {
  at: number; kind: "move" | "resume" | "reset" | "model"; name: string; agent: string; from: string; to: string; why: string | null;
  /** Moved off an account that was spending paid usage (not stopped). */
  paid?: boolean;
  /** kind "model": the model it was relaunched on; `back` when that is its own again. */
  model?: string | null; back?: boolean;
};
export type AccountsOverview = {
  autoSwitch: boolean;
  /** Banked resets are spent at most one every this many hours; 0 = as soon as needed. */
  resetGapHours?: number;
  /** A session whose model has no usage left anywhere goes on with `fallbackTo`; `bridged` sessions are on it now. */
  modelFallback?: boolean; fallbackTo?: string | null; bridged?: number;
  /** The same for Antigravity: Gemini with no usage left anywhere goes on with `agyFallbackTo`, in the same agy. */
  agyModelFallback?: boolean; agyFallbackTo?: string | null; agyBridged?: number;
  agents: Record<AgentKind, Account[]>;
  waiting: AccountWaiting[];
  actions: AccountAction[];
};

/** "max_20x" → "Max 20x", "pro" → "Pro". */
export const planName = (plan?: string | null): string =>
  (plan || "").split(/[_\s]+/).filter(Boolean).map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(" ");

/** Who an account is: "a@b.org · Max 20x", "Signed out", or what is known. */
export const accountLine = (a: Account): string => {
  if (a.login && !a.login.loggedIn) return "Signed out";
  return [a.login?.email, planName(a.plan)].filter(Boolean).join(" · ");
};

/** A clock time today, a weekday and time this week, a date beyond. */
export const resetTime = (at: number, now: number): string => {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (at - now < 20 * 3600_000 && d.toDateString() === new Date(now).toDateString()) return time;
  if (at - now < 6 * 86400_000) return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

/** Beside a meter's bar: "42% · resets 3:10 PM", "not started", "100% · resets Thu 4:00 PM". */
export const meterNote = (m: UsageMeter, now: number): string => {
  if (m.idle) return "not started";
  // A window that has already reset is empty until something is spent in it.
  if (m.resetsAt !== null && m.resetsAt <= now) return "100% left · reset";
  const pct = `${100 - Math.min(100, Math.round(m.percent))}% left`;
  return m.resetsAt ? `${pct} · resets ${resetTime(m.resetsAt, now)}` : pct;
};

/** What the rotation is waiting for, in one line; "" when nothing waits. */
export const waitingLine = (waiting: AccountWaiting[], now: number): string => {
  if (!waiting.length) return "";
  const n = waiting.length;
  const who = n === 1 ? `${waiting[0].name} is` : `${n} sessions are`;
  const untils = waiting.map((w) => w.until || 0).filter((t) => t > now);
  const first = untils.length ? Math.min(...untils) : 0;
  // The earliest way out is a banked reset the pace rule is keeping back.
  const held = first > 0 && waiting.some((w) => w.held === first);
  const next = !first ? "" : held ? ` — the next banked reset is spent ${resetTime(first, now)}` : ` — the first limit resets ${resetTime(first, now)}`;
  return `${who} stopped at a limit with no account to move to${next}.`;
};

/** The paces offered for banked resets, in hours; 0 = as soon as one is needed. */
export const RESET_GAPS = [0, 12, 24, 36, 48, 72] as const;
export const resetGapLabel = (hours: number): string => (hours > 0 ? `${hours} h` : "As needed");

/** "3 banked resets · the first expires Nov 30"; "" with none. */
export const resetsLine = (usage: AccountUsage | null | undefined, now: number): string => {
  const n = typeof usage?.resets === "number" ? usage.resets : 0;
  if (n <= 0) return "";
  const first = (usage?.resetsExpire || []).find((t) => t > now);
  const base = `${n} banked ${n === 1 ? "reset" : "resets"}`;
  if (!first) return base;
  return `${base} · ${n === 1 ? "it expires" : "the first expires"} ${resetTime(first, now)}`;
};

const creditCount = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 9 });
const amountText = ({ value, unit }: Amount) => unit === "credits" ? `${creditCount(value)} credits` :
  value.toLocaleString("en-US", { style: "currency", currency: unit, maximumFractionDigits: 9 });

/** Available independently of plan limits or banked resets. A cap never implies a balance. */
export function creditInfo(usage: AccountUsage | null | undefined) {
  const c = usage?.credits;
  if (c) {
    const label = c.unlimited ? "Unlimited credits" : c.balance != null ? `${creditCount(c.balance)} credits left` :
      c.has ? "Credits available" : "No credits available";
    return { label, detail: c.balance == null && c.has && !c.unlimited ? `${label} · Balance unavailable` : label,
      show: c.unlimited || c.has || !!c.balance };
  }
  const s = usage?.spend;
  if (!s) return null;
  const left = s.balance || s.estimate;
  const label = left ? `${s.balance ? "" : "Est. "}${amountText(left)}${left.unit === "credits" ? "" : " in credits"} left`
    : s.empty ? "Out of credits" : s.reached ? "Spending cap reached" : !s.enabled ? "Credits off"
    : s.canPay === true ? "Credits available" : s.canPay === false ? "Credits unavailable" : "Balance unavailable";
  const used = s.used && (s.used.value > 0 || s.enabled) ? `${amountText(s.used)} used` : "";
  const detail = [label, left && (s.reached ? "Spending cap reached" : !s.enabled ? "Credits off" : ""),
    !left && s.enabled && !s.empty && s.canPay === true && "Balance unavailable",
    used && `${used} this month`, s.limit && `${amountText(s.limit)} monthly cap`,
    !s.balance && s.estimate && `Based on the balance entered ${new Date(s.estimate.asOf).toLocaleDateString()}`]
    .filter(Boolean).join(" · ");
  return { label: !left && used ? `${label} · ${used}` : label, detail, show: true };
}

/** Whether the account is past its plan's limit now. */
const pastLimit = (usage: AccountUsage, now: number): boolean =>
  usage.ordinaryAllowed === false || !!usage.reached ||
  usage.meters.some((m) => !m.idle && (m.resetsAt === null || m.resetsAt > now) && m.percent >= 100);

/** Past its limit and still running sessions on paid usage: what that line says, else "". */
export const paidLine = (usage: AccountUsage | null | undefined, now: number): string => {
  if (!usage || !pastLimit(usage, now)) return "";
  if (usage.credits?.has && !usage.credits.unlimited) {
    return "Past its limit: its sessions run on paid credits.";
  }
  if (usage.extra?.enabled && !usage.extra.reached && usage.spend?.canPay !== false && !usage.spend?.empty)
    return "Past its limit: its sessions run on paid extra usage.";
  return "";
};

/** One line of the rotation's log. */
/**
 * "claude-opus-5-5" → "Opus 5.5"; "fable[1m]" → "Fable"; Antigravity's names, effort and all:
 * "claude-opus-5-5-high" → "Opus 5.5", "gemini-4-carbon-high" → "Gemini 4 Carbon"; anything else as it is.
 */
export const modelLabel = (model?: string | null): string => {
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  const plain = (model || "").replace(/\[[^\]]*\]$/, "").replace(/-(?:low|medium|high|xhigh|max)$/, "");
  const gemini = /^gemini-(\d+)-([a-z]+)$/.exec(plain);
  if (gemini) return `Gemini ${gemini[1]} ${cap(gemini[2])}`;
  const m = /^(?:claude-)?([a-z]+)(?:-(\d+)(?:-(\d+))?)?$/.exec(plain);
  if (!m) return model || "another model";
  const version = [m[2], m[3]].filter(Boolean).join(".");
  return cap(m[1]) + (version ? ` ${version}` : "");
};

export const actionText = (x: AccountAction): { lead: string; name: string; rest: string } => {
  if (x.kind === "model") {
    const where = x.from !== x.to ? `, on ${x.to}` : "";
    return x.back
      ? { lead: "Put", name: x.name, rest: ` back on ${modelLabel(x.model)}${where}` }
      : { lead: "Continued", name: x.name, rest: ` on ${modelLabel(x.model)}${where} — no account had usage left for its own model` };
  }
  if (x.kind === "reset") return { lead: "Spent a banked reset on", name: x.to, rest: ` for ${x.name}` };
  if (x.kind === "move") return { lead: "Moved", name: x.name, rest: ` from ${x.from} to ${x.to}${x.paid ? ` — ${x.from} was spending paid credits` : ""}` };
  return { lead: "Told", name: x.name, rest: ` to continue on ${x.to}` };
};

/** For a menu that lists accounts: " · 5-hour 42% · Week 12%" from a reading hop already has. */
export const usageHint = (usage: AccountUsage | null | undefined, now: number): string => {
  const meters = (usage?.meters || []).filter((m) => !m.idle && (m.resetsAt === null || m.resetsAt > now));
  if (!meters.length) return "";
  // The account-wide limits, and any scoped one that is nearly spent.
  const shown = meters.filter((m) => (!m.model && !m.models) || m.percent >= 80).slice(0, 3);
  return shown.map((m) => `${m.label} ${Math.min(100, Math.round(m.percent))}%`).join(" · ");
};

// ---- Signing accounts in (Settings → Agent accounts) ----

export const AGENT_TITLE: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };

/** A sign-in the host is running: the agent's own CLI, in a terminal of the daemon's. */
export type SignInJob = {
  id: string; agent: AgentKind; dir: string; label: string; startedAt: number;
  state: "running" | "done" | "failed" | "cancelled";
  /** The link to sign in at, once the CLI has printed it. */
  url: string | null;
  /** The CLI is asking for the code a sign-in page shows. */
  wantsCode: boolean;
  /** A code went to the CLI; then, Google took it. */
  codeSent?: boolean;
  accepted?: boolean;
  /** Antigravity's plans to choose from, when the account has more than one way to use it. */
  plans?: string[] | null;
  /** Its last lines, for anyone who wants to see what it says. */
  lines: string[];
  email: string | null;
  /** Another folder of the same agent holds this same login. */
  duplicateOf: string | null;
  message: string | null; endedAt: number | null;
  /** Signed in, with Antigravity's first-run screens still to come. */
  firstRun?: boolean;
  /** Google's page to verify an account it refused (Antigravity). */
  verifyUrl?: string | null;
};

/** What is left to do on an account Antigravity has not set up yet. */
export const FIRST_RUN_NOTE = "One step left: start a session on this account and go through Antigravity’s first screens. Until then, hop won’t move sessions to it by itself.";

/** Where a sign-in stands, in one line. */
export const signInStatus = (job: SignInJob): string => {
  if (job.state === "done") {
    const who = job.email ? `Signed in as ${job.email}` : "Signed in";
    return job.duplicateOf ? `${who} — the same login as ${job.duplicateOf}` : who;
  }
  if (job.state === "failed") return job.message || "The sign-in did not finish";
  if (job.state === "cancelled") return "Cancelled";
  if (job.plans?.length) return "Google accepted the code. Choose a plan below";
  if (job.accepted) return "Google accepted the code. Checking the account…";
  if (job.codeSent) return "Code sent. Waiting for an answer…";
  if (job.wantsCode) {
    // Antigravity always hands back a code; Claude's page only when it cannot reach this Mac.
    if (job.agent === "antigravity") return "Waiting for the code Google shows: paste it below";
    if (job.agent === "claude") return "Finish in the browser, or paste the code the page shows below";
    return "Paste the code the sign-in page shows below";
  }
  if (job.url) return "Waiting for you to finish in the browser";
  return "Starting the sign-in…";
};

/** How many accounts are signed in, of how many. An account not yet read counts as not signed in. */
export const setupProgress = (agents: Partial<Record<AgentKind, Account[]>>): { signedIn: number; total: number } => {
  const all = Object.values(agents).flat().filter(Boolean) as Account[];
  return { signedIn: all.filter((a) => a.login?.loggedIn === true).length, total: all.length };
};

/** Folders of one agent signed in to the same login as another: dir → the other's name. */
export const sameLogins = (list: Account[]): Map<string, string> => {
  const out = new Map<string, string>();
  list.forEach((a, i) => {
    const email = a.login?.loggedIn ? a.login.email?.toLowerCase() : null;
    if (!email) return;
    const org = a.login?.org || null;
    // (The same email in another workspace or organization is another login.)
    const first = list.findIndex((b) => b.login?.loggedIn && b.login.email?.toLowerCase() === email && !(org && b.login.org && b.login.org !== org));
    if (first !== i) out.set(a.dir, list[first].isDefault ? "default" : list[first].label);
  });
  return out;
};

/** What the host makes of a typed account name ("Work 2" → "work-2"); "" when nothing usable is left. */
export const accountSlug = (raw: string): string => {
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
  return s === "default" ? "" : s;
};

/** The folder a new account gets: "~/.codex_work", "~/.gemini_work". */
export const accountFolder = (agent: AgentKind, slug: string): string =>
  `~/.${agent === "antigravity" ? "gemini" : agent}_${slug}`;
