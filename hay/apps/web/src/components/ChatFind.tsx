import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseInline, parseMarkdown, type MdBlock, type MdInline } from "../utils/markdown";
import { chatParts, dataText } from "../utils/chatData";
import { findRanges } from "../utils/frameFind";
import { personalPrompt, promptParts } from "../utils/chatTimeline";
import { splitReply } from "../utils/chatReplyTo";
import type { ChatItem } from "./ChatView";

type Message = Extract<ChatItem, { kind: "user" | "assistant" }>;
export type ChatJump = { item: Message; query: string };
export type ChatStar = { id: string; kind: "user" | "assistant"; at: number; text: string; pos?: number };
/** A message found further back than what is loaded. `cursor` opens its page. */
export type ChatHit = { id: string; kind: "user" | "assistant"; at: number; before: string; match: string; after: string;
  origin?: string; by?: string; progress?: boolean; cursor: string };

const time = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const dateTime = new Intl.DateTimeFormat([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export const chatTime = (at: number, today = new Date().toDateString()) => {
  const date = new Date(at);
  if (!at || !Number.isFinite(date.getTime())) return "";
  return (date.toDateString() === today ? time : dateTime).format(date);
};

/** Named only where the conversation jumps: another day, or an hour or more later. */
export const timeJump = (from: number, at: number) => {
  const date = new Date(at), now = new Date();
  if (!at || !Number.isFinite(date.getTime())) return "";
  const day = date.toDateString();
  if (from && at - from < 3600_000 && new Date(from).toDateString() === day) return "";
  if (day === now.toDateString()) return "Today, " + time.format(date);
  now.setDate(now.getDate() - 1);
  return day === now.toDateString() ? "Yesterday, " + time.format(date) : dateTime.format(date);
};

// Use visible words for both the preview and the match. Keep code literal.
const words = (nodes: MdInline[]): string => nodes.map((node) =>
  "v" in node ? node.v : "c" in node ? words(node.c) : node.t === "img" ? node.alt : " ").join("");
const inlineText = (s: string) => words(parseInline(s));
const blockText = (blocks: MdBlock[]): string => blocks.map((b) => {
  switch (b.kind) {
    case "p": case "h": return inlineText(b.text);
    case "code": return b.text;
    case "quote": return blockText(b.blocks);
    case "list": return b.items.map((it) => blockText(it.blocks)).join(" ");
    case "table": return [b.head, ...b.rows].map((r) => r.map(inlineText).join(" ")).join(" ");
    case "hr": return "";
  }
}).join(" ");

const searchText = new WeakMap<Message, { text: string; lower: string }>();
const indexMessages = (items: ChatItem[]) => {
  const messages = items.filter((it): it is Message => it.kind === "user" || it.kind === "assistant");
  let personal = false;
  const indexed = messages.map((item) => {
    if (item.kind === "user") personal = personalPrompt(item);
    let entry = searchText.get(item);
    if (!entry) {
      const text = chatParts(item.kind === "user" ? splitReply(item.text).body : item.markdown, item.kind === "assistant")
        .map((part) => typeof part !== "string" ? dataText(part) : item.kind === "user" ? part : blockText(parseMarkdown(part)))
        .join(" ").replace(/\s+/g, " ").trim();
      entry = { text, lower: text.toLowerCase() };
      searchText.set(item, entry);
    }
    return { item, ...entry, personal, preview: "" };
  });
  let reply = "";
  for (const entry of indexed.reverse()) {
    if (entry.item.kind === "user") {
      entry.preview = reply;
      reply = "";
    } else if (!reply) reply = entry.text;
  }
  return indexed;
};

type Props = {
  items: ChatItem[];
  agent: string;
  readOnly: boolean;
  onGo: (destination: ChatJump) => void;
  onClose: () => void;
  onEarlier?: () => void;
  loadingEarlier?: boolean;
  chapter?: string;
  /** Looks through the whole conversation, where hop can. */
  searchAll?: (query: string, signal: AbortSignal) => Promise<{ hits: ChatHit[]; more: boolean } | null>;
  onHit?: (hit: ChatHit, query: string) => void;
  stars?: ChatStar[];
  onStar?: (star: ChatStar) => void;
};

// Mounted only while finding. With an empty query this is a jump list of
// recent prompts. A search also includes messages tucked into activity.
export const ChatFind = ({ items, agent, readOnly, onGo, onClose, onEarlier, loadingEarlier, chapter, searchAll, onHit, stars, onStar }: Props) => {
  const chapters = chapter !== undefined;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(chapter ?? "");
  const [mine, setMine] = useState(false);
  const messages = useMemo(() => indexMessages(items), [items]);
  const needle = query.trim().replace(/\s+/g, " ").toLowerCase();
  const prompts = messages.filter(({ item }) => item.kind === "user");
  const canNarrow = !chapters && !readOnly && prompts.some((p) => p.personal) && prompts.some((p) => !p.personal);
  const source = chapters ? prompts.filter((m) => m.personal).reverse() : needle || !prompts.length ? messages : prompts;
  const results = source.filter((m) => (!mine || !canNarrow || m.personal) && m.lower.includes(needle));
  const [past, setPast] = useState<{ needle: string; hits: ChatHit[]; more: boolean; failed?: boolean } | null>(null);
  const deep = !chapters && !!searchAll && needle.length >= 2;
  useEffect(() => {
    if (!deep) return;
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      searchAll!(needle, stop.signal).then((found) => setPast({ needle, hits: found?.hits ?? [], more: !!found?.more, failed: !found }),
        () => { if (!stop.signal.aborted) setPast({ needle, hits: [], more: false, failed: true }); });
    }, 250);
    return () => { window.clearTimeout(timer); stop.abort(); };
  }, [deep, needle, searchAll]);
  const found = deep && past?.needle === needle ? past : null;
  const loaded = useMemo(() => new Set(messages.map((m) => m.item.id)), [messages]);
  const older = mine ? [] : found?.hits.filter((h) => !loaded.has(h.id)) ?? [];
  const count = results.length + older.length;
  const ids = [...results.map((r) => r.item.id), ...older.map((h) => h.id)];
  const current = Math.max(0, ids.indexOf(selected));
  const go = (item: Message) => onGo({ item, query: needle });

  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView?.({ block: chapters ? "center" : "nearest" });
  }, [current, needle, mine, chapters]);

  return (
    <div className="chat-find-menu" role="dialog" aria-label={chapters ? "Chapters" : "Find in chat"}>
      <div className="chat-find-field">
        <input ref={input} role="combobox" aria-expanded="true" aria-controls={id} autoComplete="off" spellCheck={false}
               aria-activedescendant={count ? id + "-" + current : undefined}
               value={query} maxLength={180} aria-label={chapters ? "Search your prompts" : "Search messages"}
               placeholder={chapters ? "Search your prompts…" : "Search messages…"}
               onChange={(e) => { setSelected(""); setQuery(e.target.value); }}
               onKeyDown={(e) => {
                 if (e.nativeEvent.isComposing || !count) return;
                 if (e.key === "Enter") { e.preventDefault(); if (current < results.length) go(results[current].item); else onHit?.(older[current - results.length], needle); }
                 if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                   e.preventDefault();
                   const next = (current + (e.key === "ArrowUp" ? -1 : 1) + count) % count;
                   setSelected(ids[next]);
                 }
               }} />
        <button type="button" aria-label="Close search" onClick={onClose}>×</button>
      </div>
      <div className="chat-find-info">
        <span role="status">{chapters ? `${results.length} chapter${results.length === 1 ? "" : "s"} from your prompts` : needle ? `${count}${found?.more ? "+" : ""} matching message${count === 1 ? "" : "s"}${deep && !found ? ", looking further back…" : ""}`
          : prompts.length ? "Recent prompts" : "Recent messages"}</span>
        {canNarrow && (
          <button type="button" aria-pressed={mine} title="My prompts and their replies"
                  onClick={() => { setMine(!mine); setSelected(""); input.current?.focus({ preventScroll: true }); }}>Only mine</button>
        )}
      </div>
      {chapters && !!stars?.length && !needle && (
        <div className="chat-find-stars" aria-label="Starred" role="group">
          {[...stars].reverse().map((s) => (
            <button key={s.id} type="button" onClick={() => onStar?.(s)}>
              <span aria-hidden="true">★</span><span className="chat-find-text">{s.text}</span><time>{chatTime(s.at)}</time>
            </button>
          ))}
        </div>
      )}
      <div className={"chat-find-list" + (chapters ? " chapters" : "")} id={id} role="listbox" aria-label={chapters ? "Jump to chapter" : "Jump to message"} ref={list}>
        {results.map(({ item, text, preview, lower }, i) => {
          const at = lower.indexOf(needle);
          const start = Math.max(0, at - 24);
          const author = item.kind === "user" ? promptParts(item, readOnly).author : item.progress ? "Update" : agent;
          return (
            <button key={item.id} type="button" id={id + "-" + i} role="option" tabIndex={-1}
                    aria-current={chapter === item.id ? "location" : undefined} aria-selected={i === current} onMouseDown={(e) => e.preventDefault()} onClick={() => go(item)}>
              <span className="chat-find-author">
                {chapters ? <span>{chapter === item.id ? "Reading here" : ""}</span> : <span>{author}</span>}
                <time>{chatTime(item.at)}</time>
              </span>
              <span className="chat-find-text">
                {start > 0 && "…"}{text.slice(start, at)}
                {needle && <mark>{text.slice(at, at + needle.length)}</mark>}
                {text.slice(at + needle.length, at + needle.length + 160)}
              </span>
              {!needle && preview && <span className="chat-find-preview">{preview.slice(0, 160)}</span>}
            </button>
          );
        })}
        {older.map((h, j) => {
          const i = results.length + j;
          return (
            <button key={h.id} type="button" id={id + "-" + i} role="option" tabIndex={-1} aria-selected={i === current} className={j ? undefined : "chat-find-older"}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => onHit?.(h, needle)}>
              <span className="chat-find-author">
                <span>{h.kind === "user" ? h.by || (h.origin && h.origin !== "you" ? "Automatic" : "You") : h.progress ? "Update" : agent}</span>
                <time>{chatTime(h.at)}</time>
              </span>
              <span className="chat-find-text">{h.before}<mark>{h.match}</mark>{h.after}</span>
            </button>
          );
        })}
      </div>
      {!count && !(deep && !found) && <div className="chat-find-empty">{needle ? (found && !found.failed ? "No matches in this conversation." : "No matches in loaded messages.") : "No messages yet."}</div>}
      {onEarlier && (!needle || !found || found.failed) && !(deep && !found) && <button type="button" className="chat-more-btn" disabled={loadingEarlier} onClick={onEarlier}>
        {loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
      </button>}
    </div>
  );
};

// Scroll just the conversation. A match can sit deep in a reply or in
// a horizontally scrolled code block or table. Do not take the selection.
export const revealMessage = (feed: HTMLElement, { item, query }: ChatJump) => {
  const row = Array.from(feed.querySelectorAll<HTMLElement>("[data-chat-id]")).find((r) => r.dataset.chatId === item.id);
  if (!row) return;
  const body = row.querySelector<HTMLElement>(".chat-user-text, .chat-assistant-body");
  const hits = query && body ? findRanges(document, query, body) : [];
  const first = hits[0]?.getBoundingClientRect?.();
  const offset = first ? Math.min(120, feed.clientHeight / 4) : 14;
  feed.scrollTop += (first || row.getBoundingClientRect()).top - feed.getBoundingClientRect().top - offset;
  const box = hits[0]?.startContainer.parentElement?.closest(".prose-table, pre");
  if (box && first) {
    const rect = box.getBoundingClientRect();
    const pinned = box.classList.contains("pinned") ? box.querySelector("th")?.clientWidth ?? 0 : 0;
    if (pinned && hits[0].startContainer.parentElement?.closest("th:first-child, td:first-child")) box.scrollLeft = 0;
    else if (first.left < rect.left + pinned || first.right > rect.right) box.scrollLeft += first.left - rect.left - pinned - 12;
  }
  if (hits.length && typeof Highlight !== "undefined" && window.CSS?.highlights) {
    const paint = new Highlight(...hits);
    CSS.highlights.set("chat-match", paint);
    return () => { if (CSS.highlights.get("chat-match") === paint) CSS.highlights.delete("chat-match"); };
  }
  row.classList.add("chat-picked");
  return () => row.classList.remove("chat-picked");
};
