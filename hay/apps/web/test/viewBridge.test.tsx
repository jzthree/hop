import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { ViewsPanel } from "../src/components/ViewsPanel";
import { useViewBridge, type Proposal } from "../src/utils/viewBridge";

const say = (source: Window | null, data: unknown) => act(async () => {
  window.dispatchEvent(new MessageEvent("message", { data, source, origin: "null" }));
  await new Promise((r) => setTimeout(r, 5));
});

describe("what a page in the reader may ask of hop", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is about the view on show, from its own frame, and sends only what its person confirms", async () => {
    const calls: [string, string][] = [];
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      calls.push([path, String(init?.body || "")]);
      return { ok: true, json: async () => ({ ok: true }) };
    }));
    let proposal: Proposal | null = null;
    const open = vi.fn();
    const Page = () => {
      const box = useRef<HTMLDivElement | null>(null);
      useViewBridge({ session: "s_1", name: "a.html" }, box, { open, propose: (p) => { proposal = p; }, sent: () => {} });
      return <div ref={box}><iframe title="t" /></div>;
    };
    const { container } = render(<Page />);
    const w = container.querySelector("iframe")!.contentWindow!;
    const back = vi.spyOn(w, "postMessage").mockImplementation(() => {});

    await say(window, { hopView: 1, id: 1, op: "save", values: { a: 1 } });
    expect(calls).toHaveLength(0);

    await say(w, { hopView: 1, id: 2, op: "save", values: { a: 1 }, session: "s_other", name: "b.html" });
    expect(calls).toEqual([["/api/views/saved", JSON.stringify({ session: "s_1", name: "a.html", values: { a: 1 } })]]);

    await say(w, { hopView: 1, id: 3, op: "send", text: "Run it" });
    expect(proposal!.text).toBe("Run it");
    expect(calls).toHaveLength(1);
    await say(w, { hopView: 1, id: 4, op: "send", text: "And this" });
    expect(proposal!.text).toBe("Run it");
    await act(async () => { proposal!.answer(null); await new Promise((r) => setTimeout(r, 5)); });
    expect(proposal).toBeNull();
    expect(calls).toHaveLength(1);
    expect(back).toHaveBeenCalledWith(expect.objectContaining({ id: 3, error: "cancelled" }), "*");

    await say(w, { hopView: 1, op: "open", href: "https://elsewhere.example/view/s/x.html" });
    await say(w, { hopView: 1, op: "open", href: "/api/sessions" });
    expect(open).not.toHaveBeenCalled();
    await say(w, { hopView: 1, op: "open", href: "/view/s_2/b.html/inline" });
    expect(open).toHaveBeenCalledWith("s_2", "b.html");
  });

  it("in Views: a published file's button shows its words, and Send sends them once", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/views/reply") { sent.push(JSON.parse(String(init?.body))); return { ok: true, json: async () => ({ ok: true, item: { id: "v1", role: "user", text: "Run it", at: 1, status: "queued" } }) }; }
      return { ok: true, json: async () => ({ items: url === "/api/views" ? [{ session: "s_1", name: "a.html", title: "A", kind: "file", path: "/view/s_1/a.html/inline", bytes: 1, mtime: 1 }] : [] }) };
    }));
    const { container } = render(<ViewsPanel session="s_1" item="a.html" onClose={() => {}} />);
    await waitFor(() => expect(container.ownerDocument.querySelector("iframe.views-frame")).toBeTruthy());
    const w = container.ownerDocument.querySelector<HTMLIFrameElement>("iframe.views-frame")!.contentWindow!;
    // (Listening starts just after the frame is drawn; a real page is still loading then.)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vi.spyOn(w, "postMessage").mockImplementation(() => {});
    await say(w, { hopView: 1, id: 1, op: "send", text: "Run it" });
    const asked = screen.getByRole("alertdialog", { name: "Send this?" });
    expect(asked.textContent).toContain("Run it");
    expect(sent).toHaveLength(0);
    fireEvent.click(asked.querySelector("button.primary")!);
    await waitFor(() => expect(sent).toEqual([{ session: "s_1", name: "a.html", text: "Run it", button: true }]));
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Send this?" })).toBeNull());
    // ⌘F pressed inside the page: the bar opens with the cursor in it.
    await say(w, { hopView: 1, op: "key", key: "f", mod: true });
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector(".frame-find input")));
  });

  it("in Views: a link view with a non-http(s) target does not render a clickable javascript href", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({
        items: url === "/api/views"
          ? [{ session: "s_1", name: "bad.html", title: "Bad link", kind: "link", target: "javascript:void(0)", path: "/view/s_1/bad.html/inline", bytes: 1, mtime: 1 }]
          : []
      })
    })));
    const { container } = render(<ViewsPanel session="s_1" item="bad.html" onClose={() => {}} />);
    await waitFor(() => expect(container.querySelector(".views-link-card")).toBeTruthy());
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });
});
