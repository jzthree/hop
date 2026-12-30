import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ChatItem, ChatSnapshot } from "../components/ChatView";
import { activitySummary } from "./chatTimeline";

/** Everything in order; the person's own chat; or that with agent chat beside it. */
export type ChatMode = "all" | "mine" | "side";
const modes: Record<string, ChatMode> = { all: "all", mine: "mine", side: "side", full: "all", conversation: "mine" };
// A session opens in the mode last chosen for it, or else the last one chosen anywhere.
export const savedMode = (key: string): ChatMode => {
  try {
    return modes[localStorage.getItem("hop_chat_timeline:" + key) ?? ""] ??
      modes[localStorage.getItem("hop_chat_timeline") ?? ""] ?? "mine";
  } catch { return "mine"; }
};
export const saveMode = (key: string, mode: ChatMode) => {
  try {
    localStorage.setItem("hop_chat_timeline:" + key, mode);
    localStorage.setItem("hop_chat_timeline", mode);
  } catch {}
};

export const savedPaneWidth = (): number | null => {
  try { return Number(localStorage.getItem("hop_chat_pane_w")) || null; } catch { return null; }
};
export const savePaneWidth = (w: number | null) => {
  try { localStorage.setItem("hop_chat_pane_w", String(w ?? "")); } catch {}
};

type Cursor = { id: string; at: number; running: boolean };
const cursor = (item: ChatItem): Cursor => ({
  id: item.id, at: item.at, running: item.kind === "tool" && item.status === "running"
});
const since = (key: string, snapshot: ChatSnapshot) => {
  const { items, hasMore } = snapshot;
  if (!items?.length) return null;
  let seen: Cursor | null;
  try { seen = JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
  if (!seen || typeof seen.id !== "string") return null;
  const index = items.findIndex((it) => it.id === seen.id && it.at === seen.at);
  // A running tool can finish in place. If the cursor fell off the tail,
  // only count dated records we can actually see and label the partial count.
  const fresh = index >= 0 ? items.slice(index + (seen.running && !cursor(items[index]).running ? 0 : 1))
    : items.filter((it) => seen.at > 0 && it.at > seen.at);
  const summary = activitySummary(fresh);
  if (!summary.counts && !summary.result) return null;
  return { ...summary, partial: index < 0 && hasMore, first: fresh[0].id };
};

// Freeze the recap at the first fresh response per visit. Old pages, hidden
// tabs and live output below the reader don't advance the cursor.
export const useChatVisit = (session: string, hidden: boolean, atEnd: boolean, snap: ChatSnapshot | null,
                             feed: RefObject<HTMLElement | null>) => {
  const key = "hop_chat_seen:" + session;
  const [visible, setVisible] = useState(!document.hidden);
  const active = !hidden && visible;
  const started = useRef(false);
  const [recap, setRecap] = useState<ReturnType<typeof since>>(null);
  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (!active) {
      started.current = false;
      setRecap(null);
    }
  }, [active]);
  const arrive = useCallback((data: ChatSnapshot) => {
    if (started.current || document.hidden) return;
    started.current = true;
    setRecap(since(key, data));
  }, [key]);
  const tail = snap?.items?.[snap.items.length - 1];
  useEffect(() => {
    const el = feed.current;
    if (!active || !atEnd || !tail || !started.current || !el || el.scrollHeight - el.scrollTop - el.clientHeight > 2) return;
    try { localStorage.setItem(key, JSON.stringify(cursor(tail))); } catch {}
  }, [active, atEnd, key, tail, feed]);
  return { active, arrive, recap, dismiss: () => setRecap(null) };
};
