import { useSyncExternalStore } from "react";

// Hop restores sessionStorage with each Mac window. Each session has its own
// draft. A read-only partner view never reads or writes a local draft.
const fallback = new Map<string, string>();
const pending = new Map<string, { typing: string; messages: { text: string }[] }>();
const listeners = new Set<() => void>();
const keyOf = (session: string | null) => "hop_chat_draft:" + session;
const store = (key: string, text: string) => {
  try {
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
    fallback.delete(key);
  } catch { fallback.set(key, text); }
  listeners.forEach((notify) => notify());
};
const stored = (key: string) => {
  if (fallback.has(key)) return fallback.get(key)!;
  try { return sessionStorage.getItem(key) || ""; } catch { return ""; }
};

/**
 * Terminal and Chat share one unsent message: it goes where you go. It is
 * moved once, at the switch, so typing in either costs nothing extra. What
 * can't be moved whole (a pasted block, a question on screen) stays put.
 */
export const carryDraft = async (session: string, to: "chat" | "terminal") => {
  const key = keyOf(session);
  if (pending.has(key)) return;
  const text = to === "terminal" ? stored(key) : "";
  if (to === "terminal") {
    if (!text.trim()) return;
    store(key, "");
  }
  let back = text;
  try {
    const res = await fetch("/api/sessions/draft", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: session, op: to === "chat" ? "take" : "put", ...(text ? { text } : {}) })
    });
    const d = await res.json().catch(() => ({})) as { status?: string; text?: string };
    if (res.ok && d.status === "moved") back = to === "chat" ? d.text || "" : "";
  } catch { /* it stays where it was */ }
  if (!back) return;
  const active = pending.get(key);
  if (active) active.typing = [back, active.typing].filter(Boolean).join("\n");
  store(key, [back, stored(key)].filter(Boolean).join("\n"));
};
/** Bring in what was written while the session was known by another name. */
export const adoptDraft = (names: (string | null | undefined)[], session: string) => {
  const key = keyOf(session);
  for (const from of new Set(names.filter((n) => n && n !== session).map((n) => keyOf(n!)))) {
    const text = stored(from);
    if (!text || pending.has(from) || pending.has(key)) continue;
    const here = stored(key);
    store(key, !here || here === text ? text : text + "\n" + here);
    store(from, "");
  }
};
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

export const useChatDraft = (session: string | null) => {
  const key = keyOf(session);
  const read = () => {
    if (!session) return "";
    const active = pending.get(key);
    if (active) return active.typing;
    return stored(key);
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
    store(key, text);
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
