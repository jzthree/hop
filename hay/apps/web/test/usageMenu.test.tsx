import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { UsagePanel } from "../src/components/UsagePanel";
import type { Account, AccountsOverview } from "../src/utils/accounts";

afterEach(cleanup);

const account = (label: string, pooled: boolean | null, email: string, percent: number): Account => ({
  agent: "codex", label, dir: `/home/u/.codex_${label}`, isDefault: false, pooled,
  login: { loggedIn: true, email }, plan: "pro", sessions: 0, usageAt: pooled ? 1000 : 2000,
  usage: { plan: "pro", available: true, meters: [{ id: "week", label: "Week", window: "week", percent, resetsAt: null }] }
});

it("shows credit availability in the menu before plan limits, separately for each organization", () => {
  const claude = ["one", "two", "three"].map((org): Account => {
    const a = account(org, true, "work@example.org", 10);
    return { ...a, agent: "claude", login: { ...a.login!, loggedIn: org !== "three", org },
      usage: { ...a.usage!, spend: { enabled: true, canPay: true, empty: false, reached: false, limit: null,
        balance: org === "one" ? null : { value: org === "two" ? 12.01 : 99, unit: "USD" }, used: { value: 139.99, unit: "USD" } } } };
  });
  const data: AccountsOverview = { agents: { codex: [], claude, antigravity: [] }, autoSwitch: true, actions: [], waiting: [] };
  render(<UsagePanel data={data} busy={false} failed={false} now={3000} isMac page onReload={() => {}} onClose={() => {}} onOpenSettings={() => {}} />);
  expect(screen.getByText("Credits available · $139.99 used").title).toContain("Balance unavailable");
  expect(screen.getByText("$12.01 in credits left")).toBeTruthy();
  expect(screen.queryByText(/\$99/)).toBeNull();
});

it("filters the menu before grouping, keeps exhausted accounts and leaves the full usage panel intact", () => {
  const codex = [
    account("excluded", false, "excluded@example.test", 0),
    account("alias", false, "work@example.test", 20),
    account("work", true, "work@example.test", 100),
    account("legacy", null, "old@example.test", 15)
  ];
  const data: AccountsOverview = { agents: { codex, claude: [], antigravity: [] }, autoSwitch: true, actions: [], waiting: [] };
  const props = { data, busy: false, failed: false, now: 3000, isMac: true, onReload() {}, onClose() {}, onOpenSettings() {} };
  const { rerender } = render(<UsagePanel {...props} page />);
  expect(screen.queryByText("excluded@example.test")).toBeNull();
  expect(screen.queryByText(/alias/)).toBeNull();
  expect(screen.getByText("work@example.test")).toBeTruthy();
  expect(screen.getByText("old@example.test")).toBeTruthy();
  expect(screen.getAllByRole("meter").map((m) => m.getAttribute("aria-valuenow"))).toEqual(["0", "85"]);
  rerender(<UsagePanel {...props} />);
  expect(screen.getByText("excluded@example.test")).toBeTruthy();
  expect(screen.getByText(/alias/)).toBeTruthy();
});
