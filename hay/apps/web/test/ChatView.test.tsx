import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ChatView, type ChatSnapshot } from "../src/components/ChatView";
import * as timeline from "../src/utils/chatTimeline";
import { restorePage } from "../src/utils/chatPage";

const SAMPLE: ChatSnapshot = {
  ok: true,
  session: "s_demo",
  displayName: "demo-session",
  agent: "claude",
  model: "claude-opus-4-6",
  phase: "done",
  rev: "1:100:200",
  transcriptFound: true,
  totalItems: 6,
  hasMore: false,
  pendingAsk: null,
  items: [
    { id: "u1", kind: "user", at: 1735344000000, text: "Check why tests fail", origin: "you" },
    { id: "th1", kind: "thinking", at: 1735344001000, text: "Inspecting app.js first.", durationMs: 1200 },
    { id: "t1", kind: "tool", at: 1735344002000, name: "Read", category: "read", label: "Read src/app.js", status: "done", output: "const x = 1;" },
    { id: "th2", kind: "thinking", at: 1735344002500, text: "Now patching x to 2.", durationMs: 400 },
    { id: "t2", kind: "tool", at: 1735344003000, name: "Edit", category: "edit", label: "Edit src/app.js", status: "done", diff: { path: "src/app.js", patch: "--- src/app.js\n+++ src/app.js\n- const x = 1;\n+ const x = 2;" } },
    { id: "a1", kind: "assistant", at: 1735344004000, markdown: "Fixed `src/app.js` and verified tests.", views: [{ session: "s_demo", name: "report.md", href: "/view/s_demo/report.md/inline" }] }
  ]
};

beforeEach(() => sessionStorage.clear());

describe("ChatView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("folds consecutive thoughts and tools into one single row when settled, and expands on click", () => {
    const onOpenView = vi.fn();
    const { container } = render(
      <ChatView
        session="s_demo"
        sessionLabel="demo-session"
        placement="tab"
        initial={SAMPLE}
        onClose={() => {}}
        onOpenTerminal={() => {}}
        onOpenView={onOpenView}
      />
    );

    expect(screen.getByText("Check why tests fail")).toBeInTheDocument();
    expect(container.querySelector("header")).toHaveTextContent("Claude");
    expect(container.querySelector(".chat-msg.assistant")).toHaveTextContent("Claude");

    // All 4 intermediate items (2 thoughts + 2 tools) fold into one line
    // that the answer's own heading opens.
    expect(container.querySelector(".chat-activity-row")).toBeNull();
    const worked = container.querySelectorAll(".chat-msg.assistant > .chat-msg-meta > .chat-worked");
    expect(worked).toHaveLength(1);
    expect(worked[0]).toHaveAttribute("aria-expanded", "false");
    expect(worked[0].textContent).toBe("worked 3s");
    expect(screen.queryByText("Inspecting app.js first.")).not.toBeInTheDocument();

    // Clicking the single row expands the full trail (tools + inline diffs + expandable thoughts)
    fireEvent.click(worked[0]);
    expect(worked[0]).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".chat-work")).toHaveTextContent("Thought ×2 · 1.6s · Read 1 · Edited 1");
    expect(screen.getByText("Edit src/app.js")).toBeInTheDocument();
    expect(screen.getByText("+ const x = 2;")).toBeInTheDocument();

    // Assistant reply & view button
    expect(screen.getByText(/and verified tests\./)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Open view: report\.md/));
    expect(onOpenView).toHaveBeenCalledWith("s_demo", "report.md");
  });

  it("copies the original Markdown and reports clipboard failures", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      render(<ChatView session="s_demo" sessionLabel="demo-session" placement="sheet" initial={SAMPLE}
                       onClose={() => {}} onOpenTerminal={() => {}} />);
      const copy = screen.getByRole("button", { name: "Copy reply" });
      fireEvent.click(copy);
      expect(await screen.findByText("Copied")).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith("Fixed `src/app.js` and verified tests.");
      fireEvent.click(copy);
      expect(await screen.findByText("Copy failed")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows decoded commands as literal code and copies the command with its original line breaks", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const command = "python3 - <<'PY'\nprint(\"[Docs](https://example.org)\")\nPY\ngrep 'x\\|y' file";
    const initial: ChatSnapshot = { ...SAMPLE, items: [
      { id: "c", kind: "tool", name: "run_command", category: "exec", label: "Check files", at: 0,
        status: "done", input: { CommandLine: JSON.stringify(command), cwd: "src" } },
      { id: "r", kind: "assistant", at: 0, markdown: "Example " + JSON.stringify(command).slice(0, -1) + "”" }
    ] };
    const chat = (size: number) => <ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      fontSize={size} onClose={() => {}} onOpenTerminal={() => {}} />;
    const { container, rerender } = render(chat(13));
    expect(container.querySelector<HTMLElement>(".chat-view")?.style.getPropertyValue("--chat-size")).toBe("13px");
    const draft = screen.getByRole("textbox", { name: "Message demo" });
    fireEvent.change(draft, { target: { value: "Later" } });
    rerender(chat(18));
    expect(draft).toHaveValue("Later");
    expect(container.querySelector<HTMLElement>(".chat-view")?.style.getPropertyValue("--chat-size")).toBe("18px");
    fireEvent.click(screen.getByRole("button", { name: "work details" }));
    const codes = container.querySelectorAll("pre code");
    expect(codes.length).toBe(2);
    for (const code of codes) expect(code.textContent).toBe(command);
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Copy code" })[0]);
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith(command);
  });

  it("shows failures, write-only inputs and missing previews in an opened work trail", () => {
    const tool = { kind: "tool", name: "apply_patch", at: 0, category: "edit", status: "done" } as const;
    const initial: ChatSnapshot = { ...SAMPLE, items: [
      { ...tool, id: "a", label: "Edit a.ts", diff: { path: "a.ts", patch: "@@ -1 +1 @@\n-old\n+new" } },
      { ...tool, id: "b", label: "Edit b.ts", status: "error", output: "Missing file" },
      { ...tool, id: "c", label: "Edit c.ts", diff: { path: "c.ts", patch: "" } },
      { ...tool, id: "d", label: "Write d.ts", name: "write_file", input: { Content: "new file contents" } }
    ] };
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    // A failed step is ordinary work: said once the trail is open, not before.
    expect(document.body).not.toHaveTextContent(/failed/i);
    fireEvent.click(screen.getByRole("button", { name: "Work details" }));
    expect(document.body).toHaveTextContent("1 failed");
    expect(screen.getByText("+new")).toBeInTheDocument();
    for (const name of [/Edit b\.ts/, /Edit c\.ts/, /Write d\.ts/]) fireEvent.click(screen.getByRole("button", { name }));
    expect(screen.getByText("Missing file")).toBeInTheDocument();
    expect(screen.getByText("new file contents")).toBeInTheDocument();
    expect(screen.getByText("No diff was recorded for this edit.")).toBeInTheDocument();
  });

  it("names who a queued message is from, and leaves the reader's own unmarked", () => {
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" onClose={() => {}} onOpenTerminal={() => {}}
      initial={{ ...SAMPLE, phase: "working", queued: [
        { id: "q1", from: "Release notes", message: "The draft is ready", createdAt: 1 },
        { id: "q2", from: "you", message: "Then send it", createdAt: 2 }] }} />);
    const rows = document.querySelectorAll(".chat-queue-row");
    expect(rows[0]).toHaveTextContent("From Release notesThe draft is ready");
    expect(rows[1]).not.toHaveTextContent("From");
    fireEvent.click(screen.getByRole("button", { name: /2 queued/ }));
    expect(screen.getByText("Release notes: The draft is ready")).toBeInTheDocument();
  });

  it("offers a retry if an older page failed", async () => {
    const initial = { ...SAMPLE, items: SAMPLE.items.slice(-1), hasMore: true, older: "p0" };
    let page = 0;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: ++page > 1, json: async () => ({ items: [SAMPLE.items[0]] }) })));
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    fireEvent.click(await screen.findByRole("button", { name: /Retry/ }));
    await screen.findByText("Check why tests fail");
  });

  it("keeps loading earlier messages at the top until a screenful waits above, with no click", async () => {
    const initial = { ...SAMPLE, items: SAMPLE.items.slice(-1), hasMore: true, older: "p0" };
    let height = 400;
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const before = new URL(url, "http://x").searchParams.get("before");
      if (!before) return { ok: true, json: async () => ({ unchanged: true }) };
      asked.push(before);
      // The first two pages fold to nothing; the third fills the screen.
      if (asked.length === 3) { height = 2000; feed.scrollTop = 1600; }
      return { ok: true, json: async () => ({ items: [], older: `p${asked.length}` }) };
    }));
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    const feed = screen.getByRole("region", { name: "Conversation" });
    Object.defineProperties(feed, { scrollHeight: { get: () => height }, clientHeight: { value: 300 } });
    expect(asked).toEqual([]);
    feed.scrollTop = 0;
    fireEvent.scroll(feed);
    fireEvent.wheel(feed, { deltaY: -20 });
    await waitFor(() => expect(asked).toEqual(["p0", "p1", "p2"]));
    await new Promise((r) => setTimeout(r, 50));
    expect(asked.length).toBe(3);
  });

  it("sums up an answer's edits, stars it into Chapters, and counts it as read after a moment", async () => {
    const edit = (id: string, path: string, patch: string) => ({ id, kind: "tool" as const, at: 2, name: "edit", category: "edit" as const, label: "Edit " + path, status: "done" as const, diff: { path, patch } });
    const posts: { url: string; body: { on?: boolean; item?: { text: string } } }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push({ url, body: JSON.parse(String(init.body)) });
      return { ok: true, json: async () => ({ unchanged: true }) };
    }));
    const onRead = vi.fn(), onNext = vi.fn();
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" onClose={() => {}} onOpenTerminal={() => {}} onRead={onRead} needYou={2} onNextNeedingYou={onNext}
      initial={{ ...SAMPLE, items: [{ id: "u", kind: "user", at: 1, text: "Fix it", origin: "you" },
        edit("e1", "src/a.ts", "@@ -1 +1,2 @@\n-old\n+new\n+more"), edit("e2", "src/a.ts", "@@ -9 +9 @@\n-x\n+y"), edit("e3", "src/b.ts", "+z"),
        { id: "r", kind: "assistant", at: 3, markdown: "**Fixed** the axis.", pos: 40 }] }} />);
    const line = screen.getByRole("button", { name: /2 files changed/ });
    expect(line).toHaveTextContent("+4 −2");
    expect(document.querySelector(".chat-changes .chat-diff")).toBeNull();
    fireEvent.click(line);
    expect(document.querySelectorAll(".chat-changes .chat-diff").length).toBe(3);
    fireEvent.click(screen.getByRole("button", { name: "Star" }));
    expect(posts.find((p) => p.url === "/api/sessions/star")?.body).toMatchObject({ on: true, item: { id: "r", text: "Fixed the axis.", pos: 40 } });
    fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
    expect(screen.getByRole("group", { name: "Starred" })).toHaveTextContent("Fixed the axis.");
    fireEvent.click(screen.getByRole("button", { name: /^Next/ }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onRead).not.toHaveBeenCalled();
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1), { timeout: 4000 });
  });

  it("does not count an answer as read until it has been in view", () => {
    vi.useFakeTimers();
    try {
      const onRead = vi.fn();
      render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" onClose={() => {}} onOpenTerminal={() => {}} onRead={onRead}
        initial={{ ...SAMPLE, items: [{ id: "u", kind: "user", at: 1, text: "Hi", origin: "you" }, { id: "r", kind: "assistant", at: 3, markdown: "Done." }] }} />);
      const row = document.querySelector<HTMLElement>('[data-chat-id="r"]')!;
      const feed = document.querySelector<HTMLElement>(".chat-feed")!;
      const below = vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 900, 100, 50));
      vi.advanceTimersByTime(10000);
      expect(onRead).not.toHaveBeenCalled();
      below.mockRestore();
      fireEvent.scroll(feed);
      vi.advanceTimersByTime(3100);
      expect(onRead).toHaveBeenCalledTimes(1);
      fireEvent.scroll(feed);
      vi.advanceTimersByTime(5000);
      expect(onRead).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("answers the question on the agent's screen, one step at a time, without the terminal", async () => {
    const dialog = { sig: "s1", question: "Which extras?", detail: "", multi: true, more: true,
      options: [{ n: 1, label: "Legend", note: "Names the series", checked: false }, { n: 2, label: "Grid", checked: false }] };
    const last = { sig: "s2", question: "", detail: "Extras:  Legend", multi: false, more: true,
      options: [{ n: 1, label: "Submit answers" }, { n: 2, label: "Cancel" }] };
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/sessions/answer") return { ok: true, json: async () => ({ unchanged: true }) };
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      return { ok: true, json: async () => ({ ok: true, dialog: body.op === "next" ? last : body.sig === "s2" ? null
        : { ...dialog, options: [{ ...dialog.options[0], checked: true }, dialog.options[1]] } }) };
    }));
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" onClose={() => {}} onOpenTerminal={() => {}}
      initial={{ ...SAMPLE, pendingAsk: { type: "question", reason: "Which extras?", at: 1, dialog } }} />);
    const settle = () => new Promise((r) => setTimeout(r, 380));
    // A press the moment it appears was meant for something else.
    fireEvent.click(screen.getByRole("checkbox", { name: /Legend/ }));
    expect(sent).toEqual([]);
    await settle();
    fireEvent.click(screen.getByRole("checkbox", { name: /Legend/ }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /Legend/ })).toBeChecked());
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const submit = await screen.findByRole("button", { name: /Submit answers/ });
    await settle();
    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Submit answers/ })).toBeNull());
    expect(sent).toEqual([{ name: "s_demo", sig: "s1", op: "choose", n: 1 }, { name: "s_demo", sig: "s1", op: "next" }, { name: "s_demo", sig: "s2", op: "choose", n: 1 }]);
  });

  it("finds words far behind what is loaded, opens that part, and Latest returns to the live end", async () => {
    const msg = (id: string, text: string) => ({ id, kind: "assistant" as const, at: 1, markdown: text });
    const live = { ...SAMPLE, items: [msg("now", "The live end")], hasMore: true, older: "f:900:0" };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const q = new URL(url, "http://x").searchParams;
      const json = q.has("find") ? { hits: [{ id: "old", kind: "assistant", at: 1, before: "The ", match: "blue heron", after: " plan", cursor: "f:100:0" }], more: false }
        : q.has("before") ? { items: [msg("older", "Before it"), msg("old", "The blue heron plan")], older: "f:50:0" }
        : q.has("after") ? { items: [msg("next", "After it")], later: "f:200" }
        : q.has("rev") ? { unchanged: true } : live;
      return { ok: true, json: async () => json };
    }));
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={live} onClose={() => {}} onOpenTerminal={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Find in chat" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Blue heron" } });
    fireEvent.click(await screen.findByRole("option", { name: /blue heron/ }));
    await screen.findByText("After it");
    expect(screen.getByText("The blue heron plan")).toBeInTheDocument();
    expect(screen.queryByText("The live end")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    await screen.findByText("The live end");
    expect(screen.queryByText("After it")).toBeNull();
  });

  it("pages back from the end again when the conversation's file was replaced", async () => {
    const initial = { ...SAMPLE, items: SAMPLE.items.slice(-1), hasMore: true, older: "old:1" };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const before = new URL(url, "http://x").searchParams.get("before");
      if (before === "old:1") return { ok: false, status: 409, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => before ? { items: [SAMPLE.items[0]], older: null }
        : { ...initial, older: "new:1" } };
    }));
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Load earlier messages" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    await screen.findByText("Check why tests fail");
    expect(screen.queryByRole("button", { name: /earlier messages/ })).toBeNull();
  });

  it("reuses an exact page, refreshes changed tools and rejects an invalid overlap", () => {
    const prior = { ...SAMPLE, page: "first" };
    const next = { ...SAMPLE, rev: "next", page: "second", items: [], shared: { start: 0, count: 6 } };
    expect(restorePage(next, prior)?.items).toBe(prior.items);
    expect(restorePage(next, null)).toBeNull();
    expect(restorePage(next, { ...prior, session: "another" })).toBeNull();
    expect(restorePage({ ...next, shared: { start: 1, count: 6 } }, prior)).toBeNull();
    const changed = structuredClone(SAMPLE);
    const tool = changed.items[2];
    if (tool.kind !== "tool") throw new Error();
    tool.status = "error";
    tool.output = "File missing";
    const restored = restorePage(changed, prior)!;
    expect(restored.items[0]).toBe(prior.items[0]);
    expect(restored.items[2]).toEqual(tool);
    expect(restored.items[2]).not.toBe(prior.items[2]);
  });

  it("applies a sliding live page to its own rows while preserving earlier history and the draft", async () => {
    const base = { ...SAMPLE, page: "base", hasMore: true, older: "back", items: [SAMPLE.items[0], SAMPLE.items[5]] };
    let advance = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const { pathname, searchParams: q } = new URL(url, "http://x");
      if (pathname !== "/api/sessions/chat") return { ok: true, json: async () => ({}) };
      const data = q.has("before") ? { items: [{ ...SAMPLE.items[0], id: "old", text: "Earlier question" }] }
        : !q.has("rev") ? base
        : advance && q.get("reuse") === "base" ? { ...base, page: "next", rev: "more", shared: { start: 1, count: 1 },
          items: [{ ...SAMPLE.items[0], id: "next", text: "Newest question" }] }
        : { unchanged: true, rev: q.get("rev") };
      return { ok: true, json: async () => data };
    }));
    const { container } = render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" pollMs={30}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load earlier messages" }));
    await screen.findByText("Earlier question");
    const draft = screen.getByRole("textbox", { name: "Message demo" });
    fireEvent.change(draft, { target: { value: "Still typing" } });
    advance = true;
    await screen.findByText("Newest question");
    expect([...container.querySelectorAll(".chat-feed [data-chat-id]")].map((el) => el.getAttribute("data-chat-id")))
      .toEqual(["old", "u1", "a1", "next"]);
    expect(draft).toHaveValue("Still typing");
  });

  it("keeps the current view handler when the parent refreshes without rebuilding the agent pane", () => {
    const old = vi.fn(), fresh = vi.fn();
    const initial = { ...SAMPLE, items: [{ id: "check", kind: "user" as const, at: 1, text: "Check", origin: "checkback" as const }, SAMPLE.items[5]] };
    const chat = (onOpenView: () => void) => <ChatView session="s_demo" sessionLabel="demo" placement="tab"
      initial={initial} onClose={() => {}} onOpenTerminal={() => {}} onOpenView={onOpenView} />;
    const { container, rerender } = render(chat(old));
    fireEvent.click(screen.getByRole("radio", { name: "Side by side" }));
    const prompts = vi.spyOn(timeline, "promptParts");
    try {
      rerender(chat(fresh));
      fireEvent.change(screen.getByRole("textbox", { name: "Message demo" }), { target: { value: "Draft" } });
      expect(prompts).not.toHaveBeenCalled();
      fireEvent.click(container.querySelector(".chat-pane .chat-view-chip")!);
      expect(fresh).toHaveBeenCalledWith("s_demo", "report.md");
      expect(old).not.toHaveBeenCalled();
    } finally { prompts.mockRestore(); }
  });

  it("tracks the prompt above the reader without measuring every later message on scroll", () => {
    const items = Array.from({ length: 128 }, (_, i) => ({ id: "p" + i, kind: "user" as const, at: 1, text: "Prompt " + i }));
    const { container } = render(<ChatView session="s_demo" sessionLabel="demo" placement="tab"
      initial={{ ...SAMPLE, items }} onClose={() => {}} onOpenTerminal={() => {}} />);
    const feed = container.querySelector(".chat-feed")!;
    Object.defineProperties(feed, { scrollHeight: { value: 12800 }, clientHeight: { value: 400 } });
    const rows = [...feed.querySelectorAll(".origin-you")];
    let probes = 0, gap = 0;
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => {
        probes++;
        return new DOMRect(0, i * 100 + gap - feed.scrollTop, 100, 40);
      };
    });
    feed.scrollTop = 360;
    fireEvent.scroll(feed);
    expect(container.querySelector(".chat-question")).toHaveTextContent("Prompt 3");
    probes = 0;
    gap = 100; // content above changed height
    fireEvent.scroll(feed);
    expect(container.querySelector(".chat-question")).toHaveTextContent("Prompt 2");
    expect(probes).toBeLessThan(32);
    fireEvent.click(container.querySelector(".chat-question")!);
    expect(feed.scrollTop).toBe(286);
  });

  it("stays paused a few pixels above the bottom as replies arrive and resumes on request", async () => {
    let data = SAMPLE;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => data })));
    render(<ChatView session="s_demo" sessionLabel="demo-session" placement="side" pollMs={30}
                     onClose={() => {}} onOpenTerminal={() => {}} />);
    await screen.findByText("Check why tests fail");
    const feed = screen.getByRole("region", { name: "Conversation" });
    Object.defineProperties(feed, { scrollHeight: { value: 800 }, clientHeight: { value: 300 } });
    feed.scrollTop = 480;
    fireEvent.scroll(feed);
    expect(screen.getByText("Latest")).toBeInTheDocument();

    data = { ...SAMPLE, rev: "next", items: [...SAMPLE.items,
      { id: "a2", kind: "assistant", at: 1735344014000, markdown: "Tests passed." }] };
    await screen.findByText("New activity");
    expect(feed.scrollTop).toBe(480);
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    expect(feed.scrollTop).toBe(feed.scrollHeight);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).not.toBeInTheDocument();
  });

  it("keeps a phone draft across filter changes and labels the session that will receive it", () => {
    const onOpenTerminal = vi.fn();
    render(<ChatView session="s_demo" sessionLabel="demo-session" placement="sheet" initial={SAMPLE}
                     onClose={() => {}} onOpenTerminal={onOpenTerminal} />);
    const input = screen.getByRole("textbox", { name: "Message demo-session" });
    fireEvent.change(input, { target: { value: "One more question" } });
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(input).toHaveValue("One more question");
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it("starts folded, streams on request and folds again when finished", async () => {
    const live1: ChatSnapshot = {
      ...SAMPLE,
      phase: "working",
      rev: "1:100:10",
      items: [
        { id: "u1", kind: "user", at: 1735344000000, text: "Explain the bug", origin: "you" },
        { id: "th1", kind: "thinking", at: 1735344001000, text: "Step 1: checking state machine." }
      ]
    };
    const live2: ChatSnapshot = {
      ...live1,
      rev: "1:100:20",
      items: [
        ...live1.items,
        { id: "th2", kind: "thinking", at: 1735344002000, text: "Step 2: found race condition." }
      ]
    };
    const settled: ChatSnapshot = {
      ...live2,
      phase: "done",
      rev: "1:100:30",
      items: [
        ...live2.items,
        { id: "a1", kind: "assistant", at: 1735344003000, markdown: "Found a race condition in the state machine." }
      ]
    };

    // A poll can happen between any two assertions on a busy machine.
    let data = live1;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => data })));

    const { container } = render(
      <ChatView
        session="s_demo"
        sessionLabel="demo-session"
        placement="tab"
        pollMs={30}
        onClose={() => {}}
        onOpenTerminal={() => {}}
      />
    );

    const trail = await screen.findByRole("button", { name: "1 step so far" });
    // The line above the message box says it is working; the trail doesn't repeat it.
    expect(screen.queryByText(/^Working/)).toBeNull();
    expect(container.querySelectorAll(".chat-now")).toHaveLength(1);
    expect(trail).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/checking state machine/)).toBeNull();
    fireEvent.click(trail);
    await waitFor(() => {
      expect(screen.getByText(/Step 1: checking state machine\./)).toBeInTheDocument();
    });
    expect(container.querySelector(".chat-activity-row")).toHaveAttribute("aria-expanded", "true");

    // Incremental growth: second thinking chunk appends into the same live box
    data = live2;
    await waitFor(() => {
      expect(screen.getByText(/Step 2: found race condition\./)).toBeInTheDocument();
    });
    expect(container.querySelectorAll(".chat-activity-row")).toHaveLength(1);

    // Once finished: auto-collapses to ONE single row (full thought body hidden behind the 1-line summary)
    data = settled;
    await waitFor(() => {
      expect(screen.getByText("Found a race condition in the state machine.")).toBeInTheDocument();
    });
    const row = container.querySelector(".chat-worked");
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row?.textContent).toBe("worked 2s");
    expect(container.querySelector(".chat-activity-row")).toBeNull();
    expect(container.querySelector(".chat-think-live")).toBeNull();
  });

  it("folds long user messages, shows pending ask banner, and sends a message via /api/sessions/send", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: "sent" })
    });
    vi.stubGlobal("fetch", fetchMock);
    const onOpenTerminal = vi.fn();
    const longPrompt = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}: log output detail`).join("\n");

    render(
      <ChatView
        session="s_demo"
        sessionLabel="demo-session"
        placement="sheet"
        initial={{
          ...SAMPLE,
          items: [{ id: "u_long", kind: "user", at: 1735344000000, text: longPrompt, origin: "you" }],
          pendingAsk: { reason: "Allow running rm -rf?", at: Date.now() }
        }}
        onClose={() => {}}
        onOpenTerminal={onOpenTerminal}
      />
    );

    // Long user message is clamped with Show more / Show less
    const moreBtn = screen.getByRole("button", { name: "Show more" });
    fireEvent.click(moreBtn);
    expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();

    expect(screen.getByText("Question for you")).toBeInTheDocument();
    expect(screen.getByText("Allow running rm -rf?")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Answer in Terminal"));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);

    const input = screen.getByPlaceholderText("Message demo-session…");
    fireEvent.change(input, { target: { value: "Looks great, ship it!" } });
    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByText("Looks great, ship it!")).toBeInTheDocument();
  });

  it("adaptively grows the composer up to its upper bound and enables scrolling past it", () => {
    render(
      <ChatView
        session="s_demo"
        sessionLabel="demo-session"
        placement="tab"
        initial={SAMPLE}
        onClose={() => {}}
        onOpenTerminal={() => {}}
      />
    );

    const ta = screen.getByPlaceholderText("Message demo-session…") as HTMLTextAreaElement;
    let fakeScrollHeight = 84;
    Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => fakeScrollHeight });

    // Below cap: grows to exact content height without a scrollbar
    fireEvent.change(ta, { target: { value: "line 1\nline 2\nline 3" } });
    expect(ta.style.height).toBe("84px");
    expect(ta.style.overflowY).toBe("hidden");

    // Above cap: clamps at upper bound (200px or 32% viewport) and switches to scroll
    fakeScrollHeight = 420;
    fireEvent.change(ta, { target: { value: "line\n".repeat(25) } });
    expect(parseInt(ta.style.height, 10)).toBeLessThanOrEqual(200);
    expect(ta.style.overflowY).toBe("auto");

    // Clearing shrinks back to 1 row without scrollbar
    fakeScrollHeight = 28;
    fireEvent.change(ta, { target: { value: "" } });
    expect(ta.style.height).toBe("28px");
    expect(ta.style.overflowY).toBe("hidden");
  });

  it("matches CLI typing while working/queued: Tab holds, Enter is the agent’s own, and queue strip shows pending items", async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}"));
      return Promise.resolve({
        ok: true,
        json: async () => ({ status: body.mode === "queue" ? "queued" : "sent", id: "q_new" })
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onQueueOp = vi.fn();

    render(
      <ChatView
        session="s_demo"
        sessionLabel="demo-session"
        placement="tab"
        initial={{
          ...SAMPLE,
          phase: "working",
          queued: [{ id: "q_1", from: "you", message: "Run benchmarks after" }]
        }}
        onQueueOp={onQueueOp}
        onClose={() => {}}
        onOpenTerminal={() => {}}
      />
    );

    // What Enter does in Claude's own terminal comes first
    expect(screen.getAllByRole("radio", { checked: true }).map((r) => r.textContent)).toContain("Next step");

    // Existing queued message is visible in the compact queue tray (not faked as a sent bubble)
    expect(screen.getByText("1 queued")).toBeInTheDocument();
    expect(screen.getByText("Run benchmarks after")).toBeInTheDocument();

    // Typing while working/queued: bare Tab queues (mode="queue"), matching CLI Tab-to-queue
    const ta = screen.getByPlaceholderText(/Message demo-session…/) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "Also check memory usage" } });
    fireEvent.keyDown(ta, { key: "Tab" });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ internalName: "s_demo", text: "Also check memory usage", from: "you", mode: "queue", agentOnly: true })
        })
      );
    });
    expect(screen.getByText("Also check memory usage")).toBeInTheDocument();
    expect(screen.getByText("2 queued")).toBeInTheDocument();

    // Typing while queued is never locked: Enter is Claude's own Enter
    fireEvent.change(ta, { target: { value: "Stop and pivot to X" } });
    fireEvent.keyDown(ta, { key: "Enter" });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ internalName: "s_demo", text: "Stop and pivot to X", from: "you", mode: "enter", agentOnly: true })
        })
      );
    });

    // ⌘Enter reaches it right away
    fireEvent.change(ta, { target: { value: "Stop now" } });
    fireEvent.keyDown(ta, { key: "Enter", metaKey: true });
    await waitFor(() => expect(JSON.parse(String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1].body)))
      .toMatchObject({ text: "Stop now", mode: "now" }));

    // Choosing "When done" makes Enter hold it as well
    fireEvent.click(screen.getByRole("radio", { name: "When done" }));
    fireEvent.change(ta, { target: { value: "Queued via selector" } });
    fireEvent.keyDown(ta, { key: "Enter" });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ internalName: "s_demo", text: "Queued via selector", from: "you", mode: "queue", agentOnly: true })
        })
      );
    });

    // Queue actions ("Send now") route directly through hop's queue ops
    fireEvent.click(screen.getAllByRole("button", { name: "Send now" })[0]);
    expect(onQueueOp).toHaveBeenCalledWith("now", "q_1", undefined);
  });
});

describe("Sending", () => {
  const working = (over: Partial<ChatSnapshot> = {}) => render(
    <ChatView session="s_demo" sessionLabel="demo" placement="tab" onClose={() => {}} onOpenTerminal={() => {}}
              initial={{ ...SAMPLE, phase: "working", ...over }} />);
  const choices = () => screen.getAllByRole("radio").map((r) => r.textContent).filter((t) => /now|step|done/i.test(t || ""));

  it("starts from what Enter does in each agent", () => {
    for (const [agent, onEnter, want] of [
      ["codex", "now", ["Now", "When done"]],
      ["claude", "queue", ["Next step", "Now", "When done"]],
      ["antigravity", "queue", ["When done", "Now"]],
      ["antigravity", "now", ["Now", "When done"]]
    ] as const) {
      const { unmount } = working({ agent, onEnter });
      expect(choices()).toEqual(want);
      expect(screen.getByRole("radio", { name: want[0] })).toHaveAttribute("aria-checked", "true");
      unmount();
    }
  });

  it("sends Claude's own queue now", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: "sent" }) });
    vi.stubGlobal("fetch", fetchMock);
    working({ waiting: [{ at: 1, text: "Also check the pond", from: "you" }, { at: 2, text: "Batch 4 is up", from: "planner" }] });
    expect(screen.getByText("Also check the pond")).toBeInTheDocument();
    expect(screen.getByText("From planner")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send all now" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/sessions/send-queued",
      expect.objectContaining({ body: JSON.stringify({ name: "s_demo" }) })));
  });

  it("shows a message once while it waits in Claude's own queue", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: "sent" }) });
    vi.stubGlobal("fetch", fetchMock);
    working({ waiting: [{ at: 1, text: "Also check the pond", from: "you" }] });
    const box = screen.getByRole("textbox", { name: "Message demo" });
    const send = async (text: string) => {
      fetchMock.mockClear();
      fireEvent.change(box, { target: { value: text } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/sessions/send", expect.anything()));
    };
    await send("Also check the pond");
    await send("And the shed");
    // The one Claude does not hold yet is in the conversation at once.
    expect(await screen.findByText("And the shed", { selector: ".chat-feed *" })).toBeInTheDocument();
    expect(screen.getAllByText("Also check the pond")).toHaveLength(1);
    expect(screen.getByText("Read at the next step")).toBeInTheDocument();
  });

  it("takes a pasted picture, sends its path and shows it again", async () => {
    const path = "/home/me/.hop2/uploads/s_demo/image.png";
    const fetchMock = vi.fn().mockImplementation((url: string) => Promise.resolve({
      ok: true, json: async () => url.startsWith("/api/sessions/upload") ? { ok: true, path } : { status: "sent" }
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" onClose={() => {}} onOpenTerminal={() => {}} initial={SAMPLE} />);
    const box = screen.getByRole("textbox", { name: "Message demo" });
    const file = new File(["x"], "image.png", { type: "image/png" });
    fireEvent.paste(box, { clipboardData: { getData: () => "", files: [file], items: [] } });
    const src = "/api/sessions/upload?name=s_demo&file=image.png";
    await waitFor(() => expect(screen.getByAltText("image.png")).toHaveAttribute("src", src));
    fireEvent.change(box, { target: { value: "What is this?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/sessions/send", expect.objectContaining({
      body: JSON.stringify({ internalName: "s_demo", text: `What is this?\nAttached image: ${path}`, from: "you", agentOnly: true })
    })));
    // In the thread: the picture, not its path. Nothing left in the box.
    expect(screen.getAllByAltText("image.png")).toHaveLength(1);
    expect(screen.queryByText(/Attached image/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove image.png" })).toBeNull();
  });

  it("leaves copied text with a picture in it as text", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<ChatView session="s_demo2" sessionLabel="demo" placement="tab" onClose={() => {}} onOpenTerminal={() => {}} initial={SAMPLE} />);
    fireEvent.paste(screen.getByRole("textbox", { name: "Message demo" }),
      { clipboardData: { getData: () => "a table", files: [new File(["x"], "t.png", { type: "image/png" })], items: [] } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Reading a conversation", () => {
  const conversation: ChatSnapshot = {
    ...SAMPLE, agent: "codex", totalItems: 9,
    items: [
      { id: "u", kind: "user", at: 0, text: "Compare startup times", origin: "you" },
      { id: "a", kind: "assistant", at: 0, markdown: "Checking **cold** starts.", progress: true },
      { id: "t", kind: "tool", at: 0, name: "Run", label: "Run first build", status: "error", output: "Try again" },
      { id: "b", kind: "assistant", at: 0, markdown: "Retrying with the cache.", progress: true,
        views: [{ session: "demo", name: "run.html", href: "/view/demo/run.html/inline" }] },
      { id: "t2", kind: "tool", at: 0, name: "Run", label: "Run next build", status: "done" },
      { id: "c", kind: "assistant", at: 0, markdown: "A separate result." },
      { id: "d", kind: "assistant", at: 0, markdown: "Faster.\n\n| Build | Peak time |\n| --- | ---: |\n| `New` | **14 ms** |" },
      { id: "v", kind: "user", at: 0, text: "Report progress", origin: "agent", by: "Reviewer" },
      { id: "e", kind: "assistant", at: 0, markdown: "Validating the fix.", progress: true }
    ]
  };
  const show = (initial = conversation, readFrom?: string) =>
    render(<ChatView session="demo" sessionLabel="Review" placement="tab" initial={initial}
                     onClose={() => {}} onOpenTerminal={() => {}} readFrom={readFrom} />);
  const find = () => fireEvent.click(screen.getByRole("button", { name: "Find in chat" }));

  it("keeps the latest update and all unmarked replies, folds earlier updates and failures with the work and keeps views visible", () => {
    show();
    const trail = screen.getByRole("button", { name: "work details" });
    expect(trail).not.toHaveTextContent(/updates|steps/);
    expect(screen.getByText("run.html")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Agent chat/ }));
    expect(screen.getByText("Validating the fix.")).toBeVisible();
    expect(screen.getByText("A separate result.")).toBeVisible();
    expect(screen.queryByText("Retrying with the cache.")).toBeNull();
    fireEvent.click(trail);
    const work = trail.closest("article")!.querySelector(".chat-work");
    expect(work).toHaveTextContent("2 updates, 2 steps");
    expect(work).toHaveTextContent("1 failed");
    expect(screen.getByText("Retrying with the cache.")).toBeVisible();
    expect(screen.getByText("Run first build")).toBeVisible();
  });

  it("names the time only where the conversation jumps", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 10, 15, 0) });
    try {
      const day = (d: number, h: number, m = 0) => new Date(2026, 5, d, h, m).getTime();
      const you = (id: string, at: number) => ({ id, kind: "user", at, text: id }) as const;
      const { container } = show({ ...conversation, items: [
        you("first", day(8, 9)), { id: "a1", kind: "assistant", at: day(8, 9, 5), markdown: "One." },
        you("soon", day(8, 9, 30)), you("yesterday", day(9, 23, 50)), you("past midnight", day(10, 0, 10)),
        you("later", day(10, 14)), { id: "a2", kind: "assistant", at: day(10, 14, 40), markdown: "Two." }, you("undated", 0), you("again", day(10, 14, 59))
      ] });
      const named = [...container.querySelectorAll(".chat-when")].map((el) =>
        el.textContent!.replace(/, \d+:.*/, "") + " > " + el.nextElementSibling!.querySelector(".chat-user-text")!.textContent);
      expect(named).toEqual(["Jun 8 > first", "Yesterday > yesterday", "Today > past midnight", "Today > later"]);
      const row = container.querySelector('[data-chat-id="soon"]')!;
      fireEvent.click(row.querySelector(".chat-user-text")!);
      expect(row).toHaveAttribute("data-tapped");
      fireEvent.click(screen.getByText("Two."));
      expect(row).not.toHaveAttribute("data-tapped");
    } finally { vi.useRealTimers(); }
  });

  it("marks my messages, stars and the open question along the edge, and goes there", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const at: Record<string, number> = { u: 100, c: 700, w: 1500 };
      const feed = this.closest(".chat-feed");
      return new DOMRect(0, feed && feed !== this ? (at[this.getAttribute("data-chat-id") ?? ""] ?? 1800) - feed.scrollTop : 0, 100, 20);
    });
    try {
      const { container } = show({ ...conversation, stars: [{ id: "c", kind: "assistant", at: 0, text: "A separate result." }], items: [
        ...conversation.items.slice(0, 6), { id: "w", kind: "user", at: 0, text: "Which next?" },
        { id: "z", kind: "assistant", at: 0, markdown: "Two are left.\n\nShall I run both?" }] });
      const marks = () => [...container.querySelectorAll<HTMLElement>(".chat-marks button")];
      await waitFor(() => expect(marks()).toHaveLength(4));
      expect(marks().map((m) => [m.className, m.textContent, m.style.top])).toEqual([
        ["you", "Compare startup times", "5%"], ["star", "StarredA separate result.", "35%"], ["you", "Which next?", "75%"], ["ask", "Question for youShall I run both?", "90%"]]);
      fireEvent.click(marks()[2]);
      expect(container.querySelector(".chat-feed")!.scrollTop).toBe(1460);
    } finally { vi.restoreAllMocks(); }
  });

  it("uses elapsed time for overlapping tools and excludes the wait for the next prompt", () => {
    const tool = { kind: "tool", name: "Run", label: "Run checks", status: "done" } as const;
    const { container } = show({ ...conversation, items: [
      { ...tool, id: "x", at: 1000, durationMs: 60000 },
      { ...tool, id: "y", at: 11000, durationMs: 55000 },
      { id: "u", at: 700000, kind: "user", text: "Next" },
      { ...tool, id: "z", at: 0, durationMs: 3661000 }
    ] });
    const rows = container.querySelectorAll(".chat-activity-row");
    expect(rows[0].textContent).toBe("Worked for 1m 5s");
    expect(rows[1].textContent).toBe("Worked for 1h 1m 1s");
  });

  it("never folds a last update across another prompt", () => {
    const [prompt, update, , , , , answer, second] = conversation.items;
    show({ ...conversation, items: [prompt, update, second, answer] });
    expect(screen.getByText("cold")).toBeVisible();
    expect(screen.getByText("14 ms")).toBeVisible();
  });

  it("opens at the beginning of a long new reply once, then respects Latest on subsequent polls", async () => {
    let data: ChatSnapshot = { ...SAMPLE, phase: "working", items: [] };
    const poll = vi.fn(async () => ({ ok: true, json: async () => data }));
    vi.stubGlobal("fetch", poll);
    const bounds = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.matches(".chat-msg.assistant") ? new DOMRect(0, -400, 600, 800) : bounds.call(this);
    });
    try {
      render(<ChatView session="demo" sessionLabel="Review" placement="tab" pollMs={40}
                       onClose={() => {}} onOpenTerminal={() => {}} />);
      const feed = screen.getByRole("region", { name: "Conversation" });
      await screen.findByText("Working");
      Object.defineProperties(feed, { scrollHeight: { value: 1300 }, clientHeight: { value: 400 } });
      data = { ...SAMPLE, items: [{ id: "long", kind: "assistant", markdown: "A long report", at: 0 }] };
      const latest = await screen.findByRole("button", { name: "Jump to latest" });
      expect(feed.scrollTop).toBe(1300 - 400 - 14);
      fireEvent.click(latest);
      data = { ...data, rev: "later", model: "next" };
      await screen.findByText("next");
      expect(feed.scrollTop).toBe(feed.scrollHeight);
      expect(screen.queryByText("Latest")).toBeNull();
    } finally {
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("jumps from a draft to a recent prompt or a folded update and leaves the draft intact", () => {
    show();
    const draft = screen.getByRole("textbox", { name: "Message Review" });
    fireEvent.change(draft, { target: { value: "One more thing" } });
    fireEvent.keyDown(draft, { key: "f", metaKey: true });
    const input = screen.getByRole("combobox", { name: "Search messages" });
    expect(input).toHaveFocus();
    const preview = screen.getAllByRole("option");
    expect(preview[0]).toHaveTextContent("From Reviewer");
    expect(preview[1]).toHaveTextContent("Compare startup times");
    expect(preview[1]).toHaveTextContent("Faster.");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(preview[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "Only mine" }));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.change(input, { target: { value: "Validating" } });
    expect(screen.queryByRole("option")).toBeNull();
    fireEvent.change(input, { target: { value: "COLD starts" } });
    expect(screen.getByRole("option").querySelector("mark")).toHaveTextContent("cold starts");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("cold")).toBeVisible();
    expect(screen.getByRole("radio", { name: "My chat" })).toHaveAttribute("aria-checked", "true");
    expect(draft).toHaveValue("One more thing");
  });

  it("expands a long prompt on a search hit and closes with Escape without changing filters", () => {
    show({ ...conversation, items: [{ id: "log", kind: "user", at: 0, text: "lines\n".repeat(20) + "target" }] });
    find();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "target" } });
    fireEvent.click(screen.getByRole("option"));
    expect(screen.getByRole("button", { name: "Show less" })).toBeVisible();
    find();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "no matching word" } });
    expect(screen.getByText("No matches in loaded messages.")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("radio", { name: "My chat" })).toHaveAttribute("aria-checked", "true");
  });

  it("searches read-only conversations without calling the other person's prompts yours", () => {
    show(conversation, "/api/partners/look?what=chat");
    find();
    expect(screen.getAllByRole("option")[1]).toHaveTextContent("User");
    expect(screen.queryByRole("button", { name: "Only mine" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("navigates by rendered headings, skipping code and allowing sections with identical names", () => {
    const markdown = [
      "## Results", "First group", "~~~sh\n# a comment\n~~~", "## Results", "Second group", "### **Follow-up**"
    ].join("\n\n");
    const { container } = show({ ...conversation, items: [{ id: "sections", kind: "assistant", markdown, at: 0 }] });
    const picker = screen.getByRole("combobox", { name: "Jump to section" });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Jump to section", "Start of reply", "Results", "Results", "Follow-up"
    ]);
    const heading = screen.getAllByRole("heading", { name: "Results" })[1];
    const row = container.querySelector<HTMLElement>(".chat-msg.assistant")!;
    heading.scrollIntoView = vi.fn();
    row.scrollIntoView = vi.fn();
    fireEvent.change(picker, { target: { value: "1" } });
    expect(heading.scrollIntoView).toHaveBeenCalled();
    fireEvent.change(picker, { target: { value: "top" } });
    expect(row.scrollIntoView).toHaveBeenCalled();
  });

  it("copies the visible cell values as rows with tabs, leaving full reply Markdown intact", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const reply = conversation.items[6];
      show({ ...conversation, items: [reply] });
      fireEvent.click(screen.getByRole("button", { name: "Copy table" }));
      expect(await screen.findByText("Copied")).toBeVisible();
      expect(writeText).toHaveBeenCalledWith("Build\tPeak time\nNew\t14 ms");
      fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
      expect(writeText).toHaveBeenLastCalledWith(reply.kind === "assistant" && reply.markdown);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("Session modes and reading history", () => {
  const show = (session: string, initial: ChatSnapshot = SAMPLE) =>
    render(<ChatView key={session} session={session} sessionLabel={session} placement="sheet" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
  const box = (session: string) => screen.getByRole("textbox", { name: "Message " + session });

  it("remembers each draft separately and recalls only personal prompts from an empty input", () => {
    const data: ChatSnapshot = { ...SAMPLE, items: [
      ...SAMPLE.items, { id: "auto", at: 0, kind: "user", text: "Scheduled work", origin: "loop" },
      { id: "other", at: 0, kind: "user", text: "Instruction", origin: "agent" }
    ] };
    const first = show("a", data);
    const draft = "  A draft\nsecond line  ";
    fireEvent.change(box("a"), { target: { value: draft } });
    fireEvent.keyDown(box("a"), { key: "ArrowUp" });
    expect(box("a")).toHaveValue(draft);
    first.unmount();
    const second = show("b");
    expect(box("b")).toHaveValue("");
    fireEvent.change(box("b"), { target: { value: "A different note" } });
    second.unmount();
    show("a", data);
    expect(box("a")).toHaveValue(draft);
    fireEvent.change(box("a"), { target: { value: "" } });
    fireEvent.keyDown(box("a"), { key: "ArrowUp" });
    expect(box("a")).toHaveValue("Check why tests fail");
    fireEvent.keyDown(box("a"), { key: "ArrowDown" });
    expect(box("a")).toHaveValue("");
  });

  it("keeps an unconfirmed send through a remount, without overwriting a new draft", async () => {
    let resolve!: (r: unknown) => void;
    const delayed = new Promise((done) => { resolve = done; });
    const send = vi.fn().mockReturnValueOnce(delayed).mockResolvedValueOnce({ ok: true, json: async () => ({ status: "sent" }) });
    vi.stubGlobal("fetch", send);
    try {
      const first = show("a");
      fireEvent.change(box("a"), { target: { value: "Original" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(box("a")).toHaveValue("");
      expect(Object.values(sessionStorage)).toContain("Original");
      first.unmount();
      const second = show("a");
      fireEvent.change(box("a"), { target: { value: "Follow-up" } });
      resolve({ ok: true, json: async () => ({}) });
      await waitFor(() => expect(box("a")).toHaveValue("Original\nFollow-up"));
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(Object.values(sessionStorage)).toHaveLength(0));
      second.unmount();
      show("a");
      expect(box("a")).toHaveValue("");
    } finally { vi.unstubAllGlobals(); }
  });

  it("shows the actual decision with a specific action, and hides a generic stale notification", () => {
    const first = show("demo", { ...SAMPLE, pendingAsk: { type: "permission", at: Date.now(), reason: "Run the test suite?" } });
    expect(screen.getByText("Approval requested")).toBeVisible();
    expect(screen.getByText("Run the test suite?")).toBeVisible();
    expect(screen.getByRole("button", { name: "Review in Terminal" })).toBeVisible();
    first.unmount();
    show("demo", { ...SAMPLE, pendingAsk: { at: 1, reason: "Waiting for input" } });
    expect(screen.queryByText("Waiting for input")).toBeNull();
    expect(screen.queryByText("Answer in Terminal")).toBeNull();
  });

  it("renders check-back labels separately, keeps them searchable, and lists only personal chapters", () => {
    const data: ChatSnapshot = { ...SAMPLE, items: [
      { id: "a", at: 1, kind: "user", text: "First question" },
      { id: "r", at: 2, kind: "assistant", markdown: "First **reply**" },
      { id: "b", at: 3, kind: "user", origin: "agent", text: "[hop check-back] [report-watch] Read the report." },
      { id: "c", at: 4, kind: "user", origin: "loop", text: "[review] Periodic job" },
      { id: "d", at: 5, kind: "user", origin: "you", text: "[Reply on view example] Second question" }
    ] };
    const { container } = show("demo", data);
    fireEvent.click(screen.getByRole("button", { name: /Agent chat/ }));
    expect(screen.getByText("Check-back")).toBeVisible();
    expect(screen.getByText("report-watch")).toHaveClass("chat-prompt-tag");
    expect(screen.getByText("Read the report.")).toBeVisible();
    expect(container.querySelector(".chat-feed")).not.toHaveTextContent("[hop check-back]");
    fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent("First question");
    expect(options[0]).toHaveTextContent("First reply");
    expect(options[1]).toHaveAttribute("aria-current", "location");
    expect(options[1]).toHaveTextContent("[Reply on view example] Second question");
    fireEvent.click(options[0]);
    expect(container.querySelector(".chat-picked")).toHaveTextContent("First question");
    fireEvent.click(screen.getByRole("button", { name: "Find in chat" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "report-watch" } });
    expect(screen.getByRole("option")).toHaveTextContent("Read the report.");
  });

  it("shows agents' messages whole, folds one to a line on request, and marks a question still open", () => {
    const long = "Moved to the wall. ".repeat(30) + "END";
    const { container } = show("demo", { ...SAMPLE, items: [
      { id: "q", at: 1, kind: "user", text: "Check the sensors" },
      { id: "r1", at: 2, kind: "assistant", markdown: "All three work.\n\nKeep the spare?" },
      { id: "m", at: 3, kind: "user", origin: "agent", by: "planner", text: long },
      { id: "p", at: 3, kind: "assistant", progress: true, markdown: "Looking at the wall first." },
      { id: "t", at: 3, kind: "tool", name: "run", label: "Measured the wall", status: "done" },
      { id: "r2", at: 4, kind: "assistant", markdown: "Noted.\n\nThe rest of it." },
      { id: "m2", at: 5, kind: "user", origin: "agent", by: "planner", text: "Thanks" },
      { id: "r3", at: 6, kind: "assistant", markdown: "Closed.\n\nNothing is left." }
    ] });
    expect(container.querySelectorAll(".chat-for-you")).toHaveLength(1);
    expect(screen.getByRole("note", { name: "Question for you" })).toHaveTextContent("Keep the spare?");
    fireEvent.click(screen.getByRole("button", { name: /Agent chat/ }));
    const line = screen.getAllByRole("button", { name: /From planner/ })[0];
    expect(line).toHaveAttribute("aria-expanded", "true");
    for (const mode of ["My chat", "Side by side", "All"]) {
      fireEvent.click(screen.getByRole("radio", { name: mode }));
      expect(container).toHaveTextContent("END");
      expect(container).toHaveTextContent("The rest of it.");
      expect(screen.queryByRole("button", { name: "Show the rest" })).toBeNull();
      if (mode !== "All") expect(screen.getByText("Looking at the wall first.")).toBeVisible();
      expect(container).not.toHaveTextContent("Measured the wall");
    }
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(container).toHaveTextContent("END");
    expect(container).toHaveTextContent("Closed.");
    fireEvent.click(screen.getAllByRole("button", { name: /From planner/ })[0]);
    expect(container).not.toHaveTextContent("END");
  });

  it("renders data as properties and tables, including tools, search previews and queued messages", () => {
    const payload = JSON.stringify({ running_jobs: 12 });
    const reply = JSON.stringify([{ question: "Keep which?", answer: "Both", questionItemId: "private-route" }]);
    const data: ChatSnapshot = { ...SAMPLE, queued: [{ message: payload, id: "preview" }], items: [
      { id: "a", at: 1, kind: "user", text: "<send_user_message_question_reply>\n" + reply + "\n</send_user_message_question_reply>" },
      { id: "t", at: 2, kind: "tool", name: "run", label: "Checked " + payload, input: { source_dir: "src" }, status: "done", output: payload },
      { id: "b", at: 3, kind: "assistant", markdown: "## Results\n\n" + JSON.stringify([{ task: "One" }, { task: "Two" }]) }
    ] };
    const { container } = show("demo", data);
    expect(screen.getByText("Both").tagName).toBe("DD");
    expect(screen.getByRole("table")).toHaveTextContent("TaskOneTwo");
    fireEvent.click(screen.getByRole("button", { name: /^worked / }));
    expect(screen.getByText("Source dir")).toBeVisible();
    expect(screen.getByText("Running jobs")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(screen.getByRole("textbox", { name: "Replace queued message" })).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Find in chat" }));
    expect(screen.getByRole("option")).toHaveTextContent("Keep which?");
    expect(container.textContent).not.toMatch(/private-route|questionItemId|[{}]|send_user_message_question_reply/);
    expect(container.querySelector('[title*="{"]')).toBeNull();
  });
});

describe("when no agent will answer", () => {
  const said = (trouble: unknown) => ({ ok: true, session: "s1", displayName: "s1", agent: "claude", model: null, phase: null, rev: "r1", transcriptFound: true,
    items: [{ kind: "assistant", id: "a1", at: 1, markdown: "Done earlier." }], totalItems: 1, hasMore: false, pendingAsk: null, trouble });
  afterEach(() => vi.unstubAllGlobals());

  it("says the agent has ended, keeps the conversation, and starts it again", async () => {
    let trouble: unknown = { kind: "exited" };
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("/api/sessions/restore")) { calls.push(String(init?.body)); trouble = null; return new Response(JSON.stringify({ skipped: [] })); }
      return new Response(JSON.stringify({ ...said(trouble), rev: trouble ? "r1" : "r2" }));
    }));
    render(<ChatView session="s1" sessionLabel="s1" placement="tab" pollMs={50} onOpenTerminal={() => {}} onClose={() => {}} onOpenView={() => {}} />);
    await screen.findByText(/isn’t running\. Messages wait/);
    expect(screen.getByText("Done earlier.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    await waitFor(() => expect(screen.queryByText(/isn’t running/)).toBeNull());
    expect(JSON.parse(calls[0])).toEqual({ only: ["s1"], includeAgents: true });
  });

  it("says when hop stops answering, keeps what is on screen, and clears it when hop is back", async () => {
    let up = true;
    vi.stubGlobal("fetch", vi.fn(async () => { if (!up) throw new TypeError("offline"); return new Response(JSON.stringify(said(null))); }));
    render(<ChatView session="s1" sessionLabel="s1" placement="tab" pollMs={50} onOpenTerminal={() => {}} onClose={() => {}} onOpenView={() => {}} />);
    await screen.findByText("Done earlier.");
    up = false;
    await screen.findByText(/hop isn’t answering/);
    expect(screen.getByText("Done earlier.")).toBeTruthy();
    up = true;
    await waitFor(() => expect(screen.queryByText(/hop isn’t answering/)).toBeNull());
  });

  it("names the account a session is being moved to, with nothing to press", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(said({ kind: "moving", to: "second" })))));
    render(<ChatView session="s1" sessionLabel="s1" placement="tab" pollMs={50} onOpenTerminal={() => {}} onClose={() => {}} onOpenView={() => {}} />);
    await screen.findByText(/Moving to the second account/);
    expect(screen.queryByRole("button", { name: "Start again" })).toBeNull();
  });
});
