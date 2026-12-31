import { createContext, useEffect, useState } from "react";
import { chatText } from "../utils/chatData";
import { Clock } from "./ChatWorking";

export type Subagent = { id: string; name: string; type?: string; state: "running" | "done" | "stopped"; startedAt: number; at: number; step: string };

/** Opens a subagent's conversation, by its id or the call that started it. */
export const OpenAgent = createContext<((id: string, name: string) => void) | null>(null);

// Finished ones stay in the strip this long. Later they are opened from the
// step that started them.
const JUST_MS = 10 * 60_000;
const QUIET_MS = 5 * 60_000;

/**
 * The agents this session's agent sent out, above the message box. It asks on
 * its own, so the conversation is never drawn again for what they do.
 */
export const ChatAgents = ({ session, busy, active, onOpen, initial }: {
  session: string; busy: boolean; active: boolean; onOpen: (id: string, name: string) => void; initial?: Subagent[];
}) => {
  const [agents, setAgents] = useState<Subagent[]>(initial ?? []);
  const [picked, setPicked] = useState<boolean | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const running = agents.filter((a) => a.state === "running");
  const often = busy || running.length > 0;

  useEffect(() => {
    if (!active || initial) return;
    let stopped = false;
    let timer = 0;
    let was = "";
    const look = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const res = await fetch(`/api/sessions/subagents?${new URLSearchParams({ name: session })}`, { cache: "no-store" });
          const text = res.ok ? await res.text() : "";
          if (!stopped && text && text !== was) {
            was = text;
            setAgents((JSON.parse(text) as { agents?: Subagent[] }).agents ?? []);
          }
        } catch { /* the chat itself says when hop is away */ }
        if (!stopped) setNow((t) => Date.now() - t > 30_000 ? Date.now() : t);
      }
      if (!stopped) timer = window.setTimeout(look, often ? 3000 : 20_000);
    };
    // The conversation itself loads first.
    timer = window.setTimeout(look, 700);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [session, active, often, initial]);

  const shown = agents.filter((a) => a.state === "running" || now - a.at < JUST_MS);
  if (!shown.length) return null;
  const open = picked ?? running.length > 0;
  const rest = shown.length - running.length;
  const title = running.length
    ? `${running.length} subagent${running.length === 1 ? "" : "s"} working${rest ? `, ${rest} finished` : ""}`
    : `${rest} subagent${rest === 1 ? "" : "s"} finished`;
  return (
    <div className={"chat-queue-tray chat-agents" + (open ? "" : " folded")} role="region" aria-label="Subagents">
      <button type="button" className="chat-queue-head" aria-expanded={open} onClick={() => setPicked(!open)}>
        <span className={"chat-tool-dot st-" + (running.length ? "running" : "done")} aria-hidden="true" />
        <span className="chat-queue-title">{title}</span>
        <span className="chat-queue-hint">{open ? "" : shown.map((a) => chatText(a.name)).join(", ")}</span>
        <span className="chat-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="chat-queue-list">
        {shown.map((a) => {
          const name = chatText(a.name);
          const step = a.state === "stopped" ? "Stopped before it finished"
            : a.state === "running" && now - a.at > QUIET_MS ? `Nothing new for ${Math.round((now - a.at) / 60_000)}m`
            : chatText(a.step) || (a.state === "running" ? "Working" : "Finished");
          return (
            <button key={a.id} type="button" className={"chat-agent st-" + a.state} title={`${name}\n${step}`} onClick={() => onOpen(a.id, name)}>
              <span className={"chat-tool-dot st-" + (a.state === "stopped" ? "error" : a.state)} aria-hidden="true" />
              <span className="chat-agent-job">{name}</span>
              <span className="chat-agent-step">{step}</span>
              {a.state === "running" && <Clock since={a.startedAt} />}
            </button>
          );
        })}
      </div>}
    </div>
  );
};
