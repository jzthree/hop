import { Fragment, memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { numericColumns } from "../utils/markdown";
import { CodeBlock, proseBlocks } from "../utils/prose";
import { chatDiffLine, chatParts, chatText } from "../utils/chatData";
import { displayItem, restorePage, type ChatPage } from "../utils/chatPage";
import { opensBriefly, replyParts } from "../utils/chatReply";
import { addressed, conversation, excerpt, personalPrompt, placeRuns, promptParts, runBrief, spell, viewLinks, type AgentRun, type RunPlace } from "../utils/chatTimeline";
import { savedMode, savedPaneWidth, saveMode, savePaneWidth, useChatVisit, type ChatMode } from "../utils/chatVisit";
import { usePaneLink } from "../utils/paneLink";
import { useChatDraft } from "../utils/chatDraft";
import { fileName, imageUrl, splitFiles, useChatFiles, withFiles } from "../utils/chatFiles";
import { createVoiceHold, speechRecognitionCtor } from "../utils/voiceHold";
import { SessionModeSwitch } from "./SessionMode";
import { sendToSession } from "../utils/quickReply";
import { SideHandle, SideToggle } from "./SideColumn";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { ChatMarks } from "./ChatMarks";
import { ChatFind, chatTime, revealMessage, timeJump, type ChatHit, type ChatJump, type ChatStar } from "./ChatFind";
import { ChatChanges, changesIn } from "./ChatChanges";
import { ChatQuote } from "./ChatQuote";
import { headForAuthor, joinReply, quotedAgent, placeOf, quotedName, replyHead, splitReply, type ReplyTo, type Spoken } from "../utils/chatReplyTo";
import { ChatWorking, stepNow } from "./ChatWorking";
import { useHoverStays } from "../utils/hoverStays";
import { ChatAgents, OpenAgent, type Subagent } from "./ChatAgents";
import { ChatAnswer, type PendingAsk } from "./ChatAnswer";
import { normalizeQueued, type QueuedMessage } from "./QueueCard";
import { isQueueChord } from "../utils/fullscreenChord";

// Rich GUI / Chat view over an existing hop PTY session (local or linked machine).
// Reads the normalized transcript from /api/sessions/chat (Claude Code, Codex,
// Antigravity), groups consecutive thinking & tool steps into one live trail that
// stays folded until opened and collapses to a single compact row
// once settled, shows inline diffs and hop Views links, and sends prompts via
// hop's queue-aware delivery (/api/sessions/send).

export type ChatViewLink = { session: string; name: string; href: string };

export type ChatItem =
  | { id: string; kind: "user"; at: number; pos?: number; text: string; origin?: "you" | "agent" | "checkback" | "loop"; by?: string; report?: boolean }
  | { id: string; kind: "thinking"; at: number; text: string; durationMs?: number }
  | { id: string; kind: "assistant"; at: number; pos?: number; markdown: string; progress?: boolean; views?: ChatViewLink[] }
  | {
      id: string;
      kind: "tool";
      at: number;
      name: string;
      category?: "read" | "edit" | "exec" | "search" | "other";
      label: string;
      input?: unknown;
      output?: string;
      status: "running" | "done" | "error";
      /** It sent out an agent: how to find that agent's conversation. */
      sub?: string;
      durationMs?: number;
      diff?: { path: string; patch: string };
      views?: ChatViewLink[];
    };

export type ChatSnapshot = {
  ok: boolean;
  session: string;
  displayName: string;
  machine?: string;
  agent: string | null;
  model: string | null;
  phase: string | null;
  rev: string;
  unchanged?: boolean;
  transcriptFound: boolean;
  items: ChatItem[];
  totalItems: number;
  hasMore: boolean;
  /** Just before items[0]. An interrupted turn still owes the person a reply. */
  turnStart?: "agent" | "waiting" | "interrupted";
  older?: string | null;
  pendingAsk: PendingAsk | null;
  /** Reading further back, apart from the live end. `later`: where the page after this starts. */
  past?: { later: string };
  stars?: ChatStar[];
  /** Why no agent will answer right now. */
  trouble?: { kind: "stopped" | "parked" | "exited" | "moving" | "limit" | "signedOut"; to?: string; why?: string } | null;
  queued?: QueuedMessage[];
  queuedCount?: number;
  /** What Enter does in this agent while it works. */
  onEnter?: "now" | "queue";
  /** In the agent's own queue: typed while it works, not read yet. */
  waiting?: { at: number; text: string; from: string }[];
};

/** When a message written during a turn reaches the agent. */
type Delivery = "now" | "step" | "done";
const DELIVERY: Record<Delivery, { label: string; mode: "now" | "enter" | "queue"; says: string }> = {
  now: { label: "Now", mode: "now", says: "Reaches the agent right away" },
  step: { label: "Next step", mode: "enter", says: "Read as soon as the current step ends" },
  done: { label: "When done", mode: "queue", says: "Held until the turn ends. You can still edit it" }
};
/** Its first is what Enter does in that agent's own terminal. */
const deliveriesFor = (agent: string | null | undefined, onEnter?: "now" | "queue"): Delivery[] =>
  (onEnter ?? (agent === "codex" ? "now" : "queue")) === "now" ? ["now", "done"]
    : agent === "claude" ? ["step", "now", "done"] : ["done", "now"];

type Reply = Extract<ChatItem, { kind: "assistant" }>;
type WorkItem = Extract<ChatItem, { kind: "thinking" | "tool" }> | Reply;
type MergedWorkItem =
  | { id: string; kind: "thinking"; at: number; text: string; durationMs?: number; count: number }
  | Reply
  | Extract<ChatItem, { kind: "tool" }>;

type Props = {
  session: string;
  sessionLabel: string;
  fontSize?: number;
  placement: "tab" | "side" | "sheet";
  hidden?: boolean;
  onClose: () => void;
  onOpenTerminal: () => void;
  onToggleSide?: () => void;
  onResizeSide?: (w: number | null) => void;
  onOpenView?: (session: string, name: string) => void;
  onSent?: () => void;
  /** The session another agent's name stands for, to answer it there. */
  sessionNamed?: (name: string) => string | undefined;
  /** Other sessions with a question or an unread answer for the person. */
  needYou?: number;
  onNextNeedingYou?: () => void;
  /** The latest answer was on screen long enough to be read. */
  onRead?: () => void;
  /** Session queue from App (fallback before chat API returns its own queued list). */
  queued?: QueuedMessage[];
  queuedCount?: number;
  onQueueOp?: (op: "now" | "edit" | "retry" | "cancel", id: string, text?: string) => Promise<void> | void;
  /** Tests: inject initial data without fetching. */
  initial?: ChatSnapshot;
  pollMs?: number;
  /** Read from here instead: someone else's session, shown and never written to. */
  readFrom?: string;
  /** What is read is a subagent's: its own prompts are another agent's. */
  subagent?: boolean;
  /** Tests: the subagents, without asking. */
  initialAgents?: Subagent[];
};

type GroupedEntry =
  | { kind: "message"; item: Extract<ChatItem, { kind: "user" | "assistant" }> }
  | AgentRun
  | { kind: "activity"; id: string; items: WorkItem[] };

const AGENT_LABEL: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity"
};

const icons = {
  right: "M9 5l7 7-7 7",
  find: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM15.5 15.5 21 21",
  chapters: "M4 5v14M9 5h11M9 12h8M9 19h10",
  star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.500 9.7l5.900-.8z",
  copy: "M9 9h11v12H9zM15 6V3H4v12h2",
  check: "M4 12l5 5L20 6",
  send: "M12 20V4m-7 7 7-7 7 7",
  queue: "M4 5h16M4 11h9M4 17h6m8-3v7m-3.5-3.5h7",
  view: "M4 3h11l5 5v13H4zM14 3v6h6M8 13h8m-8 4h5",
  latest: "M12 4v16m-7-7 7 7 7-7",
  attach: "M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
  mic: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21",
  file: "M6 3h8l4 4v14H6zM14 3v5h4",
  up: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v5"
};

const ChatIcon = ({ name }: { name: keyof typeof icons }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
       strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={icons[name]} />
  </svg>
);

const ChatCopy = ({ text, table = false }: { text: string | (() => string); table?: boolean }) => {
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!note) return;
    const id = window.setTimeout(() => setNote(""), 1800);
    return () => window.clearTimeout(id);
  }, [note]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === "string" ? text : text());
      setNote("Copied");
    } catch {
      setNote("Copy failed");
    }
  };
  return (
    <button type="button" className="chat-copy" onClick={copy}
            title={table ? "Copy table for a spreadsheet" : "Copy reply as Markdown"}
            aria-label={note || (table ? "Copy table" : "Copy reply")} aria-live="polite">
      <ChatIcon name={note === "Copied" ? "check" : "copy"} />
      {note || (table ? "Copy table" : "")}
    </button>
  );
};

const ReplyButton = ({ onReply }: { onReply: () => void }) => (
  <button type="button" className="chat-copy chat-reply" title="Reply to this message" aria-label="Reply to this message" onClick={onReply}>
    <ChatIcon name="up" />
  </button>
);

/** Which message an answer is about: its author, when, and how it starts. */
const ReplyChip = ({ to, agent, onGo, children }: { to: ReplyTo; agent: string; onGo?: (ref: string) => void; children?: ReactNode }) => {
  const said = <>
    <ChatIcon name="up" />
    <b>{chatText(quotedName(to, agent))}</b>
    {to.when && <time>{chatTime(new Date(to.when.replace(" ", "T")).getTime())}</time>}
    <span>{excerpt(chatText(to.words))}</span>
  </>;
  return (
    <div className="chat-reply-to">
      {onGo && to.ref ? <button type="button" title="Go to this message" onClick={() => onGo(to.ref)}>{said}</button> : <div title={to.words}>{said}</div>}
      {children}
    </div>
  );
};

type EarlierState = "ready" | "loading" | "failed";

// Earlier messages come by themselves as the reader nears the top. One page
// can fold to a single row, and a list already at its top sends no more scroll
// events, so keep going (within reason) until a screenful waits above.
const useEarlierOnReach = (list: RefObject<HTMLDivElement | null>, more: (() => unknown) | undefined, state: EarlierState, items: unknown) => {
  const pages = useRef(0);
  const pull = () => {
    const el = list.current;
    if (!el?.clientHeight || !more || state !== "ready" || !pages.current) return;
    if (el.scrollTop > el.clientHeight) { pages.current = 0; return; }
    pages.current--;
    void more();
  };
  const reach = () => { pages.current = 8; pull(); };
  const latest = useRef(reach);
  useEffect(() => { latest.current = reach; });
  useEffect(pull, [state, items]);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let y = 0;
    const wheel = (e: WheelEvent) => { if (e.deltaY < 0 && !e.ctrlKey) latest.current(); };
    const key = (e: KeyboardEvent) => { if (["ArrowUp", "PageUp", "Home"].includes(e.key)) latest.current(); };
    const start = (e: TouchEvent) => { y = e.touches[0].clientY; };
    const move = (e: TouchEvent) => { if (e.touches.length === 1 && e.touches[0].clientY > y + 8) latest.current(); };
    el.addEventListener("wheel", wheel, { passive: true });
    el.addEventListener("keydown", key);
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("keydown", key);
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
    };
  }, [list]);
  return reach;
};

// Rows are in reading order. Probe their current bounds so wrapping, images
// and opening a folded step don't require maintaining a cache of heights.
const firstRow = (rows: ArrayLike<Element>, before: (rect: DOMRect) => boolean) => {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (before(rows[mid].getBoundingClientRect())) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

const visibleRow = (feed: HTMLElement, top: number, selector: string) => {
  const rows = feed.children;
  for (let i = firstRow(rows, (r) => r.bottom <= top); i < rows.length; i++) {
    if (rows[i].matches(selector)) return rows[i];
  }
};

// A fixed scrollTop points to different words after the column rewraps.
// Locate a block just below the sticky author line, even deep in a reply.
const readingPosition = (feed: HTMLElement) => {
  const top = feed.getBoundingClientRect().top;
  const y = top + Math.min(56, feed.clientHeight / 4);
  const blockAt = (box: Element) => box.children[firstRow(box.children, (r) => r.bottom < y)];
  let block = blockAt(feed);
  if (!block) return null;
  const body = block.querySelector(":scope > .chat-assistant-body");
  if (body && body.getBoundingClientRect().top <= y) {
    block = blockAt(body) || block;
    if (block.matches("ul, ol")) block = blockAt(block) || block;
    const rows = block.querySelector("tbody");
    if (rows) block = blockAt(rows) || block;
  }
  return { block, offset: block.getBoundingClientRect().top - top };
};

const ChatTable = ({ children }: { children: ReactNode }) => {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = frame.current?.querySelector<HTMLElement>(".prose-table");
    const first = box?.querySelector("th");
    if (!box || !first || typeof ResizeObserver === "undefined") return;
    // A wide row label mustn't pin the rest of the table offscreen.
    const observer = new ResizeObserver(() => {
      box.classList.toggle("pinned", box.scrollWidth > box.clientWidth && first.offsetWidth < box.clientWidth * 0.4);
    });
    observer.observe(first);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // Read the formatted cell values, including offscreen columns, on demand.
  const asColumns = () => Array.from(frame.current!.querySelectorAll("tr"), (row) =>
    Array.from(row.cells, (cell) => (cell.textContent || "").replace(/[\t\n\r]+/g, " ")).join("\t")
  ).join("\n");
  return (
    <div className="chat-table" ref={frame}>
      {children}
      <ChatCopy text={asColumns} table />
    </div>
  );
};

const ViewButton = ({ view, onOpen, full }: { view: ChatViewLink; onOpen?: Props["onOpenView"]; full?: boolean }) => (
  <button type="button" className="chat-view-chip" title={chatText(view.name)}
          onClick={() => onOpen ? onOpen(view.session, view.name) : window.open(view.href, "_blank", "noopener")}>
    <ChatIcon name="view" />
    <span>{full ? "Open view: " : ""}{chatText(view.name)}</span>
  </button>
);

// Keep parsing off the keystroke path. Values are literal React text, even
// when they contain links, code fences or other Markdown syntax.
const ChatContent = memo(({ source, markdown = false }: { source: unknown; markdown?: boolean }) => (
  <>{chatParts(source, markdown).map((part, i) => {
    if (typeof part === "string") return (
      <Fragment key={i}>{markdown ? proseBlocks(part, { tableFrame: ChatTable }) : part}</Fragment>
    );
    if (part.kind === "code") return <CodeBlock key={i} text={part.original} display={part.text} lang={part.lang} />;
    if (part.kind === "note") return <div key={i} className="chat-data-note">{part.text}</div>;
    if (part.kind === "fields") return (
      <dl key={i} className="chat-properties">
        {part.rows.map(([name, value], j) => (
          <div key={j}><dt>{name}</dt><dd>{value}</dd></div>
        ))}
      </dl>
    );
    const numeric = numericColumns(part.rows, part.columns.length);
    const cls = (column: number) => [numeric[column] && "num", part.rows.every((r) => (r[column] ?? "").length < 24) && "nw"].filter(Boolean).join(" ");
    const classes = part.columns.map((_, j) => cls(j));
    return (
      <ChatTable key={i}>
        <div className="prose-table" tabIndex={0} role="region" aria-label="Table">
          <table>
            <thead><tr>{part.columns.map((name, j) => <th key={j} className={classes[j]} scope="col">{name}</th>)}</tr></thead>
            <tbody>{part.rows.map((row, j) => (
              <tr key={j}>{row.map((cell, k) => <td key={k} className={classes[k]}>{cell}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      </ChatTable>
    );
  })}</>
));

const LONG_USER_CHARS = 480;
const LONG_USER_LINES = 6;

const fmtDuration = (ms?: number) => {
  if (!ms || ms < 100) return "";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
};

const oneLinePreview = (text: string, max = 96) => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
};

// Keep the latest update visible until another message from the agent
// follows. Never fold an unmarked reply or reach across a new prompt.
const groupItems = (items: (ChatItem | AgentRun)[], foldUpdates: boolean, pausedAt: string | null): GroupedEntry[] => {
  const folded = new Set<ChatItem>();
  if (foldUpdates) {
    let laterReply = false;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      // Don't fold the update someone stopped to read as a new one arrives.
      if (it.kind === "user" || it.kind === "run" || it.id === pausedAt) laterReply = false;
      if (it.kind === "assistant") {
        if (it.progress && laterReply && !addressed(it)) folded.add(it);
        laterReply = true;
      }
    }
  }
  const out: GroupedEntry[] = [];
  for (const item of items) {
    if (item.kind === "run") {
      out.push(item);
    } else if (item.kind === "thinking" || item.kind === "tool" || (item.kind === "assistant" && folded.has(item))) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "activity") prev.items.push(item);
      else out.push({ kind: "activity", id: item.id, items: [item] });
    } else {
      out.push({ kind: "message", item });
    }
  }
  return out;
};

// The same transcript entry can be a message in one mode and part of a
// folded run or work trail in another.
const entryFor = (entries: GroupedEntry[], id: string) => entries.find((e) =>
  e.kind === "message" ? e.item.id === id : e.items.some((it) => it.id === id));
const rowFor = (feed: HTMLElement, entry?: GroupedEntry) => {
  if (!entry) return;
  const id = entry.kind === "message" ? entry.item.id : entry.id;
  return Array.from(feed.children).find((r) => ["data-chat-id", "data-run-id", "data-work-id"].some((a) => r.getAttribute(a) === id));
};

/** Merge adjacent thinking items inside an activity trail so live reasoning grows in one box. */
const mergeWorkItems = (items: WorkItem[]): MergedWorkItem[] => {
  const out: MergedWorkItem[] = [];
  for (const it of items) {
    if (it.kind === "thinking") {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "thinking") {
        prev.text = prev.text + (prev.text && it.text ? "\n\n" : "") + it.text;
        prev.durationMs = (prev.durationMs || 0) + (it.durationMs || 0) || undefined;
        prev.count += 1;
      } else {
        out.push({ id: it.id, kind: "thinking", at: it.at, text: it.text, durationMs: it.durationMs, count: 1 });
      }
    } else {
      out.push(it);
    }
  }
  return out;
};

// Use wall time from the first recorded work to the reply. Parallel tool
// durations overlap, and the next user prompt can be much later.
const foldedActivity = (items: WorkItem[], replyAt?: number) => {
  const start = items[0]?.at;
  const end = items.reduce((last, it) => {
    const duration = it.kind === "assistant" ? 0 : it.durationMs ?? 0;
    return Math.max(last, it.at > 0 ? it.at + duration : 0);
  }, 0);
  const elapsed = start > 0 ? Math.max(replyAt || 0, end) - start : 0;
  const ms = elapsed || (items.length === 1 && items[0].kind !== "assistant" ? items[0].durationMs : 0);
  if (!ms || ms < 0 || !Number.isFinite(ms)) return "Work details";
  return "Worked for " + spell(ms);
};

const summarizeActivity = (items: WorkItem[], isLive: boolean) => {
  const tools = items.filter((i): i is Extract<ChatItem, { kind: "tool" }> => i.kind === "tool");
  const thoughts = items.filter((i): i is Extract<ChatItem, { kind: "thinking" }> => i.kind === "thinking");
  const updates = items.length - tools.length - thoughts.length;
  if (updates) {
    const steps = tools.length + thoughts.length;
    const label = `${updates} update${updates === 1 ? "" : "s"}` +
      (steps ? `, ${steps} step${steps === 1 ? "" : "s"}` : "");
    return { label, stepCount: 0 };
  }
  const last = items[items.length - 1];
  const thinkMs = thoughts.reduce((n, t) => n + (t.durationMs || 0), 0);
  const dur = fmtDuration(thinkMs);

  const parts: string[] = [];
  if (thoughts.length > 0) {
    const activelyThinking = isLive && last?.kind === "thinking";
    if (activelyThinking) {
      parts.push("Thinking…");
    } else {
      const thLabel = thoughts.length > 1 ? `Thought ×${thoughts.length}` : "Thought";
      parts.push(dur ? `${thLabel} · ${dur}` : thLabel);
    }
  }

  if (tools.length === 1 && thoughts.length === 0) {
    parts.push(tools[0].label);
  } else if (tools.length > 0) {
    const counts = { read: 0, edit: 0, exec: 0, search: 0, other: 0 };
    for (const t of tools) counts[t.category || "other"]++;
    if (counts.read) parts.push(`Read ${counts.read}`);
    if (counts.edit) parts.push(`Edited ${counts.edit}`);
    if (counts.exec) parts.push(`Ran ${counts.exec}`);
    if (counts.search) parts.push(`Searched ${counts.search}`);
    if (counts.other) parts.push(`${counts.other} tool${counts.other === 1 ? "" : "s"}`);
  }

  return { label: parts.join(" · ") || "Working", stepCount: tools.length + (thoughts.length > 0 && tools.length > 0 ? thoughts.length : 0) };
};

const diffLines = (patch: string) => {
  const lines = patch.replace(/\r?\n$/, "").split(/\r?\n/);
  // The header already names the file. Preserve headers for multi-file patches.
  if (lines[0]?.startsWith("--- ") && lines[1] === "+++ " + lines[0].slice(4)) lines.splice(0, 2);
  return lines;
};
const diffClass = (line: string) => {
  if (line.startsWith("+") && !line.startsWith("+++ ")) return "add";
  if (line.startsWith("-") && !line.startsWith("--- ")) return "del";
  if (line.startsWith("@@") || line.startsWith("***")) return "hunk";
};

const DiffBlock = memo(({ path, lines }: { path: string; lines: string[] }) => (
  <div className="chat-diff">
    {path && <div className="chat-diff-head">{chatText(path)}</div>}
    <div className="chat-diff-body">
      {lines.map((line, i) => {
        const cls = diffClass(line);
        return <div key={i} className={cls ? `chat-diff-line ${cls}` : "chat-diff-line"}>{chatDiffLine(line) || " "}</div>;
      })}
    </div>
  </div>
));

const ThinkingStep = ({
  item,
  live,
  solo
}: {
  item: Extract<MergedWorkItem, { kind: "thinking" }>;
  live: boolean;
  solo: boolean;
}) => {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const open = userOpen ?? (live || solo);
  const dur = fmtDuration(item.durationMs);
  const preview = oneLinePreview(item.text, 88);

  useEffect(() => {
    if (live && open && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [item.text, live, open]);

  // Inside a solo expanded cluster or a live active thought, render body directly without redundant nested header.
  if (live) {
    return (
      <div className="chat-think-live">
        <div className="chat-think-live-body" ref={bodyRef}>{item.text}</div>
      </div>
    );
  }
  if (solo) {
    return <div className="chat-think-body">{item.text}</div>;
  }

  return (
    <div className={"chat-step-row chat-think-step" + (open ? " open" : "")}>
      <button type="button" className="chat-tool-head" aria-expanded={open} onClick={() => setUserOpen(!open)}>
        <span className="chat-tool-dot st-think" aria-hidden="true" />
        <span className="chat-tool-label">
          <span>Thought{item.count > 1 ? ` ×${item.count}` : ""}{dur ? ` · ${dur}` : ""}</span>
          {!open && preview && <span className="chat-row-preview"> — {preview}</span>}
        </span>
        <span className="chat-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="chat-think-body nested">{item.text}</div>}
    </div>
  );
};

const ToolRow = ({
  tool,
  live,
  solo = false,
  quiet = false,
  onOpenView
}: {
  tool: Extract<ChatItem, { kind: "tool" }>;
  live: boolean;
  solo?: boolean;
  /** Among steps still arriving: one line until opened. */
  quiet?: boolean;
  onOpenView?: (s: string, n: string) => void;
}) => {
  const openAgent = useContext(OpenAgent);
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = solo || (userOpen ?? (!quiet && (live || !!tool.diff?.patch)));
  const patch = tool.diff?.patch;
  const lines = useMemo(() => patch ? diffLines(patch) : [], [patch]);
  const dur = fmtDuration(tool.durationMs);
  const hasInput = tool.input != null && tool.input !== "" &&
    (typeof tool.input !== "object" || Object.keys(tool.input).length > 0);

  return (
    <div className={`chat-step-row chat-tool-row st-${tool.status}`} data-chat-id={tool.id}>
      {!solo && (
        <button type="button" className="chat-tool-head" aria-expanded={open} onClick={() => setUserOpen(!open)}>
          <span className={`chat-tool-dot st-${tool.status}`} aria-hidden="true" />
          <span className="chat-tool-label" title={tool.label}>{tool.label}</span>
          {dur && <span className="chat-tool-dur">{dur}</span>}
          <span className="chat-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
        </button>
      )}
      {tool.sub && openAgent && (
        <button type="button" className="chat-agent-open" onClick={() => openAgent(tool.sub!, tool.label.replace(/^Agent: /, ""))}>
          Read its conversation
        </button>
      )}
      {open && (
        <div className="chat-tool-detail">
          {tool.diff && lines.length ? (
            <DiffBlock path={tool.label.includes(tool.diff.path) ? "" : tool.diff.path} lines={lines} />
          ) : hasInput ? (
            <div className="chat-tool-io prose"><ChatContent source={tool.input} /></div>
          ) : tool.category === "edit" && !tool.output && (
            <div className="chat-data-note">{tool.diff?.path && !tool.label.includes(tool.diff.path) && chatText(tool.diff.path) + " · "}
              {tool.status === "running" ? "Waiting for changes…" : "No diff was recorded for this edit."}
            </div>
          )}
          {tool.output && (
            <div className={"chat-tool-io prose out" + (tool.status === "error" ? " err" : "")}>
              <ChatContent source={tool.output} />
            </div>
          )}
          {!!tool.views?.length && (
            <div className="chat-views-strip">
              {tool.views.map((v) => (
                <ViewButton key={v.href} view={v} onOpen={onOpenView} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// Regrouping after an append builds new arrays for old trails and edits.
// Compare the items by identity, and keep checking every other prop.
function sameRow<T extends object>(a: T, b: T) {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((key) => {
    const x = a[key], y = b[key];
    return x === y || (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((it, i) => it === y[i]));
  });
}

const ReplyMessage = memo(({ stretch = false, item, today, agent = "Agent", aside = false, awaiting = false, onOpenView, onSectionJump, changes, work = NO_WORK, reveal, starred, onStar, onReply }: {
  today?: string;
  stretch?: boolean;
  /** The steps that led to this answer. Its heading opens them. */
  work?: WorkItem[];
  /** A search hit inside the work: open it to show it. */
  reveal?: string;
  starred?: boolean;
  onStar?: (item: Reply) => void;
  onReply?: (item: Spoken) => void;
  item: Reply;
  /** The edits behind this answer. */
  changes?: ReturnType<typeof changesIn>;
  agent?: string;
  /** Answers another agent or a timer, not the person. */
  aside?: boolean;
  /** Nothing from the person since: a question here is still open. */
  awaiting?: boolean;
  onOpenView: Props["onOpenView"];
  onSectionJump?: () => void;
}) => {
  const row = useRef<HTMLElement>(null);
  const parts = useMemo(() => replyParts(item.markdown), [item.markdown]);
  const trail = useTrail(work, false, reveal);
  const worked = work.length ? foldedActivity(work, item.at).replace("Worked for", "worked").replace("Work details", "work details")
    .replace(/(\dh.*) \d+s$/, "$1") : "";
  const earlierViews = trail.open ? [] : trail.views.filter((v) => !item.views?.some((own) => own.href === v.href));
  const [sections, setSections] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    // Use actual Markdown headings, including their rendered link and code
    // labels. A line starting with # in a code sample isn't a section.
    const headings = row.current?.querySelectorAll<HTMLElement>(".chat-assistant-body > :is(h4,h5)");
    setSections((prev) => headings && headings.length >= 3 && !item.progress ? Array.from(headings) : prev.length ? [] : prev);
  }, [item.markdown, item.progress]);

  return (
    <article ref={row} className={"chat-msg assistant" + (item.progress ? " progress" : "") + (aside ? " aside" : "") + (stretch ? " theirs" : "")} data-chat-id={item.id} data-work-id={work[0]?.id}>
      <div className={"chat-msg-meta" + (sections.length ? " with-sections" : "")}>
        <strong className="chat-agent-name">{item.progress ? "Update" : agent}</strong>
        {worked && <button type="button" className="chat-worked" aria-expanded={trail.open} onClick={() => trail.setOpen(!trail.open)}
                           title={trail.open ? "Hide the work" : "Show the work"}>
          <span>{worked}</span><ChatIcon name="right" />
        </button>}
        {onReply && <ReplyButton onReply={() => onReply(item)} />}
        <ChatCopy text={item.markdown} />
        {onStar && !item.progress && <button type="button" className={"chat-copy chat-star" + (starred ? " on" : "")} aria-pressed={!!starred}
          title={starred ? "Starred: in Chapters. Press to remove" : "Star, to find it again in Chapters"} aria-label="Star" onClick={() => onStar(item)}><ChatIcon name="star" /></button>}
        {item.at > 0 && <span className="chat-time">{chatTime(item.at, today)}</span>}
        {sections.length > 0 && (
          <label className="chat-sections">
            {sections.length} sections <ChatIcon name="right" />
            <select aria-label="Jump to section" value="" onChange={(e) => {
              const target = e.target.value === "top" ? row.current : sections[Number(e.target.value)];
              target?.scrollIntoView({ block: "start" });
              onSectionJump?.();
            }}>
              <option value="" disabled>Jump to section</option>
              <option value="top">Start of reply</option>
              {sections.map((heading, i) => <option key={i} value={i}>{heading.textContent}</option>)}
            </select>
          </label>
        )}
      </div>
      {trail.open && <div className="chat-work">
        <p>{trail.summary.label}{trail.summary.stepCount > 1 && ` · ${trail.summary.stepCount} steps`}
          {trail.errors > 0 && <span className="chat-errors">{trail.errors} failed</span>}</p>
        <WorkSteps items={work} isLive={false} allSteps onAllSteps={() => {}} onOpenView={onOpenView} />
      </div>}
      <div className={"prose chat-assistant-body" + (!item.progress && !aside && opensBriefly(item.markdown) ? " leads" : "")}>
        {awaiting && parts.ask ? <>
          {parts.before && <ChatContent source={parts.before} markdown />}
          <div className="chat-for-you" role="note" aria-label="Question for you"><ChatContent source={parts.ask} markdown /></div>
          {parts.after.trim() && <ChatContent source={parts.after} markdown />}
        </> : <ChatContent source={item.markdown} markdown />}
      </div>
      {!!changes?.length && <ChatChanges tools={changes} draw={(path, lines) => <DiffBlock path={path} lines={lines} />} />}
      {!!item.views?.length && (
        <div className="chat-views-strip">
          {item.views.map((v) => <ViewButton key={v.href} view={v} onOpen={onOpenView} full />)}
        </div>
      )}
      {earlierViews.length > 0 && (
        <div className="chat-views-strip compact">
          {earlierViews.map((v) => <ViewButton key={v.href} view={v} onOpen={onOpenView} />)}
        </div>
      )}
    </article>
  );
}, sameRow);

const NO_WORK: WorkItem[] = [];
const useTrail = (items: WorkItem[], isLive: boolean, reveal?: string) => {
  const [open, setOpen] = useState(false);
  const [allSteps, setAllSteps] = useState(false);
  const [revealed, setRevealed] = useState<string>();
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (reveal) { setOpen(true); setAllSteps(true); }
  }
  const summary = useMemo(() => summarizeActivity(items, isLive), [items, isLive]);
  // Hoist any hop view deliverables published inside tools so they stay 1 click away even when folded.
  const views = useMemo(() => viewLinks(items), [items]);
  // Said only in an opened trail, and quietly: an agent tries something, it
  // fails, and it carries on. One that stops says so above the message box.
  const errors = items.filter((i) => i.kind === "tool" && i.status === "error").length;
  return { open, setOpen, allSteps, setAllSteps, summary, views, errors };
};

const WorkSteps = ({ items, isLive, allSteps, onAllSteps, onOpenView }: {
  items: WorkItem[]; isLive: boolean; allSteps: boolean; onAllSteps: () => void; onOpenView: Props["onOpenView"];
}) => {
  const merged = useMemo(() => mergeWorkItems(items), [items]);
  const solo = merged.length === 1;
  const soloThinking = solo && merged[0].kind === "thinking";
  const earlierSteps = isLive && !allSteps && merged.length > 6 ? merged.length - 5 : 0;
  return (
    <div className={"chat-activity-body" + (soloThinking ? " solo-think" : "")}>
      {earlierSteps > 0 && <button type="button" className="chat-fold-btn chat-earlier-steps" onClick={onAllSteps}>
        Show {earlierSteps} earlier steps
      </button>}
      {merged.slice(earlierSteps).map((step) => {
        const isLast = step === merged[merged.length - 1];
        if (step.kind === "assistant") {
          return <ReplyMessage key={step.id} item={step} onOpenView={onOpenView} />;
        }
        if (step.kind === "thinking") {
          return <ThinkingStep key={step.id} item={step} live={isLive && isLast} solo={soloThinking} />;
        }
        return (
          <ToolRow
            key={step.id}
            tool={step}
            solo={solo && !isLive}
            quiet={isLive}
            live={isLive && (step.status === "running" || (isLast && !!step.output))}
            onOpenView={onOpenView}
          />
        );
      })}
    </div>
  );
};

const ActivityCluster = memo(({ stretch = false, items, replyAt, isLive, lineBelow = false, reveal, onOpenView }: {
  /** Part of a stretch of agent chat, with everything shown in order. */
  stretch?: boolean;
  items: WorkItem[];
  replyAt?: number;
  isLive: boolean;
  /** The line above the message box names the step under way: this row then
   *  names the one before it. */
  lineBelow?: boolean;
  /** A search hit inside: open the trail to show it. */
  reveal?: string;
  onOpenView: Props["onOpenView"];
}) => {
  const { open, setOpen, allSteps, setAllSteps, summary, views, errors } = useTrail(items, isLive, reveal);
  const wasLiveRef = useRef(isLive);
  useEffect(() => {
    if (wasLiveRef.current && !isLive) setOpen(false);
    wasLiveRef.current = isLive;
  }, [isLive, setOpen]);

  const status = isLive ? "running" : errors ? "error" : "done";
  const steps = isLive && lineBelow ? items.filter((i) => i.kind !== "assistant").length : 0;
  const now = isLive && !open ? stepNow(items) : null;
  const done = now && [...items].reverse().find((i) => i.kind === "tool" && i.status !== "running");
  const label = now ? chatText(steps ? (done?.kind === "tool" ? done.label : "Just started") : now.after ?? now.label)
    : steps ? `${steps} step${steps === 1 ? "" : "s"} so far`
    : open ? summary.label : foldedActivity(items, replyAt);
  const soloTool = items.length === 1 && items[0].kind === "tool" ? items[0] : null;

  return (
    <div className={"chat-activity st-" + status + (open ? " open" : " folded") + (isLive ? " live" : "") + (stretch ? " theirs" : "")} data-chat-id={items[0]?.id}>
      <button
        type="button"
        className="chat-activity-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChatIcon name="right" />
        {isLive && !steps && <span className="chat-tool-dot st-running" aria-hidden="true" />}
        <span className="chat-activity-summary">
          <span className="chat-activity-label" title={now ? label : undefined}>{label}</span>
        </span>
        {open && errors > 0 && <span className="chat-errors">{errors} failed</span>}
        {open && soloTool && <span className="chat-tool-dur">{fmtDuration(soloTool.durationMs)}</span>}
        {open && !steps && summary.stepCount > 1 && <span className="chat-tool-count">{summary.stepCount} steps</span>}
      </button>

      {open && <WorkSteps items={items} isLive={isLive} allSteps={allSteps} onAllSteps={() => setAllSteps(true)} onOpenView={onOpenView} />}

      {!open && views.length > 0 && (
        <div className="chat-views-strip compact">
          {views.map((v) => <ViewButton key={v.href} view={v} onOpen={onOpenView} />)}
        </div>
      )}
    </div>
  );
}, sameRow);

/** The pictures and files that went with a message. */
const SentFiles = ({ session, paths }: { session: string; paths: string[] }) => (
  <div className="chat-files sent">{paths.map((path, i) => <SentFile key={i} path={path} url={imageUrl(session, path)} />)}</div>
);
const SentFile = ({ path, url }: { path: string; url: string | null }) => {
  const [gone, setGone] = useState(false);
  return url && !gone
    ? <a className="chat-picture" href={url} target="_blank" rel="noreferrer" title={path}>
        <img src={url} alt={fileName(path)} loading="lazy" onError={() => setGone(true)} />
      </a>
    : <span className="chat-file" title={path}><ChatIcon name="file" /><span>{fileName(path)}</span></span>;
};

const UserMessage = memo(({ stretch, item, today, session, readOnly, expanded, agent, onToggle, onReply, onGoTo }: {
  today: string;
  item: Extract<ChatItem, { kind: "user" }>;
  session: string;
  readOnly: boolean;
  expanded: boolean;
  stretch: boolean;
  agent: string;
  onToggle: (id: string) => void;
  onReply?: (item: Spoken) => void;
  onGoTo?: (ref: string) => void;
}) => {
  const { author, tags, text: whole } = promptParts(item, readOnly);
  const { text, paths, to } = useMemo(() => {
    const { to, body } = splitReply(whole);
    return { ...splitFiles(body), to };
  }, [whole]);
  const isLong = text.length > LONG_USER_CHARS || text.split("\n").length > LONG_USER_LINES;
  const own = personalPrompt(item);
  const preview = useMemo(() => own ? "" : oneLinePreview(chatText(text), 320), [own, text]);
  // Another agent's words are context, not the thread: quieter, and they fold to one line.
  if (!own) return (
    <article className={`chat-msg user aside origin-${item.origin && item.origin !== "you" ? item.origin : "agent"}${stretch ? " theirs" : ""}`} data-chat-id={item.id}>
      <button type="button" className="chat-aside-row" aria-expanded={expanded} onClick={() => onToggle("shut:" + item.id)}>
        <ChatIcon name="right" />
        <span className="chat-origin-tag">{author}</span>
        {tags.map((tag, i) => <span key={i} className="chat-prompt-tag" title={tag}>{tag}</span>)}
        <span className="chat-row-preview">{expanded ? "" : preview}</span>
        {item.at > 0 && <span className="chat-time">{chatTime(item.at, today)}</span>}
      </button>
      {expanded && text && <div className="chat-user-bubble">{onReply && <ReplyButton onReply={() => onReply(item)} />}<div className="chat-user-text prose"><ChatContent source={text} markdown={item.report} /></div></div>}
    </article>
  );
  const brief = text.length <= 220 && text.split("\n").length <= 3;
  return (
    <article className={"chat-msg user origin-you" + (brief && !to ? " brief" : "")} data-chat-id={item.id}>
      <div className="chat-msg-meta">
        <span className="chat-origin-tag">{author}</span>
        {tags.map((tag, i) => <span key={i} className="chat-prompt-tag" title={tag}>{tag}</span>)}
        {onReply && <ReplyButton onReply={() => onReply(item)} />}
        {item.at > 0 && <span className="chat-time">{chatTime(item.at, today)}</span>}
      </div>
      {to && <ReplyChip to={to} agent={agent} onGo={onGoTo} />}
      <div className={"chat-user-bubble" + (isLong && !expanded ? " clamped" : "")}>
        {text && <div className="chat-user-text prose"><ChatContent source={text} /></div>}
        {paths.length > 0 && <SentFiles session={session} paths={paths} />}
        {isLong && (
          <button type="button" className="chat-fold-btn" aria-expanded={expanded} onClick={() => onToggle(item.id)}>
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
      </div>
    </article>
  );
});

// A touch screen has no pointer to rest on a message: a tap shows its time.
const showTime = (e: { target: EventTarget; currentTarget: HTMLElement }) => {
  e.currentTarget.querySelector("[data-tapped]")?.removeAttribute("data-tapped");
  (e.target as Element).closest(".chat-msg")?.setAttribute("data-tapped", "");
};

/** Agent chat inside the person's own: one line, as brief as "Worked for". */
const AgentChatRow = ({ run, live, open, beside, onToggle, onOpenView, children }: {
  run: AgentRun; live: boolean; open: boolean;
  /** Beside the conversation, the line points at the pane instead of opening. */
  beside: boolean;
  onToggle: () => void; onOpenView: Props["onOpenView"]; children: ReactNode;
}) => {
  const { messages, time } = useMemo(() => runBrief(run.items), [run]);
  const views = useMemo(() => viewLinks(run.items), [run]);
  return (
    <div className="chat-run" data-run-id={run.id}>
      <button type="button" className="chat-run-head" aria-expanded={beside ? undefined : open} onClick={onToggle}>
        <ChatIcon name="right" />
        {live && <span className="chat-working-dot" />}
        <span>{live ? "Agents are chatting" : "Agent chat" + (time && " for " + time)}</span>
        {messages > 0 && <span className="chat-run-count">{messages} message{messages === 1 ? "" : "s"}</span>}
      </button>
      {!open && views.length > 0 && <div className="chat-views-strip compact">
        {views.map((v) => <ViewButton key={v.href} view={v} onOpen={onOpenView} />)}
      </div>}
      {open && <div className="chat-run-body">{children}</div>}
    </div>
  );
};

/** What the person's chat said just before a stretch of agent chat. */
const PlaceMark = ({ item, agent, readOnly, onGo }: {
  item: Spoken; agent: string; readOnly: boolean; onGo: (item: Spoken) => void;
}) => {
  const [author, text] = useMemo(() => {
    if (item.kind === "assistant") return [agent, excerpt(chatText(item.markdown))];
    const parts = promptParts(item, readOnly);
    return [parts.author, excerpt(chatText(splitReply(parts.text).body))];
  }, [item, agent, readOnly]);
  return (
    <button type="button" className="chat-place" onClick={() => onGo(item)} title="Go to this message in the chat">
      After <b>{author}:</b> {text}
    </button>
  );
};

// Agent chat beside the person's own, sharing its data. Each stretch sits
// level with its line in the chat while the reader scrolls there.
const AgentPane = ({ places, feed, list, show, content, atEnd, agent, readOnly, onGo, onEarlier, earlier, renderRun }: {
  places: RunPlace[]; feed: RefObject<HTMLDivElement | null>; list: RefObject<HTMLDivElement | null>;
  show: RefObject<((run?: string) => void) | null>; content: unknown; atEnd: boolean; agent: string; readOnly: boolean;
  onGo: (item: Spoken) => void; onEarlier?: () => void; earlier: EarlierState;
  renderRun: (run: AgentRun, last: boolean) => ReactNode;
}) => {
  const pane = useRef<HTMLElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  const wire = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(savedPaneWidth);
  const resize = (fromEdge: number | null) => {
    const el = pane.current;
    if (!el) return;
    // The handle measures from the window's edge. Another column can sit there.
    const next = fromEdge === null ? null : Math.max(300, Math.min(el.parentElement!.clientWidth - 420,
      Math.round(fromEdge - window.innerWidth + el.getBoundingClientRect().right)));
    setWidth(next);
    savePaneWidth(next);
  };
  const scrolledUp = useRef<(() => void) | null>(null);
  const link = usePaneLink({ scrolledUp, feed, list, flow, wire, content, first: places[0]?.run.items[0].id ?? "", atEnd });
  useImperativeHandle(show, () => link.show, [link.show]);
  // Scrolling the column on its own changes only its header.
  const before = link.apart !== null && places.find((p) => p.run.id === link.apart)?.before;
  const stretches = useMemo(() => places.map(({ run }, i) => (
    <section key={run.id} data-run-id={run.id}>
      <div className="chat-pane-run">{renderRun(run, i === places.length - 1)}</div>
    </section>
  )), [places, renderRun]);
  const older = onEarlier && (() => { link.stay(); onEarlier(); });
  const reachTop = useEarlierOnReach(list, older, earlier, places);
  useEffect(() => { scrolledUp.current = reachTop; });
  return (
    <aside className="chat-pane" aria-label="Agent chat" ref={pane}
           style={width ? { "--pane-w": width + "px" } as CSSProperties : undefined}>
      <SideHandle label="Resize agent chat" onResize={resize} />
      <svg className="chat-pane-wire" ref={wire} aria-hidden="true"><path /></svg>
      <header>
        {before ? <PlaceMark item={before} agent={agent} readOnly={readOnly} onGo={onGo} /> : <strong>Agent chat</strong>}
        {link.apart !== null && <button type="button" className="chat-fold-btn" onClick={() => link.show()}
                               title="Line agent chat up with where you are in your chat">Follow my chat</button>}
      </header>
      <div className="chat-pane-list" ref={list} tabIndex={0}>
        {older && <button type="button" className="chat-more-btn" onClick={older} disabled={earlier === "loading"}>
          {earlier === "loading" ? "Loading earlier messages…" : earlier === "failed" ? "Couldn’t load earlier messages. Retry" : "Load earlier messages"}
        </button>}
        {!places.length && <p>No agent chat{onEarlier ? " in the loaded messages" : " yet"}.</p>}
        <div className="chat-pane-flow" ref={flow}>{stretches}</div>
      </div>
    </aside>
  );
};

// Events on old rows must use the latest handler, without rebuilding the
// transcript whenever the surrounding session list refreshes.
function useChatAction<A extends unknown[]>(action: ((...args: A) => void) | undefined) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; }, [action]);
  return useCallback((...args: A) => latest.current?.(...args), []);
}

export const ChatView = ({
  session,
  sessionLabel,
  fontSize = 14,
  placement,
  hidden = false,
  onClose,
  onOpenTerminal,
  onToggleSide,
  onResizeSide,
  onOpenView: showView,
  onSent,
  sessionNamed,
  needYou = 0,
  onNextNeedingYou,
  onRead,
  queued: queuedProp,
  queuedCount: queuedCountProp,
  onQueueOp,
  initial,
  pollMs = 1800,
  readFrom,
  subagent = false,
  initialAgents
}: Props) => {
  const openView = useChatAction(showView);
  const onOpenView = showView ? openView : undefined;
  const [snap, setSnap] = useState<ChatSnapshot | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [limit, setLimit] = useState(160);
  const [earlier, setEarlier] = useState<EarlierState>("ready");
  const loadingEarlier = useRef(false);
  const loadingLater = useRef(false);
  const leavingPast = useRef(false);
  const growing = useRef(0);
  const contextPages = useRef(0);
  const hasHistory = useRef(false);
  const previousScroll = useRef(0);
  const requestNumber = useRef(0);
  const visitKey = (readFrom ? "partner:" : "session:") + session;
  const [chosen, setChosen] = useState<ChatMode>(() => savedMode(visitKey));
  // Two columns need the room. Narrower, the line in the chat opens in place.
  const [wide, setWide] = useState(true);
  const mode = subagent ? "all" : chosen === "side" && !wide ? "mine" : chosen;
  const [agentOpen, setAgentOpen] = useState<{ id: string; name: string } | null>(null);
  const agentFrom = useRef<HTMLElement | null>(null);
  const agentPanel = useRef<HTMLDivElement>(null);
  const openAgent = useCallback((id: string, name: string) => {
    agentFrom.current = document.activeElement as HTMLElement | null;
    setAgentOpen({ id, name });
  }, []);
  const closeAgent = () => {
    setAgentOpen(null);
    agentFrom.current?.focus({ preventScroll: true });
  };
  useEffect(() => { if (agentOpen) agentPanel.current?.focus({ preventScroll: true }); }, [agentOpen]);
  useEffect(() => setAgentOpen(null), [session]);
  const paneRef = useRef<HTMLDivElement>(null);
  const showBeside = useRef<((run?: string) => void) | null>(null);
  const [openRuns, setOpenRuns] = useState(() => new Set<string>());
  const [expandedPrompts, setExpandedPrompts] = useState(() => new Set<string>());
  const [finding, setFinding] = useState<false | "find" | "chapters">(false);
  const [chapter, setChapter] = useState("");
  const [destination, setDestination] = useState<ChatJump | null>(null);
  const finder = useRef<HTMLDivElement>(null);
  const [whole, setWhole, beginSend] = useChatDraft(readFrom ? null : session);
  // The box holds the person's own words. What they answer is shown above it.
  const { to: replyingTo, head: replyQuote, body: draft } = useMemo(() => splitReply(whole), [whole]);
  const setDraft = (text: string) => setWhole(joinReply(replyQuote, text));
  const recalled = useRef<string | null>(null);
  const { files, add: addFiles, remove: removeFiles, restore: restoreFiles } = useChatFiles(readFrom ? null : session);
  const filePicker = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  // Null until chosen: what Enter does in this agent's own terminal.
  const [pickedDelivery, setPickedDelivery] = useState<Delivery | null>(null);
  const [sending, setSending] = useState(false);
  const [sendNote, setSendNote] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<{ id: string; text: string; at: number }[]>([]);
  const [localQueued, setLocalQueued] = useState<QueuedMessage[]>([]);
  const [queueFolded, setQueueFolded] = useState(false);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueDraft, setEditingQueueDraft] = useState("");
  const [queueBusyId, setQueueBusyId] = useState<string | null>(null);
  // null follows the live tail. Otherwise remember the last item the reader has seen.
  const [pausedAt, setPausedAt] = useState<string | null>(null);
  // The question above what is being read, once it has scrolled away.
  const [question, setQuestion] = useState<{ id: string; text: string } | null>(null);
  const anchor = useRef<{ row: Element; top: number } | null>(null);
  const openedItem = useRef<string | null>(null);
  const lastSize = useRef(fontSize);

  const livePage = useRef<ChatPage | null>(initial ?? null);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const promptRows = useRef<ArrayLike<HTMLElement>>([]);
  const feedWidth = useRef(0);
  const position = useRef<ReturnType<typeof readingPosition>>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const { active, arrive, recap, dismiss } = useChatVisit(visitKey, hidden, pausedAt === null, snap, feedRef);
  useLayoutEffect(() => { if (initial && active) arrive(initial); }, [initial, active, arrive]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || typeof ResizeObserver === "undefined") return;
    const measure = () => { if (view.clientWidth) setWide(view.clientWidth >= 900); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (hidden) {
      setFinding(false);
      setDestination(null);
      return;
    }
    if (view && placement !== "side" && !readFrom && !view.contains(document.activeElement)) {
      view.focus({ preventScroll: true });
    }
  }, [hidden, placement, readFrom]);

  useEffect(() => {
    if (!finding) return;
    const outside = (e: Event) => {
      // WebKit focuses the enclosing panel when a button is pressed.
      if (e.type === "focusin" && e.target === viewRef.current) return;
      if (!finder.current?.contains(e.target as Node)) setFinding(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [finding]);

  // Phone keyboards can resize and pan just the visual viewport, leaving a
  // fixed footer underneath the keyboard. Leave pinch zoom to the browser.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const view = viewRef.current;
    if (hidden || placement !== "sheet" || !viewport || !view) return;
    const fit = () => {
      if (viewport.scale !== 1) return;
      view.style.top = `${viewport.offsetTop}px`;
      view.style.height = `${viewport.height}px`;
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
      view.style.top = view.style.height = "";
    };
  }, [hidden, placement]);

  const rememberRow = useCallback((prepending = false) => {
    const feed = feedRef.current;
    if (!feed || feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 2) return;
    const top = feed.getBoundingClientRect().top;
    // Prepending can merge the first activity group. Prefer a message
    // whose key survives the merge, even if it sits just below that group.
    const find = (kinds: string) => visibleRow(feed, top, kinds);
    const row = (prepending && find(".chat-msg, .chat-tool-row")) || find(".chat-msg, .chat-activity, .chat-tool-row, .chat-run");
    if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
  }, []);

  const load = useCallback((force = false) => {
    const request = ++requestNumber.current;
    const qs = new URLSearchParams({ ...(readFrom ? {} : { name: session }), limit: String(limit) });
    const base = force ? null : livePage.current;
    if (base?.rev) qs.set("rev", base.rev);
    if (!readFrom) qs.set("reuse", base?.page || "1");
    return fetch(readFrom ? `${readFrom}&${qs.toString()}` : `/api/sessions/chat?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((page: ChatPage) => {
        if (!page || request !== requestNumber.current) return;
        const d = restorePage(page, base);
        if (!d) { livePage.current = null; return; } // Next poll asks for the whole page.
        arrive(d);
        if (!d.unchanged) {
          livePage.current = d;
          if (base?.items !== d.items) rememberRow();
          const keep = hasHistory.current || position.current !== null;
          const leaving = leavingPast.current;
          leavingPast.current = false;
          setSnap((prev) => {
            // Poll only the live tail. Keep older pages and the line under
            // the reader even when that tail advances mid-scroll.
            if (prev?.past && !leaving) return { ...d, items: prev.items, turnStart: prev.turnStart, older: prev.older, hasMore: prev.hasMore, past: prev.past };
            if (leaving) return d;
            if (!keep || !prev?.items.length || !d.items?.length || prev.session !== d.session) return d;
            const start = prev.items.findIndex((it) => it.id === d.items[0].id);
            if (start <= 0) return d;
            const same = start + d.items.length === prev.items.length && d.items.every((it, i) => prev.items[start + i] === it);
            return { ...d, items: same ? prev.items : [...prev.items.slice(0, start), ...d.items],
              turnStart: prev.turnStart, older: prev.older, hasMore: prev.hasMore };
          });
          setOptimistic((prev) => !prev.length ? prev : prev.filter((o) => !d.items?.some((it) => it.kind === "user" && it.text.trim() === o.text.trim() && it.at >= o.at - 15_000)));
          const serverQ = Array.isArray(d.queued) ? d.queued : null;
          if (serverQ) {
            setLocalQueued((prev) => !prev.length ? prev : prev.filter((lq) => !serverQ.some((sq) => sq.id === lq.id || sq.message === lq.message)));
          }
        }
        setFailed(false);
      })
      .catch(() => { if (request === requestNumber.current) setFailed(true); })
      .finally(() => {
        if (request !== requestNumber.current || growing.current !== limit) return;
        growing.current = 0;
        loadingEarlier.current = false;
        setEarlier("ready");
      });
  }, [session, limit, readFrom, rememberRow, arrive]);

  const serverQueued = useMemo(() => {
    if (Array.isArray(snap?.queued)) return normalizeQueued(snap.queued) ?? [];
    return queuedProp ?? [];
  }, [snap?.queued, queuedProp]);

  const queuedList = useMemo(() => {
    if (!localQueued.length) return serverQueued;
    const seen = new Set(serverQueued.map((q) => q.id));
    return [...serverQueued, ...localQueued.filter((q) => !seen.has(q.id))];
  }, [serverQueued, localQueued]);

  const queueRows = useMemo(() => queuedList.map((q) => {
    const { head, body } = splitReply(q.message);
    const preview = chatText(body);
    return { ...q, quote: head, body, preview, structured: preview !== body, by: q.from && q.from !== "you" ? chatText(q.from) : "" };
  }), [queuedList]);
  const queuedTotal = Math.max(queuedList.length, snap?.queuedCount ?? queuedCountProp ?? 0);

  // Clear local optimistic queue entries once props/server reflect them.
  useEffect(() => {
    if (!localQueued.length || !serverQueued.length) return;
    setLocalQueued((prev) => prev.filter((lq) => !serverQueued.some((sq) => sq.id === lq.id || sq.message === lq.message)));
  }, [serverQueued, localQueued.length]);

  const pending = snap?.pendingAsk;
  const ask = pending && (readFrom || pending.type || (pending.reason && !/^waiting for (?:your )?input[.!]?$/i.test(pending.reason))) ? pending : null;
  const approval = ask?.type === "plan" || ask?.type?.startsWith("permission");
  const trouble = readFrom ? null : snap?.trouble ?? null;
  const askTitle = ask?.type === "plan" ? "Plan ready for review" : approval ? "Approval requested" : "Question for you";
  const isWorking = snap?.phase === "working" && !ask;
  const hasQueued = queuedList.length > 0;
  const canChooseDelivery = !!snap?.agent && (isWorking || hasQueued);
  const deliveries = deliveriesFor(snap?.agent, snap?.onEnter);
  const delivery = pickedDelivery && deliveries.includes(pickedDelivery) ? pickedDelivery : deliveries[0];
  const waiting = snap?.waiting ?? [];
  const effectivePollMs = !readFrom && (isWorking || hasQueued) ? Math.min(pollMs, 750) : pollMs;

  useEffect(() => {
    if (initial || !active) return;
    let stopped = false;
    let id: number;
    const poll = async (immediate = false) => {
      if (immediate || document.visibilityState !== "hidden") await load(immediate && limit > 160);
      if (!stopped) id = window.setTimeout(poll, effectivePollMs);
    };
    void poll(true);
    return () => { stopped = true; window.clearTimeout(id); requestNumber.current++; };
  }, [load, initial, effectivePollMs, active, limit]);

  const items = useMemo(() => {
    const base = (snap?.items ?? []).map(displayItem);
    // Still in the agent's own queue: shown there, not yet part of the conversation.
    const sent = optimistic.filter((o) => !snap?.waiting?.some((q) => q.text.trim() === o.text.trim()));
    return sent.length
      ? [...base, ...sent.map((o): ChatItem => ({ id: o.id, kind: "user", at: o.at, text: o.text, origin: "you" }))]
      : base;
  }, [snap?.items, snap?.waiting, optimistic]);

  const turnStart = snap?.turnStart;
  const entries = useMemo(() => mode === "all" ? items : conversation(items, turnStart), [items, mode, turnStart]);
  // With everything in order, agent chat is what My chat would fold away.
  const theirs = useMemo(() => new Set(mode === "all" && !subagent
    ? conversation(items, turnStart).flatMap((e) => e.kind === "run" ? e.items.map((it) => it.id) : []) : []), [items, mode, subagent, turnStart]);
  const grouped = useMemo(() => groupItems(entries, true, pausedAt), [entries, pausedAt]);
  const places = useMemo(() => mode === "side" ? placeRuns(entries) : [], [entries, mode]);

  // Tail cluster is live when it sits at the very end while the agent is working. A step whose end was
  // never recorded (interrupted, or its session restarted) is not work in progress.
  const lastEntry = grouped[grouped.length - 1];
  const tailIsLiveActivity =
    !ask && !snap?.past && isWorking && (lastEntry?.kind === "activity" || lastEntry?.kind === "run");

  const tailId = items[items.length - 1]?.id ?? "";
  const lastAnswer = lastEntry?.kind === "run" ? grouped[grouped.length - 2] : lastEntry;
  const readyItem = !isWorking && !ask && lastAnswer?.kind === "message" &&
    lastAnswer.item.kind === "assistant" && !lastAnswer.item.progress ? lastAnswer.item.id : null;
  const inPast = !!snap?.past;
  const jumpBottom = useCallback(() => {
    if (inPast) {
      leavingPast.current = true;
      hasHistory.current = false;
      livePage.current = null;
      void load(true).then(() => setPausedAt(null));
      return;
    }
    setPausedAt(null);
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [inPast, load]);

  useLayoutEffect(() => {
    const feed = feedRef.current;
    const saved = anchor.current;
    anchor.current = null;
    if (!feed) return;
    const firstLook = readyItem && openedItem.current !== readyItem;
    if (readyItem) openedItem.current = readyItem;
    if (pausedAt === null) {
      feed.scrollTop = feed.scrollHeight;
      // Open a long answer at its beginning once. Latest, live output and
      // subsequent polls must never send the reader back to the first line.
      if (firstLook && feed.clientHeight && feed.scrollTop > 0) {
        let row = feed.lastElementChild;
        if (row?.matches(".chat-run")) row = row.previousElementSibling;
        if (row?.matches(".chat-msg.assistant")) {
          const offset = row.getBoundingClientRect().top - feed.getBoundingClientRect().top;
          if (offset < 0) {
            // Include a brief question when it leaves most of the screen for the answer.
            const before = row.previousElementSibling;
            const prompt = before?.matches(".chat-activity.folded") ? before.previousElementSibling : before;
            const context = prompt?.matches(".chat-msg.user") ? row.getBoundingClientRect().top - prompt.getBoundingClientRect().top : 0;
            feed.scrollTop += offset - 14 - (context < feed.clientHeight / 4 ? context : 0);
            setPausedAt(tailId);
          }
        }
      }
    } else if (saved) {
      if (feed.contains(saved.row)) feed.scrollTop += saved.row.getBoundingClientRect().top - saved.top;
      else {
        const id = saved.row.getAttribute("data-chat-id") ?? saved.row.getAttribute("data-run-id");
        const row = id && rowFor(feed, entryFor(grouped, id));
        if (row) feed.scrollTop += row.getBoundingClientRect().top - Math.max(saved.top, feed.getBoundingClientRect().top);
      }
    }
    previousScroll.current = feed.scrollTop;
  }, [snap, items, pausedAt, tailId, readyItem, grouped]);

  const selectMode = (next: ChatMode) => {
    if (next === mode) return;
    saveMode(visitKey, next);
    setDestination(null);
    const feed = feedRef.current;
    if (feed && pausedAt !== null) {
      const top = feed.getBoundingClientRect().top;
      const row = visibleRow(feed, top, ".chat-msg, .chat-run, .chat-activity");
      if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
    } else {
      openedItem.current = null;
      setPausedAt(null);
    }
    setChosen(next);
  };

  const openChapters = () => {
    if (finding === "chapters") { setFinding(false); return; }
    const feed = feedRef.current;
    if (!feed) return;
    const top = feed.getBoundingClientRect().top;
    const prompts = promptRows.current;
    const last = feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 2;
    const current = prompts[(last ? prompts.length : firstRow(prompts, (r) => r.top <= top + 56)) - 1];
    setChapter(current?.dataset.chatId ?? "");
    setFinding("chapters");
  };
  const closeFind = () => {
    setFinding(false);
    finder.current?.querySelector<HTMLButtonElement>("button[aria-expanded=true]")?.focus({ preventScroll: true });
  };
  const goToMessage = (jump: ChatJump) => {
    setFinding(false);
    const { item } = jump;
    if (mode !== "side" && entryFor(grouped, item.id)?.kind === "run") setOpenRuns((prev) => new Set(prev).add(item.id));
    if (jump.query || (item.kind === "assistant" && !item.progress)) setExpandedPrompts((prev) => {
      const next = new Set(prev).add(item.id);
      next.delete("shut:" + item.id);
      return next;
    });
    setDestination(jump);
  };

  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (!destination || !feed) return;
    const pane = mode === "side" && entryFor(grouped, destination.item.id)?.kind === "run" ? paneRef.current : null;
    (pane ?? feed).focus({ preventScroll: true });
    const clear = revealMessage(pane ?? feed, destination);
    if (!pane) {
      position.current = readingPosition(feed);
      setPausedAt(inPast || feed.scrollHeight - feed.clientHeight - feed.scrollTop > 2 ? tailId : null);
    }
    const id = window.setTimeout(() => setDestination(null), 5000);
    return () => { window.clearTimeout(id); clear?.(); };
  }, [destination]); // Jump once, never again on subsequent polls.

  useLayoutEffect(() => {
    if (lastSize.current === fontSize) return;
    lastSize.current = fontSize;
    const feed = feedRef.current;
    const saved = position.current;
    if (!feed) return;
    if (saved && feed.contains(saved.block)) {
      feed.scrollTop += saved.block.getBoundingClientRect().top - feed.getBoundingClientRect().top - saved.offset;
    } else feed.scrollTop = feed.scrollHeight;
    previousScroll.current = feed.scrollTop;
  }, [fontSize]);

  // Follow the tail as the input or queue grows. While paused, remember
  // where the reader is, including jumps made with the section picker.
  useEffect(() => {
    if (!feedRef.current || typeof ResizeObserver === "undefined") return;
    const feed = feedRef.current;
    let height = feed.clientHeight;
    feedWidth.current = feed.clientWidth;
    position.current = pausedAt === null ? null : readingPosition(feed);
    const observer = new ResizeObserver(() => {
      // The initial observation isn't a resize. Don't swallow a scroll
      // immediately after the reader uses the jump button.
      const reflow = feed.clientWidth !== feedWidth.current;
      if (feed.clientHeight === height && !reflow) return;
      height = feed.clientHeight;
      feedWidth.current = feed.clientWidth;
      const saved = position.current;
      if (pausedAt === null) jumpBottom();
      else if (reflow && saved && feed.contains(saved.block)) {
        feed.scrollTop += saved.block.getBoundingClientRect().top - feed.getBoundingClientRect().top - saved.offset;
        if (feed.scrollHeight <= height) setPausedAt(null);
      }
    });
    observer.observe(feed, { box: "border-box" });
    return () => observer.disconnect();
  }, [pausedAt, jumpBottom]);

  const canLoadEarlier = snap?.hasMore && ((!readFrom && snap.older) || (snap.totalItems > snap.items.length && limit < 1000));
  const loadEarlier = canLoadEarlier ? async () => {
    if (hidden || loadingEarlier.current) return;
    if (readFrom || !snap.older) {
      // A partner or an older linked machine can support only a larger tail.
      loadingEarlier.current = true;
      setEarlier("loading");
      growing.current = Math.min(1000, limit + 200);
      setLimit(growing.current);
      return;
    }
    loadingEarlier.current = true;
    setEarlier("loading");
    try {
      const qs = new URLSearchParams({ name: session, before: snap.older, limit: "160" });
      let res = await fetch(`/api/sessions/chat?${qs}`, { cache: "no-store" });
      let from = snap.older;
      if (res.status === 409) {
        // The conversation's file was replaced, as when it moves accounts.
        // Page back from its end again; what is already here is skipped.
        res = await fetch(`/api/sessions/chat?${new URLSearchParams({ name: session, limit: "160" })}`, { cache: "no-store" });
        from = "";
      }
      if (!res.ok) throw new Error();
      const page: ChatSnapshot = await res.json();
      if (!Array.isArray(page.items) || (from && page.older === from)) throw new Error();
      rememberRow(true);
      hasHistory.current = true;
      setSnap((current) => {
        if (!current || current.older !== snap.older) return current;
        const ids = new Set(current.items.map((it) => it.id));
        const items = [...page.items.filter((it) => !ids.has(it.id)), ...current.items];
        return { ...current, items, turnStart: items.length > current.items.length ? page.turnStart : current.turnStart,
          older: page.older, hasMore: !!page.older };
      });
      setEarlier("ready");
    } catch {
      setEarlier("failed");
    } finally {
      loadingEarlier.current = false;
    }
  } : undefined;

  // Open the conversation at a message far behind what is loaded, and read on
  // from there. The messages in between are never fetched.
  const [awaited, setAwaited] = useState<ChatJump | null>(null);
  const settled = (list: ChatItem[]) => list.map((it) => it.kind === "tool" && it.status === "running" ? { ...it, status: "done" as const } : it);
  const page = async (params: Record<string, string>) => {
    const res = await fetch(`/api/sessions/chat?${new URLSearchParams({ name: session, ...params })}`, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    const d = await res.json() as Pick<ChatSnapshot, "items" | "turnStart" | "older"> & { later?: string | null };
    if (!Array.isArray(d.items)) throw new Error();
    return { ...d, items: settled(d.items) };
  };
  const goToHit = async (hit: { id?: string; pos?: number; cursor: string }, query: string) => {
    setFinding(false);
    const isIt = (it: ChatItem) => hit.id ? it.id === hit.id : (it.kind === "user" || it.kind === "assistant") && it.pos === hit.pos;
    const here = items.find(isIt);
    if (here && (here.kind === "user" || here.kind === "assistant")) { goToMessage({ item: here, query }); return; }
    try {
      const at = hit.cursor.split(":").slice(0, 2).join(":");
      const [back, on] = await Promise.all([page({ before: hit.cursor, limit: "160" }), page({ after: at })]);
      const item = back.items.find(isIt);
      if (!item || (item.kind !== "user" && item.kind !== "assistant")) throw new Error();
      const ids = new Set(back.items.map((it) => it.id));
      leavingPast.current = false;
      setPausedAt(item.id);
      setSnap((current) => current && { ...current, items: [...back.items, ...on.items.filter((it) => !ids.has(it.id))],
        turnStart: back.turnStart, older: back.older ?? null, hasMore: !!back.older, past: on.later ? { later: on.later } : undefined });
      hasHistory.current = true;
      setEarlier("ready");
      setAwaited({ item, query });
    } catch { setSendNote("That part of the conversation couldn't be opened"); }
  };
  useEffect(() => {
    if (!awaited || !entryFor(grouped, awaited.item.id)) return;
    setAwaited(null);
    goToMessage(awaited);
  }, [awaited, grouped]);
  const loadLater = async () => {
    const later = snap?.past?.later;
    if (!later || loadingLater.current) return;
    loadingLater.current = true;
    try {
      const on = await page({ after: later });
      rememberRow();
      setSnap((current) => {
        if (current?.past?.later !== later) return current;
        const ids = new Set(current.items.map((it) => it.id));
        return { ...current, items: [...current.items, ...on.items.filter((it) => !ids.has(it.id))], past: on.later ? { later: on.later } : undefined };
      });
    } catch { /* The next scroll tries again. */ }
    loadingLater.current = false;
  };
  const searchAll = useCallback(async (query: string, signal: AbortSignal) => {
    const res = await fetch(`/api/sessions/chat?${new URLSearchParams({ name: session, find: query, limit: "1" })}`, { cache: "no-store", signal });
    const d = res.ok ? await res.json() as { hits?: ChatHit[] | null; more?: boolean } : null;
    return d && Array.isArray(d.hits) ? { hits: d.hits, more: !!d.more } : null;
  }, [session]);

  const readRef = useRef(onRead);
  useEffect(() => { readRef.current = onRead; });
  // Read means seen: its row in view and the page still for a moment. While
  // the reader is elsewhere, each scroll starts the wait again.
  useEffect(() => {
    const feed = feedRef.current;
    if (!active || !readyItem || inPast || !feed) return;
    let timer = 0;
    const wait = () => { window.clearTimeout(timer); timer = window.setTimeout(look, 3000); };
    const stop = () => { window.clearTimeout(timer); feed.removeEventListener("scroll", wait); };
    const look = () => {
      const row = feed.querySelector(`[data-chat-id=${JSON.stringify(readyItem)}]`)?.getBoundingClientRect();
      const view = feed.getBoundingClientRect();
      if (!row || row.top > view.bottom || row.bottom < view.top) return;
      stop();
      readRef.current?.();
    };
    feed.addEventListener("scroll", wait, { passive: true });
    wait();
    return stop;
  }, [active, readyItem, inPast]);

  const reachTop = useEarlierOnReach(feedRef, loadEarlier, earlier, snap?.items);

  // A whole page of background work can shrink to a single row. Look for
  // the last exchange, a few pages back at most.
  const missingContext = !!snap?.older && !readFrom && !inPast && mode !== "all" &&
    grouped.some((e) => e.kind === "run") && !grouped.some((e) => e.kind === "message" && e.item.kind === "user");
  const seekContext = missingContext && !!loadEarlier && earlier === "ready" && contextPages.current < 3;
  useEffect(() => {
    if (!seekContext || !active || loadingEarlier.current) return;
    contextPages.current++;
    void loadEarlier?.();
  }, [seekContext, active, loadEarlier]);

  // After a long run of agent work, skip straight to the last exchange
  // on request. Keep the live end in place until the reader asks to jump.
  const [promptSearch, setPromptSearch] = useState<EarlierState | "empty">("ready");
  useEffect(() => { if (!missingContext) setPromptSearch("ready"); }, [missingContext]);
  const jumpToLastPrompt = async () => {
    setPromptSearch("loading");
    try {
      const res = await fetch(`/api/sessions/chat?${new URLSearchParams({ name: session, lastPrompt: "1", limit: "1" })}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const { hits, more } = await res.json() as { hits?: { id: string; cursor: string }[] | null; more?: boolean };
      if (!hits || (!hits.length && more)) throw new Error();
      if (!hits.length) { setPromptSearch("empty"); return; }
      await goToHit(hits[0], "");
      setPromptSearch("ready");
    } catch { setPromptSearch("failed"); }
  };

  useLayoutEffect(() => {
    promptRows.current = feedRef.current?.querySelectorAll<HTMLElement>(":scope > .chat-msg.origin-you") ?? [];
  }, [grouped, mode]);
  const noteQuestion = useCallback(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const top = feed.getBoundingClientRect().top;
    const prompts = promptRows.current;
    const row = prompts[firstRow(prompts, (r) => r.top < top) - 1];
    const id = row && row.getBoundingClientRect().bottom <= top + 8 ? row.dataset.chatId! : "";
    const text = id ? oneLinePreview(row!.querySelector(".chat-user-text")?.textContent || "", 240) : "";
    setQuestion((prev) => !text ? null : prev?.id === id && prev.text === text ? prev : { id, text });
  }, []);
  useLayoutEffect(noteQuestion, [noteQuestion, items, pausedAt, mode, hidden, expandedPrompts, fontSize]);
  const goToQuestion = () => {
    const feed = feedRef.current;
    const row = question && Array.from(promptRows.current).find((r) => r.dataset.chatId === question.id);
    if (feed && row) feed.scrollTop += row.getBoundingClientRect().top - feed.getBoundingClientRect().top - 14;
  };

  const updatePosition = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    // WebKit can clamp to the temporary bottom before the resize observer
    // restores the text. That isn't the reader choosing Latest.
    if (feedWidth.current && feedWidth.current !== el.clientWidth) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
    previousScroll.current = el.scrollTop;
    position.current = atBottom ? null : readingPosition(el);
    setPausedAt((prev) => atBottom && !inPast ? null : prev ?? tailId);
  }, [tailId, inPast]);
  const onSectionJump = useChatAction(updatePosition);

  const onFeedScroll = () => {
    const el = feedRef.current;
    if (!el || hidden) return;
    const up = el.scrollTop < previousScroll.current;
    if (up && (!feedWidth.current || feedWidth.current === el.clientWidth)) reachTop();
    if (inPast && el.scrollHeight - el.scrollTop - el.clientHeight < el.clientHeight) void loadLater();
    updatePosition();
    noteQuestion();
  };

  const runQueueOp = async (op: "now" | "edit" | "retry" | "cancel", id: string, text?: string) => {
    setQueueBusyId(id);
    setSendNote(null);
    try {
      if (onQueueOp) {
        await onQueueOp(op, id, text);
      } else {
        const url = op === "cancel" ? "/api/checkbacks/cancel" : `/api/queue/${op}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, ...(text !== undefined ? { text } : {}) })
        });
        const d = await res.json().catch(() => ({})) as { status?: string; reason?: string; error?: string };
        if (!res.ok) setSendNote(d.error || "That didn't work");
        else if (op === "now" && d.status === "queued" && d.reason) setSendNote(`Not sent yet: ${d.reason}`);
      }
      if (op === "cancel" || op === "now") {
        setLocalQueued((prev) => prev.filter((q) => q.id !== id));
      } else if (op === "edit" && text !== undefined) {
        setLocalQueued((prev) => prev.map((q) => (q.id === id ? { ...q, message: text } : q)));
      }
      onSent?.();
      if (!initial) void load(true);
    } catch {
      setSendNote("That didn't work");
    } finally {
      setQueueBusyId(null);
    }
  };

  // During a turn the message goes as chosen. Enter starts as the agent's own
  // Enter; Tab and ⌘⌥⏎ hold it for the end, ⌘⏎ sends it right away. Typing is
  // never locked.
  const adding = files.some((f) => !f.path && !f.error);
  const canSend = !adding && (!!draft.trim() || files.some((f) => f.path));
  const submit = async (as?: Delivery) => {
    if (!canSend) return;
    const sent = files.filter((f) => f.path);
    // A slash command only runs from the start of the message.
    const text = withFiles(/^\/[\w:-]+(?:\s|$)/.test(draft.trim()) ? draft.trim() : joinReply(replyQuote, draft.trim()), sent);
    const chosen = as ?? delivery;
    const mode = chosen === "done" && snap?.agent ? "queue" as const : canChooseDelivery ? DELIVERY[chosen].mode : undefined;
    const held = canChooseDelivery ? chosen === "done" : as === "done";

    inputRef.current?.focus({ preventScroll: true });
    setSending(true);
    setSendNote(null);
    const now = Date.now();
    const optId = `opt-${now}`;
    recalled.current = null;
    const finishSend = beginSend();
    removeFiles(files.map((f) => f.id));
    jumpBottom();

    if (!held && !canChooseDelivery) {
      setOptimistic((prev) => [...prev, { id: optId, text, at: now }]);
    }

    const r = await sendToSession(session, text, "you", held || canChooseDelivery ? mode : undefined, true);
    finishSend(!!r.status);
    setSending(false);
    if (!r.status) {
      setOptimistic((prev) => prev.filter((o) => o.id !== optId));
      restoreFiles(sent);
      setSendNote(r.error || "Could not send message");
      return;
    }
    if (r.status === "queued") {
      // Never leave a phantom "already sent" bubble in the feed for a queued message.
      setOptimistic((prev) => prev.filter((o) => o.id !== optId));
      setLocalQueued((prev) => [
        ...prev,
        { id: r.id || `q-${now}`, from: "you", message: text, createdAt: now, note: r.reason }
      ]);
      setQueueFolded(false);
    } else if (!held && canChooseDelivery) {
      setOptimistic((prev) => [...prev, { id: optId, text, at: now }]);
    }
    onSent?.();
    if (!initial) window.setTimeout(() => { if (viewRef.current && !viewRef.current.inert) void load(true); }, 350);
  };

  const replyTo = useChatAction((item: Spoken, picked?: string) => {
    setWhole(joinReply(replyHead(item, picked), draft));
    const input = inputRef.current;
    input?.focus({ preventScroll: true });
    window.setTimeout(() => input?.setSelectionRange(input.value.length, input.value.length), 0);
  });
  const quoteIn = (quote: string, picked: string, id: string | null) => {
    const item = id && items.find((it) => it.id === id);
    if (item && (item.kind === "user" || item.kind === "assistant")) { replyTo(item, picked); return; }
    setDraft([draft.trimEnd(), quote].filter(Boolean).join("\n\n") + "\n\n");
    inputRef.current?.focus();
  };
  // Another agent's message can be answered where that agent works.
  const quotedFrom = replyingTo ? quotedAgent(replyingTo) : "";
  const found = quotedFrom ? sessionNamed?.(quotedFrom) : undefined;
  const author = found && found !== session ? found : undefined;
  const sendToAuthor = async () => {
    if (!author || !canSend) return;
    const sent = files.filter((f) => f.path);
    const text = withFiles(joinReply(headForAuthor(replyQuote, sessionLabel), draft.trim()), sent);
    setSending(true);
    setSendNote(null);
    const finishSend = beginSend();
    removeFiles(files.map((f) => f.id));
    const r = await sendToSession(author, text, "you", undefined, true);
    finishSend(!!r.status);
    setSending(false);
    if (!r.status) restoreFiles(sent);
    setSendNote(r.status === "sent" ? `Sent to ${quotedFrom}` : r.status ? `${quotedFrom} is busy. It gets this when its turn ends` : r.error || "Could not send message");
    onSent?.();
  };

  // Started again with the conversation it had. hop may take a minute over
  // it; the notice goes when the agent is back, not when this answers.
  const restartAgent = async () => {
    setRestarting(true);
    setSendNote(null);
    try {
      const res = await fetch("/api/sessions/restore", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ only: [session], includeAgents: true })
      });
      const d = await res.json().catch(() => ({})) as { skipped?: { reason?: string }[]; error?: string };
      const why = d.skipped?.[0]?.reason || (!res.ok && (d.error || "That didn’t work"));
      if (why) setSendNote(`Couldn’t start it: ${why}`);
    } catch {
      setSendNote("Couldn’t reach hop. Try again in a moment.");
    }
    setRestarting(false);
    void load(true);
  };

  const sendWaiting = async () => {
    setQueueBusyId("waiting");
    setSendNote(null);
    try {
      const res = await fetch("/api/sessions/send-queued", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: session })
      });
      if (!res.ok) setSendNote(((await res.json().catch(() => ({}))) as { error?: string }).error || "That didn’t work");
      if (!initial) void load(true);
    } catch {
      setSendNote("Couldn’t reach hop");
    } finally {
      setQueueBusyId(null);
    }
  };

  // Dictation: the terminal's own, from a button. The words are added to the
  // message and never sent by themselves.
  const draftNow = useRef({ draft, setDraft });
  draftNow.current = { draft, setDraft };
  const [heard, setHeard] = useState<string | null>(null);
  const voice = useMemo(() => readFrom || !speechRecognitionCtor() ? null : createVoiceHold({
    send: (words) => {
      const { draft: was, setDraft: write } = draftNow.current;
      write(was + (was && !/\s$/.test(was) ? " " : "") + words);
    },
    notify: setSendNote,
    setOverlay: setHeard,
    eligible: () => false
  }), [readFrom]);
  useEffect(() => () => voice?.dispose(), [voice]);
  useEffect(() => { if (hidden) voice?.stop(); }, [hidden, voice]);

  const takeFiles = (data: DataTransfer | null) => {
    const picked = Array.from(data?.files || []);
    if (!picked.length) for (const it of Array.from(data?.items || [])) {
      const f = it.kind === "file" ? it.getAsFile() : null;
      if (f) picked.push(f);
    }
    if (picked.length) void addFiles(picked);
    return picked.length > 0;
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // While listening, Enter ends the dictation; the next one sends.
    if (heard !== null && e.key === "Enter") { e.preventDefault(); voice?.stop(); return; }
    // Empty-box history only. Never take the arrow keys from someone
    // editing a draft, selecting text or composing with an IME.
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.nativeEvent.isComposing &&
        !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && (!whole || recalled.current) &&
        e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
      const history = items.filter((item) => item.kind === "user" && personalPrompt(item) &&
        item.text && chatText(item.text) === item.text);
      const at = recalled.current ? history.findIndex((item) => item.id === recalled.current) : history.length;
      const next = at + (e.key === "ArrowUp" ? -1 : 1);
      if (next >= 0 && next <= history.length) {
        e.preventDefault();
        const item = history[next];
        recalled.current = item?.id ?? null;
        setWhole(item?.kind === "user" ? item.text : "");
        return;
      }
    }
    // ⌘⌥⏎ / Ctrl+Alt+Enter queues just like in the CLI.
    if (isQueueChord(e) && snap?.agent) {
      e.preventDefault();
      void submit("done");
      return;
    }
    // Bare Tab with text in the box while working/queued queues for after the turn,
    // matching Codex/Claude/Antigravity CLI Tab-to-queue behavior.
    if (
      e.key === "Tab" &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.nativeEvent.isComposing &&
      draft.trim() &&
      canChooseDelivery
    ) {
      e.preventDefault();
      void submit("done");
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    // On touch keyboards Enter inserts a newline; the action button submits (or Cmd/Ctrl+Enter).
    if (window.matchMedia?.("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    void submit(canChooseDelivery && (e.metaKey || e.ctrlKey) ? "now" : undefined);
  };

  const agentBadge = snap?.agent ? (AGENT_LABEL[snap.agent] || snap.agent) : null;
  const machine = snap?.machine || (session.includes("~") ? session.split("~")[0] : null);
  const side = placement === "side";
  const sheet = placement === "sheet";
  const inSession = placement === "tab";

  // Composer keystrokes shouldn't revisit every loaded page.
  const togglePrompt = useCallback((id: string) => setExpandedPrompts((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const toggledRun = useRef(false);
  const toggleRun = useCallback((run: AgentRun) => {
    if (mode === "side") {
      // The pane shows it. The conversation stays where it is.
      showBeside.current?.(run.id);
      return;
    }
    toggledRun.current = true;
    setOpenRuns((prev) => {
      const next = new Set(prev);
      // Use a member, since loading older messages can extend the run at
      // either end and change the key of its first row.
      if (run.items.some((i) => prev.has(i.id))) run.items.forEach((i) => next.delete(i.id));
      else next.add(run.items[run.items.length - 1].id);
      return next;
    });
  }, [mode]);
  useLayoutEffect(() => {
    if (!toggledRun.current) return;
    toggledRun.current = false;
    updatePosition();
  }, [openRuns, updatePosition]);

  const reviewNew = () => {
    const feed = feedRef.current;
    if (!recap || !feed) return;
    const entry = entryFor(grouped, recap.first);
    if (!entry) { dismiss(); return; }
    if (entry.kind === "run") {
      const item = entry.items.find((it) => it.id === recap.first);
      if (item?.kind === "user" || item?.kind === "assistant") {
        goToMessage({ item, query: "" });
        dismiss();
        return;
      }
    }
    const row = rowFor(feed, entry);
    if (row) {
      feed.focus({ preventScroll: true });
      feed.scrollTop += row.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
      updatePosition();
    }
    dismiss();
  };

  const reveal = destination?.item.id;
  const stars = snap?.stars;
  const starSig = stars?.map((s) => s.id).join() ?? "";
  const starIds = useMemo(() => new Set(starSig ? starSig.split(",") : []), [starSig]);
  const toggleStar = useCallback((item: Reply) => {
    const on = !starIds.has(item.id);
    const star: ChatStar = { id: item.id, kind: item.kind, at: item.at, text: oneLinePreview(chatText(item.markdown).replace(/[*_\x60#>]/g, ""), 200), ...(item.pos !== undefined ? { pos: item.pos } : {}) };
    const set = (add: boolean) => setSnap((s) => s && { ...s, stars: [...(s.stars ?? []).filter((x) => x.id !== star.id), ...(add ? [star] : [])] });
    set(on);
    fetch("/api/sessions/star", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: session, on, item: star }) })
      .then((r) => { if (!r.ok) throw new Error(); }).catch(() => { set(!on); setSendNote("The star could not be saved"); });
  }, [starIds, session]);
  const goToPlace = async (pos: number, id?: string) => {
    try {
      const res = await fetch(`/api/sessions/chat?${new URLSearchParams({ name: session, at: String(pos), limit: "1" })}`, { cache: "no-store" });
      const { cursor } = await res.json() as { cursor?: string };
      if (!cursor) throw new Error();
      await goToHit({ id, pos, cursor }, "");
    } catch { setFinding(false); setSendNote("That part of the conversation couldn't be opened"); }
  };
  const goToStar = async (star: ChatStar) => {
    if (star.pos === undefined || items.some((it) => it.id === star.id)) await goToHit({ id: star.id, cursor: "" }, "");
    else await goToPlace(star.pos, star.id);
  };
  const goToQuoted = useChatAction((ref: string) => {
    const at = placeOf(ref);
    const here = at && items.find((it) => (it.kind === "user" || it.kind === "assistant") && it.pos === at.pos);
    if (here) void goToHit({ id: here.id, cursor: "" }, "");
    else if (at) void goToPlace(at.pos);
  });
  const today = new Date().toDateString(); // "Today" has to change at midnight.
  const renderEntries = useMemo(() => {
    const lastOwn = grouped.reduce((at, e, i) =>
      e.kind === "message" && e.item.kind === "user" && personalPrompt(e.item) ? i : at, -1);
    const render = (list: GroupedEntry[], live: boolean, nested = false): ReactNode => {
      let aside = false;
      let edits: ReturnType<typeof changesIn> = [];
      // When the last thing on the page was said. Folded agent chat doesn't count.
      let said = 0;
      return list.flatMap((entry, idx) => {
        const liveHere = live && idx === list.length - 1;
        if (entry.kind === "run") {
          const beside = mode === "side";
          const open = !beside && entry.items.some((it) => openRuns.has(it.id));
          return <AgentChatRow key={"run:" + entry.id} run={entry} live={liveHere} open={open}
                    beside={beside}
                    onToggle={() => toggleRun(entry)} onOpenView={onOpenView}>
            {open && render(groupItems(entry.items, false, null), liveHere, true)}
          </AgentChatRow>;
        }
        // Answers to other agents are quieter.
        const quiet = nested ? aside : theirs.has(entry.kind === "activity" ? entry.id : entry.item.id);
        if (entry.kind === "activity") {
          const next = list[idx + 1];
          edits = [...edits, ...changesIn(entry.items)];
          said = Math.max(said, entry.items[entry.items.length - 1].at);
          // Work with an answer is opened from that answer's heading.
          if (next?.kind === "message" && next.item.kind === "assistant" && !quiet) return [];
          return <ActivityCluster key={entry.id} items={entry.items}
            replyAt={next?.kind === "message" && next.item.kind === "assistant" ? next.item.at : undefined}
            reveal={entry.items.some((it) => it.id === reveal) ? reveal : undefined}
            stretch={!nested && quiet} isLive={liveHere} lineBelow={!readFrom} onOpenView={onOpenView} />;
        }
        const it = entry.item;
        const was = said;
        said = Math.max(said, it.at);
        if (it.kind === "user") {
          const other = !personalPrompt(it);
          edits = [];
          if (!it.report) aside = other;
          // Another agent's words are open until folded: only thinking and
          // tool steps start folded.
          const shut = other && "shut:" + it.id;
          const jump = !nested && !other && timeJump(was, it.at);
          return [jump && <div key={"at:" + it.id} className="chat-when">{jump}</div>, <UserMessage key={it.id} today={today} stretch={!nested && quiet} item={it} session={session} readOnly={!!readFrom}
            expanded={shut ? !expandedPrompts.has(shut) : expandedPrompts.has(it.id)}
            agent={agentBadge || "Agent"} onToggle={togglePrompt} onReply={readFrom ? undefined : replyTo} onGoTo={readFrom ? undefined : goToQuoted} />];
        }
        const before = list[idx - 1];
        const work = !quiet && before?.kind === "activity" ? before.items : undefined;
        // The answer that ends the work carries what the work changed.
        const after = list[idx + 1];
        const ends = !it.progress && !live && (!after || after.kind === "run" || (after.kind === "message" && after.item.kind === "user"));
        return <ReplyMessage key={it.id} today={today} item={it} agent={agentBadge || "Agent"} aside={quiet} stretch={!nested && quiet}
          awaiting={!readFrom && !nested && idx > lastOwn}
          work={work} reveal={work?.some((w) => w.id === reveal) ? reveal : undefined}
          changes={ends && edits.length ? edits : undefined}
          starred={starIds.has(it.id)} onStar={readFrom ? undefined : toggleStar} onReply={readFrom ? undefined : replyTo}
          onOpenView={onOpenView} onSectionJump={onSectionJump} />;
      });
    };
    return render;
  }, [today, theirs, grouped, mode, reveal, readFrom, session, expandedPrompts, togglePrompt, openRuns, toggleRun, agentBadge, onOpenView, onSectionJump, starIds, toggleStar, replyTo, goToQuoted]);
  const rows = useMemo(() => renderEntries(grouped, tailIsLiveActivity), [renderEntries, grouped, tailIsLiveActivity]);
  useHoverStays(viewRef, rows);
  const runLive = tailIsLiveActivity && lastEntry?.kind === "run";
  const renderRun = useCallback((run: AgentRun, last: boolean) =>
    renderEntries(groupItems(run.items, false, null), last && runLive, true), [renderEntries, runLive]);

  const holds = canChooseDelivery && delivery === "done";

  return (
    <OpenAgent.Provider value={readFrom ? null : openAgent}>
    <div
      ref={viewRef}
      style={{ "--chat-size": `${fontSize}px` } as CSSProperties}
      inert={hidden}
      aria-hidden={hidden || undefined}
      className={"place-page chat-view" + (inSession ? " in-session" : "") + (side ? " side" : "") + (sheet ? " sheet" : "") + (readFrom ? " read-only" : "")}
      data-agent={snap?.agent}
      role="region"
      tabIndex={-1}
      aria-label={`Chat view for ${sessionLabel}`}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return;
        if (e.key === "Escape" && finding) {
          e.preventDefault();
          closeFind();
        }
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          setFinding("find");
          finder.current?.querySelector("input")?.select();
        }
      }}
    >
      {side && onResizeSide && <SideHandle label="Resize chat column" onResize={onResizeSide} />}
      <header className="chat-head">
        {subagent && <button type="button" className="chat-term-btn chat-back" onClick={onClose} title="Back to the chat (Esc)">‹ Back</button>}
        <div className="chat-head-left">
          <div className="chat-session">
            {!inSession && <span className="chat-head-title" title={sessionLabel}>{sessionLabel}</span>}
            {readFrom && isWorking && <span className="chat-live"><span className="chat-working-dot" />Working</span>}
          </div>
          {(agentBadge || snap?.model || machine) && (
            <div className="chat-details">
              {agentBadge && <span className="chat-agent-name">{agentBadge}</span>}
              {machine && <span className="chat-machine" title={`Linked machine ${machine}`}>{machine}</span>}
              {snap?.model && <span className="chat-model" title={snap.model}>{snap.model}</span>}
            </div>
          )}
        </div>
        {question && <button type="button" className="chat-question" title="Go back to this question" onClick={goToQuestion}>
          <ChatIcon name="up" /><span>{question.text}</span>
        </button>}
        {!subagent && <div className="chat-filter" role="radiogroup" aria-label="What to show">
          {([["all", "All", "Everything in order"],
            ["mine", readFrom ? "Main chat" : "My chat", "Agent chat folds to one line"],
            ...(wide ? [["side", "Side by side", "Agent chat in its own column"]] : [])] as [ChatMode, string, string][]).map(([m, label, title]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} title={title}
                    onClick={() => selectMode(m)}>{label}</button>
          ))}
        </div>}
        <div className="chat-find" ref={finder}>
          {!readFrom && <button type="button" className="chat-term-btn" aria-label="Chapters" title="Chapters from your prompts"
                  aria-haspopup="dialog" aria-expanded={finding === "chapters"} onClick={openChapters}>
            <ChatIcon name="chapters" /><span>Chapters</span>
          </button>}
          <button type="button" className="chat-term-btn" aria-label="Find in chat" title="Find in chat (⌘F or Ctrl+F)"
                  aria-haspopup="dialog" aria-expanded={finding === "find"} onClick={() => setFinding(finding === "find" ? false : "find")}>
            <ChatIcon name="find" /><span>Find</span>
          </button>
          {finding && <ChatFind key={finding} chapter={finding === "chapters" ? chapter : undefined} items={items} agent={agentBadge || "Agent"} readOnly={!!readFrom}
                               onGo={goToMessage} onClose={closeFind} onEarlier={loadEarlier} loadingEarlier={earlier === "loading"}
                               searchAll={!readFrom && snap?.hasMore ? searchAll : undefined} onHit={(hit, query) => void goToHit(hit, query)} stars={stars} onStar={(star) => void goToStar(star)} />}
        </div>
        <div className="chat-head-right">
          {!readFrom && needYou > 0 && onNextNeedingYou && <button type="button" className="chat-next" onClick={onNextNeedingYou}
            title={`${needYou} other session${needYou === 1 ? " has" : "s have"} a question or an unread answer for you (${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘Y" : "Ctrl+Shift+Y"})`}>Next <span>{needYou > 99 ? "99+" : needYou}</span></button>}
          {sheet && !readFrom && <SessionModeSwitch mode="chat" onChange={(mode) => {
            if (mode === "terminal") onOpenTerminal();
          }} />}
          {onToggleSide && !sheet && <SideToggle side={side} onToggle={onToggleSide} />}
          {side && !subagent && (
            <button type="button" className="views-close" aria-label="Close chat" onClick={onClose}>×</button>
          )}
        </div>
      </header>

      {recap && <div className="chat-since">
        <button type="button" className="chat-since-jump" onClick={reviewNew} title="Go to the first new activity">
          <strong>Since you last looked</strong>
          <span>{recap.partial && "Recent · "}{recap.counts}</span>
          <span className="chat-since-text">{recap.result || recap.latest || recap.live}</span>
          <ChatIcon name="right" />
        </button>
        <button type="button" aria-label="Dismiss recap" onClick={dismiss}>×</button>
      </div>}
      {mode === "side" && <AgentPane places={places} feed={feedRef} list={paneRef} show={showBeside} content={rows} atEnd={!snap?.past && lastEntry?.kind === "run"} agent={agentBadge || "Agent"} readOnly={!!readFrom}
        onGo={(item) => goToMessage({ item, query: "" })} onEarlier={loadEarlier} earlier={earlier}
        renderRun={renderRun} />}

      <div className="chat-feed" role="region" aria-label="Conversation" tabIndex={0} ref={feedRef} onScroll={onFeedScroll} onClick={showTime}>
        {loadEarlier && (
          <div className="chat-more-row">
            {missingContext && contextPages.current >= 3 && earlier !== "loading" && (
              promptSearch === "empty" ? <span role="status">No messages from you yet</span> :
                <button type="button" className="chat-more-btn" onClick={jumpToLastPrompt} disabled={promptSearch === "loading"}>
                  {promptSearch === "loading" ? "Finding your message…" : promptSearch === "failed" ? "Retry finding my last message" : "My last message"}
                </button>
            )}
            <button type="button" className="chat-more-btn" onClick={loadEarlier} disabled={earlier === "loading" || promptSearch === "loading"}>
              {earlier === "loading" ? "Loading earlier messages…" : earlier === "failed" ? "Couldn’t load earlier messages. Retry" : "Load earlier messages"}
            </button>
          </div>
        )}

        {failed && !snap && (
          <div className="chat-empty">
            <p>Couldn’t load this conversation.</p>
            <button type="button" className="chat-term-btn" onClick={() => void load(true)}>Try again</button>
            {!readFrom && <button type="button" className="chat-term-btn" onClick={onOpenTerminal}>Open Terminal</button>}
          </div>
        )}

        {!snap && !failed && <div className="chat-empty" role="status">Loading conversation…</div>}

        {snap && items.length === 0 && !snap.transcriptFound && (
          <div className="chat-empty">
            <p>{readFrom ? "No conversation yet" : "Waiting for a conversation"}</p>
            {!readFrom && <p className="chat-empty-sub">Start Claude Code, Codex, or Antigravity in Terminal. Messages will appear here automatically.</p>}
            {!readFrom && <button type="button" className="chat-term-btn" onClick={onOpenTerminal}>Open Terminal</button>}
          </div>
        )}

        {snap?.transcriptFound && items.length === 0 && !isWorking && !readFrom && (
          <div className="chat-empty">
            <p>Start a conversation with {sessionLabel}</p>
            <p>Send a message below or switch to Terminal.</p>
          </div>
        )}

        {rows}

        {readFrom && isWorking && !inPast && !tailIsLiveActivity && (
          <div className="chat-working-row" aria-live="polite">
            <span className="chat-working-dot" />
            <span>{agentBadge || "Agent"} is working…</span>
          </div>
        )}

        {ask && (
          <ChatAnswer session={session} ask={ask} title={readFrom ? "Waiting for the session owner" : askTitle} approval={!!approval}
                      readOnly={!!readFrom} onOpenTerminal={onOpenTerminal} onAnswered={() => void load(true)} />
        )}
      </div>

      <ChatMarks feed={feedRef} content={rows} ask={!!ask} />

      {readFrom && pausedAt !== null && (
        <div className="chat-read-foot">
          <button type="button" className="chat-jump-btn" onClick={jumpBottom} aria-label="Jump to latest">
            <ChatIcon name="latest" />{pausedAt !== tailId && tailId ? "New activity" : "Latest"}
          </button>
        </div>
      )}
      {!readFrom && <ChatQuote feed={feedRef} onQuote={quoteIn} />}
      {!readFrom && mode === "side" && <ChatQuote feed={paneRef} onQuote={quoteIn} />}
      {!readFrom && <footer className="chat-composer-wrap">
        {(pausedAt !== null || inPast) && (
          <button type="button" className="chat-jump-btn" onClick={jumpBottom} aria-label="Jump to latest">
            <ChatIcon name="latest" />{!inPast && pausedAt !== tailId && tailId ? "New activity" : "Latest"}
          </button>
        )}
        {queuedList.length > 0 && (
          <div className={"chat-queue-tray" + (queueFolded ? " folded" : "")} role="region" aria-label="Queued messages">
            <button
              type="button"
              className="chat-queue-head"
              aria-expanded={!queueFolded}
              onClick={() => setQueueFolded((v) => !v)}
            >
              <ChatIcon name="queue" />
              <span className="chat-queue-title">
                {queuedTotal === 1 ? "1 queued" : `${queuedTotal} queued`}
              </span>
              <span className="chat-queue-hint">
                {queueFolded
                  ? (queueRows[0].by && queueRows[0].by + ": ") + oneLinePreview(queueRows[0].preview, 64)
                  : `After ${agentBadge || "the agent"} finishes`}
              </span>
              <span className="chat-caret" aria-hidden="true">{queueFolded ? "▸" : "▾"}</span>
            </button>
            {!queueFolded && (
              <div className="chat-queue-list">
                {queueRows.map((q) => (
                  <div key={q.id} className={"chat-queue-row" + (q.failed || q.paused ? " trouble" : "") + (q.sending ? " sending" : "")}>
                    {editingQueueId === q.id ? (
                      <div className="chat-queue-edit">
                        <AutoGrowTextarea
                          textSize={fontSize}
                          autoFocus
                          aria-label={q.structured ? "Replace queued message" : "Edit queued message"}
                          placeholder={q.structured ? "Write a replacement for this message…" : undefined}
                          maxHeight={120}
                          value={editingQueueDraft}
                          onChange={(e) => setEditingQueueDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") { e.preventDefault(); setEditingQueueId(null); }
                            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                              e.preventDefault();
                              if (editingQueueDraft.trim()) {
                                void runQueueOp("edit", q.id, joinReply(q.quote, editingQueueDraft.trim())).then(() => setEditingQueueId(null));
                              }
                            }
                          }}
                        />
                        <div className="chat-queue-acts">
                          <button type="button" className="chat-queue-btn primary"
                                  disabled={!editingQueueDraft.trim() || queueBusyId === q.id}
                                  onClick={() => void runQueueOp("edit", q.id, joinReply(q.quote, editingQueueDraft.trim())).then(() => setEditingQueueId(null))}>
                            Save
                          </button>
                          <button type="button" className="chat-queue-btn" onClick={() => setEditingQueueId(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {q.by && <span className="chat-queue-from" title={q.by}>From {q.by}</span>}
                        <span className="chat-queue-text" title={q.preview}>{q.preview}</span>
                        {(q.sending || q.failed || q.paused) && (
                          <span className="chat-queue-state">
                            {q.sending ? "typing…" : chatText(q.failed ? (q.note || "failed") : q.paused || "")}
                          </span>
                        )}
                        <div className="chat-queue-acts">
                          {q.failed ? (
                            <button type="button" className="chat-queue-btn primary" disabled={queueBusyId === q.id || q.sending}
                                    onClick={() => void runQueueOp("retry", q.id)}>Retry</button>
                          ) : q.paused !== "mixed" && (
                            <button type="button" className="chat-queue-btn" disabled={queueBusyId === q.id || q.sending}
                                    title={`Send now mid-turn (same as Enter in ${agentBadge || "the CLI"})`}
                                    onClick={() => void runQueueOp("now", q.id)}>Send now</button>
                          )}
                          {q.paused !== "mixed" && (
                            <button type="button" className="chat-queue-btn" disabled={queueBusyId === q.id || q.sending}
                                    onClick={() => { setEditingQueueDraft(q.structured ? "" : q.body); setEditingQueueId(q.id); }}>
                              {q.structured ? "Replace" : "Edit"}
                            </button>
                          )}
                          <button type="button" className="chat-queue-btn" disabled={queueBusyId === q.id || q.sending}
                                  aria-label={q.paused === "mixed" ? "Dismiss" : "Cancel queued message"}
                                  onClick={() => void runQueueOp("cancel", q.id)}>
                            {q.paused === "mixed" ? "Dismiss" : "×"}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {waiting.length > 0 && (
          <div className="chat-queue-tray" role="region" aria-label={`In ${agentBadge || "the agent"}’s own queue`}>
            <div className="chat-queue-list own">
              {waiting.map((q, i) => (
                <div key={i} className="chat-queue-row">
                  {q.from !== "you" && <span className="chat-queue-from" title={q.from}>From {q.from}</span>}
                  <span className="chat-queue-text" title={q.text}>{chatText(splitReply(q.text).body)}</span>
                  {i === 0 && <>
                    <span className="chat-queue-when">Read at the next step</span>
                    <div className="chat-queue-acts">
                      <button type="button" className="chat-queue-btn" disabled={queueBusyId === "waiting"}
                              onClick={() => void sendWaiting()}>{waiting.length > 1 ? "Send all now" : "Send now"}</button>
                    </div>
                  </>}
                </div>
              ))}
            </div>
          </div>
        )}
        <ChatAgents key={session} session={session} busy={isWorking} active={active} onOpen={openAgent} initial={initialAgents} />
        {isWorking && <ChatWorking session={session} items={snap!.items} trail={tailIsLiveActivity && lastEntry?.kind === "activity"} agent={agentBadge || "the agent"} onNote={setSendNote} onStopped={() => void load(true)} />}
        {sendNote && <div className="chat-send-note" role="alert">{chatText(sendNote)}</div>}
        {!readFrom && snap && (failed || trouble) && (() => {
          const who = agentBadge || "The agent";
          const canStart = !failed && !snap.machine && snap.transcriptFound && (trouble?.kind === "exited" || trouble?.kind === "stopped");
          const says = failed ? "hop isn’t answering. Reconnecting…"
            : trouble!.kind === "moving" ? `Moving to the ${chatText(trouble!.to || "other")} account. ${who} restarts with the same conversation.`
            : trouble!.kind === "exited" ? `${who} isn’t running. Messages wait until it is.`
            : trouble!.kind === "stopped" ? "This session isn’t running."
            : trouble!.kind === "parked" ? "This session is stopped and parked."
            : trouble!.kind === "limit" ? `${who} is stopped at its usage limit. Messages wait until it can answer.`
            : `${who} is signed out.`;
          return (
            <div className="chat-trouble" role="status">
              <span>{restarting && canStart ? `Starting ${who}…` : says}</span>
              {canStart && <button type="button" disabled={restarting} onClick={() => void restartAgent()}>Start again</button>}
              {!failed && trouble!.kind !== "moving" && <button type="button" onClick={onOpenTerminal}>Open Terminal</button>}
            </div>
          );
        })()}
        <div className={"chat-composer" + (canChooseDelivery ? "" : " direct-only") + (dropping ? " dropping" : "")}
             onDragOver={(e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
             onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
             onDrop={(e) => { setDropping(false); if (takeFiles(e.dataTransfer)) { e.preventDefault(); e.stopPropagation(); } }}>
          {(files.length > 0 || heard !== null || replyingTo) && <div className="chat-composer-extra">
            {replyingTo && <ReplyChip to={replyingTo} agent={agentBadge || "Agent"} onGo={goToQuoted}>
              {author && <button type="button" className="chat-queue-btn" disabled={!canSend} title={canSend ? `Send this to ${quotedFrom}, not ${sessionLabel}` : "Write your reply first"}
                                 onClick={() => void sendToAuthor()}>Send to {quotedFrom} instead</button>}
              <button type="button" className="chat-reply-off" aria-label="Don’t reply to a message" title="Don’t reply to this message" onClick={() => { setWhole(draft); inputRef.current?.focus({ preventScroll: true }); }}>×</button>
            </ReplyChip>}
            {files.length > 0 && <div className="chat-files">
              {files.map((f) => {
                const url = f.path ? imageUrl(session, f.path) : null;
                return (
                  <span key={f.id} className={"chat-file" + (f.error ? " trouble" : "") + (url ? " picture" : "")} title={f.error || f.path || f.name}>
                    {url ? <img src={url} alt={f.name} /> : <ChatIcon name="file" />}
                    {!url && <span>{f.error ? `${f.name}: ${f.error}` : f.path ? f.name : `Adding ${f.name}…`}</span>}
                    <button type="button" aria-label={`Remove ${f.name}`} onClick={() => removeFiles([f.id])}>×</button>
                  </span>
                );
              })}
            </div>}
            {heard !== null && <div className="chat-heard" role="status"><span className="chat-working-dot" />{heard || "Listening…"}</div>}
          </div>}
          <AutoGrowTextarea
            textSize={fontSize}
            ref={inputRef}
            className="chat-input"
            maxHeight={200}
            aria-label={`Message ${sessionLabel}`}
            placeholder={holds ? `For when ${agentBadge || "the agent"} is done…` : `Message ${sessionLabel}…`}
            value={draft}
            onChange={(e) => { recalled.current = null; setDraft(e.target.value); }}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              // A copied picture has no text with it; a copied table or slide
              // has both, and its text is what was meant.
              if (!e.clipboardData.getData("text/plain") && takeFiles(e.clipboardData)) e.preventDefault();
            }}
          />
          <div className="chat-composer-actions">
            <button type="button" className="chat-tool-btn" aria-label="Add a picture or file" title="Add a picture or file (or paste one)"
                    onClick={() => filePicker.current?.click()}><ChatIcon name="attach" /></button>
            <input ref={filePicker} type="file" multiple hidden aria-hidden="true" tabIndex={-1}
                   onChange={(e) => { void addFiles(Array.from(e.target.files || [])); e.target.value = ""; inputRef.current?.focus({ preventScroll: true }); }} />
            {voice && <button type="button" className="chat-tool-btn" aria-pressed={heard !== null}
                              aria-label={heard === null ? "Dictate" : "Stop dictating"} title={heard === null ? "Dictate" : "Stop dictating"}
                              onClick={() => { if (heard === null) voice.begin(); else voice.stop(); inputRef.current?.focus({ preventScroll: true }); }}>
              <ChatIcon name="mic" />
            </button>}
            {canChooseDelivery && (
              <div className="chat-delivery-mode" role="radiogroup" aria-label="When to send">
                {deliveries.map((d) => (
                  <button key={d} type="button" role="radio" aria-checked={delivery === d} title={DELIVERY[d].says}
                          onClick={() => setPickedDelivery(d)}>{DELIVERY[d].label}</button>
                ))}
              </div>
            )}
            <span className="chat-shortcuts" aria-hidden="true">
              {canChooseDelivery ? delivery === "now" ? "Tab: when done" : "⌘ Enter: now" : ""}
            </span>
            <button
              type="button"
              className="chat-send-btn"
              disabled={!canSend}
              title={canChooseDelivery ? DELIVERY[delivery].says : "Send message"}
              onClick={() => void submit()}
            >
              <span>{sending && !draft.trim() ? "Sending…" : adding ? "Adding…" : holds ? "Queue" : "Send"}</span>
              <ChatIcon name={holds ? "queue" : "send"} />
            </button>
          </div>
        </div>
      </footer>}
      {agentOpen && <div className="chat-sub" ref={agentPanel} tabIndex={-1} role="dialog" aria-label={`Subagent: ${agentOpen.name}`}
        onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); closeAgent(); } }}>
        <ChatView key={agentOpen.id} subagent session={"subagent:" + agentOpen.id} sessionLabel={agentOpen.name} fontSize={fontSize} placement="side" hidden={hidden}
          readFrom={`/api/sessions/subagent?${new URLSearchParams({ name: session, id: agentOpen.id })}`} onOpenView={onOpenView}
          onClose={closeAgent} onOpenTerminal={closeAgent} />
      </div>}
    </div>
    </OpenAgent.Provider>
  );
};
