import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ChatView, type ChatSnapshot } from "../src/components/ChatView";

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

    // All 4 intermediate items (2 thoughts + 2 tools) collapse into ONE single activity row
    const activityRows = container.querySelectorAll(".chat-activity-row");
    expect(activityRows).toHaveLength(1);
    expect(activityRows[0]).toHaveAttribute("aria-expanded", "false");
    expect(activityRows[0].textContent).toBe("Worked for 3s");
    expect(screen.queryByText("Inspecting app.js first.")).not.toBeInTheDocument();

    // Clicking the single row expands the full trail (tools + inline diffs + expandable thoughts)
    fireEvent.click(activityRows[0]);
    expect(activityRows[0]).toHaveAttribute("aria-expanded", "true");
    expect(activityRows[0]).toHaveTextContent("Thought ×2 · 1.6s · Read 1 · Edited 1");
    expect(screen.getByText("Edit src/app.js")).toBeInTheDocument();
    expect(screen.getByText("+ const x = 2;")).toBeInTheDocument();

    // Assistant reply & view button
    expect(screen.getByText(/and verified tests\./)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Open view: report\.md/));
    expect(onOpenView).toHaveBeenCalledWith("s_demo", "report.md");

    // Filter to Replies only hides activity cluster
    fireEvent.click(screen.getByRole("radio", { name: "Replies" }));
    expect(container.querySelectorAll(".chat-activity-row")).toHaveLength(0);
    expect(screen.getByText("Check why tests fail")).toBeInTheDocument();

    // Filter to Edits only opens edit diffs directly
    fireEvent.click(screen.getByRole("radio", { name: "Edits" }));
    expect(screen.getByText("Edit src/app.js")).toBeInTheDocument();
    expect(screen.getByText("+ const x = 2;")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit src/app.js" }));
    expect(screen.queryByText("+ const x = 2;")).not.toBeInTheDocument();
    expect(screen.queryByText("Check why tests fail")).not.toBeInTheDocument();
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
    fireEvent.click(screen.getByRole("button", { name: "Work details" }));
    const codes = container.querySelectorAll("pre code");
    expect(codes.length).toBe(2);
    for (const code of codes) expect(code.textContent).toBe(command);
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Copy code" })[0]);
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith(command);
  });

  it("shows line counts, large diffs, write-only inputs, failures and missing previews in Edits", () => {
    const tool = { kind: "tool", name: "apply_patch", at: 0, category: "edit", status: "done" } as const;
    const patch = ["--- a.ts", "+++ a.ts", "@@ -1 +1,20 @@", "-old",
      ...Array.from({ length: 20 }, (_, i) => "+line " + i)].join("\n");
    const initial: ChatSnapshot = { ...SAMPLE, items: [
      { ...tool, id: "a", label: "Edit a.ts", diff: { path: "a.ts", patch } },
      { ...tool, id: "b", label: "Edit b.ts", status: "error", output: "Missing file" },
      { ...tool, id: "c", label: "Edit c.ts", diff: { path: "c.ts", patch: "" } },
      { ...tool, id: "d", label: "Write d.ts", name: "write_file", input: { Content: "new file contents" } }
    ] };
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Edits" }));
    expect(screen.getByText("+20")).toBeInTheDocument();
    expect(screen.getByText("−1")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Missing file")).toBeInTheDocument();
    expect(screen.getByText("new file contents")).toBeInTheDocument();
    expect(screen.getByText("No diff was recorded for this edit.")).toBeInTheDocument();
    expect(screen.queryByText("+line 19")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 8 more lines" }));
    expect(screen.getByText("+line 19")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit a.ts" }));
    expect(screen.queryByText("+line 19")).toBeNull();
  });

  it("looks behind an empty Edits page, stops on the first file, and retains the loaded messages", async () => {
    const initial = { ...SAMPLE, items: SAMPLE.items.slice(-1), hasMore: true, older: "p1" };
    const get = vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes("before=p1") ?
      { items: [SAMPLE.items[0]], older: "p2" } : { items: [SAMPLE.items[4]], older: "p3" } }));
    vi.stubGlobal("fetch", get);
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Edits" }));
    await screen.findByText("+ const x = 2;");
    expect(get).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("radio", { name: "Conversation" }));
    expect(screen.getByText("Check why tests fail")).toBeInTheDocument();
  });

  it("bounds automatic history reads and offers a retry if an older page failed", async () => {
    const initial = { ...SAMPLE, items: SAMPLE.items.slice(-1), hasMore: true, older: "p0" };
    let page = 0;
    const get = vi.fn(async () => {
      page++;
      return { ok: page !== 4, json: () => page === 5 ? { items: [SAMPLE.items[4]] } : { items: [], older: "p" + page } };
    });
    vi.stubGlobal("fetch", get);
    render(<ChatView session="s_demo" sessionLabel="demo" placement="tab" initial={initial}
      onClose={() => {}} onOpenTerminal={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Edits" }));
    await screen.findByText("No file edits in the loaded messages.");
    expect(get).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    fireEvent.click(await screen.findByRole("button", { name: /Retry/ }));
    await screen.findByText("+ const x = 2;");
    expect(get).toHaveBeenCalledTimes(5);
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
    fireEvent.click(screen.getByRole("radio", { name: "Edits" }));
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

    const trail = await screen.findByRole("button", { name: "Working…" });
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
    const row = container.querySelector(".chat-activity-row");
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row?.textContent).toBe("Worked for 2s");
    expect(container.querySelectorAll(".chat-activity-row")).toHaveLength(1);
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

    expect(screen.getByText("Question in Terminal")).toBeInTheDocument();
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

  it("matches CLI typing while working/queued: Tab queues, Enter sends now, and queue strip shows pending items", async () => {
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

    // Defaults to Direct (CLI default); user can toggle between Direct and Queue
    expect(screen.getByRole("radio", { name: "Direct" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Queue" })).toHaveAttribute("aria-checked", "false");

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
          body: JSON.stringify({ internalName: "s_demo", text: "Also check memory usage", from: "you", mode: "queue" })
        })
      );
    });
    expect(screen.getByText("Also check memory usage")).toBeInTheDocument();
    expect(screen.getByText("2 queued")).toBeInTheDocument();

    // Typing while queued is never locked: Enter in Direct mode delivers directly (mode="now"), matching CLI default
    fireEvent.change(ta, { target: { value: "Stop and pivot to X" } });
    fireEvent.keyDown(ta, { key: "Enter" });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ internalName: "s_demo", text: "Stop and pivot to X", from: "you", mode: "now" })
        })
      );
    });

    // Switching the selector to Queue makes Enter queue as well
    fireEvent.click(screen.getByRole("radio", { name: "Queue" }));
    fireEvent.change(ta, { target: { value: "Queued via selector" } });
    fireEvent.keyDown(ta, { key: "Enter" });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ internalName: "s_demo", text: "Queued via selector", from: "you", mode: "queue" })
        })
      );
    });

    // Queue actions ("Send now") route directly through hop's queue ops
    fireEvent.click(screen.getAllByRole("button", { name: "Send now" })[0]);
    expect(onQueueOp).toHaveBeenCalledWith("now", "q_1", undefined);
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

  it("keeps the latest update and all unmarked replies, folds earlier updates with the work and keeps failures and views visible", () => {
    const { container } = show();
    const trail = screen.getByRole("button", { name: "Work details, step failed" });
    expect(trail).not.toHaveTextContent(/updates|steps|1 failed/);
    expect(screen.getByText("run.html")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Agent activity/ }));
    expect(screen.getByText("Validating the fix.")).toBeVisible();
    expect(screen.getByText("A separate result.")).toBeVisible();
    expect(screen.queryByText("Retrying with the cache.")).toBeNull();
    fireEvent.click(trail);
    expect(trail).toHaveTextContent("2 updates, 2 steps");
    expect(trail).toHaveTextContent("1 failed");
    expect(screen.getByText("Retrying with the cache.")).toBeVisible();
    expect(screen.getByText("Run first build")).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "Replies" }));
    expect(container.querySelectorAll(".chat-msg.assistant")).toHaveLength(5);
    expect(screen.queryByText("Run first build")).toBeNull();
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
    expect(screen.getByRole("radio", { name: "Replies" })).toHaveAttribute("aria-checked", "true");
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
    expect(screen.getByRole("radio", { name: "Conversation" })).toHaveAttribute("aria-checked", "true");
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
    fireEvent.click(screen.getByRole("button", { name: /Agent activity/ }));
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

  it("keeps other agents' messages to a line, shortens settled replies to them, and marks a question still open", () => {
    const long = "Moved to the wall. ".repeat(30) + "END";
    const { container } = show("demo", { ...SAMPLE, items: [
      { id: "q", at: 1, kind: "user", text: "Check the sensors" },
      { id: "r1", at: 2, kind: "assistant", markdown: "All three work.\n\nKeep the spare?" },
      { id: "m", at: 3, kind: "user", origin: "agent", by: "planner", text: long },
      { id: "r2", at: 4, kind: "assistant", markdown: "Noted.\n\nThe rest of it." },
      { id: "m2", at: 5, kind: "user", origin: "agent", by: "planner", text: "Thanks" },
      { id: "r3", at: 6, kind: "assistant", markdown: "Closed.\n\nNothing is left." }
    ] });
    expect(container.querySelectorAll(".chat-for-you")).toHaveLength(1);
    expect(screen.getByRole("note", { name: "Question for you" })).toHaveTextContent("Keep the spare?");
    fireEvent.click(screen.getByRole("button", { name: /Agent activity/ }));
    const line = screen.getAllByRole("button", { name: /From planner/ })[0];
    expect(line).toHaveAttribute("aria-expanded", "false");
    expect(container).not.toHaveTextContent("END");
    fireEvent.click(line);
    expect(container).toHaveTextContent("END");
    // The newest reply is whole; an older one opens on request.
    const [older, newest] = Array.from(container.querySelectorAll(".chat-msg.assistant.aside"));
    expect(older).toHaveClass("short");
    expect(newest).not.toHaveClass("short");
    fireEvent.click(screen.getByRole("button", { name: "Show the rest" }));
    expect(older).not.toHaveClass("short");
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
    fireEvent.click(screen.getByRole("button", { name: /Worked for/ }));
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
