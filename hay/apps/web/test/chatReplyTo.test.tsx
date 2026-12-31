import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatView, type ChatSnapshot } from "../src/components/ChatView";
import { headForAuthor, joinReply, placeOf, quotedAgent, refOf, replyHead, splitReply, type Spoken } from "../src/utils/chatReplyTo";

const at = new Date(2026, 11, 29, 14, 10).getTime();
const answer: Spoken = { id: "a1", kind: "assistant", at, pos: 5000, markdown: "The probe stalls.\n\nTwo hosts are affected, and one is not." };
const theirs: Spoken = { id: "u2", kind: "user", at, pos: 9000, origin: "agent", by: "night-watch", text: "Run 12 has stopped early." };

describe("the quote that opens an answer", () => {
  it("says whose message, when and how to read it whole, and comes apart again", () => {
    const head = replyHead(answer);
    expect(head).toBe(`> Replying to your message of 2026-12-29 14:10 (in full: \`hop message ${refOf(answer)}\`):\n> The probe stalls.\n> Two hosts are affected, and one is not.`);
    expect(placeOf(refOf(answer))).toEqual({ pos: 5000, at });
    for (const body of ["", "Why?", "Why?\n\n> a quote of mine\n\n", "\n two lines"]) {
      const parts = splitReply(joinReply(head, body));
      expect([parts.head, parts.body]).toEqual([head, body]);
      expect(parts.to?.words).toBe("The probe stalls.\nTwo hosts are affected, and one is not.");
    }
    // As the terminal gives an empty answer back.
    expect(splitReply(head)).toMatchObject({ head, body: "" });
  });

  it("keeps a long message short, the picked words, and leaves an ordinary quote alone", () => {
    expect(replyHead({ ...answer, markdown: "word ".repeat(2000) }).length).toBeLessThan(520);
    expect(splitReply(replyHead(answer, "one is not")).to?.words).toBe("one is not");
    expect(splitReply("> Replying to nobody\n\nhello")).toMatchObject({ to: null, body: "> Replying to nobody\n\nhello" });
    // Answering an answer quotes its words, not the quote in it.
    expect(splitReply(replyHead({ id: "u", kind: "user", at, pos: 1, text: joinReply(replyHead(answer), "Why?") })).to?.words).toBe("Why?");
  });

  it("speaks to another agent of its own message", () => {
    const head = replyHead(theirs);
    expect(quotedAgent(splitReply(head).to!)).toBe("night-watch");
    expect(headForAuthor(head, "hop")).toBe("> Replying to your message to hop of 2026-12-29 14:10:\n> Run 12 has stopped early.");
    expect(splitReply(headForAuthor(head, "hop")).to).toMatchObject({ who: "your message to hop", ref: "" });
  });
});

describe("Reply in Chat", () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.unstubAllGlobals());
  const page: ChatSnapshot = {
    ok: true, session: "s1", displayName: "one", agent: "claude", model: null, phase: "done", rev: "r", transcriptFound: true, totalItems: 3, hasMore: false, pendingAsk: null,
    items: [{ id: "u1", kind: "user", at: at - 1000, pos: 10, text: "What stalls?", origin: "you" }, answer, theirs]
  };
  const open = (initial = page) => render(<ChatView session="s1" sessionLabel="one" placement="tab" initial={initial} onClose={() => {}} onOpenTerminal={() => {}}
    sessionNamed={(name) => name === "night-watch" ? "s2" : undefined} />);
  const sends = () => {
    const sent: { internalName: string; text: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/sessions/send") { sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ status: "sent" })); }
      return new Response("{}");
    }));
    return sent;
  };
  const box = () => screen.getByRole("textbox", { name: "Message one" }) as HTMLTextAreaElement;
  const replyOn = (container: HTMLElement, id: string) => fireEvent.click(container.querySelector(`[data-chat-id="${id}"] .chat-reply`)!);

  it("shows which message above the box, keeps what was typed, and sends a short quote with it", async () => {
    const sent = sends();
    const { container } = open();
    fireEvent.change(box(), { target: { value: "Which host?" } });
    replyOn(container, "a1");
    expect(box().value).toBe("Which host?");
    expect(container.querySelector(".chat-composer .chat-reply-to")).toHaveTextContent(/Claude.*The probe stalls/);
    fireEvent.change(box(), { target: { value: "Which host is fine?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ internalName: "s1", text: joinReply(replyHead(answer), "Which host is fine?") });
    await waitFor(() => expect(container.querySelector(".chat-composer .chat-reply-to")).toBeNull());
    // As sent, the quote is one line above the words.
    const row = container.querySelector('[data-chat-id^="opt-"]')!;
    expect(row.querySelector(".chat-user-text")).toHaveTextContent(/^Which host is fine\?$/);
    expect(row.querySelector(".chat-reply-to")).toHaveTextContent("The probe stalls");
  });

  it("can be taken off, and never comes before a slash command", async () => {
    const sent = sends();
    const { container } = open();
    replyOn(container, "a1");
    fireEvent.change(box(), { target: { value: "never mind" } });
    fireEvent.click(screen.getByRole("button", { name: "Don’t reply to a message" }));
    expect(box().value).toBe("never mind");
    expect(container.querySelector(".chat-composer .chat-reply-to")).toBeNull();
    replyOn(container, "a1");
    fireEvent.change(box(), { target: { value: "/compact" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent.map((s) => s.text)).toEqual(["/compact"]));
  });

  it("offers another agent's message to that agent, only where it is a session here", async () => {
    const sent = sends();
    const { container } = open();
    replyOn(container, "a1");
    expect(screen.queryByRole("button", { name: /instead$/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    replyOn(container, "u2");
    const there = screen.getByRole("button", { name: "Send to night-watch instead" });
    expect(there).toBeDisabled();
    fireEvent.change(box(), { target: { value: "Start it again" } });
    fireEvent.click(there);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ internalName: "s2", text: joinReply(headForAuthor(replyHead(theirs), "one"), "Start it again") });
    await screen.findByText("Sent to night-watch");
    expect(box().value).toBe("");
  });

  it("goes to a quoted message that is not loaded, by its place", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      asked.push(String(url));
      const q = new URL(String(url), "http://x").searchParams;
      return new Response(JSON.stringify(q.has("at") ? { ok: true, cursor: "7:5100:0" } : q.has("before") ? { ok: true, items: [answer], older: null } : { ok: true, items: [], later: null }));
    }));
    const { container } = open({ ...page, items: [{ id: "u9", kind: "user", at: at + 9000, pos: 99000, origin: "you", text: joinReply(replyHead(answer), "And now?") }] });
    fireEvent.click(screen.getByTitle("Go to this message"));
    await waitFor(() => expect(container.querySelector('[data-chat-id="a1"]')).not.toBeNull());
    expect(asked.some((u) => u.includes("at=5000"))).toBe(true);
  });
});
