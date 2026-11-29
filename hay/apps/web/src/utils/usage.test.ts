import { describe, expect, it } from "vitest";
import type { Account } from "./accounts";
import { accountMark, costLine, costText, dollars, folderName, markGrid, tokens, usageMarks, wedgePath } from "./usage";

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
    expect(m.title).toBe("claude2 · Team · 5-hour 27% · Week 25% · Fable week 100%");
  });

  it("a window that has reset is empty; one not started counts nothing", () => {
    const m = accountMark(acct({ agent: "codex", isDefault: true, usage: { available: true, meters: [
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
        claude: [acct({ dir: "c1" }), acct({ dir: "c2" })],
        codex: [acct({ agent: "codex", dir: "x1" })],
        antigravity: [acct({ agent: "antigravity", dir: "g1" })]
      }
    };
    expect(usageMarks(data, NOW).map((m) => m.dir)).toEqual(["x1", "c1", "c2", "g1"]);
    expect(usageMarks(data, NOW, 2).map((m) => m.dir)).toEqual(["x1", "c1"]);
    expect(usageMarks(null, NOW)).toEqual([]);
  });
});

describe("drawing", () => {
  it("wedges from 12 o'clock, clockwise", () => {
    expect(wedgePath(10, 10, 5, 0)).toBe("");
    expect(wedgePath(10, 10, 5, 25)).toBe("M 10 10 L 10 5 A 5 5 0 0 1 15 10 Z");
    expect(wedgePath(10, 10, 5, 75)).toMatch(/A 5 5 0 1 1 5 10 Z$/);
    expect(wedgePath(10, 10, 5, 100)).toMatch(/^M 10 5 A 5 5 0 1 1/);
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
