import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../src/components/SettingsPage";
import { TipCard } from "../src/components/TipCard";
import { sessionMenuItems } from "../src/components/sessionMenu";

// The test environment's localStorage keeps nothing: a Map stands in.
let calls: Array<{ url: string; body?: unknown }> = [];
const NOW = Date.UTC(2026, 10, 10, 18);
const logins = [
  { id: "a1", label: "Safari on Mac", via: "totp", lastSeenAt: NOW - 60_000, expiresAt: NOW + 20 * 86400000, current: true },
  { id: "b2", label: "iPhone app", via: "device-token", lastSeenAt: NOW - 3 * 3600_000, expiresAt: null, current: false }
];
// As the daemon sends them: ISO text.
// What /api/accounts answers: two Claude logins (one at its Fable limit), a
// signed-out third, one Codex and Antigravity's single login.
const meter = (id: string, label: string, percent: number, more: Record<string, unknown> = {}) =>
  ({ id, label, window: id === "session" ? "5h" : "week", percent, resetsAt: NOW + 3 * 86400000, model: null, models: null, ...more });
const claude = (label: string, dir: string, meters: unknown[] | null, more: Record<string, unknown> = {}) => ({
  agent: "claude", dir, label, isDefault: label === "default", login: { loggedIn: true, email: `${label}@example.org` }, plan: "max_20x",
  usage: meters ? { plan: "max", available: true, meters } : null, usageAt: NOW - 30_000, pooled: true, sessions: 0, ...more
});
let accounts = {
  autoSwitch: false,
  agents: {
    claude: [
      claude("default", "/home/u/.claude", [meter("session", "5-hour", 0, { idle: true, resetsAt: null }), meter("week", "Week", 12)], { sessions: 4 }),
      claude("fable", "/home/u/.claude_fable", [meter("week", "Week", 76), meter("week:Fable", "Fable week", 100, { model: "Fable" })]),
      claude("spare", "/home/u/.claude_spare", null, { login: { loggedIn: false, email: null }, plan: null })
    ],
    codex: [{ agent: "codex", dir: "/home/u/.codex", label: "default", isDefault: true, login: { loggedIn: true, email: "c@example.org" }, plan: "pro",
      usage: { plan: "pro", available: true, meters: [meter("codex:10080", "Week", 14)], resets: 2 }, usageAt: NOW - 30_000, pooled: true, sessions: 1 }],
    antigravity: [{ agent: "antigravity", dir: "/home/u/.gemini", label: "default", isDefault: true, login: { loggedIn: true, email: "g@example.org" }, plan: null,
      usage: { plan: null, available: true, meters: [meter("gemini-5h", "Gemini 5-hour", 9, { models: ["Gemini 4 Carbon"] })] }, usageAt: NOW - 30_000, pooled: null, sessions: 0 }]
  },
  waiting: [] as unknown[],
  actions: [] as unknown[]
};
const passkeys = [{ id: "pk1", rpID: "hop.example.org", label: null, createdAt: new Date(NOW - 30 * 86400000).toISOString(), lastUsedAt: new Date(NOW - 86400000).toISOString() }];

beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
    clear: () => m.clear()
  });
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (d: unknown) => ({ ok: true, json: async () => d });
    if (url === "/api/auth/sessions") return json({ ok: true, sessions: logins });
    if (url === "/api/passkeys/list") return json({ ok: true, passkeys });
    if (url === "/api/update") return json({ current: "2.4.0", latest: "2.5.0", updateAvailable: true, command: "hop update" });
    if (url === "/api/machines") return json({ machines: [], link: null });
    if (url === "/api/instance") return json({ canonicalUrl: "https://hop.example.org" });
    if (url === "/api/accounts/signin" && !init?.method) return json({ job: null });
    if (url.startsWith("/api/accounts") && !init?.method) return json(accounts);
    if (url === "/api/accounts/signin") {
      const b = JSON.parse(String(init?.body || "{}"));
      return json({ job: { id: "j1", agent: b.agent, dir: b.dir, label: String(b.dir).split("_").pop(), startedAt: NOW, state: "running",
        url: "https://claude.ai/oauth/authorize?code=true&state=x", wantsCode: true, lines: ["Paste code here if prompted >"],
        email: null, duplicateOf: null, message: null, endedAt: null } });
    }
    if (url === "/api/accounts/signin/input" && JSON.parse(String(init?.body)).text === "4/0AQ-code") return json({ job: {
      id: "j1", agent: "antigravity", dir: "/home/u/.gemini", label: "default", startedAt: NOW, state: "running", url: "https://x", wantsCode: false,
      accepted: true, plans: ["Personal", "Business"], lines: [], email: null, duplicateOf: null, message: null, endedAt: null } });
    if (url === "/api/accounts/add") return json({ ok: true, home: { dir: "/home/u/.codex_work", label: "work", isDefault: false } });
    if (url === "/api/accounts/remove") return json({ ok: true, label: "fable", movedTo: "~/.hop2/removed-accounts/claude_fable-x" });
    if (url === "/api/sessions") return json({ ok: true, name: "sign-in-claude-spare" });
    return json({ ok: true });
  }));
  vi.stubGlobal("confirm", () => true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const base = () => ({
  placement: "page" as const, onClose: vi.fn(), isMac: true, touch: false,
  themeMode: "system" as const, onTheme: vi.fn(), fontSize: 14, onFontSize: vi.fn(),
  viewMode: "fit" as const, onViewMode: vi.fn(), name: "Robin", onName: vi.fn(),
  native: false, build: "abc1234 · 2026-11-10", onShowShortcuts: vi.fn(), onNotice: vi.fn(), onOpenNewSession: vi.fn(), now: NOW
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("Settings", () => {
  it("is one page of sections — how hop looks, terminals, attention, agent accounts, you, sign-in, other machines, about", async () => {
    render(<SettingsPage {...base()} />);
    await settle();
    const heads = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(heads).toEqual(["Appearance", "Terminals", "Attention & help", "Agent accounts", "You", "Sign-in", "Other machines", "Partners", "About"]);
    // Nothing about one session lives here (that is its ⋯ menu).
    expect(screen.queryByText(/Kill|Redraw|Fit to this window/)).toBeNull();
  });

  it("each control says what is chosen and changes it", async () => {
    const p = base();
    render(<SettingsPage {...p} />);
    await settle();
    const theme = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(theme).getByRole("radio", { name: "Auto" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(theme).getByRole("radio", { name: "Dark" }));
    expect(p.onTheme).toHaveBeenCalledWith("dark");
    fireEvent.click(screen.getByRole("button", { name: "Larger text" }));
    expect(p.onFontSize).toHaveBeenCalledWith(15);
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Window size" })).getByRole("radio", { name: "Keep size" }));
    expect(p.onViewMode).toHaveBeenCalledWith("full");
    // Touch and haptics only on a touch device.
    expect(screen.queryByRole("radiogroup", { name: "Touch" })).toBeNull();
  });

  it("tips go off and come back on, and the overview's card follows", async () => {
    render(<><SettingsPage {...base()} /><TipCard isMac now={NOW} /></>);
    await settle();
    expect(screen.getByRole("note")).toBeTruthy();
    const tips = screen.getByRole("radiogroup", { name: "Tip of the day" });
    fireEvent.click(within(tips).getByRole("radio", { name: "Off" }));
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.click(within(tips).getByRole("radio", { name: "On" }));
    expect(screen.getByRole("note")).toBeTruthy();
  });

  it("your name is edited in place", async () => {
    const p = base();
    render(<SettingsPage {...p} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Robin/ }));
    const box = screen.getByRole("textbox", { name: "Your name" });
    fireEvent.change(box, { target: { value: "  Casey " } });
    fireEvent.submit(box.closest("form")!);
    expect(p.onName).toHaveBeenCalledWith("Casey");
  });

  it("lists where you are signed in; another login can be signed out, this one is marked", async () => {
    render(<SettingsPage {...base()} />);
    await settle();
    const here = screen.getByText("Safari on Mac").closest(".set-item") as HTMLElement;
    expect(within(here).getByText("this browser")).toBeTruthy();
    expect(within(here).queryByRole("button", { name: "Sign out" })).toBeNull();
    const phone = screen.getByText("iPhone app").closest(".set-item") as HTMLElement;
    expect(phone.textContent).toMatch(/device token · seen 3h ago · no expiry/);
    fireEvent.click(within(phone).getByRole("button", { name: "Sign out" }));
    await settle();
    expect(calls.find((c) => c.url === "/api/auth/sessions/revoke")?.body).toEqual({ id: "b2" });
  });

  it("passkeys: listed, removable; added only where they can be", async () => {
    const add = vi.fn();
    const { unmount } = render(<SettingsPage {...base()} onAddPasskey={add} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Add a passkey for this device" }));
    expect(add).toHaveBeenCalled();
    expect(document.querySelector(".set-item-meta")!.textContent).toMatch(/added .*2026 · used 1d ago$/);
    fireEvent.click(screen.getByText("hop.example.org", { selector: ".set-item-main" }).closest(".set-item")!.querySelector("button")!);
    await settle();
    expect(calls.find((c) => c.url === "/api/passkeys/delete")?.body).toEqual({ id: "pk1" });
    unmount();
    render(<SettingsPage {...base()} />);
    await settle();
    expect(screen.queryByRole("button", { name: "Add a passkey for this device" })).toBeNull();
  });

  it("the Mac app has no Sign out of this browser (it signs itself in)", async () => {
    const { unmount } = render(<SettingsPage {...base()} />);
    await settle();
    expect(screen.getByRole("button", { name: "Sign out of this browser" })).toBeTruthy();
    unmount();
    render(<SettingsPage {...base()} native />);
    await settle();
    expect(screen.queryByRole("button", { name: "Sign out of this browser" })).toBeNull();
  });

  it("About: the build, an update to open, the address to copy", async () => {
    const onShowUpdate = vi.fn();
    render(<SettingsPage {...base()} onShowUpdate={onShowUpdate} />);
    await settle();
    expect(screen.getByText("abc1234 · 2026-11-10")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update to 2.5.0…" }));
    expect(onShowUpdate).toHaveBeenCalledWith(expect.objectContaining({ latest: "2.5.0" }));
    expect(screen.getByText("hop.example.org", { selector: "code" })).toBeTruthy();
  });

  it("Esc leaves, except while a name is being typed", async () => {
    const p = base();
    render(<SettingsPage {...p} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Robin/ }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Your name" }), { key: "Escape" });
    expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(p.onClose).toHaveBeenCalled();
  });
});

describe("the session's ⋯ menu", () => {
  it("is the sidebar's menu for it, led by the terminal's own actions, with its text first in Copy", () => {
    const fit = vi.fn();
    const items = sessionMenuItems({ name: "s1", displayName: "demo", internalName: "s_1", cwd: "/Users/x/Code/demo" }, {
      ctx: { notice: vi.fn(), refresh: vi.fn() }, folders: [], homes: { claude: [], codex: [] },
      isCurrent: () => true, onOpen: vi.fn(), onStartRename: vi.fn(),
      lead: [{ label: "Fit to this window", onSelect: fit }, { label: "Redraw screen" }],
      copyFirst: [{ label: "Screen text" }, { label: "All scrollback" }]
    });
    const labels = items.map((i) => ("label" in i ? i.label : "—"));
    expect(labels.slice(0, 3)).toEqual(["Fit to this window", "Redraw screen", "—"]);
    expect(labels).toContain("Rename");
    expect(labels[labels.length - 1]).toBe("Kill session");
    const copy = items.find((i) => "label" in i && i.label === "Copy") as { items: Array<{ label?: string; kind?: string }> };
    expect(copy.items.map((i) => i.label || i.kind).slice(0, 4)).toEqual(["Screen text", "All scrollback", "separator", "Name"]);
    // The sidebar's own menu, without them, starts as before.
    const plain = sessionMenuItems({ name: "s1", displayName: "demo" }, {
      ctx: { notice: vi.fn(), refresh: vi.fn() }, folders: [], homes: { claude: [], codex: [] },
      isCurrent: () => false, onOpen: vi.fn(), onStartRename: vi.fn()
    });
    expect("label" in plain[0] && plain[0].label).toBe("Open full screen");
  });
});

describe("Settings › Signed in, when there are many", () => {
  it("shows this browser first and five in all, the rest a click away", async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: "x" + i, label: "Login " + i, via: "passkey", lastSeenAt: NOW - i * 3600_000, expiresAt: null, current: i === 6 }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, json: async () => (url === "/api/auth/sessions" ? { ok: true, sessions: many } : {}) })));
    render(<SettingsPage {...base()} />);
    await settle();
    const names = () => [...document.querySelectorAll(".set-item-main")].map((e) => e.firstChild?.textContent);
    expect(names()).toEqual(["Login 6", "Login 0", "Login 1", "Login 2", "Login 3"]);
    fireEvent.click(screen.getByRole("button", { name: "4 more…" }));
    expect(names()).toHaveLength(9);
  });

  describe("Agent accounts", () => {
    const section = () => screen.getByRole("region", { name: "Agent accounts" });

    it("shows every login with how full its limits are", async () => {
      render(<SettingsPage {...base()} />);
      await settle();
      const s = within(section());
      expect(s.queryByRole("button", { name: "Sign in to accounts…" })).toBeNull();
      for (const title of ["Claude Code", "Codex", "Antigravity"]) expect(s.getByText(title)).toBeTruthy();
      expect(s.getByText("fable@example.org · Max 20x")).toBeTruthy();
      expect(s.getByText("4 sessions")).toBeTruthy();
      expect(s.getByRole("meter", { name: "Fable week left" }).getAttribute("aria-valuenow")).toBe("0");
      expect(s.getByText(/^0% left · resets/)).toBeTruthy();
      expect(s.getByText("not started")).toBeTruthy();
      expect(s.getByText("2 banked resets")).toBeTruthy();
      // The signed-out one has no meters, and a way in.
      expect(s.getByText("Signed out")).toBeTruthy();
      // Every agent can have more accounts (Antigravity's run sandboxed).
      expect(s.getByRole("button", { name: "Add an Antigravity account…" })).toBeTruthy();
      expect(s.getAllByRole("checkbox", { name: "In rotation" })).toHaveLength(2);
    });

    it("anchors an estimate to the signed-in organization and displayed spending", async () => {
      const a = accounts.agents.claude[0];
      const login = { ...a.login, org: "personal" };
      const used = { unit: "USD", value: 139.99 };
      const spend = { enabled: true, canPay: true, used, balance: null };
      accounts.agents.claude[0] = { ...a, login, usage: { ...a.usage!, ...{ spend } } };
      try {
        render(<SettingsPage {...base()} />);
        await settle();
        const s = within(section());
        expect(s.getByText(/Balance unavailable · \$139.99 used this month/)).toBeTruthy();
        fireEvent.click(s.getByRole("button", { name: "Estimate balance" }));
        fireEvent.change(s.getByLabelText("Current credit balance (USD)"), { target: { value: "5.25" } });
        fireEvent.click(s.getByRole("button", { name: "Save estimate" }));
        await settle();
        expect(calls).toContainEqual({ url: "/api/accounts/settings", body: {
          dir: a.dir, creditBalance: 5.25, email: login.email, org: login.org, used: 139.99, unit: "USD"
        } });
      } finally { accounts.agents.claude[0] = a; }
    });

    it("turns the rotation on, and takes an account out of it", async () => {
      render(<SettingsPage {...base()} />);
      await settle();
      const s = within(section());
      const post = vi.fn();
      vi.stubGlobal("hopNative", { post });
      const group = s.getByRole("radiogroup", { name: "Keep going past a limit" });
      expect(within(group).getByRole("radio", { name: "Off" }).getAttribute("aria-checked")).toBe("true");
      fireEvent.click(within(group).getByRole("radio", { name: "On" }));
      await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/settings", body: { autoSwitch: true } });
      fireEvent.click(s.getAllByRole("checkbox", { name: "In rotation" })[1]);
      await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/settings", body: { dir: "/home/u/.claude_fable", pooled: false } });
      expect(post).toHaveBeenCalledWith({ type: "usage-refresh" });
      expect(s.getByText("fable")).toBeTruthy();
    });

    it("shows duplicate logins and their sign-in controls inline", async () => {
      const before = accounts;
      const claude = accounts.agents.claude.map((a, i) => i === 1 ? { ...a, login: accounts.agents.claude[0].login } : a);
      accounts = { ...accounts, agents: { ...accounts.agents, claude } };
      try {
        render(<SettingsPage {...base()} />);
        await settle();
        const row = within(within(section()).getByText("fable").closest<HTMLElement>(".acct")!);
        expect(row.getByText("Same login as default")).toBeTruthy();
        fireEvent.click(row.getByRole("button", { name: "Sign in as someone else" }));
        await settle();
        expect(row.getByRole("link", { name: "Open sign-in page" })).toBeTruthy();
        expect(within(section()).getByRole("button", { name: "Remove spare" })).toBeDisabled();
        fireEvent.click(row.getByRole("button", { name: "Cancel" }));
        await settle();
        expect(calls).toContainEqual({ url: "/api/accounts/signin/cancel", body: { id: "j1" } });
      } finally { accounts = before; }
    });

    it("marks an account to be used last", async () => {
      render(<SettingsPage {...base()} />);
      await settle();
      const boxes = within(section()).getAllByRole("checkbox", { name: "Use last" }) as HTMLInputElement[];
      expect(boxes.map((b) => b.checked)).toEqual([false, false]);
      fireEvent.click(boxes[1]);
      await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/settings", body: { dir: "/home/u/.claude_fable", keepLast: true } });
    });

    it("signs a signed-out account in on the page: its link, and a box for the code the page hands back", async () => {
      const p = base();
      render(<SettingsPage {...p} />);
      await settle();
      fireEvent.click(within(section()).getByRole("button", { name: "Sign in" }));
      await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/signin", body: { agent: "claude", dir: "/home/u/.claude_spare" } });
      expect(screen.queryByRole("dialog", { name: "Sign in to your accounts" })).toBeNull();
      const row = within(within(section()).getByText("spare").closest<HTMLElement>(".acct")!);
      expect(row.getByRole("link", { name: "Open sign-in page" }).getAttribute("href")).toBe("https://claude.ai/oauth/authorize?code=true&state=x");
      expect(row.getByText("Finish in the browser, or paste the code the page shows below")).toBeTruthy();
      fireEvent.change(row.getByRole("textbox", { name: "Code from the sign-in page" }), { target: { value: " 4/0Ab-xyz " } });
      fireEvent.click(row.getByRole("button", { name: "Send" }));
      await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/signin/input", body: { id: "j1", text: "4/0Ab-xyz" } });
      expect(p.onOpenNewSession).not.toHaveBeenCalled();
    });

    it("Antigravity's code: the box is where the cursor is, once it asks and when you come back from the page", async () => {
      render(<SettingsPage {...base()} />);
      await settle();
      const agy = within(within(section()).getByRole("group", { name: "Antigravity" }));
      fireEvent.click(agy.getByRole("button", { name: "Sign in again" }));
      await settle();
      const box = agy.getByRole("textbox", { name: "Code from the sign-in page" }) as HTMLInputElement;
      expect(agy.getByText("Copy the code Google shows, and paste it here")).toBeTruthy();
      expect(agy.getByText("Waiting for the code Google shows: paste it below")).toBeTruthy();
      expect(document.activeElement).toBe(box);
      expect(box.closest("li")?.classList.contains("now")).toBe(true);
      // Away to the sign-in page, then back: the cursor is in the box again.
      box.blur();
      fireEvent.blur(window);
      fireEvent.focus(window);
      expect(document.activeElement).toBe(box);
      // Pasting in the accounts section reaches the code field.
      box.blur();
      fireEvent.paste(section(), { clipboardData: { getData: () => "  4/0AQ-code " } });
      expect(box.value).toBe("4/0AQ-code");
      expect(document.activeElement).toBe(box);
      fireEvent.click(agy.getByRole("button", { name: "Send" }));
      await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/signin/input", body: { id: "j1", text: "4/0AQ-code" } });
      // Taken: the code box goes, and a choice of plan is made here.
      expect(agy.queryByRole("textbox", { name: "Code from the sign-in page" })).toBeNull();
      fireEvent.click(agy.getByRole("button", { name: "Business" }));
      await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/signin/input", body: { id: "j1", plan: 1 } });
    });

    it("removes an account after asking in its row; never the default, nor one sessions run on", async () => {
      const p = base();
      const before = accounts;
      accounts = { ...accounts, agents: { ...accounts.agents, claude: accounts.agents.claude.map((a) => (a.label === "spare" ? { ...a, sessions: 1 } : a)) } };
      try {
        render(<SettingsPage {...p} />);
        await settle();
        const s = within(section());
        expect(s.queryByRole("button", { name: "Remove default" })).toBeNull();
        fireEvent.click(s.getByRole("button", { name: "Remove spare" }));
        const busy = within(s.getByRole("group", { name: "Remove spare?" }));
        expect(busy.getByText(/1 running session uses/)).toBeTruthy();
        expect(busy.queryByRole("button", { name: "Remove spare" })).toBeNull();
        fireEvent.click(busy.getByRole("button", { name: "OK" }));
        fireEvent.click(s.getByRole("button", { name: "Remove fable" }));
        const ask = within(s.getByRole("group", { name: "Remove fable?" }));
        expect(ask.getByText("~/.claude_fable")).toBeTruthy();
        fireEvent.click(ask.getByRole("button", { name: "Remove fable" }));
        await settle();
        expect(calls).toContainEqual({ url: "/api/accounts/remove", body: { agent: "claude", dir: "/home/u/.claude_fable" } });
        expect(p.onNotice).toHaveBeenCalledWith("Removed fable. Its folder is kept in ~/.hop2/removed-accounts/claude_fable-x");
        // Said on the page itself: the app's own notices sit under Settings.
        expect(document.querySelector(".set-status")?.textContent).toBe("Removed fable. Its folder is kept in ~/.hop2/removed-accounts/claude_fable-x");
        expect(calls.filter((c) => c.url === "/api/accounts?refresh=1").length).toBeGreaterThan(0);
      } finally { accounts = before; }
    });

    it("adds an account by name, then signs it in", async () => {
      render(<SettingsPage {...base()} />);
      await settle();
      fireEvent.click(within(section()).getByRole("button", { name: "Add a Codex account…" }));
      await settle();
      const form = within(within(section()).getByRole("form", { name: "Add Codex account" }));
      fireEvent.change(form.getByRole("textbox", { name: "Name" }), { target: { value: "Work" } });
      expect(form.getByText("~/.codex_work")).toBeTruthy();
      fireEvent.click(form.getByRole("button", { name: "Add and sign in" }));
      await settle(); await settle();
      expect(calls).toContainEqual({ url: "/api/accounts/add", body: { agent: "codex", name: "work" } });
      expect(calls).toContainEqual({ url: "/api/accounts/signin", body: { agent: "codex", dir: "/home/u/.codex_work" } });
    });

    it("says what the rotation is waiting for, and what it did", async () => {
      const before = accounts;
      accounts = { ...accounts, autoSwitch: true,
        waiting: [{ session: "s_1", name: "angler", agent: "claude", reason: "no account in the rotation has room", until: NOW + 2 * 3600_000 }],
        actions: [{ at: NOW - 20 * 60_000, kind: "move", name: "tern", agent: "claude", from: "fable", to: "default", why: "You've hit your Fable limit" }] };
      try {
        render(<SettingsPage {...base()} />);
        await settle();
        const s = within(section());
        expect(s.getByText(/^angler is stopped at a limit with no account to move to — the first limit resets/)).toBeTruthy();
        expect(s.getByText("tern").closest(".acct-log-row")?.textContent).toBe("Moved tern from fable to default20m ago");
      } finally { accounts = before; }
    });
  });
});
