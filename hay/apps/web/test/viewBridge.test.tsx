import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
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
});
