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

describe("All, My chat and Side by side", () => {
  it("folds many turns of agent chat into one brief line, keeps the published view and the draft", () => {
    const open = vi.fn();
    render(<ChatView session="demo" sessionLabel="Review" placement="tab" onClose={() => {}} onOpenTerminal={() => {}}
      onOpenView={open} initial={snapshot([...start, ...activity, { kind: "user", at: 124000, id: "q2", text: "Carry on" }])} />);
    expect(screen.getAllByRole("radio").map((b) => b.textContent)).toEqual(["All", "My chat", "Side by side"]);
    expect(radio("My chat")).toHaveAttribute("aria-checked", "true");
    const run = button(/Agent chat/);
    expect(run).toHaveAttribute("aria-expanded", "false");
    // 3 s and 0.5 s of answering, then 114.5 s. The waits between are not work.
    expect(run.textContent).toBe("Agent chat for 1m 58s3 messages");
    expect(screen.queryByText("Still waiting.")).toBeNull();
    expect(screen.getByText("Carry on")).toBeVisible();
    fireEvent.click(screen.getByText(view.name));
    expect(open).toHaveBeenCalledWith("review", view.name);
    const draft = screen.getByRole("textbox");
    fireEvent.change(draft, { target: { value: "New instructions" } });
    fireEvent.click(run);
    expect(screen.getByText("Still waiting.")).toBeVisible();
    // Thinking and tools fold inside it exactly as they do in one's own chat.
    expect(button(/^worked /i)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Read report")).toBeNull();
    fireEvent.click(run);
    expect(screen.queryByText("Still waiting.")).toBeNull();
    fireEvent.click(radio("All"));
    expect(screen.queryByText(/^Agent chat/)).toBeNull();
    expect(screen.getByText("Inspect the logs")).toBeVisible();
    expect(screen.getByText("Still waiting.")).toBeVisible();
    expect(button(/^worked /i)).toHaveAttribute("aria-expanded", "false");
    expect(draft).toHaveValue("New instructions");
  });

  it("puts agent chat beside the conversation, and says where it is once scrolled on its own", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const items: ChatItem[] = [...start, ...activity, { kind: "user", at: 124000, id: "q2", text: "Carry on" },
      { kind: "assistant", at: 125000, id: "a2", markdown: "On **it**." }, { ...activity[0], id: "t2", at: 130000 },
      { kind: "assistant", at: 131000, id: "last", markdown: "Nothing new." }];
    const { container } = render(chat(items));
    fireEvent.click(radio("Side by side"));
    const pane = within(screen.getByRole("complementary", { name: "Agent chat" }));
    const runs = container.querySelectorAll<HTMLElement>(".chat-pane section");
    expect(runs).toHaveLength(2);
    expect(container.querySelector(".chat-place")).toBeNull();
    expect(pane.getByText("Still waiting.")).toBeVisible();
    expect(pane.queryByText("Read report")).toBeNull();
    // The conversation keeps its one line, which points at the pane.
    expect(feed().queryByText("Still waiting.")).toBeNull();
    const line = feed().getAllByRole("button", { name: /Agent chat/ })[0];
    fireEvent.click(line);
    expect(line).toHaveAttribute("aria-current", "true");
    expect(runs[0]).toHaveClass("beside");
    expect(feed().queryByText("Still waiting.")).toBeNull();
    const list = container.querySelector(".chat-pane-list")!;
    list.scrollTop = 40;
    fireEvent.scroll(list);
    fireEvent.click(pane.getByRole("button", { name: /^After (Codex: I’ll watch the builds\.|Codex: On it\.)/ }));
    expect(container.querySelector(".chat-feed .chat-picked")).toHaveTextContent(/watch the builds|On it/);
    fireEvent.click(pane.getByRole("button", { name: "Follow my chat" }));
    expect(container.querySelector(".chat-place")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sets apart in All exactly what My chat folds away", () => {
    const { container } = render(chat([...start, ...activity, { kind: "user", at: 124000, id: "q2", text: "Carry on" },
      { kind: "assistant", at: 125000, id: "a2", markdown: "On it." }]));
    const rows = () => [...container.querySelectorAll<HTMLElement>(".chat-feed > [data-chat-id]")];
    const mine = rows().map((el) => el.dataset.chatId);
    expect(container.querySelector(".theirs")).toBeNull();
    fireEvent.click(radio("All"));
    expect(rows().filter((el) => !el.matches(".theirs")).map((el) => el.dataset.chatId)).toEqual(mine);
    expect(rows().length).toBeGreaterThan(mine.length);
  });

  it("resizes the pane from its edge, remembers the width and resets it on a double click", () => {
    stored = { hop_chat_timeline: "side" };
    const first = render(chat([...start, ...activity]));
    const pane = () => screen.getByRole("complementary", { name: "Agent chat" });
    Object.defineProperty(pane().parentElement!, "clientWidth", { value: 1200 });
    vi.spyOn(pane(), "getBoundingClientRect").mockReturnValue(new DOMRect(600, 0, 400, 500));
    const edge = screen.getByRole("separator", { name: "Resize agent chat" });
    edge.setPointerCapture = () => {};
    fireEvent.pointerDown(edge);
    fireEvent(edge, new MouseEvent("pointermove", { clientX: 450 }));
    fireEvent(edge, new MouseEvent("pointerup"));
    expect(pane().style.getPropertyValue("--pane-w")).toBe("550px");
    first.unmount();
    render(chat([...start, ...activity]));
    expect(pane().style.getPropertyValue("--pane-w")).toBe("550px");
    fireEvent.doubleClick(screen.getByRole("separator", { name: "Resize agent chat" }));
    expect(pane().style.getPropertyValue("--pane-w")).toBe("");
  });

  it("shows a search hit in the pane when agent chat is beside the conversation", () => {
    const { container } = render(chat([...start, ...activity]));
    fireEvent.click(radio("Side by side"));
    fireEvent.click(button("Find in chat"));
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Still waiting" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(container.querySelector(".chat-pane .chat-picked")).toHaveTextContent("Still waiting.");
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
      expect(radio("My chat")).toHaveAttribute("aria-checked", "true");
      fireEvent.click(button(/Agent chat/));
    }
  });

  it("keeps a check-back that started on the previous page together in all three modes", () => {
    render(chat(activity.slice(1), "demo", { turnStart: "agent" }));
    expect(button(/Agent chat/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Still waiting.")).toBeNull();
    fireEvent.click(radio("Side by side"));
    expect(feed().queryByText("Still waiting.")).toBeNull();
    expect(screen.getByRole("complementary", { name: "Agent chat" })).toHaveTextContent("Still waiting.");
    fireEvent.click(radio("All"));
    expect(screen.getByText("Still waiting.").closest(".theirs")).toBeTruthy();
  });

  it("keeps questions and the first reply owed to a person across a page boundary", () => {
    const ask: ChatItem = { kind: "assistant", at: 14000, id: "ask", markdown: "Do you want to retry?" };
    const ids = (items: ChatItem[], turnStart: ChatSnapshot["turnStart"]) =>
      conversation(items, turnStart).map((x) => x.kind === "run" ? "run" : x.id);
    expect(ids([activity[4], start[1], ask], "agent")).toEqual(["run", "ask"]);
    expect(ids([activity[4], start[1]], "interrupted")).toEqual(["run", "a"]);
    expect(ids([activity[0], activity[4], start[1]], "waiting")).toEqual(["run", "a"]);
    expect(ids([start[1]], undefined)).toEqual(["a"]);
  });

  it("seeks the last conversation behind a page of automatic work, with a three-page limit", async () => {
    let page = 0;
    const get = vi.fn(async () => ({ ok: true, json: () => ({
      items: ++page === 4 ? start : [{ ...activity[2], id: "s" + page }, { ...activity[0], id: "t" + page }],
      turnStart: page === 4 ? undefined : "agent", older: "p" + page
    }) }));
    vi.stubGlobal("fetch", get);
    render(chat(activity, "demo", { hasMore: true, older: "p0" }));
    await waitFor(() => expect(button(/Agent chat/)).toHaveTextContent("6 messages"));
    expect(get).toHaveBeenCalledTimes(3);
    expect(screen.queryByText("Still waiting.")).toBeNull();
    fireEvent.click(button("Load earlier messages"));
    await screen.findByText("I’ll watch the builds.");
    expect(get).toHaveBeenCalledTimes(4);
    expect(button(/Agent chat/)).toHaveAttribute("aria-expanded", "false");
  });

  it("jumps past pages of agent work to my last exchange and returns to the live end with my draft", async () => {
    let pages = 0, lookups = 0;
    const tail = snapshot(activity.slice(1), { turnStart: "agent", hasMore: true, older: "p0" });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const q = new URL(url, "http://x").searchParams;
      const json = () => {
        if (q.has("lastPrompt")) { lookups++; return { hits: [{ id: "q", cursor: "10:200:0" }] }; }
        if (q.get("before") === "10:200:0") return { items: [start[0]] };
        if (q.get("after") === "10:200") return { items: [start[1]], later: "10:300" };
        if (q.has("before")) return { items: [{ ...activity[2], id: "p" + ++pages }], older: "p" + pages, turnStart: "agent" };
        return tail;
      };
      return { ok: true, json };
    }));
    render(chat(tail.items, "demo", tail));
    const jump = await screen.findByRole("button", { name: "My last message" });
    expect(pages).toBe(3);
    expect(lookups).toBe(0);
    expect(feed().queryByText("Still waiting.")).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Compare again" } });
    fireEvent.click(jump);
    await screen.findByText("Watch both builds");
    expect(lookups).toBe(1);
    expect(screen.getByText("I’ll watch the builds.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "My last message" })).toBeNull();
    fireEvent.click(button("Jump to latest"));
    await screen.findByRole("button", { name: "My last message" });
    expect(button(/Agent chat/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("textbox")).toHaveValue("Compare again");
    expect(pages).toBe(3);
  });

  it("distinguishes an incomplete search from a session with no personal prompt", async () => {
    let pages = 0, attempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, json: () => url.includes("lastPrompt=")
      ? { hits: [], more: ++attempts === 1 }
      : { items: [{ ...activity[0], id: "p" + ++pages }], older: "p" + pages }
    })));
    render(chat(activity, "demo", { hasMore: true, older: "p0" }));
    fireEvent.click(await screen.findByRole("button", { name: "My last message" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry finding my last message" }));
    await screen.findByText("No messages from you yet");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Load earlier messages")).toBeEnabled();
  });

  it("keeps a decision in an update visible when more replies follow", () => {
    render(chat([...start, activity[0],
      { kind: "assistant", id: "decision", at: 5000, progress: true, markdown: "Which report should I publish?" },
      { kind: "assistant", id: "follow", at: 6000, markdown: "I’ll wait." }
    ]));
    expect(screen.getByRole("note", { name: "Question for you" })).toHaveTextContent("Which report should I publish?");
  });

  it("remembers the mode of each session, starts others in the last one chosen and keeps the older choice", () => {
    const data = [...start, ...activity];
    const first = render(chat(data));
    fireEvent.click(radio("All"));
    first.unmount();
    const other = render(chat(data, "second"));
    expect(radio("All")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(radio("My chat"));
    other.unmount();
    render(chat(data)).unmount();
    const partner = render(chat(data, "demo", {}, "/partner?chat"));
    expect(radio("Main chat")).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("textbox")).toBeNull();
    partner.unmount();
    const again = render(chat(data));
    expect(radio("All")).toHaveAttribute("aria-checked", "true");
    again.unmount();
    stored = { "hop_chat_timeline:session:demo": "full" };
    render(chat(data));
    expect(radio("All")).toHaveAttribute("aria-checked", "true");
  });

  it("does not call an unfinished step work in progress once the agent is idle", () => {
    const items: ChatItem[] = [...start, { kind: "tool", id: "cut", at: 3000, name: "Run", label: "Build", status: "running" }];
    render(chat(items)).unmount();
    render(chat(items));
    expect(screen.queryByText(/Working…|so far|Just started/)).toBeNull();
    expect(button(/work details|^worked /i)).toBeVisible();
  });

  it("names the step under way above the message box, and the one before it in the conversation", () => {
    const step = (id: string, label: string, status: "done" | "running"): ChatItem => ({ kind: "tool", id, at: 3000, name: "Run", label, status });
    const now = () => document.querySelector(".chat-now")!;
    const show = (items: ChatItem[]) => render(chat([...start, ...items], "demo", { phase: "working" }));
    // A later step can finish first: the one still going is the one under way.
    const first = show([step("a", "Read the log", "done"), step("b", "Build the app", "running"), step("c", "Check the clock", "done")]);
    expect(now()).toHaveTextContent("Build the app");
    fireEvent.click(button("Check the clock"));
    expect(button("3 steps so far")).toHaveAttribute("aria-expanded", "true");
    first.unmount();
    const second = show([step("a", "Read the log", "done"), step("b", "Build the app", "done")]);
    expect(button("Build the app")).toBeVisible();
    expect(now()).toHaveTextContent("Thinking");
    expect(now()).not.toHaveTextContent("Build the app");
    second.unmount();
    // With the steps folded into agent chat, the line itself says what came before.
    show([...activity, step("d", "Compare the runs", "done")]);
    expect(now()).toHaveTextContent("Thinkingafter: Compare the runs");
  });

  it("says when agents are still chatting", () => {
    render(chat([...start, ...activity, { kind: "tool", id: "run", at: 140000,
      name: "Read", status: "running", label: '{"running_jobs": 3}' }], "demo", { phase: "working" }));
    expect(button(/Agents are chatting/)).toBeVisible();
    expect(document.body).not.toHaveTextContent("running_jobs");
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

  it("counts a running step that finished in place without calling it a failure, and labels a partial range", () => {
    const running: ChatItem = { kind: "tool", at: 70, name: "Run", id: "tool", status: "running", label: "Build" };
    render(chat([running])).unmount();
    const next = render(chat([{ ...running, status: "error" }]));
    expect(button(/Since you last looked/)).toHaveTextContent("1 step");
    expect(document.body).not.toHaveTextContent("failed");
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
    await waitFor(() => expect(button(/Agent chat/)).toHaveTextContent("4 messages"));
    expect(button(/Since you last looked/)).toHaveTextContent("2 checks");
    fireEvent.click(button(/Since you last looked/));
    expect(screen.queryByText("Since you last looked")).toBeNull();
    expect(button(/Agent chat/)).toHaveAttribute("aria-expanded", "true");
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

it("a subagent's report folds as agent chat, and what is said after it still answers the person", () => {
  const items: ChatItem[] = [
    { kind: "user", id: "q", at: 1, text: "Check the layout" },
    { kind: "assistant", id: "a", at: 2, markdown: "I sent a reviewer." },
    { kind: "user", id: "r", at: 3, text: "## Two problems\n- one", origin: "agent", by: "Review the layout", report: true },
    { kind: "assistant", id: "b", at: 4, markdown: "The layout has two problems." },
    { kind: "user", id: "m", at: 5, text: "Batch 4 is up", origin: "agent", by: "planner" },
    { kind: "assistant", id: "c", at: 6, markdown: "Noted." }
  ];
  expect(conversation(items).map((x) => x.kind === "run" ? x.items.map((i) => i.id).join("") : x.id)).toEqual(["q", "a", "r", "b", "mc"]);
});

it.each([
  ["Noted, both runs are live. No action needed.", false],
  ["No further action or approval is required.", false],
  ["I don't need your approval for this one.", false],
  ["Noted the garden's self-correction. Standing by.", false],
  ["Not started yet, approval needed.", true],
  ["No blockers, but action needed: pick a date.", true],
  ["No action needed on the pond. Decision needed on the shed.", true],
  ["I need your approval to plant these.", true],
  ["**Scientific correction** to the earlier note.", true],
  ["Both are ready. Shall I plant them?", true]
])("an answer to another agent, %j, comes into my chat: %s", (markdown, mine) => {
  const items: ChatItem[] = [
    { id: "q", kind: "user", at: 1, text: "Go", origin: "you" }, { id: "a", kind: "assistant", at: 2, markdown: "Going." },
    { id: "m", kind: "user", at: 3, text: "[hop message from garden] Done", origin: "agent" }, { id: "r", kind: "assistant", at: 4, markdown }
  ];
  expect(conversation(items).some((x) => x.kind !== "run" && x.id === "r")).toBe(mine);
});
