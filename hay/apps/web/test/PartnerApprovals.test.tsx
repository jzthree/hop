import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PartnerApprovals, type PartnerApproval } from "../src/components/PartnerApprovals";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

const server = (waiting: PartnerApproval[], answer: object = { ok: true }) => {
  const answered: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/partners/answer") {
      const b = JSON.parse(String(init?.body)); answered.push(b);
      waiting = waiting.filter((a) => a.id !== b.id);
      return { ok: true, json: async () => answer };
    }
    return { ok: true, json: async () => ({ ok: true, approvals: waiting }) };
  }));
  return answered;
};

describe("PartnerApprovals", () => {
  it("shows nothing while nothing waits", async () => {
    server([]);
    const { container } = render(<PartnerApprovals />);
    await flush();
    expect(container.innerHTML).toBe("");
  });

  it("shows a first message whole, as text, and delivers it on a yes", async () => {
    const answered = server([{ id: "pm_1", kind: "message", partner: "bea", session: "poster", from: "sim", text: "<b>hi</b> there", at: 1 }]);
    render(<PartnerApprovals />);
    await flush();
    expect(screen.getByRole("heading").textContent).toBe("Message from bea's sim");
    expect(screen.getByText("<b>hi</b> there")).toBeTruthy();
    fireEvent.click(screen.getByText("Deliver"));
    await flush();
    expect(answered).toEqual([{ id: "pm_1", yes: true }]);
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("sends its person to a browser when this sign-in cannot answer", async () => {
    const post = vi.fn();
    vi.stubGlobal("hopNative", { platform: "mac", post });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, canAnswer: false, url: "https://hop.example", approvals: [{ id: "pm_1", kind: "message", partner: "bea", session: "poster", from: "sim", text: "hi", at: 1 }] }) })));
    render(<PartnerApprovals />);
    await flush();
    expect(screen.queryByText("Deliver")).toBeNull();
    expect(screen.getByText("hop.example")).toBeTruthy();
    fireEvent.click(screen.getByText("Approve in browser"));
    expect(post).toHaveBeenCalledWith({ type: "open-in-browser" });
  });

  it("names every session one yes would share", async () => {
    const answered = server([{ id: "pa_9", kind: "share", partner: "bea", sessions: ["poster", "sims"], at: 1 }]);
    render(<PartnerApprovals />);
    await flush();
    expect(screen.getByRole("heading").textContent).toBe("Share 2 sessions with bea?");
    expect(screen.getByLabelText("Sessions to share").textContent).toBe("poster\nsims");
    fireEvent.click(screen.getByText("Share"));
    await flush();
    expect(answered).toEqual([{ id: "pa_9", yes: true }]);
  });

  it("takes them one at a time, says no, and shows the safety number after pairing", async () => {
    const answered = server([
      { id: "pa_1", kind: "share", partner: "bea", session: "poster", at: 1 },
      { id: "pa_2", kind: "pair", partner: "cal", url: "https://cal.example", at: 2 }
    ], { ok: true, name: "cal", safety: "11111 22222 33333 44444" });
    render(<PartnerApprovals />);
    await flush();
    expect(screen.getByText("1 more waiting")).toBeTruthy();
    fireEvent.click(screen.getByText("Decline"));
    await flush();
    expect(screen.getByText("https://cal.example")).toBeTruthy();
    fireEvent.click(screen.getByText("Pair"));
    await flush();
    expect(answered).toEqual([{ id: "pa_1", yes: false }, { id: "pa_2", yes: true }]);
    expect(screen.getByText(/11111 22222 33333 44444/)).toBeTruthy();
  });
});
