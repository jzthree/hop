import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ChatView, type ChatItem, type ChatSnapshot } from "../src/components/ChatView";
import { conversation } from "../src/utils/chatTimeline";

const view = { session: "review", name: "timing.html", href: "/view/review/timing.html" };
const start: ChatItem[] = [
  { kind: "user", id: "q", at: 1000, text: "Watch both builds" },
  { kind: "assistant", id: "a", at: 2000, markdown: "I’ll watch the builds." }
];
const activity: ChatItem[] = [
  { kind: "user", id: "t", at: 3000, text: "[hop check-back] [watch] Inspect the logs", origin: "checkback" },
  { kind: "tool", id: "x", at: 5000, label: "Read report", name: "Read", status: "error", views: [view] },
  { kind: "assistant", id: "status", at: 6000, markdown: "Still waiting." },
  { kind: "user", id: "m", at: 6500, text: "Compare the cold build", by: "Reviewer", origin: "agent" },
  { kind: "assistant", id: "update", at: 7000, markdown: "Checking the fixtures.", progress: true },
  { kind: "user", id: "l", at: 8500, text: "Watch the build", origin: "loop" },
  { kind: "assistant", id: "result", at: 123000, markdown: "The warm build **passed**.", views: [view] }
];
const snapshot = (items: ChatItem[], extra: Partial<ChatSnapshot> = {}): ChatSnapshot => ({
  ok: true, session: "demo", displayName: "Review", agent: "codex", model: null, phase: "done", rev: "1",
  transcriptFound: true, totalItems: items.length, items, hasMore: false, pendingAsk: null, ...extra
});
const chat = (items: ChatItem[], session = "demo", extra: Partial<ChatSnapshot> = {}, readFrom?: string) =>
  <ChatView key={session} session={session} sessionLabel="Review" initial={snapshot(items, extra)}
    placement="tab" onClose={() => {}} onOpenTerminal={() => {}} readFrom={readFrom} />;
const radio = (name: string) => screen.getByRole("radio", { name });
const button = (name: RegExp | string) => screen.getByRole("button", { name });
const feed = () => within(screen.getByRole("region", { name: "Conversation" }));
let stored: Record<string, string>;
beforeEach(() => {
  sessionStorage.clear();
  stored = {};
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored[key] ?? null,
    setItem: (key: string, value: string) => { stored[key] = value; }
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Conversation and full timeline", () => {
  it("folds many turns together, surfaces the result, failures and one link, and preserves the draft", () => {
    const open = vi.fn();
    render(<ChatView session="demo" sessionLabel="Review" placement="tab" onClose={() => {}} onOpenTerminal={() => {}}
      onOpenView={open} initial={snapshot([...start, ...activity, { kind: "user", at: 124000, id: "q2", text: "Carry on" }])} />);
    expect(radio("Conversation")).toHaveAttribute("aria-checked", "true");
    const run = button(/Agent activity/);
    expect(run).toHaveAttribute("aria-expanded", "false");
    expect(run).toHaveTextContent("Agent activity · 2m");
    expect(run).toHaveTextContent("2 checks · 1 message · 2 replies · 1 step");
    expect(run).toHaveTextContent("1 step failed");
    expect(run).toHaveTextContent("The warm build passed.");
    expect(screen.queryByText("Still waiting.")).toBeNull();
    expect(screen.getByText("Carry on")).toBeVisible();
    fireEvent.click(screen.getByText(view.name));
    expect(open).toHaveBeenCalledWith("review", view.name);
    const draft = screen.getByRole("textbox");
    fireEvent.change(draft, { target: { value: "New instructions" } });
    fireEvent.click(run);
    expect(screen.getByText("Still waiting.")).toBeVisible();
    expect(screen.getByText("Checking the fixtures.")).toBeVisible();
    fireEvent.click(run);
    expect(screen.queryByText("Still waiting.")).toBeNull();
    fireEvent.click(radio("Full timeline"));
    expect(screen.queryByText("Agent activity")).toBeNull();
    expect(screen.getByText("Inspect the logs")).toBeVisible();
    expect(screen.getByText("Checking the fixtures.")).toBeVisible();
    expect(button(/Read report/)).toBeVisible();
    expect(draft).toHaveValue("New instructions");
  });

  it("preserves interrupted answers, follow-ups, decisions, corrections and direct partner messages", () => {
    const items: ChatItem[] = [
      { kind: "assistant", id: "prev", at: 1, markdown: "From an earlier page" },
      start[0], activity[0], activity[4], start[1], activity[3],
      { kind: "assistant", id: "late", at: 9000, markdown: "You asked about the warm build. It is faster." },
      { kind: "assistant", id: "correction", at: 10000, markdown: "Correction. The cold build is faster." },
      { kind: "user", id: "peer", at: 12000, origin: "agent", by: "friend (direct)", text: "Wait for the release." },
      { kind: "assistant", id: "peer-a", at: 13000, markdown: "I’ll hold it." }, activity[5],
      { kind: "assistant", id: "ask", at: 14000, markdown: "Do you want to retry?" }
    ];
    expect(conversation(items).map((x) => x.kind === "run" ? "run" : x.id)).toEqual([
      "prev", "q", "run", "a", "run", "late", "correction", "peer", "peer-a", "run", "ask"
    ]);
    render(chat(items, "demo", { pendingAsk: { type: "plan", at: 0, reason: "Review the plan" } }));
    expect(screen.getByRole("note", { name: "Question for you" })).toHaveTextContent("Do you want to retry?");
    expect(button("Review in Terminal")).toBeVisible();
    expect(screen.getByText("From friend (direct)")).toBeVisible();
    fireEvent.click(button("Chapters"));
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("opens a search hit inside its run without losing the selected timeline", () => {
    const { container } = render(chat([...start, ...activity]));
    for (const query of ["Inspect the logs", "Checking the fixtures"]) {
      fireEvent.click(button("Find in chat"));
      const input = screen.getByRole("combobox");
      fireEvent.change(input, { target: { value: query } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(container.querySelector(".chat-picked")).toHaveTextContent(query);
      expect(radio("Conversation")).toHaveAttribute("aria-checked", "true");
      fireEvent.click(button(/Agent activity/));
    }
  });

  it("seeks the last conversation behind a page of automatic work, with a three-page limit", async () => {
    let page = 0;
    const get = vi.fn(async () => ({ ok: true, json: () => ({
      items: ++page === 4 ? start : [{ ...activity[0], id: "t" + page }], older: "p" + page
    }) }));
    vi.stubGlobal("fetch", get);
    render(chat(activity, "demo", { hasMore: true, older: "p0" }));
    await waitFor(() => expect(button(/Agent activity/)).toHaveTextContent("5 checks"));
    expect(get).toHaveBeenCalledTimes(3);
    fireEvent.click(button("Load earlier messages"));
    await screen.findByText("I’ll watch the builds.");
    expect(get).toHaveBeenCalledTimes(4);
    expect(button(/Agent activity/)).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a decision in an update visible when more replies follow", () => {
    render(chat([...start, activity[0],
      { kind: "assistant", id: "decision", at: 5000, progress: true, markdown: "Which report should I publish?" },
      { kind: "assistant", id: "follow", at: 6000, markdown: "I’ll wait." }
    ]));
    expect(screen.getByRole("note", { name: "Question for you" })).toHaveTextContent("Which report should I publish?");
  });

  it("remembers an explicit timeline per session, separately from temporary filters and partner sessions", () => {
    const data = [...start, ...activity];
    const first = render(chat(data));
    fireEvent.click(radio("Full timeline"));
    fireEvent.click(radio("Replies"));
    first.unmount();
    const other = render(chat(data, "second"));
    expect(radio("Conversation")).toHaveAttribute("aria-checked", "true");
    other.unmount();
    const partner = render(chat(data, "demo", {}, "/partner?chat"));
    expect(radio("Conversation")).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("textbox")).toBeNull();
    partner.unmount();
    render(chat(data));
    expect(radio("Full timeline")).toHaveAttribute("aria-checked", "true");
  });

  it("shares the live data with a separately scrollable monitor and never echoes structured input", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(chat([...start, ...activity, { kind: "tool", id: "run", at: 140000,
      name: "Read", status: "running", label: '{"running_jobs": 3}' }], "demo", { phase: "working" }));
    expect(button(/Agent working/)).toHaveTextContent("Running jobs");
    expect(document.body).not.toHaveTextContent("running_jobs");
    fireEvent.click(button("Monitor agent activity"));
    const pane = within(screen.getByRole("complementary", { name: "Agent activity" }));
    expect(pane.getByText("Still waiting.")).toBeVisible();
    expect(pane.queryByText("Watch both builds")).toBeNull();
    expect(feed().queryByText("Still waiting.")).toBeNull();
    fireEvent.click(button("Close activity pane"));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Since you last looked", () => {
  it("uses the previous visit only once and stores no prompt or reply text", () => {
    const first = render(chat(start));
    expect(screen.queryByText("Since you last looked")).toBeNull();
    first.unmount();
    const next = render(chat([...start, ...activity]));
    expect(button(/Since you last looked/)).toHaveTextContent("2 checks · 1 message · 2 replies · 1 step");
    expect(button(/Since you last looked/)).toHaveTextContent("The warm build passed.");
    expect(JSON.stringify(stored)).not.toMatch(/warm build|Inspect the logs|waiting|Watch both/);
    fireEvent.click(button("Dismiss recap"));
    expect(screen.queryByText("Since you last looked")).toBeNull();
    next.unmount();
    render(chat([...start, ...activity]));
    expect(screen.queryByText("Since you last looked")).toBeNull();
  });

  it("counts a running step that failed in place, and labels a partial range", () => {
    const running: ChatItem = { kind: "tool", at: 70, name: "Run", id: "tool", status: "running", label: "Build" };
    render(chat([running])).unmount();
    const next = render(chat([{ ...running, status: "error" }]));
    expect(button(/Since you last looked/)).toHaveTextContent("1 step failed");
    next.unmount();
    render(chat(activity, "demo", { hasMore: true }));
    expect(button(/Since you last looked/)).toHaveTextContent("Recent");
  });

  it("waits for fresh data after leaving Terminal and holds the summary steady during polling", async () => {
    let data = snapshot(start);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => data })));
    const show = (hidden: boolean) => <ChatView session="demo" sessionLabel="Review" placement="tab" hidden={hidden}
      pollMs={35} onClose={() => {}} onOpenTerminal={() => {}} />;
    const { rerender } = render(show(false));
    await screen.findByText("I’ll watch the builds.");
    rerender(show(true));
    data = snapshot([...start, ...activity], { rev: "2" });
    rerender(show(false));
    await screen.findByText("Since you last looked");
    data = snapshot([...data.items, { kind: "user", id: "more", at: 130000, text: "Check again", origin: "loop" }], { rev: "3" });
    await waitFor(() => expect(button(/Agent activity/)).toHaveTextContent("3 checks"));
    expect(button(/Since you last looked/)).toHaveTextContent("2 checks");
    fireEvent.click(button(/Since you last looked/));
    expect(screen.queryByText("Since you last looked")).toBeNull();
    expect(button(/Agent activity/)).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Inspect the logs").closest(".chat-picked")).toBeTruthy();
  });

  it("does not acknowledge arrivals while the reader is looking at an earlier reply", async () => {
    let data = snapshot(start);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => data })));
    const first = render(<ChatView session="demo" sessionLabel="Review" placement="tab" pollMs={35}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    await screen.findByText("I’ll watch the builds.");
    const el = screen.getByRole("region", { name: "Conversation" });
    Object.defineProperties(el, { scrollHeight: { value: 1000 }, clientHeight: { value: 100 } });
    fireEvent.scroll(el, { target: { scrollTop: 450 } });
    data = snapshot([...start, ...activity], { rev: "2" });
    await screen.findByText("New activity");
    first.unmount();
    render(chat(data.items));
    expect(button(/Since you last looked/)).toHaveTextContent("2 checks");
  });
});
