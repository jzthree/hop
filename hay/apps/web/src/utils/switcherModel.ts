import { usageHint, type AccountUsage } from "./accounts";

/** One login of an agent: a config root on the host. */
export type AgentHome = {
  dir: string;
  label: string;
  isDefault: boolean;
  /** Who the root is logged in as, when the host could ask (null = unknown). */
  login?: { loggedIn: boolean; email: string | null } | null;
  /** The default account, but used last: a new session goes to another with room unless this is chosen. */
  keepLast?: boolean;
  /** The usage reading the host already has for it, if any (Settings → Agent accounts takes one). */
  usage?: { at: number; usage: AccountUsage } | null;
};
/** "fable · a@b.org", "claude2 · logged out", or just the label — and how full it is, when known. */
export const describeAccount = (h: AgentHome, nowMs = Date.now()): string => {
  const name = h.isDefault ? "default" : h.label;
  if (!h.login) return name;
  if (!h.login.loggedIn) return `${name} · logged out`;
  // A reading older than a quarter of an hour says little about now.
  const hint = h.usage && nowMs - h.usage.at < 15 * 60_000 ? usageHint(h.usage.usage, nowMs) : "";
  return [name, h.login.email, hint].filter(Boolean).join(" · ");
};
export type AgentHomes = { claude: AgentHome[]; codex: AgentHome[]; antigravity?: AgentHome[] };

// Tiered model for the mobile session switcher. Pure data shaping so it can be
// unit-tested without the DOM: the component just renders what this returns.
//
// Tier logic: sessions that *want you* (unseen bell, then unread output) plus
// the current session and the most recent ones become full preview cards; the
// long tail becomes compact rows auto-grouped by project directory. A filter
// query collapses everything into one flat ranked list.

// Per-session rollup of what `hop view` / `hop port` published, as
// /api/sessions reports it. latestAt is epoch SECONDS, matching the manifest.
export type ViewsSummary = {
  count: number;
  latestAt: number;
  latestName?: string;
  latestTitle?: string;
  latestPath?: string;
};

/** A short line another program put on the session (hop badge): a job monitor's count, CI. */
export type SessionBadge = { key: string; text: string; tone: "ok" | "warn" | "bad" | null; link: string | null };

export type SwitcherSession = {
  name: string;
  displayName: string;
  active: boolean;
  starting: boolean;
  type?: "terminal" | "port";
  port?: number;
  cwd?: string;
  internalName?: string;
  lastActivityAt?: number;
  turnAt?: number;
  bellSeq?: number;
  unread?: boolean;
  bellUnseen?: boolean;
  // Why the bell rang, from the daemon: "ask" | "finished" | "view" | "bell".
  attentionReason?: string;
  attentionNote?: string;
  foregroundProcess?: string;
  /** What the session runs, by its hooks' records: claude, codex, or nothing known. */
  agent?: "claude" | "codex" | "antigravity" | null;
  /** The account (config root) the agent runs as: CLAUDE_CONFIG_DIR / CODEX_HOME. */
  agentHome?: AgentHome | null;
  /** The model the agent is running, from its own log (e.g. claude-opus-5-5, gpt-6-astra). */
  agentModel?: string | null;
  /** Server-decided: a turn in flight / the last turn finished; turnSeen = a human opened it since. */
  agentPhase?: "working" | "done" | null;
  /** Messages hop holds for when the agent's turn ends (typed or queued with Tab). */
  queued?: { id: string; message: string }[];
  turnSeen?: boolean;
  /** Scheduled check-backs waiting on this session (hop checkback). */
  checkbacks?: number;
  /** When the soonest TIMED one is due (ms); absent when all wait on a condition. */
  checkbackNext?: number;
  /** Active Codex automations aimed at this session's conversation. */
  codexAutomations?: number;
  /** How much the human uses it: decayed count of opens/prompts (daemon). */
  interactionScore?: number;
  agentPermitted?: boolean;
  cols?: number;
  rows?: number;
  createdBy?: "user" | "agent";
  // How the origin was determined: "mcp"/"hopa" are decisive agent
  // interfaces; "cli-agent-env" was inferred from the environment and can be
  // wrong in both directions.
  createdVia?: string | null;
  // Short human-readable line describing the session's work, written by
  // `hop ai tagline`. Absent unless the user has run it.
  tagline?: string;
  // Lines other programs put on it (hop badge), e.g. a job monitor's count.
  badges?: SessionBadge[];
  // Parked: hidden from the wall (still running unless also archived).
  parked?: boolean;
  // Archived: process stopped, but reopening resumes the conversation.
  archived?: boolean;
  // Folder the user filed this session under (Manual mode). Null = loose.
  folderId?: string | null;
  // A hop CLI is attached in a real terminal window on the host. The wall
  // must never resize such a session — that window's size is physical truth.
  hasLocalCli?: boolean;
  // Absent unless this session has published something.
  views?: ViewsSummary;
  // Set when this session lives on another of your linked machines (lib/machines.js).
  machine?: string;
  /** A partner's session has its own address and never attaches to the local PTY. */
  partner?: string;
  partnerView?: boolean;
};

export type SessionOriginScope = "user" | "agent" | "all";

// How the switcher orders sessions when not filtering:
//   recent  — attention-first tiers + project-grouped tail (the default)
//   project — every session grouped strictly by workdir
//   manual  — a flat, user-dragged order the client persists
export type SwitcherSortMode = "recent" | "project" | "manual" | "used";

export type SwitcherGroup = {
  label: string;
  rows: SwitcherSession[];
};

export type SwitcherFolder = { id: string; name: string };

export type SwitcherModel =
  | { mode: "tiers"; hero: SwitcherSession[]; groups: SwitcherGroup[]; currentInHero: boolean }
  | { mode: "filter"; rows: SwitcherSession[] }
  | { mode: "project"; groups: SwitcherGroup[] }
  | { mode: "manual"; rows: SwitcherSession[]; folders: Array<{ folder: SwitcherFolder; rows: SwitcherSession[] }> };

// Minimum hero-card count (including the current session). All attention
// sessions are always hero cards — attention must never be buried in the tail.
const HERO_MIN = 4;

const sessionKey = (s: SwitcherSession) => s.internalName || s.name;

const isCurrent = (s: SwitcherSession, currentRoom: string | null) =>
  currentRoom !== null && (s.internalName === currentRoom || s.name === currentRoom);

const activity = (s: SwitcherSession) => s.lastActivityAt || 0;

// Attention-first, then recency. Bells outrank unread output.
const attentionRank = (s: SwitcherSession) => (s.bellUnseen ? 2 : s.unread ? 1 : 0);

const byAttentionThenRecency = (a: SwitcherSession, b: SwitcherSession) => {
  const rank = attentionRank(b) - attentionRank(a);
  if (rank !== 0) return rank;
  return activity(b) - activity(a);
};

// A STABLE wall order for the tail: ports sink to the bottom, everything
// else sorts by name. Recency deliberately plays NO part here — the tail is
// where a session must stay put so the eye (and muscle memory) finds it
// where it last was. Recency lives in the hero zone and in the per-row
// freshness cue instead, so the wall reads as a map with a heat overlay
// rather than a leaderboard that reshuffles on every reopen.
const byStableWallOrder = (a: SwitcherSession, b: SwitcherSession) => {
  const aPort = a.type === "port" ? 1 : 0;
  const bPort = b.type === "port" ? 1 : 0;
  if (aPort !== bPort) return aPort - bPort;
  return (a.displayName || a.name).localeCompare(b.displayName || b.name)
    || sessionKey(a).localeCompare(sessionKey(b));
};

/** Shorten a path for grouping/display: home dir becomes ~. */
const shortenForGroup = (cwdPath: string) => {
  const homeMatch = cwdPath.match(/^(\/(?:Users|home)\/[^/]+)(\/.*)?$/);
  if (homeMatch) return "~" + (homeMatch[2] || "");
  if (cwdPath === "/root") return "~";
  if (cwdPath.startsWith("/root/")) return "~" + cwdPath.slice(5);
  return cwdPath;
};

/**
 * Project key for auto-grouping: first three path segments of the shortened
 * cwd ("~/Code/hop2"), so sessions in a project root and its subdirectories
 * land in the same group without any manual folder management.
 */
export const projectKey = (cwd?: string) => {
  if (!cwd) return "Other";
  const shortened = shortenForGroup(cwd);
  const lead = shortened.startsWith("~") ? "~" : "";
  const parts = shortened.replace(/^~\/?/, "").split("/").filter(Boolean);
  const kept = parts.slice(0, lead ? 2 : 3);
  if (kept.length === 0) return lead || "/";
  return (lead ? lead + "/" : "/") + kept.join("/");
};

/** Characters of `needle` appear in `hay` in order (VS Code-style fuzzy). */
const isSubsequence = (needle: string, hay: string): boolean => {
  let i = 0;
  for (let j = 0; j < hay.length && i < needle.length; j++) {
    if (hay[j] === needle[i]) i++;
  }
  return i === needle.length;
};

/**
 * Ranked matching for ONE term: exact beats prefix beats substring, and the
 * home-shortened cwd the UI displays is first-class ("~" must rank sessions
 * whose workdir IS ~ above everything that merely lives under it). Below the
 * name/cwd tiers come the user's own descriptions — the tagline (`hop ai
 * tagline`) and the folder the session is filed in — then the foreground
 * process, then a typo-tolerant subsequence tier ("hubl" still finds Hubble;
 * 3+ chars so one letter can't fuzzy-match half the wall).
 */
const termScore = (s: SwitcherSession, t: string, folderName: string): number => {
  const name = (s.displayName || s.name).toLowerCase();
  const cwdRaw = (s.cwd || "").toLowerCase();
  const cwdShort = s.cwd ? shortenForGroup(s.cwd).toLowerCase() : "";
  const proc = (s.foregroundProcess || "").toLowerCase();
  const tagline = (s.tagline || "").toLowerCase();
  if (name === t) return 100;
  if (cwdShort === t) return 90; // exact workdir ("~", "~/code/hop2")
  if (name.startsWith(t)) return 80;
  const cwdBase = cwdShort.split("/").filter(Boolean).pop() || "";
  if (cwdBase === t) return 70; // project dir name typed exactly
  if (name.includes(t)) return 60;
  if (s.partner && s.name.toLowerCase().includes(t)) return 58;
  if (cwdShort.startsWith(t)) return 55; // workdir prefix ("~/code")
  if (tagline.includes(t)) return 50; // the user's own words for the session
  if (folderName.includes(t)) return 45; // the folder they filed it in
  if (cwdShort.includes(t) || cwdRaw.includes(t)) return 40;
  if (proc.includes(t)) return 30;
  if (t.length >= 3 && isSubsequence(t, name)) return 20;
  return 0;
};

/**
 * Multi-word queries are AND-terms, each free to hit a different field —
 * "hop web" matches a session named "web" in ~/Code/hop2. The score is the
 * weakest term's (every word must genuinely match), so single-term queries
 * rank exactly as before.
 */
export const filterScore = (s: SwitcherSession, q: string, folderName = ""): number => {
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return 0;
  let weakest = Infinity;
  for (const t of terms) {
    const score = termScore(s, t, folderName);
    if (score === 0) return 0;
    if (score < weakest) weakest = score;
  }
  return weakest;
};

export const filterSessionsByOrigin = (
  sessions: SwitcherSession[],
  scope: SessionOriginScope
) => {
  if (scope === "all") return sessions;
  if (scope === "agent") return sessions.filter((session) => session.createdBy === "agent");
  // The user wall: everything not agent-made — PLUS anything filed in a
  // folder. Folders are the user's own structure, and an agent only files a
  // session into one because the user asked for it there ("create mybot
  // under Softwares", relayed through an agent, landed createdBy=agent and
  // VANISHED from the default wall — created, filed, invisible). Placement
  // in user space outranks provenance.
  return sessions.filter((session) => session.createdBy !== "agent" || !!session.folderId);
};

/**
 * Group every session by workdir (ports last). Two orderings:
 * - stable (Project MODE): groups alphabetical, rows alphabetical — a map of
 *   your projects that never reshuffles as sessions chatter. Attention shows
 *   as dots/glow, not as position.
 * - recency (the Recent mode's tail): groups by latest activity, rows
 *   attention-first — there, movement IS the signal.
 */
const groupByProject = (sessions: SwitcherSession[], stable = false): SwitcherGroup[] => {
  const groupMap = new Map<string, SwitcherSession[]>();
  for (const s of sessions) {
    const label = s.type === "port" ? "Ports" : projectKey(s.cwd);
    const bucket = groupMap.get(label);
    if (bucket) bucket.push(s);
    else groupMap.set(label, [s]);
  }
  const byName = (a: SwitcherSession, b: SwitcherSession) =>
    (a.displayName || a.name).localeCompare(b.displayName || b.name)
      || sessionKey(a).localeCompare(sessionKey(b));
  return Array.from(groupMap.entries())
    .map(([label, rows]) => ({ label, rows: rows.sort(stable ? byName : byAttentionThenRecency) }))
    .sort((a, b) => {
      // Ports sink to the bottom in both orderings.
      if (a.label === "Ports") return 1;
      if (b.label === "Ports") return -1;
      if (stable) return a.label.localeCompare(b.label);
      return Math.max(...b.rows.map(activity)) - Math.max(...a.rows.map(activity));
    });
};

/**
 * Order sessions by a saved list of keys (the user's manual drag order),
 * appending any session not yet in the saved order at the end.
 *
 * Manual means MANUAL: nothing here may reorder on activity. Sessions the
 * user has placed keep their saved index, and unplaced ones (brand new, or
 * never dragged) sort by name at the tail — stable, findable, and immune to
 * chatter. Ranking the tail by recency made a manual wall shuffle itself
 * every time a session printed a line, which defeats the point of arranging
 * it by hand.
 */
const orderManually = (sessions: SwitcherSession[], manualOrder: string[]): SwitcherSession[] => {
  const rank = new Map(manualOrder.map((key, i) => [key, i]));
  const byName = (a: SwitcherSession, b: SwitcherSession) =>
    (a.displayName || a.name).localeCompare(b.displayName || b.name)
      || sessionKey(a).localeCompare(sessionKey(b));
  return [...sessions].sort((a, b) => {
    const ra = rank.get(sessionKey(a));
    const rb = rank.get(sessionKey(b));
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1; // placed sessions before unplaced
    if (rb !== undefined) return 1;
    return byName(a, b); // both unplaced → stable, not recency
  });
};

/**
 * Place `key` right after `afterKey` in a manual order. A source the user
 * never placed leaves the order alone: both then sort by name at the tail,
 * where a fork's name already follows its source's.
 */
export const insertAfter = (order: string[], afterKey: string, key: string): string[] => {
  const at = order.indexOf(afterKey);
  if (at < 0 || afterKey === key) return order;
  const without = order.filter((k) => k !== key);
  const i = without.indexOf(afterKey);
  return [...without.slice(0, i + 1), key, ...without.slice(i + 1)];
};

/**
 * Split sessions into the user's folders plus everything still loose.
 * Folders belong to MANUAL mode only: Recent is ordered by the machine and
 * Project by the filesystem, so a hand-authored grouping would contradict
 * both. Empty folders are kept — a folder you made is a place you intend to
 * put things, and silently hiding it would make new folders look broken.
 */
const splitIntoFolders = (
  sessions: SwitcherSession[],
  folders: SwitcherFolder[],
  manualOrder: string[]
) => {
  const byId = new Map(folders.map((f) => [f.id, [] as SwitcherSession[]]));
  const loose: SwitcherSession[] = [];
  for (const s of sessions) {
    const bucket = s.folderId ? byId.get(s.folderId) : undefined;
    if (bucket) bucket.push(s);
    else loose.push(s);
  }
  return {
    folders: folders.map((folder) => ({
      folder,
      rows: orderManually(byId.get(folder.id) || [], manualOrder)
    })),
    loose: orderManually(loose, manualOrder)
  };
};

/**
 * "Most used": by how often the HUMAN interacts with each session (opens it
 * on any device, prompts it) — a decayed score the daemon keeps, so the phone
 * and the web agree. Score ties fall back to recency.
 */
export const groupByUse = (sessions: SwitcherSession[]): SwitcherGroup[] => {
  const score = (s: SwitcherSession) => s.interactionScore || 0;
  const sorted = [...sessions].sort((a, b) => score(b) - score(a) || activity(b) - activity(a));
  const used = sorted.filter((s) => score(s) >= 0.5);
  // Below the threshold the score is noise; recency says more.
  const rare = sessions.filter((s) => score(s) < 0.5).sort((a, b) => activity(b) - activity(a));
  const groups: SwitcherGroup[] = [];
  if (used.length) groups.push({ label: "Active", rows: used });
  if (rare.length) groups.push({ label: "Less active", rows: rare });
  return groups;
};

export const buildSwitcherModel = (
  sessions: SwitcherSession[],
  currentRoom: string | null,
  filter: string,
  sortMode: SwitcherSortMode = "recent",
  manualOrder: string[] = [],
  folders: SwitcherFolder[] = []
): SwitcherModel => {
  const query = filter.trim();
  if (query) {
    const q = query.toLowerCase();
    // Typing a folder's name surfaces the sessions filed in it.
    const folderNameById = new Map(folders.map((f) => [f.id, f.name.toLowerCase()]));
    const scoreOf = (s: SwitcherSession) =>
      filterScore(s, q, (s.folderId && folderNameById.get(s.folderId)) || "");
    const matches = sessions.filter((s) => scoreOf(s) > 0);
    // Manual mode: filtering NARROWS the wall, it never re-ranks it. Keeping
    // the user's own order in the filtered view is what makes "find it, then
    // drag it" work — you can see where a card sits relative to the other
    // matches, and a drop means "put this one next to that one", which stays
    // well-defined in the full order even though the sessions between them
    // are hidden. Score-ranking here would reorder the wall under the user's
    // hands at the exact moment they were trying to arrange it.
    if (sortMode === "manual") {
      // Filtering narrows within folders too, so a search never pretends a
      // session left the folder you filed it in.
      const split = splitIntoFolders(matches, folders, manualOrder);
      return { mode: "manual", rows: split.loose, folders: split.folders };
    }
    const rows = matches
      .map((s) => ({ s, score: scoreOf(s) }))
      .sort((a, b) => b.score - a.score || byAttentionThenRecency(a.s, b.s))
      .map((x) => x.s);
    return { mode: "filter", rows };
  }

  // Search overrides sort mode; otherwise honor the chosen organization.
  if (sortMode === "project") {
    return { mode: "project", groups: groupByProject(sessions, true) };
  }
  if (sortMode === "manual") {
    const split = splitIntoFolders(sessions, folders, manualOrder);
    return { mode: "manual", rows: split.loose, folders: split.folders };
  }
  if (sortMode === "used") {
    return { mode: "project", groups: groupByUse(sessions) };
  }

  const current = sessions.find((s) => isCurrent(s, currentRoom)) ?? null;
  const heroKeys = new Set<string>();
  const hero: SwitcherSession[] = [];
  const pushHero = (s: SwitcherSession) => {
    const key = sessionKey(s);
    if (heroKeys.has(key)) return;
    heroKeys.add(key);
    hero.push(s);
  };

  if (current) pushHero(current);
  // Every attention session is a hero card, bells first.
  sessions
    .filter((s) => (s.bellUnseen || s.unread) && !isCurrent(s, currentRoom))
    .sort(byAttentionThenRecency)
    .forEach(pushHero);
  // Fill with the most recent live terminal sessions up to the minimum. Port
  // sessions never fill hero slots — they have no screen to preview and no
  // bells to ring.
  sessions
    .filter((s) => s.type !== "port" && (s.active || s.starting))
    .sort((a, b) => activity(b) - activity(a))
    .forEach((s) => {
      if (hero.length < HERO_MIN) pushHero(s);
    });

  // The tail holds STILL. The hero above it is the recency-and-attention
  // zone — current, bells, the most-recent few — and that small set is where
  // reordering is allowed and expected. Below it, the bulk of the wall sorts
  // by a stable key so a session stays where the user last saw it across
  // reopens; "what changed" is carried by the per-row freshness cue, not by
  // the row's position. (Attention sessions are already lifted into the hero,
  // so nothing urgent is stranded in a stably-sorted tail.)
  const tail = sessions
    .filter((s) => !heroKeys.has(sessionKey(s)))
    .sort(byStableWallOrder);
  const groups = tail.length > 0 ? [{ label: "", rows: tail }] : [];

  return { mode: "tiers", hero, groups, currentInHero: current !== null };
};

/** Compact "time since" for card/row metadata. */
export const relativeTime = (ts: number, nowMs: number) => {
  if (!ts) return "";
  const s = Math.floor((nowMs - ts) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
};

/**
 * The short name people use for a model: claude-opus-5-5 → "opus",
 * gpt-6-astra → "astra", gpt-5.6-sol → "sol"; anything unrecognised passes
 * through minus a "claude-" prefix.
 */
export const shortModelName = (model?: string | null): string | null => {
  if (!model) return null;
  const m = model.toLowerCase().replace(/\[.*\]$/, "");
  const claude = /^claude-(?:\d[\d.-]*-)?([a-z]+)/.exec(m);
  if (claude) return claude[1];
  const gptNamed = /^gpt-[\d.]+-([a-z][a-z-]*)$/.exec(m);
  if (gptNamed) return gptNamed[1];
  // Antigravity's: "Gemini 4 Carbon (Medium)" (as agy names it) or gemini-4-carbon → "carbon".
  const gemini = /^gemini[- ][\d.]+[- ]([a-z]+)/.exec(m);
  if (gemini) return gemini[1];
  return m.replace(/^claude-/, "");
};

/**
 * The screen lines worth showing in a phone row's preview — the iOS app's
 * rule (AppModel.meaningfulTailIndices), so both phones show the same five
 * lines: the last `wanted` non-blank lines that are not agent chrome (key
 * hints, a bare prompt, box-drawing borders). Returns row indices.
 */
const PREVIEW_NOISE = ["bypass permissions", "esc to interrupt", "shift+tab to cycle", "? for shortcuts", "ctrl+c to"];
const BOX_CHARS = new Set(Array.from("─│╭╮╰╯┌┐└┘├┤┬┴┼━┃▏▕▁▔█▀▄· "));
export const meaningfulTailIndices = (screen: string, wanted: number): number[] => {
  const kept: number[] = [];
  screen.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const lower = line.toLowerCase();
    if (PREVIEW_NOISE.some((n) => lower.includes(n))) return;
    const chars = Array.from(line);
    if (chars.length <= 2) return;
    const box = chars.filter((c) => BOX_CHARS.has(c)).length;
    if (box / chars.length >= 0.6) return;
    kept.push(i);
  });
  return kept.slice(-wanted);
};

/** The iOS app's compact clock: "now", "12s", "3m", "4h", "2d". */
export const shortRelativeTime = (ts: number, nowMs: number) => {
  if (!ts) return "";
  const s = Math.floor((nowMs - ts) / 1000);
  if (s < 10) return "now";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

/** Why a session wants you, in the iOS row's words. */
export const phoneAttentionLabel = (s: Pick<SwitcherSession, "attentionReason" | "attentionNote">) => {
  switch (s.attentionReason) {
    case "ask": return s.attentionNote ? `asking: ${s.attentionNote}` : "asking";
    case "finished": return "finished";
    case "view": return s.attentionNote ? `published: ${s.attentionNote}` : "published a view";
    case "working": return "still working — pinged";
    default: return "rang the bell";
  }
};

/** The toolbar summary, iOS's fleetSummaryCompact: "34/36 · 3 want you (+1) · 2 parked". */
export const fleetSummaryCompact = (shown: number, total: number, wanting: number, hiddenWanting: number, parked: number) => {
  const scope = shown === total ? `${shown}` : `${shown}/${total}`;
  const parkedNote = parked > 0 ? ` · ${parked} parked` : "";
  if (wanting <= 0) return `${scope} · quiet${parkedNote}`;
  const note = hiddenWanting > 0 ? ` (+${hiddenWanting})` : "";
  return `${scope} · ${wanting} want${wanting === 1 ? "s" : ""} you${note}${parkedNote}`;
};
