import { useEffect, useRef, useState } from "react";
import { chatText } from "../utils/chatData";
import { carryDraft } from "../utils/chatDraft";
import { spell } from "../utils/chatTimeline";
import type { ChatItem } from "./ChatView";

/** What the agent is on right now, from the end of its transcript. */
export const stepNow = (items: ChatItem[]): { label: string; since: number } => {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "tool" && it.status === "running") return { label: it.label, since: it.at };
    if (it.kind === "thinking") return { label: "Thinking", since: it.at };
    if (it.kind === "user") return { label: "Reading your message", since: it.at };
    if (it.kind === "tool") return { label: "Working", since: it.at };
  }
  return { label: "Working", since: 0 };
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

export const ChatWorking = ({ session, items, agent, onNote, onStopped }: {
  session: string; items: ChatItem[]; agent: string; onNote: (note: string | null) => void; onStopped: () => void;
}) => {
  const [stopping, setStopping] = useState(false);
  const { label, since } = stepNow(items);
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
      <Clock since={since} />
      <button type="button" className="chat-now-stop" onClick={() => void stop()} disabled={stopping} title={`Stop ${agent}, as Esc does in Terminal`}>{stopping ? "Stopping…" : "Stop"}</button>
    </div>
  );
};
