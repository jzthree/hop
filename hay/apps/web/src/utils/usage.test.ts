import { describe, expect, it } from "vitest";
import type { Account } from "./accounts";
import { accountGroups, accountMark, accountName, accountOf, costLine, costText, dollars, folderName, markGrid, tokenAccounts, tokens, usageMarks, waterHeight, waterPath } from "./usage";

const NOW = Date.parse("2026-11-28T17:00:00Z");
const H = 3600_000;
const acct = (over: Partial<Account>): Account => ({
  agent: "claude", dir: "/u/.claude2", label: "claude2", isDefault: false,
  login: { loggedIn: true, email: "a@b.org" }, plan: "team", usage: { plan: "team", available: true, meters: [] },
  usageAt: NOW - 60_000, pooled: true, sessions: 4, ...over
});

describe("account marks", () => {
  it("Claude: the account-wide pie and Fable's apart, never averaged", () => {
    const m = accountMark(acct({ usage: { available: true, plan: "team", meters: [
      { id: "session", label: "5-hour", window: "5h", percent: 27, resetsAt: NOW + 4 * H },
      { id: "week", label: "Week", window: "week", percent: 25, resetsAt: NOW + 140 * H },
      { id: "week:Fable", label: "Fable week", window: "week", percent: 100, resetsAt: NOW + 140 * H, model: "Fable" }
    ] } }), NOW);
    expect(m.pies).toEqual([
      { kind: "overall", percent: 27, label: "5-hour" },
      { kind: "scoped", percent: 100, label: "Fable week" }
    ]);
    expect(m.full).toBe(true);
    expect(m.state).toBe("ok");
    expect(m.title).toBe("a@b.org · Team · 5-hour 73% left · Week 75% left · Fable week 0% left");
  });

  it("a window that has reset is empty; one not started counts nothing", () => {
    const m = accountMark(acct({ agent: "codex", isDefault: true, login: null, usage: { available: true, meters: [
      { id: "codex:10080", label: "Week", window: "week", percent: 100, resetsAt: NOW - 1000 },
      { id: "s", label: "5-hour", window: "5h", percent: 40, resetsAt: null, idle: true }
    ] } }), NOW);
    expect(m.name).toBe("default");
    expect(m.pies).toEqual([{ kind: "overall", percent: 0, label: "Week" }]);
    expect(m.full).toBe(false);
  });

  it("Antigravity: the fullest window of any model group", () => {
    const g = ["Gemini 4 Neon"], c = ["Claude Opus 5.5"];
    const m = accountMark(acct({ agent: "antigravity", usage: { available: true, meters: [
      { id: "gemini-weekly", label: "Gemini week", window: "week", percent: 31.5, resetsAt: NOW + H, models: g },
      { id: "3p-weekly", label: "Claude and GPT week", window: "week", percent: 66.6, resetsAt: NOW + H, models: c }
    ] } }), NOW);
    expect(m.pies).toEqual([{ kind: "overall", percent: 66.6, label: "Claude and GPT week" }]);
  });

  it("signed out, never read, and an old reading are told apart", () => {
    expect(accountMark(acct({ login: { loggedIn: false, email: null } }), NOW).state).toBe("out");
    expect(accountMark(acct({ usage: null }), NOW).state).toBe("unread");
    const old = accountMark(acct({ usageAt: NOW - 2 * H, usage: { available: true, meters: [{ id: "week", label: "Week", window: "week", percent: 10, resetsAt: NOW + H }] } }), NOW);
    expect(old.state).toBe("stale");
    expect(old.title.endsWith("(last reading)")).toBe(true);
  });

  it("provider order, and a cap for the sidebar's mark", () => {
    const data = {
      autoSwitch: true, waiting: [], actions: [],
      agents: {
        claude: [acct({ dir: "c1" }), acct({ dir: "c2", login: { loggedIn: true, email: "c@b.org" } })],
        codex: [acct({ agent: "codex", dir: "x1" })],
        antigravity: [acct({ agent: "antigravity", dir: "g1" })]
      }
    };
    expect(usageMarks(data, NOW).map((m) => m.dir)).toEqual(["x1", "c1", "c2", "g1"]);
    expect(usageMarks(data, NOW, 2).map((m) => m.dir)).toEqual(["x1", "c1"]);
    expect(usageMarks(null, NOW)).toEqual([]);
  });
});

describe("an account is a login, whatever folders are signed in to it", () => {
  const week = (percent: number) => ({ available: true, meters: [{ id: "week", label: "Week", window: "week", percent, resetsAt: NOW + H }] });
  const who = (email: string | null) => ({ loggedIn: true, email });
  const codex = (over: Partial<Account>) => acct({ agent: "codex", plan: "pro", ...over });

  it("is named by its login; by its folder while that is unknown or it is signed out", () => {
    expect(accountName(acct({}))).toBe("a@b.org");
    expect(accountName(acct({ login: null }))).toBe("claude2");
    expect(accountName(acct({ login: who(null), isDefault: true }))).toBe("default");
    expect(accountName(acct({ login: { loggedIn: false, email: "a@b.org" } }))).toBe("claude2");
  });

  it("two folders on one login are one row: the latest reading, the sessions of both", () => {
    const list = [
      codex({ dir: "/u/.codex", label: "default", isDefault: true, login: who("me@x.org"), usage: week(20), usageAt: NOW - 9 * 60_000, sessions: 8 }),
      codex({ dir: "/u/.codex_b", label: "b", login: who("other@x.org"), usage: week(100), sessions: 2 }),
      codex({ dir: "/u/.codex_me", label: "me", login: who("Me@X.org"), usage: week(26), usageAt: NOW - 60_000, sessions: 1 })
    ];
    const groups = accountGroups(list);
    expect(groups.map((g) => g.name)).toEqual(["me@x.org", "other@x.org"]);
    expect(groups[0].folders.map((f) => f.label)).toEqual(["default", "me"]);
    expect(groups[0].account.dir).toBe("/u/.codex_me"); // the newer of the two readings
    expect(groups[0].sessions).toBe(9);
    // The folder with a reading stands for the one whose reading has not come back.
    expect(accountGroups([codex({ dir: "p", login: who("me@x.org"), usage: null, usageAt: null }), codex({ dir: "q", login: who("me@x.org"), usage: week(5) })])[0].account.dir).toBe("q");
  });

  it("keeps apart what is not known to be the same", () => {
    const names = (list: Account[]) => accountGroups(list).map((g) => g.folders.length);
    // No login known: each folder is its own account.
    expect(names([codex({ dir: "p", login: null }), codex({ dir: "q", login: null })])).toEqual([1, 1]);
    expect(names([codex({ dir: "p", login: who(null) }), codex({ dir: "q", login: who(null) })])).toEqual([1, 1]);
    // Signed out of one of them.
    expect(names([codex({ dir: "p" }), codex({ dir: "q", login: { loggedIn: false, email: "a@b.org" } })])).toEqual([1, 1]);
    // One login, two plans: a person's own plan and their team's are two sets of limits.
    expect(names([acct({ dir: "p", plan: "max_20x" }), acct({ dir: "q", plan: "team" })])).toEqual([1, 1]);
    // A plan not read yet is no difference.
    expect(names([acct({ dir: "p", plan: "max_20x" }), acct({ dir: "q", plan: null })])).toEqual([2]);
  });

  it("the marks show a login once", () => {
    const data = {
      autoSwitch: true, waiting: [], actions: [],
      agents: {
        claude: [acct({ dir: "c1" }), acct({ dir: "c2" })],
        // The same login under another agent is that agent's own account.
        codex: [acct({ agent: "codex", dir: "x1" })],
        antigravity: []
      }
    };
    expect(usageMarks(data, NOW).map((m) => m.dir)).toEqual(["x1", "c1"]);
  });

  it("what the folders of one login spent is summed", () => {
    const data = {
      autoSwitch: true, waiting: [], actions: [],
      agents: {
        claude: [acct({ dir: "/u/.claude_a", label: "a", login: who("me@x.org") }), acct({ dir: "/u/.claude_b", label: "b", login: who("me@x.org") }), acct({ dir: "/u/.claude2" })],
        codex: [], antigravity: []
      }
    };
    const row = (dir: string, n: number, provider: "claude" | "codex" = "claude") => ({ provider, dir, sessions: n, input: 100 * n, output: 10 * n, cached: n, written: n, cost: n, unpriced: n });
    const rows = tokenAccounts([row("/u/.claude_a", 1), row("/u/.claude2", 5), row("/u/.claude_b", 2), row("/u/.claude_gone", 9), row("/u/.codex", 3, "codex")], data);
    expect(rows.map((r) => [r.name, r.folders.join(", "), r.sessions, r.input + r.output])).toEqual([
      ["gone", "gone", 9, 990],
      ["a@b.org", "claude2", 5, 550],
      ["me@x.org", "a, b", 3, 330],
      ["default", "default", 3, 330]
    ]);
    expect(rows[2]).toMatchObject({ cached: 3, written: 3, cost: 3, unpriced: 3, provider: "claude" });
    expect(accountOf("/u/.claude_b", data)).toBe("me@x.org");
    expect(accountOf("/u/.claude_gone", data)).toBe("gone");
  });
});

describe("drawing", () => {
  it("water: its area is the share left, not its height", () => {
    // The area under a chord at height h (share of the diameter), measured by strips.
    const area = (h: number) => { let a = 0; const n = 20000; for (let i = 0; i < n; i++) { const y = -1 + ((i + 0.5) / n) * 2 * h; a += 2 * Math.sqrt(Math.max(0, 1 - y * y)) * (2 * h / n); } return a / Math.PI; };
    for (const f of [0.05, 0.1, 0.25, 0.5, 0.75, 0.9]) expect(area(waterHeight(f))).toBeCloseTo(f, 3);
    expect(waterHeight(0.5)).toBeCloseTo(0.5, 6);
    expect(waterHeight(0.1)).toBeGreaterThan(0.15);
    expect([waterHeight(0), waterHeight(1), waterHeight(-1), waterHeight(2)]).toEqual([0, 1, 0, 1]);
    expect(waterPath(10, 10, 5, 0)).toBe("");
    expect(waterPath(10, 10, 5, 50)).toBe("M 5 10 A 5 5 0 0 0 15 10 Z");
    expect(waterPath(10, 10, 5, 50, "left")).toBe("M 10 10 L 5 10 A 5 5 0 0 0 10 15 Z");
    expect(waterPath(10, 10, 5, 50, "right")).toBe("M 10 10 L 15 10 A 5 5 0 0 1 10 15 Z");
    expect(waterPath(10, 10, 5, 90)).toMatch(/ A 5 5 0 1 0 /);
    expect(waterPath(10, 10, 5, 100)).toMatch(/^M 10 5 A 5 5 0 1 1/);
  });
  it("grids", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 9].map((n) => markGrid(n))).toEqual([
      { cols: 1, rows: 1 }, { cols: 2, rows: 1 }, { cols: 2, rows: 2 }, { cols: 2, rows: 2 },
      { cols: 3, rows: 2 }, { cols: 3, rows: 2 }, { cols: 3, rows: 3 }, { cols: 3, rows: 3 }
    ]);
  });
});

describe("token words", () => {
  it("counts and dollars", () => {
    expect([0, 999, 1234, 45_600, 4_560_000, 2.1e9].map(tokens)).toEqual(["0", "999", "1.2k", "45.6k", "4.6M", "2.1B"]);
    expect([0, 0.004, 3.2, 1240.4].map(dollars)).toEqual(["$0", "<$0.01", "$3.20", "$1,240"]);
  });
  it("an account folder's name", () => {
    expect(folderName("/Users/me/.claude2")).toBe("claude2");
    expect(folderName("/Users/me/.codex_gptb")).toBe("gptb");
    expect(folderName("/Users/me/.codex")).toBe("default");
  });
});

describe("costs", () => {
  const t = (cost: number, unpriced: number) => ({ input: 900, output: 100, cached: 0, written: 0, cost, unpriced });
  it("a price only where most of the tokens have one", () => {
    expect(costText(t(12.5, 0))).toBe("$12.50");
    expect(costText(t(12.5, 200))).toBe("$12.50+");
    expect(costText(t(12.5, 990))).toBe("—");
    expect(costLine(t(812, 0))).toBe("≈ $812 at API prices");
    expect(costLine(t(812, 300))).toBe("≈ $812 at API prices, and 30% of tokens from models with no listed price");
    expect(costLine(t(1, 990))).toBe("99% of these tokens are from models with no listed API price");
  });
});

describe("the limits table", () => {
  it("columns: short windows first, then weekly, as first seen", async () => {
    const { meterColumns, shortLabel } = await import("./usage");
    const m = (label: string, window: string) => ({ id: label, label, window, percent: 1, resetsAt: null });
    const list = [acct({ usage: { meters: [m("Week", "week"), m("Fable week", "week")] } }), acct({ usage: { meters: [m("5-hour", "5h"), m("Week", "week")] } })];
    expect(meterColumns(list)).toEqual(["5-hour", "Week", "Fable week"]);
    expect(["Claude and GPT 5-hour", "Fable week", "Week", "Gemini week"].map(shortLabel)).toEqual(["C+G 5h", "Fable wk", "Week", "Gemini wk"]);
  });
  it("short resets", async () => {
    const { shortReset } = await import("./usage");
    const base = new Date(2026, 10, 28, 9, 0).getTime();
    expect(shortReset(new Date(2026, 10, 28, 15, 59).getTime(), base)).toBe("3:59p");
    expect(shortReset(new Date(2026, 10, 28, 10, 0).getTime(), base)).toBe("10a");
    expect(shortReset(new Date(2026, 11, 1, 8, 0).getTime(), base)).toBe("Tue");
    expect(shortReset(new Date(2026, 11, 9, 8, 0).getTime(), base)).toBe("Dec 9");
    expect(shortReset(base - 1, base)).toBe("");
  });
});
