import { useEffect, useRef, useState } from "react";
import { chatText } from "../utils/chatData";
import { carryDraft } from "../utils/chatDraft";
import { spell } from "../utils/chatTimeline";
import type { ChatItem } from "./ChatView";

/** What the agent is on right now, from the end of its transcript. Between
 *  steps it is thinking about the next: what it just did says more. */
export const stepNow = (items: ChatItem[]): { label: string; since: number; after?: string } => {
  let last: Extract<ChatItem, { kind: "tool" }> | undefined;
  let since = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "user") {
      if (!last && !since) return { label: "Reading your message", since: it.at };
      break;
    }
    // Steps can overlap: one still going counts, whatever finished after it began.
    if (it.kind === "tool" && it.status === "running") return { label: it.label, since: it.at };
    since ||= it.at + (it.kind === "tool" ? it.durationMs ?? 0 : 0);
    if (it.kind === "tool") last ??= it;
  }
  return { label: since ? "Thinking" : "Working", since, after: last?.label };
};

// The clock writes its own few characters, once a second and only in a
// visible page: the conversation above it is never drawn again for it.
export const Clock = ({ since }: { since: number }) => {
  const text = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const tick = () => {
      if (!text.current || document.hidden) return;
      const ms = since ? Date.now() - since : 0;
      text.current.textContent = ms >= 5000 && ms < 86_400_000 ? spell(Math.floor(ms / 1000) * 1000) : "";
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [since]);
  return <span className="chat-now-clock" ref={text} />;
};

export const ChatWorking = ({ session, items, trail, agent, onNote, onStopped }: {
  /** The row just above names the step before this one. */
  trail: boolean;
  session: string; items: ChatItem[]; agent: string; onNote: (note: string | null) => void; onStopped: () => void;
}) => {
  const [stopping, setStopping] = useState(false);
  const { label, since, after } = stepNow(items);
  const stop = async () => {
    setStopping(true);
    onNote(null);
    try {
      const res = await fetch("/api/sessions/interrupt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: session }) });
      const d = await res.json().catch(() => ({})) as { error?: string; stopped?: boolean };
      if (!res.ok) onNote(d.error || "Couldn’t stop it. Press Esc in Terminal.");
      else if (!d.stopped) onNote(`${agent} is still working. Press Stop again to stop what it started next.`);
      // A message it had not begun on comes back to be sent again.
      else await carryDraft(session, "chat");
    } catch { onNote("Couldn’t reach hop"); }
    setStopping(false);
    onStopped();
  };
  return (
    <div className="chat-now">
      <span className="chat-working-dot" aria-hidden="true" />
      <span className="chat-now-label" title={chatText(label)}>{chatText(label)}</span>
      {after && !trail && <span className="chat-now-after" title={chatText(after)}>after: {chatText(after)}</span>}
      <Clock since={since} />
      <button type="button" className="chat-now-stop" onClick={() => void stop()} disabled={stopping} title={`Stop ${agent}, as Esc does in Terminal`}>{stopping ? "Stopping…" : "Stop"}</button>
    </div>
  );
};
