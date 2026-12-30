import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRail, type RailSession } from "../src/components/SessionRail";
import { PartnerChat } from "../src/components/PartnerChat";
import { PartnersSection } from "../src/components/PartnersSection";
import { partnerSessionMenuItems, sessionMenuItems } from "../src/components/sessionMenu";
import { currentNames, renamer } from "../src/utils/briefingFeed";
import type { Partner } from "../src/utils/partnerRoster";
import type { AgentMessage } from "../src/utils/messageThreads";

const ada: Partner = {
  name: "ada", paired: true, paused: false, reachable: true, at: 1, shared: ["s_1"], safety: "11111 22222",
  sessions: [
    { name: "tooling", about: "Builds the page", agent: "claude", running: true, presence: "busy" },
    { name: "poster", about: "", agent: "codex", running: true, presence: "free", folderId: "f1" }
  ]
};
const mine: RailSession[] = [
  { name: "alpha", displayName: "alpha", internalName: "s_1", folderId: "f1", active: true },
  { name: "beta", displayName: "beta", internalName: "s_2", active: true }
];
const folders = [{ id: "f1", name: "Work" }];
let calls: Array<{ url: string; body: any }> = [];
beforeEach(() => {
  calls = [];
  sessionStorage.clear();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); }, clear: () => values.clear() });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return Promise.resolve({ ok: true, status: 200, json: async () => (url.startsWith("/api/partners/roster") ? { partners: [ada] } : url.startsWith("/api/messages") ? { messages: [] } : { ok: true }) });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const rail = (over: Partial<Parameters<typeof SessionRail>[0]> = {}) => {
  const onPick = vi.fn();
  render(<SessionRail docked sessions={mine} folders={folders} partners={[ada]} currentRoom="s_1" onPick={onPick} onAllSessions={() => {}} onClose={() => {}} {...over} />);
  return onPick;
};
const section = (title: string) => [...document.querySelectorAll(".rail-folder-name")].find((n) => n.textContent === title)!.closest("section") as HTMLElement;
const names = () => [...document.querySelectorAll(".rail-row:not(.all) .rail-name")].map((n) => n.textContent);

describe("a partner's sessions in the one list", () => {
  it("appear beside mine in each folder and in Unfiled with their hop tag", () => {
    const onPick = rail();
    expect(within(section("Unfiled")).getByText("tooling")).toBeInTheDocument();
    expect(within(section("Unfiled")).getByText("beta")).toBeInTheDocument();
    expect(within(section("Unfiled")).getByText("ada")).toHaveClass("hop-tag");
    expect(within(section("Work")).getByText("poster")).toBeInTheDocument();
    expect(within(section("Work")).getByText("ada")).toHaveClass("hop-tag");
    fireEvent.click(screen.getByText("tooling"));
    expect(onPick.mock.calls[0][0]).toMatchObject({ name: "ada/tooling", partner: "ada" });
  });

  it("filters: mine only; one person's, with yours they can reach", () => {
    rail();
    fireEvent.click(screen.getByRole("radio", { name: "Mine" }));
    expect(names()).toEqual(["alpha", "beta"]);
    fireEvent.click(screen.getByRole("radio", { name: "Shared" }));
    expect(names()).toEqual(["poster", "tooling"]);
    fireEvent.click(screen.getByRole("radio", { name: "ada" }));
    expect(names().sort()).toEqual(["alpha", "poster", "tooling"]);
    expect(screen.getByText("Yours, shared with ada")).toBeInTheDocument();
  });

  it("are found by the same search", () => {
    rail();
    fireEvent.change(screen.getByLabelText("Jump to a session"), { target: { value: "tool" } });
    expect(names()).toEqual(["tooling"]);
  });

  it("no partner: no filter and no group", () => {
    rail({ partners: [] });
    expect(screen.queryByRole("radiogroup", { name: "Whose sessions" })).toBeNull();
  });

  it("a hop that is off keeps its rows and says so", () => {
    rail({ partners: [{ ...ada, reachable: false }] });
    expect(screen.getByText("tooling")).toBeInTheDocument();
    expect(screen.getByText(/not answering: as last heard/)).toBeInTheDocument();
  });

  it("menus: yours can be shared; theirs has nothing to kill or rename", () => {
    const ctx = { notice: vi.fn(), refresh: vi.fn() };
    const label = (i: any) => i.label;
    const own = sessionMenuItems(mine[1] as never, { ctx, folders, homes: { claude: [], codex: [] }, isCurrent: () => false, onOpen: () => {}, onStartRename: () => {}, sharing: { partners: [ada], changed: vi.fn() } } as never);
    const share = own.find((i) => label(i) === "Share with") as any;
    expect(share.items[0]).toMatchObject({ label: "ada: can message", checked: false });
    share.items[0].onSelect();
    expect(calls[0]).toEqual({ url: "/api/partners/share", body: { session: "s_2", partner: "ada", on: true } });
    // Seeing it is a second choice, confirmed, and shares it first.
    const asked = vi.fn(() => false);
    vi.stubGlobal("confirm", asked);
    share.items[1].onSelect();
    expect(share.items[1]).toMatchObject({ label: "ada: can view", checked: false });
    expect(asked).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(1);
    const theirs = partnerSessionMenuItems({ name: "ada/tooling", partner: "ada" } as never, { ctx, folders, onOpen: () => {} }).map(label).filter(Boolean);
    expect(theirs).toEqual(["Open conversation", "Move to folder", "Copy address"]);
  });
});

const msg = (over: Partial<AgentMessage>): AgentMessage => ({ id: "m1", from: "s_1", fromName: "alpha", to: "ada/tooling", toName: "ada/tooling", text: "Is it built?", at: 1000, status: "delivered", there: "queued", ...over });

describe("the conversation with a partner's session", () => {
  const chat = (over = {}) => render(<PartnerChat id="ada/tooling" partner={ada} sessions={mine} placement="page" onClose={() => {}} onOpenSession={() => {}} onOpenSettings={() => {}}
    initial={[msg({}), msg({ id: "m2", from: "ada/tooling", fromName: "ada/tooling", to: "s_1", toName: "alpha", text: "Yes, it is", at: 2000 })]} now={3000} {...over} />);

  it("shows both sides, and sends as the session that talked with it", async () => {
    chat();
    expect(screen.getByText("Is it built?")).toBeInTheDocument();
    expect(screen.getByText("Yes, it is")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Message tooling"), { target: { value: "Thanks" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/sessions/send")?.body).toEqual({ name: "ada/tooling", text: "Thanks", fromSession: "s_1" }));
  });

  it("can send a marked message directly without sharing a local session", async () => {
    chat({ partner: { ...ada, shared: [] }, initial: [] });
    expect(screen.getByText("Marked as external")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Message tooling"), { target: { value: "Please check" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/sessions/send")?.body).toEqual({ name: "ada/tooling", text: "Please check" }));
    expect(screen.queryByLabelText("Send from this session")).toBeNull();
  });

  it("keeps a failed partner send in this session's draft", async () => {
    chat({ initial: [] });
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: "Their hop went offline" }), { status: 503 }));
    const box = screen.getByLabelText("Message tooling");
    fireEvent.change(box, { target: { value: "Check once" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Their hop went offline");
    expect(box).toHaveValue("Check once");
  });

  it("never picks the sender for you when none has talked with it", () => {
    chat({ initial: [] });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByLabelText("Send from this session")).toHaveValue("");
  });
});

describe("seeing a partner's session", () => {
  const look = (view: boolean) => render(<PartnerChat id="ada/tooling" partner={{ ...ada, sessions: [{ ...ada.sessions[0], view }] }} sessions={mine} placement="page" onClose={() => {}} onOpenSession={() => {}} onOpenSettings={() => {}} initial={[]} />);
  it("offers only messages until its person opens it", () => {
    look(false);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("No messages with tooling yet.")).toBeInTheDocument();
  });
  it("uses the normal header and keeps one marked message box across Terminal, Chat and Messages", async () => {
    look(true);
    expect(document.querySelector(".topbar.channel .session-tabs")).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Views", "Calendar", "Pulse", "Messages"]);
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Marked as external")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Message tooling"), { target: { value: "Review this" } });
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(screen.getByRole("button", { name: "Chat" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "Chat view for tooling" })).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("Review this");
    expect(document.querySelector(".chat-view textarea")).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/partners/look?partner=ada&session=tooling&what=chat"))).toBe(true));
    fireEvent.keyDown(screen.getByLabelText("Message tooling"), { key: "Enter" });
    await waitFor(() => expect(screen.getByText("Queued on their hop")).toBeInTheDocument());
    expect(calls.filter((c) => c.url.startsWith("/api/sessions/"))).toEqual([
      { url: "/api/sessions/send", body: { name: "ada/tooling", text: "Review this" } }
    ]);
    fireEvent.click(screen.getByRole("tab", { name: "Messages" }));
    expect(screen.getByLabelText("Message tooling")).toHaveValue("");
  });

  it("drops the screen and sending controls if sharing is paused", () => {
    const { rerender } = look(true);
    rerender(<PartnerChat id="ada/tooling" partner={{ ...ada, paused: true, sessions: [{ ...ada.sessions[0], view: true }] }}
      sessions={mine} placement="page" onClose={() => {}} onOpenSession={() => {}} onOpenSettings={() => {}} initial={[]} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByLabelText("Message tooling")).toBeNull();
    expect(document.querySelector(".partner-screen")).toBeNull();
  });
});

describe("partners in Settings", () => {
  it("says what each side can reach, and stops sharing one", async () => {
    render(<PartnersSection sessions={mine} say={() => {}} copy={() => {}} frame={(_t, _n, c) => <div>{c}</div>} />);
    expect(await screen.findByText("They can message 1 of your sessions, and view none of them")).toBeInTheDocument();
    expect(screen.getByText("You can message 2 of theirs: tooling, poster")).toBeInTheDocument();
    expect(screen.getByText("11111 22222")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("ada can view alpha"));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/partners/view" && c.body.session === "s_1" && c.body.on === true)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing alpha" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/partners/share" && c.body.session === "s_1" && c.body.on === false)).toBe(true));
  });
});

describe("words written before a rename", () => {
  it("take the new name, unless the old one is an ordinary word or part of a path", () => {
    const say = renamer(currentNames([{ name: "atlas-codex", internalName: "atlas-codex", displayName: "survey" }, { name: "Atlas", internalName: "Atlas", displayName: "orbit" }]));
    expect(say("Atlas data: ask atlas-codex, see ~/x/atlas-codex/a.md")).toBe("Atlas data: ask survey, see ~/x/atlas-codex/a.md");
  });
});
