import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionSwitcher, terminalMayTakeFocus } from "../src/components/SessionSwitcher";
import type { SwitcherSession } from "../src/utils/switcherModel";
import type { Partner } from "../src/utils/partnerRoster";

const sessions: SwitcherSession[] = [
  {
    name: "research",
    displayName: "research",
    internalName: "research",
    active: true,
    starting: false,
    createdBy: "user"
  },
  {
    name: "worker-review",
    displayName: "worker-review",
    internalName: "worker-review",
    active: true,
    starting: false,
    createdBy: "agent"
  }
];

const props = {
  sessions,
  currentRoom: null,
  onClose: vi.fn(),
  onSwitch: vi.fn(),
  onRefresh: vi.fn(),
  onNotice: vi.fn()
};

beforeEach(() => {
  // The wall persists filter/focus/scroll in sessionStorage so a REFRESH
  // keeps your view. Tests share one jsdom, so a filter typed in one case
  // would restore into the next and silently empty the wall.
  sessionStorage.clear();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear()
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn()
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
});

describe("shared session tiles", () => {
  const partner: Partner = {
    name: "ada", paired: true, paused: false, reachable: true, at: 1, shared: ["research"],
    sessions: [{ name: "studio", about: "Design reviews", running: true, agent: "codex", presence: "busy" }]
  };
  const tile = () => document.querySelector<HTMLElement>('.switcher-card[data-session-key="ada/studio"]')!;

  it("joins the docked wall, uses the normal filter and opens with Enter or click", () => {
    const open = vi.fn();
    const focus = vi.fn();
    render(<SessionSwitcher {...props} open sidebarDocked partners={[partner]} onOpenPartnerSession={open} onFocusSession={focus} />);
    expect(tile().querySelector(".hop-tag")).toHaveTextContent("ada");
    expect(tile()).toHaveTextContent("Messages only");
    expect(tile().querySelector(".switcher-preview-live")).toBeNull();
    fireEvent.click(tile());
    expect(open).toHaveBeenCalledWith("ada/studio");
    fireEvent.change(screen.getByLabelText("Filter sessions"), { target: { value: "ada/studio" } });
    expect(screen.queryByText("research")).toBeNull();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(open).toHaveBeenCalledTimes(2);
    expect(props.onSwitch).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it("uses a single card on the undocked wall and never offers local-only actions", () => {
    const open = vi.fn();
    const fetcher = vi.fn(async () => ({ ok: false }));
    vi.stubGlobal("fetch", fetcher);
    render(<SessionSwitcher {...props} open partners={[partner]} onOpenPartnerSession={open} />);
    expect(screen.getAllByText("studio")).toHaveLength(1);
    fireEvent.click(screen.getByRole("radio", { name: "Mine" }));
    expect(tile()).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Shared" }));
    expect(screen.queryByText("research")).toBeNull();
    const dataTransfer = { types: ["Files"], files: [new File(["hi"], "file.txt")], items: [], dropEffect: "copy" };
    fireEvent.dragOver(tile(), { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("none");
    fireEvent.drop(tile(), { dataTransfer });
    expect(screen.queryByLabelText("Rename studio")).toBeNull();
    expect(screen.queryByLabelText("Kill studio")).toBeNull();
    fireEvent.contextMenu(tile(), { clientX: 10, clientY: 10 });
    expect(screen.getByText("Copy address")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Open conversation"));
    expect(open).toHaveBeenCalledWith("ada/studio");
    expect(fetcher.mock.calls.flat().some((url) => /upload|partners\/look|ada%2Fstudio/.test(String(url)))).toBe(false);
  });
});

describe("SessionSwitcher tile zoom", () => {
  it("shows the exact time on the wall and preserves the app label without a timestamp", () => {
    const at = Date.now() - 130_000;
    const session = { ...sessions[0], foregroundProcess: "node" };
    const { rerender } = render(<SessionSwitcher {...props} open sessions={[{ ...session, lastActivityAt: at }]} />);
    const when = document.querySelector(".switcher-card-when")!;
    expect(when.textContent).toBe("2m ago · node");
    expect(when.querySelector("time")?.title).toBe(`Last change · ${new Date(at).toLocaleString()}`);
    rerender(<SessionSwitcher {...props} open sessions={[session]} />);
    expect(when.textContent).toBe("node");
  });

  it("steps the zoom ladder with +/− and persists the level", () => {
    render(<SessionSwitcher {...props} open />);
    const dialog = screen.getByRole("dialog", { name: "Sessions" });
    // Default level (old M): 150px min tiles.
    expect(dialog.style.getPropertyValue("--tile-min")).toBe("150px");

    fireEvent.click(screen.getByRole("button", { name: "Bigger tiles" }));
    expect(dialog.style.getPropertyValue("--tile-min")).toBe("210px");
    expect(localStorage.getItem("hay_tile_zoom")).toBe("3");

    fireEvent.click(screen.getByRole("button", { name: "Smaller tiles" }));
    fireEvent.click(screen.getByRole("button", { name: "Smaller tiles" }));
    expect(dialog.style.getPropertyValue("--tile-min")).toBe("120px");
    expect(localStorage.getItem("hay_tile_zoom")).toBe("1");
  });

  it("migrates a legacy hay_tile_size value onto the ladder", () => {
    localStorage.setItem("hay_tile_size", "xl");
    render(<SessionSwitcher {...props} open />);
    const dialog = screen.getByRole("dialog", { name: "Sessions" });
    expect(dialog.style.getPropertyValue("--tile-min")).toBe("420px");
  });

  it("announces interactive tiles above the threshold when a ws base exists", () => {
    localStorage.setItem("hay_tile_zoom", "5");
    render(<SessionSwitcher {...props} open tileWsBase="ws://x" />);
    expect(screen.getByText("⌨ interactive")).toBeTruthy();
  });

  it("keeps preview tiles for filter matches", () => {
    render(<SessionSwitcher {...props} open />);
    // Type-anywhere filtering: stray printables land in the filter.
    fireEvent.keyDown(window, { key: "r" });
    const card = screen.getByText("research").closest(".switcher-card");
    expect(card).toBeTruthy();
    expect(card!.querySelector(".switcher-preview")).toBeTruthy();
  });

  it("reports its selected session, and selects one asked for (back from Views)", () => {
    const two: SwitcherSession[] = [...sessions, { name: "notes", displayName: "notes", internalName: "s_notes", active: true, starting: false, createdBy: "user" }];
    const onFocusedChange = vi.fn();
    const { rerender } = render(<SessionSwitcher {...props} sessions={two} open currentRoom="research" onFocusedChange={onFocusedChange} />);
    expect(onFocusedChange).toHaveBeenLastCalledWith("research");
    rerender(<SessionSwitcher {...props} sessions={two} open currentRoom="research" onFocusedChange={onFocusedChange}
                              focusRequest={{ key: "notes", seq: 1 }} />);
    expect(onFocusedChange).toHaveBeenLastCalledWith("s_notes");
    expect(screen.getByText("notes").closest(".switcher-card")!.className).toContain("kbd-selected");
  });

  it("covered by another page (Views), it leaves typing to that page", () => {
    render(<><input aria-label="Over the wall" /><SessionSwitcher {...props} open covered /></>);
    const other = screen.getByLabelText("Over the wall") as HTMLInputElement;
    other.focus();
    fireEvent.keyDown(other, { key: "r" });
    expect(document.activeElement).toBe(other);
    expect((screen.getByLabelText("Filter sessions") as HTMLInputElement).value).toBe("");
  });
});

describe("SessionSwitcher project view density", () => {
  it("toggles between sectional and compact project views", () => {
    const withCwd: SwitcherSession[] = [
      { name: "alpha-work", displayName: "alpha-work", internalName: "alpha-work", active: true, starting: false, createdBy: "user", cwd: "/Users/x/Code/alpha" },
      { name: "beta-work", displayName: "beta-work", internalName: "beta-work", active: true, starting: false, createdBy: "user", cwd: "/Users/x/Code/beta" }
    ];
    render(<SessionSwitcher {...props} sessions={withCwd} open />);
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    // Sectional (default): one header per project.
    expect(screen.getByText("~/Code/alpha")).toBeTruthy();
    expect(screen.getByText("~/Code/beta")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    // Headers gone, both cards still present, choice persisted.
    expect(document.querySelector(".switcher-group-label")).toBeNull();
    expect(screen.getByText("alpha-work")).toBeTruthy();
    expect(screen.getByText("beta-work")).toBeTruthy();
    expect(localStorage.getItem("hay_project_compact")).toBe("1");
  });
});

describe("SessionSwitcher parked sessions", () => {
  it("moves parked sessions off the wall into a collapsible section", () => {
    const mixed: SwitcherSession[] = [
      { name: "active-one", displayName: "active-one", internalName: "active-one", active: true, starting: false, createdBy: "user" },
      { name: "napping", displayName: "napping", internalName: "napping", active: true, starting: false, createdBy: "user", parked: true }
    ];
    render(<SessionSwitcher {...props} sessions={mixed} open />);
    // Not on the wall…
    expect(document.querySelector(".switcher-grid")?.textContent).not.toContain("napping");
    // …but one toggle away, with its state chip.
    fireEvent.click(screen.getByRole("button", { name: /parked · 1/ }));
    const row = screen.getByText("napping").closest(".switcher-row")!;
    expect(row.textContent).toContain("PARKED");
  });

  it("still finds parked sessions through the filter", () => {
    const mixed: SwitcherSession[] = [
      { name: "active-one", displayName: "active-one", internalName: "active-one", active: true, starting: false, createdBy: "user" },
      { name: "napping", displayName: "napping", internalName: "napping", active: true, starting: false, createdBy: "user", parked: true }
    ];
    render(<SessionSwitcher {...props} sessions={mixed} open />);
    fireEvent.keyDown(window, { key: "n" });
    fireEvent.keyDown(window, { key: "a" });
    fireEvent.keyDown(window, { key: "p" });
    expect(screen.getByText("napping")).toBeTruthy();
  });
});

describe("SessionSwitcher frozen ordering", () => {
  const at = (n: string, lastActivityAt: number): SwitcherSession => ({
    name: n, displayName: n, internalName: n, active: true, starting: false,
    createdBy: "user", lastActivityAt
  });

  it("keeps the order captured at open while activity reshuffles underneath", () => {
    const view = render(<SessionSwitcher {...props} sessions={[at("alpha", 2000), at("beta", 1000)]} open />);
    const names = () =>
      Array.from(document.querySelectorAll(".switcher-card-name")).map((n) => n.textContent);
    expect(names()).toEqual(["alpha", "beta"]);

    // beta becomes the most recent — a live rebuild would put it first.
    view.rerender(<SessionSwitcher {...props} sessions={[at("alpha", 2000), at("beta", 99000)]} open />);
    expect(names()).toEqual(["alpha", "beta"]);

    // A brand-new session appends at the end instead of reshuffling.
    view.rerender(
      <SessionSwitcher {...props} sessions={[at("alpha", 2000), at("beta", 99000), at("gamma", 500000)]} open />
    );
    expect(names()).toEqual(["alpha", "beta", "gamma"]);

    // Reopen recaptures: now the live recency order shows.
    view.rerender(<SessionSwitcher {...props} sessions={[at("alpha", 2000), at("beta", 99000), at("gamma", 500000)]} open={false} />);
    view.rerender(<SessionSwitcher {...props} sessions={[at("alpha", 2000), at("beta", 99000), at("gamma", 500000)]} open />);
    expect(names()).toEqual(["gamma", "beta", "alpha"]);
  });
});

describe("SessionSwitcher manual drag", () => {
  it("reorders live as the drag passes over other tiles, before any drop", () => {
    const three: SwitcherSession[] = ["one", "two", "three"].map((n) => ({
      name: n, displayName: n, internalName: n, active: true, starting: false, createdBy: "user" as const
    }));
    render(<SessionSwitcher {...props} sessions={three} open />);
    fireEvent.click(screen.getByRole("button", { name: "Manual" }));
    const names = () =>
      Array.from(document.querySelectorAll(".switcher-card-name")).map((n) => n.textContent);
    // Nothing dragged yet, so all three are "unplaced" and sit in the stable
    // alphabetical tail — manual order never ranks by activity.
    expect(names()).toEqual(["one", "three", "two"]);

    const source = screen.getByText("one").closest(".switcher-card")!;
    const target = screen.getByText("three").closest(".switcher-card")!;
    fireEvent.dragStart(source, { dataTransfer: { effectAllowed: "" } });
    fireEvent.dragEnter(target);

    // The grid reflowed during the drag — no drop needed. "one" lands where
    // "three" sat in the pre-drag order (one, three, two).
    expect(names()).toEqual(["three", "one", "two"]);
    expect(JSON.parse(localStorage.getItem("hay_manual_order_v1")!)).toEqual(["three", "one", "two"]);
  });
});

describe("SessionSwitcher origin scope", () => {
  it("starts with user sessions and switches cleanly between Agent and All", () => {
    render(<SessionSwitcher {...props} open />);

    expect(screen.getByText("research")).toBeTruthy();
    expect(screen.queryByText("worker-review")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(screen.queryByText("research")).toBeNull();
    expect(screen.getByText("worker-review")).toBeTruthy();
    expect(screen.queryByText("New session")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getByText("research")).toBeTruthy();
    expect(screen.getByText("worker-review")).toBeTruthy();
    expect(screen.getByText("AGENT")).toBeTruthy();
  });

  it("resets to user sessions each time it opens", () => {
    const view = render(<SessionSwitcher {...props} open />);
    fireEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(screen.getByText("worker-review")).toBeTruthy();

    view.rerender(<SessionSwitcher {...props} open={false} />);
    view.rerender(<SessionSwitcher {...props} open />);

    expect(screen.getByText("research")).toBeTruthy();
    expect(screen.queryByText("worker-review")).toBeNull();
  });
});

// The focus rules, pinned. Focus stealing has been the single most-repeated
// regression in this UI, and every previous fix blocked one KNOWN thief —
// an open set, so each rewrite minted a new one. The rule under test is the
// closed version: a terminal may not take focus away from a text input, no
// matter which code path asks (mount, remount, reconnect, poll, repaint).
describe("focus rules", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("refuses to steal focus from the filter box or any text input", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    expect(terminalMayTakeFocus()).toBe(false);

    const area = document.createElement("textarea");
    document.body.appendChild(area);
    area.focus();
    expect(terminalMayTakeFocus()).toBe(false);
  });

  it("allows focus when nothing owns the keyboard", () => {
    expect(terminalMayTakeFocus()).toBe(true);
  });

  it("allows a live tile to keep focus while it already has it", () => {
    const tile = document.createElement("div");
    tile.className = "switcher-live-tile";
    const inner = document.createElement("div");
    inner.tabIndex = 0;
    tile.appendChild(inner);
    document.body.appendChild(tile);
    inner.focus();
    expect(terminalMayTakeFocus()).toBe(true);
  });

  it("typing in the filter drops the live tile so a remount cannot grab the cursor", () => {
    render(<SessionSwitcher {...props} open tileWsBase="ws://x" />);
    const filter = document.querySelector(".switcher-filter input") as HTMLInputElement
      || document.querySelector("input") as HTMLInputElement;
    filter.focus();
    fireEvent.change(filter, { target: { value: "res" } });
    expect(document.activeElement).toBe(filter);
    expect(document.querySelectorAll(".switcher-live-tile.is-live").length).toBe(0);
  });
});

describe("keys typed right after engaging a session", () => {
  it("go to that session, not the search box, while its terminal is still connecting", () => {
    const sockets: Array<{ url: string; sent: string[]; readyState: number; open: () => void }> = [];
    class FakeSocket extends EventTarget {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      url: string; readyState = 0; sent: string[] = [];
      onopen: ((e: Event) => void) | null = null; onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: CloseEvent) => void) | null = null; onerror: ((e: Event) => void) | null = null;
      constructor(url: string) { super(); this.url = url; sockets.push(this as never); }
      send(d: string) { this.sent.push(d); }
      close() { this.readyState = 3; }
      open() { this.readyState = 1; const e = new Event("open"); this.onopen?.(e); this.dispatchEvent(e); }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    localStorage.setItem("hay_tile_zoom", "5");
    render(<SessionSwitcher {...props} open tileWsBase="ws://x/ws" />);
    const card = screen.getByText("research").closest(".switcher-card") as HTMLElement;
    fireEvent.click(card);
    // Typed before the tile's terminal has the keyboard.
    for (const key of ["l", "s", "Enter"]) fireEvent.keyDown(window, { key });
    const filter = document.querySelector("input") as HTMLInputElement;
    expect(filter.value).toBe("");
    expect(card.querySelector(".switcher-live-tile.is-live")).toBeTruthy();
    const tileSocket = sockets.find((x) => /research/.test(x.url) && !/probe=1/.test(x.url));
    expect(tileSocket).toBeTruthy();
    tileSocket!.open();
    const typed = tileSocket!.sent.map((d) => { try { return JSON.parse(d); } catch { return null; } })
      .filter((m) => m?.type === "input").map((m) => m.data).join("");
    expect(typed).toBe("ls\r");
  });
});

describe("pressing a tile", () => {
  it("takes focus out of the search box at the press, before any click", () => {
    render(<SessionSwitcher {...props} open />);
    const filter = document.querySelector("input") as HTMLInputElement;
    filter.focus();
    expect(document.activeElement).toBe(filter);
    const card = screen.getByText("research").closest(".switcher-card") as HTMLElement;
    fireEvent.pointerDown(card);
    expect(document.activeElement).not.toBe(filter);
  });
});

describe("context menus", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("right-clicking the wall offers create + view actions, not session actions", () => {
    render(<SessionSwitcher {...props} open />);
    const scroll = document.querySelector(".switcher-scroll")!;
    fireEvent.contextMenu(scroll, { clientX: 40, clientY: 40 });
    const labels = Array.from(document.querySelectorAll(".context-menu-item")).map((b) => b.textContent);
    expect(labels.some((l) => l?.includes("New session"))).toBe(true);
    expect(labels.some((l) => l?.includes("Group by project"))).toBe(true);
    // Session-specific verbs belong to a card's menu, never the background.
    expect(labels.some((l) => l?.includes("Rename"))).toBe(false);
  });

  it("a right-click on a card does not open the wall menu", () => {
    render(<SessionSwitcher {...props} open />);
    const card = document.querySelector(".switcher-card")!;
    fireEvent.contextMenu(card, { clientX: 10, clientY: 10 });
    const labels = Array.from(document.querySelectorAll(".context-menu-item")).map((b) => b.textContent);
    expect(labels.some((l) => l?.includes("New session"))).toBe(false);
  });

  it("Escape closes the menu", () => {
    render(<SessionSwitcher {...props} open />);
    fireEvent.contextMenu(document.querySelector(".switcher-scroll")!, { clientX: 30, clientY: 30 });
    expect(document.querySelector(".context-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector(".context-menu")).toBeNull();
  });
});

describe("search results hold their order", () => {
  afterEach(() => { document.body.innerHTML = ""; try { localStorage.setItem("hay_sort_mode", "recent"); } catch { /* stubbed storage */ } });
  const mk = (name: string, activity: number, extra: Partial<SwitcherSession> = {}): SwitcherSession =>
    ({ name, displayName: name, internalName: name, active: true, starting: false, createdBy: "user", lastActivityAt: activity, ...extra });
  const order = () => Array.from(document.querySelectorAll(".switcher-card[data-session-key]")).map((c) => c.getAttribute("data-session-key"));
  const typeQuery = (q: string) => {
    const input = document.querySelector(".switcher-top input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: q } });
  };
  // Both names match "vault" as a prefix with equal score, so the tie-break
  // (attention, then recency) decides — which is exactly what must not keep
  // deciding after the search.
  const two = (a: Partial<SwitcherSession> = {}, b: Partial<SwitcherSession> = {}) =>
    [mk("vault-a", 1000, a), mk("vault-b", 2000, b)];

  it("in Recent mode: activity, bells and new matches do not reorder the results you searched", () => {
    localStorage.setItem("hay_sort_mode", "recent");
    const view = render(<SessionSwitcher {...props} sessions={two()} open />);
    typeQuery("vault");
    expect(order()).toEqual(["vault-b", "vault-a"]); // recency ranks b first — at search time
    // a becomes the most active and rings a bell: it would now rank first.
    view.rerender(<SessionSwitcher {...props} sessions={two({ lastActivityAt: 99000, bellUnseen: true })} open />);
    expect(order()).toEqual(["vault-b", "vault-a"]);
    // A new match joins at the end; one that stops matching leaves.
    view.rerender(<SessionSwitcher {...props} sessions={[...two({ lastActivityAt: 99000 }), mk("vault-c", 500000)]} open />);
    expect(order()).toEqual(["vault-b", "vault-a", "vault-c"]);
    view.rerender(<SessionSwitcher {...props} sessions={[mk("vault-a", 99000), mk("vault-c", 500000)]} open />);
    expect(order()).toEqual(["vault-a", "vault-c"]);
    // A new query is a new search: ranked fresh.
    typeQuery("vault-c");
    expect(order()).toEqual(["vault-c"]);
  });

  it("a session matched only by its running process keeps its place when that process changes", () => {
    // Manual mode, query "vault": vault-a matches by name, runner only by
    // its foreground process. Typing a command into runner changes the
    // process name — that must not evict it from the rows mid-search.
    localStorage.setItem("hay_sort_mode", "manual");
    const before = [mk("runner", 1000, { foregroundProcess: "vault-runner" }), mk("vault-a", 2000)];
    const view = render(<SessionSwitcher {...props} sessions={before} open />);
    typeQuery("vault");
    expect(order()).toEqual(["runner", "vault-a"]);
    view.rerender(<SessionSwitcher {...props} sessions={[mk("runner", 3000, { foregroundProcess: "zsh" }), mk("vault-a", 2000)]} open />);
    expect(order()).toEqual(["runner", "vault-a"]);
    // A new query re-evaluates: runner no longer matches "vault" at all.
    typeQuery("vault-");
    expect(order()).toEqual(["vault-a"]);
  });

  it("screen-text matches keep their first-seen order and do not refetch on every poll", async () => {
    localStorage.setItem("hay_sort_mode", "manual");
    const searches: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith("/api/sessions/search")) {
        searches.push(u);
        // The daemon answers newest-activity first; the order it gives is
        // deliberately NOT what the section must show after the first time.
        const first = searches.length === 1;
        return { ok: true, json: async () => ({ matches: first
          ? [{ internalName: "beta", snippet: "probe here" }, { internalName: "alpha", snippet: "probe there" }]
          : [{ internalName: "alpha", snippet: "probe there" }, { internalName: "beta", snippet: "probe here" }] }) };
      }
      return { ok: false, json: async () => null };
    }));
    try {
      const view = render(<SessionSwitcher {...props} sessions={[mk("alpha", 1000), mk("beta", 2000)]} open />);
      typeQuery("probe");
      await vi.waitFor(() => expect(order()).toEqual(["beta", "alpha"]));
      expect(searches.length).toBe(1);
      // A sessions poll (new array, alpha now the newest) must neither refetch
      // nor reorder the section.
      view.rerender(<SessionSwitcher {...props} sessions={[mk("alpha", 99000), mk("beta", 2000)]} open />);
      await new Promise((r) => setTimeout(r, 350));
      expect(searches.length).toBe(1);
      expect(order()).toEqual(["beta", "alpha"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("in Manual mode: a rename mid-search does not move the card", () => {
    localStorage.setItem("hay_sort_mode", "manual");
    const view = render(<SessionSwitcher {...props} sessions={two()} open />);
    typeQuery("vault");
    expect(order()).toEqual(["vault-a", "vault-b"]); // unplaced rows: by name at search time
    // a is renamed to something that sorts after b (and still matches).
    view.rerender(<SessionSwitcher {...props} sessions={two({ displayName: "zz-vault-a" })} open />);
    expect(order()).toEqual(["vault-a", "vault-b"]);
  });
});

describe("manual folders in the wall", () => {
  afterEach(() => { document.body.innerHTML = ""; });
  const folders = [{ id: "f1", name: "Filed" }];
  const withFolder: SwitcherSession[] = [
    { name: "inside", displayName: "inside", internalName: "inside", active: true, starting: false, createdBy: "user", folderId: "f1" },
    { name: "outside", displayName: "outside", internalName: "outside", active: true, starting: false, createdBy: "user" }
  ];

  it("a filter matching only a foldered session shows it, not an empty wall", () => {
    render(<SessionSwitcher {...props} sessions={withFolder} folders={folders} open />);
    fireEvent.click(screen.getByRole("button", { name: "Manual" }));
    const input = document.querySelector(".switcher-top input") as HTMLInputElement
      || document.querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "insid" } });
    expect(screen.queryByText("No matches")).toBeNull();
    expect(screen.getByText("inside")).toBeTruthy();
    expect(screen.getByText("Filed")).toBeTruthy();
  });

  it("Escape clears a typed filter before it dismisses the wall", () => {
    const onClose = vi.fn();
    render(<SessionSwitcher {...props} onClose={onClose} sessions={withFolder} folders={folders} open />);
    const input = document.querySelector(".switcher-top input") as HTMLInputElement
      || document.querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "outsid" } });
    expect(input.value).toBe("outsid");

    // First Escape: the query is the innermost layer — it goes, the wall stays.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(input.value).toBe("");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("inside")).toBeTruthy(); // full wall is back

    // Second Escape: nothing left to unwind, so the wall dismisses.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("hides the briefing while a query is typed in manual mode", async () => {
    // The briefing was gated on model.mode !== "filter", but manual mode
    // answers a query with mode "manual" (narrow-in-place), never "filter" —
    // so in the folder layout the briefing stayed on top of every search.
    const edition = { generated_at: "2026-09-01T00:00:00Z", summary: "fleet is fine", items: [] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (String(url).includes("digest-archive") ? { editions: [edition] } : edition)
    })));
    try {
      render(<SessionSwitcher {...props} sessions={withFolder} folders={folders} open />);
      fireEvent.click(screen.getByRole("button", { name: "Manual" }));
      expect(await screen.findByText("fleet is fine")).toBeTruthy();
      const input = document.querySelector(".switcher-top input") as HTMLInputElement
        || document.querySelector("input") as HTMLInputElement;
      fireEvent.change(input, { target: { value: "insid" } });
      expect(screen.queryByText("fleet is fine")).toBeNull();
      expect(screen.getByText("inside")).toBeTruthy();
      // Clearing the query remounts the card, which refetches — hence async.
      fireEvent.change(input, { target: { value: "" } });
      expect(await screen.findByText("fleet is fine")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("files a session into a folder from its menu, no drag needed", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (u.includes("digest")) return { ok: false, json: async () => null };
      if (u === "/api/folders") return { ok: true, json: async () => ({ ok: true, folder: { id: "f2", name: "Fresh" } }) };
      return { ok: true, json: async () => ({ ok: true }) };
    }));
    try {
      render(<SessionSwitcher {...props} sessions={withFolder} folders={folders} open />);
      // Into an existing folder.
      fireEvent.click(screen.getByRole("button", { name: "More actions for outside" }));
      fireEvent.click(screen.getByRole("button", { name: "Move to folder…" }));
      fireEvent.click(screen.getByRole("button", { name: "Filed" }));
      await vi.waitFor(() => expect(calls.some((c) => c.url === "/api/sessions/move")).toBe(true));
      expect(calls.find((c) => c.url === "/api/sessions/move")!.body).toEqual({ internalName: "outside", folderId: "f1" });

      // Out of its folder: the current one is marked, "No folder" clears it.
      calls.length = 0;
      fireEvent.click(screen.getByRole("button", { name: "More actions for inside" }));
      fireEvent.click(screen.getByRole("button", { name: "Move to folder…" }));
      expect(screen.getByRole("button", { name: "Filed" }).className).toContain("on");
      fireEvent.click(screen.getByRole("button", { name: "No folder" }));
      await vi.waitFor(() => expect(calls.some((c) => c.url === "/api/sessions/move")).toBe(true));
      expect(calls.find((c) => c.url === "/api/sessions/move")!.body).toEqual({ internalName: "inside", folderId: null });

      // A brand-new folder, created and filed into in one gesture.
      calls.length = 0;
      vi.stubGlobal("prompt", vi.fn(() => "Fresh"));
      fireEvent.click(screen.getByRole("button", { name: "More actions for outside" }));
      fireEvent.click(screen.getByRole("button", { name: "Move to folder…" }));
      fireEvent.click(screen.getByRole("button", { name: "New folder…" }));
      await vi.waitFor(() => expect(calls.some((c) => c.url === "/api/sessions/move")).toBe(true));
      expect(calls.find((c) => c.url === "/api/folders")!.body).toEqual({ name: "Fresh" });
      expect(calls.find((c) => c.url === "/api/sessions/move")!.body).toEqual({ internalName: "outside", folderId: "f2" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a query in manual mode still offers the full-history search", () => {
    // Manual keeps its own render branch under a query (narrow-in-place), so
    // the search tail — content hits + the deep button — must ride along or
    // manual-mode users never see anything past the name tier.
    render(<SessionSwitcher {...props} sessions={withFolder} folders={folders} open />);
    fireEvent.click(screen.getByRole("button", { name: "Manual" }));
    const input = document.querySelector(".switcher-top input") as HTMLInputElement
      || document.querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "outsid" } });
    expect(screen.getByRole("button", { name: /Search full history for/ })).toBeTruthy();
  });
});

describe("handoff to the other tool", () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

  it("asks the daemon for a codex target and reports the extract", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("digest")) return { ok: false, json: async () => null };
      if (u === "/api/sessions/fork") {
        bodies.push(JSON.parse(String(init?.body)));
        return { ok: true, json: async () => ({ ok: true, name: "alpha-codex", kind: "handoff", target: "codex", extract: { turns: 12, bytes: 40960 } }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    }));
    render(<SessionSwitcher {...props} open />);
    fireEvent.click(screen.getAllByRole("button", { name: /More actions for/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Continue in Codex…" }));
    await vi.waitFor(() => expect(bodies.length).toBe(1));
    expect(bodies[0]).toMatchObject({ target: "codex" });
    expect(typeof bodies[0].internalName).toBe("string");
    await vi.waitFor(() => expect(props.onNotice).toHaveBeenCalledWith("alpha-codex — 12 turns handed off (40 KB); it reads them first"));
  });
});

describe("what a session runs decides its handoff menu", () => {
  afterEach(() => { document.body.innerHTML = ""; });
  it("a codex session (running as node) offers Claude, not Codex", () => {
    const codex: SwitcherSession = { name: "cx", displayName: "cx", internalName: "cx", active: true, starting: false, createdBy: "user", foregroundProcess: "node", agent: "codex" };
    render(<SessionSwitcher {...props} sessions={[codex]} open />);
    fireEvent.click(screen.getByRole("button", { name: "More actions for cx" }));
    expect(screen.getByRole("button", { name: "Continue in Claude…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue in Codex…" })).toBeNull();
  });
});

describe("file drop on a wall card", () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

  it("uploads to that session instead of being swallowed by the reorder handlers", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("digest")) return { ok: false, json: async () => null };
      return { ok: true, json: async () => ({ path: "/Users/me/.hop2/uploads/x/notes.txt" }) };
    }));
    render(<SessionSwitcher {...props} open />);
    const card = document.querySelector(".switcher-card[data-session-key]") as HTMLElement;
    const key = card.getAttribute("data-session-key")!;
    const file = new File(["hi"], "notes.txt", { type: "text/plain" });
    const dataTransfer = { types: ["Files"], files: [file], items: [], dropEffect: "none" };
    fireEvent.dragOver(card, { dataTransfer });
    expect(card.className).toContain("file-drop");
    fireEvent.drop(card, { dataTransfer });
    await vi.waitFor(() => expect(calls.some((u) => u.startsWith(`/api/sessions/upload?name=${encodeURIComponent(key)}&filename=notes.txt`))).toBe(true));
    await vi.waitFor(() => expect(props.onNotice).toHaveBeenCalledWith(expect.stringContaining("/Users/me/.hop2/uploads/x/notes.txt")));
  });
});

describe("create form working directory", () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; try { localStorage.setItem("hay_create_cwd", ""); } catch { /* stubbed storage */ } });

  it("completes directories from the daemon and sends the chosen one with the create", async () => {
    const calls: Array<{ url: string; body: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, body: init?.body ? String(init.body) : null });
      if (u.startsWith("/api/fs/complete")) {
        return { ok: true, json: async () => ({ home: "/Users/me", dir: "/Users/me/Code", entries: [{ name: "hop2", path: "/Users/me/Code/hop2" }] }) };
      }
      if (u.includes("digest")) return { ok: false, json: async () => null };
      return { ok: true, json: async () => ({ ok: true, name: "fresh", internalName: "s_fresh" }) };
    }));
    render(<SessionSwitcher {...props} open />);
    fireEvent.click(screen.getAllByRole("button", { name: "New session" })[0]);
    fireEvent.change(screen.getByLabelText("New session name"), { target: { value: "fresh" } });
    const cwd = screen.getByLabelText("Working directory") as HTMLInputElement;
    fireEvent.change(cwd, { target: { value: "~/Code/ho" } });
    // Suggestions are shortened to ~ and completing a directory descends into it.
    const option = await screen.findByRole("option", { name: "~/Code/hop2" });
    expect(calls.some((c) => c.url === "/api/fs/complete?q=" + encodeURIComponent("~/Code/ho"))).toBe(true);
    fireEvent.mouseDown(option);
    expect(cwd.value).toBe("~/Code/hop2/");
    fireEvent.submit(cwd.closest("form")!);
    await vi.waitFor(() => expect(calls.some((c) => c.url === "/api/sessions" && c.body)).toBe(true));
    const create = JSON.parse(calls.find((c) => c.url === "/api/sessions" && c.body)!.body!);
    expect(create).toMatchObject({ name: "fresh", cwd: "~/Code/hop2/" });
    // Remembered for the next create — written once the create succeeds.
    await vi.waitFor(() => expect(localStorage.getItem("hay_create_cwd")).toBe("~/Code/hop2/"));
  });

  it("offers the directories of recent sessions before anything is typed", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => null })));
    const withCwd: SwitcherSession[] = [
      { name: "a", displayName: "a", internalName: "a", active: true, starting: false, createdBy: "user", cwd: "/Users/me/Code/one", lastActivityAt: 2 },
      { name: "b", displayName: "b", internalName: "b", active: true, starting: false, createdBy: "user", cwd: "/Users/me/Code/two", lastActivityAt: 1 }
    ];
    render(<SessionSwitcher {...props} sessions={withCwd} open />);
    fireEvent.click(screen.getAllByRole("button", { name: "New session" })[0]);
    const cwd = screen.getByLabelText("Working directory") as HTMLInputElement;
    fireEvent.focus(cwd);
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["~/Code/one", "~/Code/two"]);
    fireEvent.mouseDown(screen.getByRole("option", { name: "~/Code/one" }));
    expect(cwd.value).toBe("~/Code/one");
  });
});

describe("create colliding with a hidden session", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("explains the invisible holder and reveals it instead of failing mutely", async () => {
    // The mybot incident, second act: the name is taken by a session the
    // user cannot SEE (agent-created, loose, other tab). A bare "already in
    // use" against an empty wall reads as "create silently did nothing".
    const holder: SwitcherSession = {
      name: "mybot", displayName: "mybot", internalName: "mybot",
      active: true, starting: false, createdBy: "agent"
    };
    const onNotice = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: "Session name already in use" })
    })));

    render(<SessionSwitcher {...props} onNotice={onNotice} sessions={[...sessions, holder]} open />);
    // The holder is genuinely hidden on the default (user) tab.
    expect(screen.queryByText("mybot")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    fireEvent.change(screen.getByLabelText("New session name"), { target: { value: "mybot" } });
    fireEvent.submit(screen.getByLabelText("New session name").closest("form")!);
    await new Promise((r) => setTimeout(r, 50));

    expect(onNotice).toHaveBeenCalledWith(expect.stringMatching(/already exists.*hidden.*Agent/i));
    // And the wall now SHOWS it — scope flipped so the answer is on screen.
    expect(screen.getByText("mybot")).toBeTruthy();
  });
});
