import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseInline, parseMarkdown, type MdBlock, type MdInline } from "../utils/markdown";
import { chatParts, chatText, dataText } from "../utils/chatData";
import { findRanges } from "../utils/frameFind";
import type { ChatItem } from "./ChatView";

type Message = Extract<ChatItem, { kind: "user" | "assistant" }>;
export type ChatJump = { item: Message; query: string };

const time = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const dateTime = new Intl.DateTimeFormat([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export const chatTime = (at: number) => {
  const date = new Date(at);
  if (!at || !Number.isFinite(date.getTime())) return "";
  return (date.toDateString() === new Date().toDateString() ? time : dateTime).format(date);
};

type Prompt = Extract<Message, { kind: "user" }>;
export const personalPrompt = (item: Prompt): boolean =>
  (!item.origin || item.origin === "you") && !/^\s*\[hop(?: check-back)?\]/i.test(item.text);

// Put routing labels beside the author. A view reply or a Markdown link
// written by the person is part of their message, not an automation tag.
export const promptParts = (item: Prompt, readOnly: boolean) => {
  const tags: string[] = [];
  if (personalPrompt(item)) return { author: readOnly ? "User" : "You", tags, text: item.text };
  let text = item.text;
  let check = item.origin === "checkback";
  let by = item.by;
  for (let i = 0; i < 5; i++) {
    const m = /^\s*\[([A-Za-z][^\]\n]{0,199})\](?!\()\s*/.exec(text);
    if (!m) break;
    const tag = m[1].trim();
    if (/^hop check-back$/i.test(tag)) check = true;
    else if (/^hop$/i.test(tag)) by ||= "hop";
    else if (!by || tag !== by) tags.push(chatText(tag));
    text = text.slice(m[0].length);
  }
  const author = check ? "Check-back" : item.origin === "loop" ? "Scheduled loop" :
    by ? `From ${chatText(by)}` : "From agent";
  return { author, tags, text };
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

const indexMessages = (items: ChatItem[]) => {
  const messages = items.filter((it): it is Message => it.kind === "user" || it.kind === "assistant");
  let personal = false;
  const indexed = messages.map((item) => {
    if (item.kind === "user") personal = personalPrompt(item);
    const text = chatParts(item.kind === "user" ? item.text : item.markdown, item.kind === "assistant")
      .map((part) => typeof part !== "string" ? dataText(part) : item.kind === "user" ? part : blockText(parseMarkdown(part)))
      .join(" ").replace(/\s+/g, " ").trim();
    return { item, text, lower: text.toLowerCase(), personal, preview: "" };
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
};

// Mounted only while finding. With an empty query this is a jump list of
// recent prompts. A search also includes messages tucked into activity.
export const ChatFind = ({ items, agent, readOnly, onGo, onClose, onEarlier, loadingEarlier, chapter }: Props) => {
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
  const current = Math.max(0, results.findIndex(({ item }) => item.id === selected));
  const go = (item: Message) => onGo({ item, query: needle });

  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView?.({ block: chapters ? "center" : "nearest" });
  }, [current, needle, mine, chapters]);

  return (
    <div className="chat-find-menu" role="dialog" aria-label={chapters ? "Chapters" : "Find in chat"}>
      <div className="chat-find-field">
        <input ref={input} role="combobox" aria-expanded="true" aria-controls={id} autoComplete="off" spellCheck={false}
               aria-activedescendant={results.length ? id + "-" + current : undefined}
               value={query} maxLength={180} aria-label={chapters ? "Search your prompts" : "Search messages"}
               placeholder={chapters ? "Search your prompts…" : "Search messages…"}
               onChange={(e) => { setSelected(""); setQuery(e.target.value); }}
               onKeyDown={(e) => {
                 if (e.nativeEvent.isComposing || !results.length) return;
                 if (e.key === "Enter") { e.preventDefault(); go(results[current].item); }
                 if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                   e.preventDefault();
                   const next = (current + (e.key === "ArrowUp" ? -1 : 1) + results.length) % results.length;
                   setSelected(results[next].item.id);
                 }
               }} />
        <button type="button" aria-label="Close search" onClick={onClose}>×</button>
      </div>
      <div className="chat-find-info">
        <span role="status">{chapters ? `${results.length} chapter${results.length === 1 ? "" : "s"} from your prompts` : needle ? `${results.length} matching message${results.length === 1 ? "" : "s"}`
          : prompts.length ? "Recent prompts" : "Recent messages"}</span>
        {canNarrow && (
          <button type="button" aria-pressed={mine} title="My prompts and their replies"
                  onClick={() => { setMine(!mine); setSelected(""); input.current?.focus({ preventScroll: true }); }}>Only mine</button>
        )}
      </div>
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
      </div>
      {!results.length && <div className="chat-find-empty">{needle ? "No matches in loaded messages." : "No messages yet."}</div>}
      {onEarlier && <button type="button" className="chat-more-btn" disabled={loadingEarlier} onClick={onEarlier}>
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
