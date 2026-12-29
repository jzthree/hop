import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ViewsPanel, hasUnseenViews, loadViewsSeen, reconcileViews } from "../src/components/ViewsPanel";
import { installViewLinkClicks } from "../src/utils/viewLinks";
import { SessionSwitcher } from "../src/components/SessionSwitcher";
import type { SwitcherSession } from "../src/utils/switcherModel";

// A slice of the real /api/views manifest: newest first, one empty title (the
// common case — `hop view` without --title), two sessions.
const items = [
  { session: "Orion", name: "agent-result.md", title: "Views end-to-end", path: "/view/Orion/agent-result.md/inline", bytes: 437, mtime: 1786303213 },
  { session: "Orion", name: "views-test.html", title: "", path: "/view/Orion/views-test.html/inline", bytes: 2062, mtime: 1786299563 },
  { session: "Nebula", name: "shot.png", title: "", path: "/view/Nebula/shot.png/inline", bytes: 999999, mtime: 1786299000 }
];

let store: Record<string, string> = {};
beforeEach(() => {
  // jsdom's own localStorage is only partially implemented here, and the
  // seen-markers are the whole point of these cases.
  store = {};
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = value; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; }
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: true, json: async () => ({ items: url === "/api/views" ? items : [] })
  })));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("ViewsPanel", () => {
  const actions = () => fireEvent.click(screen.getByRole("button", { name: "View actions" }));
  const reply = () => fireEvent.click(screen.getByRole("button", { name: /^Reply(?: |$)/ }));
  const title = (text: string) => screen.getAllByText(text).find((el) => el.closest(".vg-caption"))!;
  const openCard = async (text: string) => {
    await waitFor(() => expect(screen.getAllByText(text).length).toBeGreaterThan(0));
    fireEvent.click(title(text).closest("a")!);
  };

  it("opens on the gallery: cards by day, figures as thumbnails, documents as typeset cards", async () => {
    render(<ViewsPanel sessions={[{ name: "Orion", displayName: "orion-worker", internalName: "Orion" }]} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    expect(document.querySelector("iframe.views-frame")).toBeNull();
    // Title first, the filename when there is none; the session by its
    // renamed name.
    expect(title("Views end-to-end")).toBeTruthy();
    expect(title("views-test.html")).toBeTruthy();
    expect(screen.getAllByText(/orion-worker/).length).toBeGreaterThan(0);
    // An image is its own (lazy) thumbnail; a document gets its kind tag.
    const thumb = document.querySelector(".vg-thumb.image img") as HTMLImageElement;
    expect(thumb.getAttribute("src")).toBe("/view/Nebula/shot.png/thumb");
    expect(thumb.getAttribute("loading")).toBe("lazy");
    expect(screen.getByText("MD")).toBeTruthy();
    // Grouped under a day heading.
    expect(document.querySelectorAll(".vg-day-head").length).toBeGreaterThan(0);
    // A card is a real link: ⌘-click and "copy link address" keep their meaning.
    const link = title("Views end-to-end").closest("a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/view/Orion/agent-result.md/inline");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.className).toContain("fresh");
    // Opening IS seeing: every session on screen gets its high-water mark.
    await waitFor(() => expect(loadViewsSeen()).toEqual({ Orion: 1786303213, Nebula: 1786299000 }));
    expect(hasUnseenViews("Orion", 1786303213, loadViewsSeen())).toBe(false);
    expect(hasUnseenViews("Orion", 1786303300, loadViewsSeen())).toBe(true);
  });

  it("a card opens the reader in place; ‹ › and ← → step; Esc goes back, then closes", async () => {
    const onClose = vi.fn();
    render(<ViewsPanel onClose={onClose} />);
    await openCard("Views end-to-end");
    let frame = document.querySelector("iframe.views-frame") as HTMLIFrameElement;
    // Rendered documents carry the wall's theme; our own files are never
    // sandboxed (a sandboxed iframe disables the browser's PDF viewer).
    expect(frame.getAttribute("src")).toBe("/view/Orion/agent-result.md/inline?theme=light");
    expect(frame.hasAttribute("sandbox")).toBe(false);
    expect(screen.getByText("1 / 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next view" }));
    frame = document.querySelector("iframe.views-frame") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe("/view/Orion/views-test.html/inline");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("3 / 3")).toBeTruthy();
    expect(document.querySelector(".views-media img")).toBeTruthy();
    // The filmstrip marks where you are, and a click there turns the page.
    expect(document.querySelector(".vg-strip")).toBeNull();
    fireEvent.click(screen.getByText("3 / 3"));
    fireEvent.click(document.querySelectorAll(".vg-strip-item")[0]);
    expect(screen.getByText("1 / 3")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector(".vg-reader")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("opened straight on one result (a link, an inline card): Esc closes, there was no gallery before", async () => {
    const onClose = vi.fn();
    render(<ViewsPanel session="Orion" item="views-test.html" onClose={onClose} />);
    await waitFor(() => expect((document.querySelector("iframe.views-frame") as HTMLIFrameElement)?.getAttribute("src")).toBe("/view/Orion/views-test.html/inline"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("opens a file published under a display name even when that name resolves to another folder", async () => {
    render(<ViewsPanel session="Orion" item="views-test.html" sessions={[{ name: "Orion", internalName: "s_abc" }]} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector("iframe.views-frame")?.getAttribute("src")).toBe("/view/Orion/views-test.html/inline"));
  });

  it("says who sent a view, on its card and in the reader: session and agent, a closed session by its last name", async () => {
    const senders = { Orion: { name: "stale name", agent: "antigravity" }, Nebula: { name: "old-plots", agent: null } };
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ items, senders }) })));
    render(<ViewsPanel sessions={[{ name: "Orion", displayName: "orion-worker", internalName: "Orion" }]} onOpenSession={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(title("Views end-to-end").closest(".vg-caption")!.textContent).toMatch(/orion-worker · Antigravity · /));
    expect(title("shot.png").closest(".vg-caption")!.textContent).toMatch(/old-plots · /);
    await openCard("Views end-to-end");
    expect(screen.getByLabelText("Sent by").textContent).toBe("From orion-worker · Antigravity");
  });

  it("replies from the reader: sent to the session, answered under the view, keys kept to the box, the draft kept", async () => {
    const thread: Array<Record<string, unknown>> = [];
    const posts: Array<[string, unknown]> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push([url, JSON.parse(String(init.body))]);
      if (url === "/api/views/reply") {
        if (posts.filter(([u]) => u === url).length === 1) return { ok: false, json: async () => ({ error: "The session that made this view is closed. Open it to reply." }) };
        thread.push({ id: "v1", role: "user", text: "why the dip?", at: Date.now(), status: "queued" });
        return { ok: true, json: async () => ({ ok: true, item: thread[0] }) };
      }
      if (url.startsWith("/api/views/threads?")) return { ok: true, json: async () => ({ items: url.includes("agent-result.md") ? [...thread] : [] }) };
      return { ok: true, json: async () => ({ items, threads: { "Orion/views-test.html": { n: 2, unread: 1, waiting: 0 } } }) };
    }));
    const onClose = vi.fn();
    render(<ViewsPanel onClose={onClose} />);
    await waitFor(() => expect(title("views-test.html").closest("a")!.querySelector(".vg-thread.new")?.textContent).toBe("New answer"));
    await openCard("Views end-to-end");
    reply();
    const box = () => screen.getByRole("textbox", { name: "Reply to Orion" }) as HTMLTextAreaElement;
    box().focus();
    fireEvent.change(box(), { target: { value: "why the dip?" } });
    // The arrows and Esc are the box's while it is written in.
    fireEvent.keyDown(box(), { key: "ArrowRight" });
    expect(screen.getByText("1 / 3")).toBeTruthy();
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Reply to Orion" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next view" }));
    reply();
    expect(box().value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Previous view" }));
    reply();
    expect(box().value).toBe("why the dip?");
    // Refused: said why, and nothing lost.
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/closed/));
    expect(box().value).toBe("why the dip?");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(document.querySelector(".views-reply-msg.user")?.textContent).toMatch(/why the dip\?/));
    expect(posts.filter(([u]) => u === "/api/views/reply")[1]).toEqual(["/api/views/reply", { session: "Orion", name: "agent-result.md", text: "why the dip?" }]);
    expect(box().value).toBe("");
    // Change the server response without mutating the object already in React state.
    thread[0] = { ...thread[0], status: "answered" };
    thread.push({ id: "v2", role: "agent", text: "Batch 3 was small.", at: Date.now(), agent: "claude", unread: true });
    await waitFor(() => expect(document.querySelector(".views-reply-msg.agent")?.textContent).toMatch(/Batch 3 was small/), { timeout: 5000 });
    await waitFor(() => expect(posts.some(([u]) => u === "/api/views/threads/seen")).toBe(true));
  });

  it("keeps what is unread per view: a dot, a filter, reported from the reader, marked by hand", async () => {
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/views/read") {
        const b = JSON.parse(String(init!.body)) as Record<string, unknown>;
        posts.push(b);
        return { ok: true, json: async () => ({ ok: true, state: b.state === "unread" ? "unread" : b.state === "read" ? "likely_read" : "skimmed" }) };
      }
      return { ok: true, json: async () => ({ items, reads: { "Orion/agent-result.md": "unread", "Orion/views-test.html": "skimmed" } }) };
    }));
    // Looked at the list before: the other session's view is not news, and has no word of its own.
    store.hop_views_seen = JSON.stringify({ Orion: 1786303213, Nebula: 1786299000 });
    render(<ViewsPanel onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    const dot = (text: string) => title(text).closest("a")!.querySelector(".views-dot")?.getAttribute("aria-label");
    expect([dot("Views end-to-end"), dot("views-test.html"), dot("shot.png")]).toEqual(["Unread", "Skimmed", undefined]);
    fireEvent.click(screen.getByRole("tab", { name: /^Unread/ }));
    expect(document.querySelectorAll(".vg-card").length).toBe(1);
    await openCard("Views end-to-end");
    await waitFor(() => expect(posts[0]).toMatchObject({ session: "Orion", name: "agent-result.md", mtime: 1786303213, opened: true }));
    // Read now, and still in the list it was opened from.
    actions();
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark read" })).toBeTruthy());
    expect(screen.getByText("1 / 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    fireEvent.click(await screen.findByRole("button", { name: "Mark unread" }));
    await waitFor(() => expect(posts.filter((x) => x.state).map((x) => x.state)).toEqual(["read", "unread"]));
    // Read, and back in the list: still there until Unread is asked for again.
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await screen.findByRole("button", { name: "Mark unread" });
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(1));
    fireEvent.click(screen.getByRole("tab", { name: /^Unread/ }));
    expect(document.querySelectorAll(".vg-card").length).toBe(0);
  });

  it("filters by kind and searches by title, file or session", async () => {
    render(<ViewsPanel onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    fireEvent.click(screen.getByRole("tab", { name: /Figures/ }));
    expect(document.querySelectorAll(".vg-card").length).toBe(1);
    fireEvent.click(screen.getByRole("tab", { name: /Pages/ }));
    expect(title("views-test.html")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    fireEvent.change(screen.getByLabelText("Search views"), { target: { value: "nebula" } });
    expect(document.querySelectorAll(".vg-card").length).toBe(1);
    fireEvent.change(screen.getByLabelText("Search views"), { target: { value: "nothing-like-it" } });
    expect(screen.getByText(/Nothing here matches/)).toBeTruthy();
  });

  it("the keyboard walks the gallery: arrows move, ⏎ opens", async () => {
    render(<ViewsPanel onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    expect(document.querySelectorAll(".vg-card")[0].className).toContain("kbd");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(document.querySelectorAll(".vg-card")[1].className).toContain("kbd");
    fireEvent.keyDown(window, { key: "Enter" });
    expect((document.querySelector("iframe.views-frame") as HTMLIFrameElement).getAttribute("src")).toBe("/view/Orion/views-test.html/inline");
  });

  it("Download saves the stored file itself through a same-origin anchor", async () => {
    const clicked: Array<{ href: string; download: string }> = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute("href") || "", download: this.download });
    };
    try {
      render(<ViewsPanel onClose={() => {}} />);
      await openCard("Views end-to-end");
      actions();
      fireEvent.click(screen.getByRole("button", { name: "Download agent-result.md" }));
      expect(clicked).toEqual([{ href: "/view/Orion/agent-result.md/download", download: "agent-result.md" }]);
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
    }
  });

  it("as a page beside the sidebar: no backdrop, the sidebar stays live", async () => {
    const onClose = vi.fn();
    render(<ViewsPanel session="Orion" placement="page" onClose={onClose} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(2));
    expect((document.querySelector(".views-panel") as HTMLDivElement).className).toContain("page");
    expect(document.querySelector(".views-backdrop")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("side by side: no backdrop, keys only from inside, the layout toggle and the edge", async () => {
    const onClose = vi.fn(); const onToggleSide = vi.fn(); const onResizeSide = vi.fn();
    render(<ViewsPanel session="Orion" placement="side" onToggleSide={onToggleSide} onResizeSide={onResizeSide} onClose={onClose} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(2));
    const panel = document.querySelector(".views-panel") as HTMLDivElement;
    expect(panel.className).toContain("side");
    expect(document.querySelector(".views-backdrop")).toBeNull();
    // From the terminal beside it, Esc is the shell's.
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Full page" }));
    expect(onToggleSide).toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByRole("separator", { name: "Resize Views" }));
    expect(onResizeSide).toHaveBeenCalledWith(null);
  });

  it("a session picked in the sidebar refilters the page; Open session goes into it", async () => {
    const onOpenSession = vi.fn();
    const { rerender } = render(<ViewsPanel session="Orion" placement="page" onOpenSession={onOpenSession} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(2));
    fireEvent.click(screen.getByRole("tab", { name: "all" }));
    expect(document.querySelectorAll(".vg-card").length).toBe(3);
    // Another session picked: its results, and the "all" widening undone.
    rerender(<ViewsPanel session="Nebula" placement="page" onOpenSession={onOpenSession} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(1));
    expect(screen.getByRole("tab", { name: "all" }).getAttribute("aria-selected")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /Open session/ }));
    expect(onOpenSession).toHaveBeenCalledWith("Nebula");
  });

  it("as a page sharing the sidebar, the sidebar's selection is the scope: a chip, × clears it", async () => {
    const onClearSession = vi.fn();
    const { rerender } = render(<ViewsPanel session="Orion" placement="page" onClearSession={onClearSession} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(2));
    expect(screen.queryByRole("tab", { name: "all" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show every session's results" }));
    expect(onClearSession).toHaveBeenCalled();
    rerender(<ViewsPanel placement="page" onClearSession={onClearSession} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    expect(document.querySelector(".views-scope-chip")).toBeNull();
  });

  describe("a wide page: the list beside the view and its replies", () => {
    beforeEach(() => { vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200); });
    afterEach(() => { vi.restoreAllMocks(); });
    const src = () => document.querySelector("iframe.views-frame")?.getAttribute("src")?.split("?")[0];
    const onRow = () => document.querySelector(".vg-row.on .views-title")?.textContent;

    it("opens on the newest with a reply box; a row, › and the arrows switch; Esc closes", async () => {
      const onClose = vi.fn();
      render(<ViewsPanel placement="page" onClose={onClose} />);
      await waitFor(() => expect(src()).toBe("/view/Orion/agent-result.md/inline"));
      expect(document.querySelectorAll(".vg-row").length).toBe(3);
      expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Next view" }));
      expect(onRow()).toBe("views-test.html");
      fireEvent.keyDown(window, { key: "ArrowUp" });
      expect(onRow()).toBe("Views end-to-end");
      fireEvent.click(document.querySelectorAll(".vg-row")[2]);
      expect(onRow()).toBe("shot.png");
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onClose).toHaveBeenCalled();
    });

    it("keeps Command-C in the search field when an image is open", async () => {
      render(<ViewsPanel placement="page" onClose={() => {}} />);
      await waitFor(() => expect(document.querySelectorAll(".vg-row").length).toBe(3));
      fireEvent.click(document.querySelectorAll(".vg-row")[2]);
      expect(onRow()).toBe("shot.png");
      const search = screen.getByLabelText("Search views") as HTMLInputElement;
      fireEvent.change(search, { target: { value: "shot" } });
      search.focus();
      search.select();
      expect(search.selectionEnd).toBe(4);
      const selection = vi.spyOn(window, "getSelection").mockReturnValue(null);
      expect(fireEvent.keyDown(search, { key: "c", metaKey: true })).toBe(true);
      search.blur();
      expect(fireEvent.keyDown(window, { key: "c", metaKey: true })).toBe(false);
      selection.mockRestore();
    });

    it("keeps the global index and filter intact with App's capture handler installed", async () => {
      const reopen = vi.fn();
      const remove = installViewLinkClicks(document, reopen);
      try {
        render(<ViewsPanel placement="page" onOpenView={reopen} onClose={() => {}} />);
        await waitFor(() => expect(onRow()).toBe("Views end-to-end"));
        const list = document.querySelector(".vg-scroll")!;
        const search = screen.getByLabelText("Search views");
        fireEvent.change(search, { target: { value: "views" } });
        expect(document.querySelectorAll(".vg-row")).toHaveLength(2);
        fireEvent.click(document.querySelectorAll(".vg-row .views-title")[1]);
        expect(reopen).not.toHaveBeenCalled();
        expect(onRow()).toBe("views-test.html");
        expect(screen.getByText("2 / 2")).toBeTruthy();
        expect(search).toHaveValue("views");
        expect(document.querySelector(".vg-scroll")).toBe(list);
        fireEvent.change(search, { target: { value: "" } });
        fireEvent.click(document.querySelectorAll(".vg-row .vg-row-thumb")[2]);
        expect(reopen).not.toHaveBeenCalled();
        expect(onRow()).toBe("shot.png");
        expect(screen.getByText("3 / 3")).toBeTruthy();
      } finally { remove(); }
    });

    it.each(["page", "modal"] as const)("uses the same index and reader in a wide session %s", async (placement) => {
      render(<ViewsPanel placement={placement} inSession={placement === "page"} session="Orion" onClose={() => {}} />);
      await waitFor(() => expect(onRow()).toBe("Views end-to-end"));
      expect(document.querySelectorAll(".vg-row")).toHaveLength(2);
      expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
      actions();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.getByRole("button", { name: "View actions" })).toHaveAttribute("aria-expanded", "false");
      expect(document.querySelector(".vg-reader")).toBeTruthy();
    });

    it("leaves a new answer unread until the conversation is opened", async () => {
      const seen = vi.fn();
      vi.stubGlobal("fetch", vi.fn(async (url: string) => {
        if (url === "/api/views/threads/seen") seen();
        const data = url.startsWith("/api/views/threads?")
          ? { items: [{ id: "1", role: "agent", text: "A new answer", at: Date.now(), unread: true }] }
          : { items };
        return { ok: true, json: async () => data };
      }));
      render(<ViewsPanel placement="page" onClose={() => {}} />);
      const show = await screen.findByRole("button", { name: "New answer" });
      expect(seen).not.toHaveBeenCalled();
      fireEvent.click(show);
      expect(screen.getByText("A new answer")).toBeTruthy();
      expect(seen).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.getByRole("button", { name: "Reply (1)" })).toBeTruthy();
    });

    it("the grid is one click away, and stays chosen", async () => {
      const { unmount } = render(<ViewsPanel placement="page" onClose={() => {}} />);
      await waitFor(() => expect(onRow()).toBe("Views end-to-end"));
      expect(document.querySelectorAll(".vg-row")).toHaveLength(3);
      fireEvent.click(screen.getByRole("button", { name: "Grid" }));
      expect(document.querySelectorAll(".vg-card").length).toBe(3);
      expect(document.querySelector(".vg-reader")).toBeNull();
      unmount();
      render(<ViewsPanel placement="page" onClose={() => {}} />);
      await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    });

    it("a search keeps the view on show; Enter goes to the first found", async () => {
      render(<ViewsPanel placement="page" onClose={() => {}} />);
      await waitFor(() => expect(src()).toBe("/view/Orion/agent-result.md/inline"));
      const box = document.querySelector(".vg-search") as HTMLInputElement;
      box.focus();
      fireEvent.change(box, { target: { value: "shot" } });
      expect(src()).toBe("/view/Orion/agent-result.md/inline");
      fireEvent.keyDown(box, { key: "Enter" });
      expect(onRow()).toBe("shot.png");
    });
  });

  it("draws the first of thousands, not all of them, and a strip near the one open", async () => {
    const many = Array.from({ length: 1000 }, (_, k) => ({ session: "Orion", name: `v${k}.html`, title: "", path: `/view/Orion/v${k}.html/inline`, mtime: 1786303213 - k }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ items: many }) })));
    render(<ViewsPanel onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(120));
    expect(document.querySelector(".vg-day-count")!.textContent).not.toBe("120"); // the day's own number
    fireEvent.click(document.querySelectorAll(".vg-card")[100]);
    fireEvent.click(screen.getByText("101 / 1000"));
    expect(document.querySelectorAll(".vg-strip-item").length).toBe(61);
    expect(document.querySelector(".vg-strip-item.on")!.getAttribute("title")).toContain("v100.html");
  });

  it("a list asked for again keeps what did not change", () => {
    const again = items.map((i) => ({ ...i }));
    expect(reconcileViews(items, again)).toBe(items);
    const more = reconcileViews(items, [{ ...items[0], name: "new.html", path: "/view/Orion/new.html/inline" }, { ...items[0], title: "Renamed" }, again[1], again[2]]);
    expect(more.length).toBe(4);
    expect(more[1].title).toBe("Renamed");
    expect(more[2]).toBe(items[1]);
  });

  it("leaves keys typed in a box outside it alone (⏎ in the sidebar's search picks a session)", async () => {
    render(<><input aria-label="Sidebar search" /><ViewsPanel placement="page" onClose={() => {}} /></>);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    const box = screen.getByLabelText("Sidebar search");
    box.focus();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(document.querySelector(".vg-reader")).toBeNull();
  });

  it("a Nebula notebook reads in place, read-only, with Open in Nebula one click away", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ items: [
      { session: "Orion", name: "fit.ipynb.nebula.html", title: "Model fit", path: "/view/Orion/fit.ipynb.nebula.html/inline",
        kind: "link", app: "nebula", target: "http://localhost:3000/?file=%2Fdata%2Ffit.ipynb", mtime: 1786303213 }
    ] }) })));
    render(<ViewsPanel onClose={() => {}} />);
    await openCard("Model fit");
    expect(document.querySelector("iframe.views-frame")!.getAttribute("src")).toBe("/view/Orion/fit.ipynb.nebula.html/notebook");
    expect(screen.getByText("/data/fit.ipynb")).toBeTruthy();
    // Run it here: the live Nebula, through hop's relay, in place.
    fireEvent.click(screen.getByRole("button", { name: "Open in Nebula" }));
    expect(document.querySelector("iframe.views-frame")!.getAttribute("src")).toBe("/nebula/3000/?file=%2Fdata%2Ffit.ipynb");
    expect(screen.getByText("Live · Nebula")).toBeTruthy();
    const tab = screen.getByTitle("Nebula in its own tab");
    expect(tab.getAttribute("href")).toBe("/nebula/3000/?file=%2Fdata%2Ffit.ipynb");
    expect(tab.getAttribute("target")).toBe("_blank");
    fireEvent.click(screen.getByRole("button", { name: "Read-only" }));
    expect(document.querySelector("iframe.views-frame")!.getAttribute("src")).toBe("/view/Orion/fit.ipynb.nebula.html/notebook");
  });

  it("a Nebula that is not on this machine's localhost opens in its own tab", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ items: [
      { session: "Orion", name: "far.ipynb.nebula.html", title: "Far fit", path: "/view/Orion/far.ipynb.nebula.html/inline",
        kind: "link", app: "nebula", target: "https://nebula.example.org/?file=%2Fdata%2Ffar.ipynb", mtime: 1786303213 }
    ] }) })));
    render(<ViewsPanel onClose={() => {}} />);
    await openCard("Far fit");
    expect(screen.queryByRole("button", { name: "Open in Nebula" })).toBeNull();
    const out = screen.getByText(/Open in Nebula ↗/).closest("a")!;
    expect(out.getAttribute("href")).toBe("https://nebula.example.org/?file=%2Fdata%2Ffar.ipynb");
  });

  it("a session that has published nothing says so — it never widens by itself", async () => {
    render(<ViewsPanel session="Nowhere" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText(/Nothing published yet by this session/)).toBeTruthy());
    expect(screen.getByRole("tab", { name: "all" }).getAttribute("aria-selected")).toBe("false");
  });

  it("scoped open can widen to the fleet without reopening", async () => {
    render(<ViewsPanel session="Orion" onClose={() => {}} />);
    await waitFor(() => expect(title("Views end-to-end")).toBeTruthy());
    expect(screen.queryByText("shot.png")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "all" }));
    await waitFor(() => expect(title("shot.png")).toBeTruthy());
  });

  it("clear is two-step, scope-bounded, and leaves live servers alone", async () => {
    render(<ViewsPanel session="Orion" onClose={() => {}} />);
    await waitFor(() => expect(title("Views end-to-end")).toBeTruthy());
    fireEvent.click(screen.getByText("clear"));
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[1]?.method === "DELETE").length).toBe(0);
    fireEvent.click(screen.getByText("release the copies?"));
    await waitFor(() => {
      const calls = (fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[1]?.method === "DELETE");
      expect(calls.length).toBe(1);
      expect(JSON.parse(calls[0][1].body)).toEqual({ session: "Orion", all: true });
    });
    await waitFor(() => expect(screen.queryAllByText("Views end-to-end").length).toBe(0));
  });

  it("delete is two-step from the reader, and only the second click calls the API", async () => {
    render(<ViewsPanel onClose={() => {}} />);
    await openCard("Views end-to-end");
    actions();
    fireEvent.click(screen.getByLabelText("Delete"));
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[1]?.method === "DELETE").length).toBe(0);
    fireEvent.click(screen.getByLabelText("Click again to delete"));
    await waitFor(() => {
      const calls = (fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[1]?.method === "DELETE");
      expect(calls.length).toBe(1);
      expect(JSON.parse(calls[0][1].body)).toEqual({ session: "Orion", name: "agent-result.md" });
    });
    // Gone only because the server said ok — and the reader goes with it.
    await waitFor(() => expect(screen.queryAllByText("Views end-to-end").length).toBe(0));
    expect(document.querySelector(".vg-reader")).toBeNull();
  });

  it("scopes to one session without pruning the others' markers", async () => {
    store["hop_views_seen"] = JSON.stringify({ Nebula: 1 });
    render(<ViewsPanel session="orion" onClose={() => {}} />);
    await waitFor(() => expect(title("Views end-to-end")).toBeTruthy());
    expect(screen.queryByText("shot.png")).toBeNull();
    await waitFor(() => expect(loadViewsSeen().Orion).toBe(1786303213));
    expect(loadViewsSeen().Nebula).toBe(1);
  });

  it("explains the feature when nothing is published", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ items: [] }) })));
    render(<ViewsPanel onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText(/Nothing published yet/)).toBeTruthy());
  });

  it("closes on Escape and on the backdrop", async () => {
    const onClose = vi.fn();
    const { container } = render(<ViewsPanel onClose={onClose} />);
    await waitFor(() => expect(title("Views end-to-end")).toBeTruthy());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    fireEvent.click(container.querySelector(".views-backdrop")!);
    expect(onClose.mock.calls.length).toBe(2);
  });
});

const switcherSessions: SwitcherSession[] = [
  {
    name: "Orion", displayName: "Orion", internalName: "Orion",
    active: true, starting: false, createdBy: "user",
    views: { count: 3, latestAt: 1786303213, latestName: "agent-result.md", latestTitle: "Views end-to-end", latestPath: "/view/Orion/agent-result.md/inline" }
  },
  { name: "Nebula", displayName: "Nebula", internalName: "Nebula", active: true, starting: false, createdBy: "user" }
];

describe("switcher views affordances", () => {
  const onOpenViews = vi.fn();
  const props = {
    sessions: switcherSessions, currentRoom: null,
    onClose: vi.fn(), onSwitch: vi.fn(), onRefresh: vi.fn(), onNotice: vi.fn(), onOpenViews
  };

  beforeEach(() => {
    sessionStorage.clear();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  it("opens scoped from a card chip and fleet-wide from the header", () => {
    render(<SessionSwitcher {...props} open />);
    const chip = screen.getByRole("button", { name: "3 published views in Orion" });
    expect(chip.className).toContain("fresh");          // no marker yet = unseen
    fireEvent.click(chip);
    expect(onOpenViews).toHaveBeenCalledWith("Orion");

    fireEvent.click(screen.getByRole("button", { name: "Published views" }));
    expect(onOpenViews).toHaveBeenLastCalledWith();     // no argument = the fleet
    expect(screen.queryByRole("button", { name: /published views in Nebula/ })).toBeNull();
    // The header entry says the word and wears the count of sessions with
    // something new — not a 5px dot in a corner.
    expect(screen.getByRole("button", { name: "Published views" }).textContent).toContain("1 new");
  });

  it("goes quiet once the marker covers the newest view", () => {
    store["hop_views_seen"] = JSON.stringify({ Orion: 1786303213 });
    render(<SessionSwitcher {...props} open />);
    expect(screen.getByRole("button", { name: "3 published views in Orion" }).className).not.toContain("fresh");
    expect(screen.queryByLabelText("New views")).toBeNull();
  });
});

// The shelf: files a session's agent wrote or named but never published —
// read in place, quiet (no "new" dots), and one click from being a view.
describe("ViewsPanel › Files from this session", () => {
  const found = [
    { id: "aaaaaaaaaaaaaaaa", name: "loss.png", file: "/Users/x/Code/p/results/loss.png", where: "~/Code/p/results/loss.png", how: "wrote", at: Date.now() - 60_000, mtime: 1786303000, bytes: 2048, path: "/sessionfile/Orion/aaaaaaaaaaaaaaaa/inline" },
    { id: "bbbbbbbbbbbbbbbb", name: "notes.md", file: "/Users/x/Code/p/notes.md", where: "~/Code/p/notes.md", how: "mentioned", at: Date.now() - 3_600_000, mtime: 1786300000, bytes: 300, path: "/sessionfile/Orion/bbbbbbbbbbbbbbbb/inline" }
  ];
  const routed = (views: unknown[], shelf: unknown[], calls: Array<{ url: string; body?: unknown }> = []) => vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith("/api/sessions/files/pin")) return { ok: true, json: async () => ({ ok: true, view: "loss.png", path: "/view/Orion/loss.png/inline" }) };
    if (url.startsWith("/api/sessions/files")) return { ok: true, json: async () => ({ items: shelf }) };
    return { ok: true, json: async () => ({ items: views }) };
  });

  it("shelves them below the published, set apart and never marked new", async () => {
    const calls: Array<{ url: string }> = [];
    vi.stubGlobal("fetch", routed(items, found, calls));
    render(<ViewsPanel session="Orion" sessions={[{ name: "Orion", internalName: "Orion" }]} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Files from this session")).toBeTruthy());
    expect(calls.some((c) => c.url === "/api/sessions/files?name=Orion")).toBe(true);
    const shelf = screen.getByLabelText("Files from this session");
    const cards = shelf.querySelectorAll(".vg-card");
    expect(cards.length).toBe(2);
    expect(cards[0].className).toContain("found");
    expect(cards[0].className).not.toContain("fresh");
    expect(shelf.querySelector(".views-dot")).toBeNull();
    expect((cards[0] as HTMLElement).getAttribute("title")).toBe("~/Code/p/results/loss.png");
    expect(cards[0].querySelector("img")!.getAttribute("src")).toBe("/sessionfile/Orion/aaaaaaaaaaaaaaaa/thumb");
    expect(cards[0].textContent).toMatch(/wrote/);
    expect(cards[1].textContent).toMatch(/named/);
    // The head counts what is published; the shelf counts itself.
    expect(document.querySelector(".vg-count")!.textContent).toBe("2");
  });

  it("every session's Views has no shelf (it is one session's)", async () => {
    const calls: Array<{ url: string }> = [];
    vi.stubGlobal("fetch", routed(items, found, calls));
    render(<ViewsPanel onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(3));
    expect(calls.some((c) => c.url.startsWith("/api/sessions/files"))).toBe(false);
  });

  it("a found file reads in the reader, ‹ › walk on from the published into the shelf, and Pin makes it a view", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    vi.stubGlobal("fetch", routed(items.filter((i) => i.session === "Orion"), found, calls));
    render(<ViewsPanel session="Orion" sessions={[{ name: "Orion", internalName: "Orion" }]} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Files from this session")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("Files from this session").querySelector("a")!);
    expect((document.querySelector(".views-media img") as HTMLImageElement).getAttribute("src")).toBe("/sessionfile/Orion/aaaaaaaaaaaaaaaa/inline");
    expect(document.querySelector(".views-nav-pos")!.textContent).toBe("3 / 4");
    expect(document.querySelector(".views-nav-meta")!.textContent).toMatch(/~\/Code\/p\/results\/loss\.png/);
    // Not a published copy: no delete — Pin instead.
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Pin as a view" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/sessions/files/pin")?.body).toEqual({ name: "Orion", id: "aaaaaaaaaaaaaaaa" }));
  });

  it("opens straight on a found file (a path clicked in the terminal)", async () => {
    vi.stubGlobal("fetch", routed(items, found));
    render(<ViewsPanel session="Orion" found="bbbbbbbbbbbbbbbb" sessions={[{ name: "Orion", internalName: "Orion" }]} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector("iframe.views-frame")).toBeTruthy());
    expect(document.querySelector("iframe.views-frame")!.getAttribute("src")).toMatch(/^\/sessionfile\/Orion\/bbbbbbbbbbbbbbbb\/inline\?theme=/);
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });
});

describe("ViewsPanel › Sharing", () => {
  const routed = (views: Array<Record<string, unknown>>, calls: Array<{ url: string; body?: unknown }>) => vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (url === "/api/views/share") {
      return body.share
        ? { ok: true, json: async () => ({ ok: true, shared: true, token: "T0kenT0kenT0kenT0kenT0ke", url: "https://hop.example.io/shared/T0kenT0kenT0kenT0kenT0ke" }) }
        : { ok: true, json: async () => ({ ok: true, shared: false, url: null }) };
    }
    return { ok: true, json: async () => ({ items: views, shareBase: "https://hop.example.io" }) };
  });

  it("asks first, makes the link on Create, shows it, and Stop sharing takes it away", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    vi.stubGlobal("fetch", routed(items, calls));
    render(<ViewsPanel session="Orion" item="views-test.html" sessions={[{ name: "Orion", internalName: "Orion" }]} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "View actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    // Nothing public yet: the bar explains, and only Create makes the link.
    expect(calls.some((c) => c.url === "/api/views/share")).toBe(false);
    expect(screen.getByRole("region", { name: "Public link" }).textContent).toMatch(/without signing in/);
    fireEvent.click(screen.getByRole("button", { name: "Create public link" }));
    await waitFor(() => expect((screen.getByLabelText("Public link", { selector: "input" }) as HTMLInputElement).value)
      .toBe("https://hop.example.io/shared/T0kenT0kenT0kenT0kenT0ke"));
    expect(calls.find((c) => c.url === "/api/views/share")!.body).toEqual({ session: "Orion", name: "views-test.html", share: true });
    fireEvent.click(screen.getByRole("button", { name: "View actions" }));
    expect(screen.getByRole("button", { name: "Shared" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create public link" })).toBeTruthy());
    expect(calls.filter((c) => c.url === "/api/views/share").pop()!.body).toEqual({ session: "Orion", name: "views-test.html", share: false });
  });

  it("a shared view says so on its card, and its link is hop's outside address", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    const shared = items.map((i) => (i.name === "agent-result.md" ? { ...i, share: "S1S1S1S1S1S1S1S1S1S1S1S1" } : i));
    vi.stubGlobal("fetch", routed(shared, calls));
    render(<ViewsPanel session="Orion" sessions={[{ name: "Orion", internalName: "Orion" }]} onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".vg-card").length).toBe(2));
    const cards = document.querySelectorAll(".vg-card");
    expect(cards[0].querySelector(".vg-shared")?.textContent).toBe("Shared");
    expect(cards[1].querySelector(".vg-shared")).toBeNull();
    fireEvent.click(cards[0]);
    fireEvent.click(screen.getByRole("button", { name: "View actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Shared" }));
    expect((screen.getByLabelText("Public link", { selector: "input" }) as HTMLInputElement).value)
      .toBe("https://hop.example.io/shared/S1S1S1S1S1S1S1S1S1S1S1S1");
  });
});
