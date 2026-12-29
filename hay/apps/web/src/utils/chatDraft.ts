import { useSyncExternalStore } from "react";

// Hop restores sessionStorage with each Mac window. Each session has its own
// draft. A read-only partner view never reads or writes a local draft.
const fallback = new Map<string, string>();
const pending = new Map<string, { typing: string; messages: { text: string }[] }>();
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

export const useChatDraft = (session: string | null) => {
  const key = "hop_chat_draft:" + session;
  const read = () => {
    if (!session) return "";
    const active = pending.get(key);
    if (active) return active.typing;
    if (fallback.has(key)) return fallback.get(key)!;
    try { return sessionStorage.getItem(key) || ""; } catch { return ""; }
  };
  const draft = useSyncExternalStore(subscribe, read);
  const write = (next: string) => {
    if (!session) return;
    const active = pending.get(key);
    let text = next;
    if (active) {
      active.typing = next;
      text = [...active.messages.map((m) => m.text), next].filter(Boolean).join("\n");
    }
    try {
      if (text) sessionStorage.setItem(key, text);
      else sessionStorage.removeItem(key);
      fallback.delete(key);
    } catch { fallback.set(key, text); }
    listeners.forEach((notify) => notify());
  };

  // Clear the input immediately, but keep the text recoverable until Hop
  // confirms delivery or queuing. A reply can arrive after a session switch.
  const beginSend = () => {
    const active = pending.get(key) ?? { typing: "", messages: [] };
    const message = { text: draft };
    active.messages.push(message);
    pending.set(key, active);
    write("");
    return (confirmed: boolean) => {
      active.messages.splice(active.messages.indexOf(message), 1);
      if (!active.messages.length) pending.delete(key);
      write(confirmed ? active.typing : [message.text, active.typing].filter(Boolean).join("\n"));
    };
  };
  return [draft, write, beginSend] as const;
};
