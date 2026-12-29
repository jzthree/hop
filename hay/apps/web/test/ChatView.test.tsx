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
    expect(activityRows[0].textContent).toMatch(/Thought ×2 · 1\.6s · Read 1 · Edited 1/);
    expect(screen.queryByText("Inspecting app.js first.")).not.toBeInTheDocument();

    // Clicking the single row expands the full trail (tools + inline diffs + expandable thoughts)
    fireEvent.click(activityRows[0]);
    expect(activityRows[0]).toHaveAttribute("aria-expanded", "true");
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

  it("grows thoughts incrementally while live and auto-collapses to one row when finished", async () => {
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

    let step = 0;
    const responses = [live1, live2, settled];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => {
      const data = responses[Math.min(step++, responses.length - 1)];
      return Promise.resolve({ ok: true, json: async () => data });
    }));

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

    // While live: thought is expanded automatically and shows streaming text
    await waitFor(() => {
      expect(screen.getByText(/Step 1: checking state machine\./)).toBeInTheDocument();
    });
    expect(container.querySelector(".chat-activity-row")).toHaveAttribute("aria-expanded", "true");

    // Incremental growth: second thinking chunk appends into the same live box
    await waitFor(() => {
      expect(screen.getByText(/Step 2: found race condition\./)).toBeInTheDocument();
    });
    expect(container.querySelectorAll(".chat-activity-row")).toHaveLength(1);

    // Once finished: auto-collapses to ONE single row (full thought body hidden behind the 1-line summary)
    await waitFor(() => {
      expect(screen.getByText("Found a race condition in the state machine.")).toBeInTheDocument();
    });
    const row = container.querySelector(".chat-activity-row");
    expect(row).toHaveAttribute("aria-expanded", "false");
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

    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();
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
