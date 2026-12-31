import type { ChatItem, ChatSnapshot } from "../components/ChatView";
import { chatText } from "./chatData";

export type ChatPage = ChatSnapshot & { page?: string; shared?: { start: number; count: number } };

// Full snapshots still arrive from older servers and after cache eviction.
// Reuse only identical rows. A matching id alone misses completed tools.
const sameItem = (a: ChatItem, b: ChatItem) => {
  const keys = Object.keys(a) as (keyof ChatItem)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

// Always reconstruct against the last *wire page*, never a timeline with
// older history prepended, a search result, or a locally queued message.
export const restorePage = (next: ChatPage, previous: ChatPage | null): ChatPage | null => {
  if (next.unchanged) return next;
  const prior = previous?.session === next.session && previous?.machine === next.machine ? previous : null;
  const { shared, items } = next;
  if (shared) {
    const { start, count } = shared;
    if (!prior?.page || !next.page || !Number.isInteger(start) || start < 0 ||
        !Number.isInteger(count) || count < 1 || start + count > prior.items.length) return null;
    const prefix = start === 0 && count === prior.items.length ? prior.items : prior.items.slice(start, start + count);
    return { ...next, items: items.length ? prefix.concat(items) : prefix };
  }
  if (!prior || !items.length || !prior.items.length) return next;
  const start = prior.items.findIndex((it) => it.id === items[0].id);
  if (start < 0) return next;
  const rows = items.map((it, i) => {
    const old = prior.items[start + i];
    return old && old.id === it.id && sameItem(old, it) ? old : it;
  });
  const identical = !start && rows.length === prior.items.length && rows.every((row, i) => row === prior.items[i]);
  return { ...next, items: identical ? prior.items : rows };
};

// The raw items are immutable. Only decode a command or thinking block once
// while it is still on the screen, including history loaded by scrolling.
const decoded = new WeakMap<ChatItem, ChatItem>();
export const displayItem = (item: ChatItem): ChatItem => {
  if (item.kind !== "tool" && item.kind !== "thinking") return item;
  const found = decoded.get(item);
  if (found) return found;
  const row = item.kind === "tool" ? { ...item, label: chatText(item.label) } : { ...item, text: chatText(item.text) };
  decoded.set(item, row);
  return row;
};
