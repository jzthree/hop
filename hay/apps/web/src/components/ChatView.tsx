import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { numericColumns } from "../utils/markdown";
import { CodeBlock, proseBlocks } from "../utils/prose";
import { chatDiffLine, chatParts, chatText } from "../utils/chatData";
import { hasMore, opensBriefly, replyParts } from "../utils/chatReply";
import { activitySummary, addressed, conversation, personalPrompt, promptParts, viewLinks, type AgentRun } from "../utils/chatTimeline";
import { defaultTimeline, saveTimeline, useChatVisit, type ChatFilter } from "../utils/chatVisit";
import { useChatDraft } from "../utils/chatDraft";
import { SessionModeSwitch } from "./SessionMode";
import { sendToSession } from "../utils/quickReply";
import { SideHandle, SideToggle } from "./SideColumn";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { ChatFind, chatTime, revealMessage, type ChatJump } from "./ChatFind";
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
  | { id: string; kind: "user"; at: number; text: string; origin?: "you" | "agent" | "checkback" | "loop"; by?: string }
  | { id: string; kind: "thinking"; at: number; text: string; durationMs?: number }
  | { id: string; kind: "assistant"; at: number; markdown: string; progress?: boolean; views?: ChatViewLink[] }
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
  older?: string | null;
  pendingAsk: { reason: string; at: number; type?: string } | null;
  queued?: QueuedMessage[];
  queuedCount?: number;
};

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
  /** Session queue from App (fallback before chat API returns its own queued list). */
  queued?: QueuedMessage[];
  queuedCount?: number;
  onQueueOp?: (op: "now" | "edit" | "retry" | "cancel", id: string, text?: string) => Promise<void> | void;
  /** Tests: inject initial data without fetching. */
  initial?: ChatSnapshot;
  pollMs?: number;
  /** Read from here instead: someone else's session, shown and never written to. */
  readFrom?: string;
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
  monitor: "M3 4h18v16H3zM14 4v16M6 9h5M6 13h4",
  copy: "M9 9h11v12H9zM15 6V3H4v12h2",
  check: "M4 12l5 5L20 6",
  send: "M12 20V4m-7 7 7-7 7 7",
  queue: "M4 5h16M4 11h9M4 17h6m8-3v7m-3.5-3.5h7",
  view: "M4 3h11l5 5v13H4zM14 3v6h6M8 13h8m-8 4h5",
  latest: "M12 4v16m-7-7 7 7 7-7",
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

// A fixed scrollTop points to different words after the column rewraps.
// Locate a block just below the sticky author line, even deep in a reply.
const readingPosition = (feed: HTMLElement) => {
  const top = feed.getBoundingClientRect().top;
  const y = top + Math.min(56, feed.clientHeight / 4);
  const blockAt = (box: Element) => {
    const rows = box.children;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].getBoundingClientRect().bottom < y) lo = mid + 1;
      else hi = mid;
    }
    return rows[lo];
  };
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
  return Array.from(feed.children).find((r) => r.getAttribute("data-chat-id") === id || r.getAttribute("data-run-id") === id);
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
  const seconds = Math.round(ms / 1000);
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const duration = parts.map((n, i) => n ? n + ["h", "m", "s"][i] : "").filter(Boolean).join(" ");
  return "Worked for " + (duration || "<1s");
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

const DiffBlock = memo(({ path, lines, review }: { path: string; lines: string[]; review: boolean }) => {
  const [full, setFull] = useState(false);
  const preview = 14;
  const fold = review && lines.length > preview + 3;
  return (
    <div className="chat-diff">
      {path && <div className="chat-diff-head">{chatText(path)}</div>}
      <div className="chat-diff-body">
        {(fold && !full ? lines.slice(0, preview) : lines).map((line, i) => {
          const cls = diffClass(line);
          return <div key={i} className={cls ? `chat-diff-line ${cls}` : "chat-diff-line"}>{chatDiffLine(line) || " "}</div>;
        })}
      </div>
      {fold && <button type="button" className="chat-fold-btn" aria-expanded={full} onClick={() => setFull(!full)}>
        {full ? "Show less" : `Show ${lines.length - preview} more lines`}
      </button>}
    </div>
  );
});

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
  review = false,
  quiet = false,
  onOpenView
}: {
  tool: Extract<ChatItem, { kind: "tool" }>;
  live: boolean;
  solo?: boolean;
  review?: boolean;
  /** Among steps still arriving: one line until opened. */
  quiet?: boolean;
  onOpenView?: (s: string, n: string) => void;
}) => {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = solo || (userOpen ?? (!quiet && (live || review || !!tool.diff?.patch)));
  const patch = tool.diff?.patch;
  const lines = useMemo(() => patch ? diffLines(patch) : [], [patch]);
  const counts = useMemo(() => {
    if (!review || !lines.length || patch?.endsWith("… (truncated)")) return null;
    let add = 0, del = 0;
    for (const line of lines) {
      const cls = diffClass(line);
      if (cls === "add") add++;
      if (cls === "del") del++;
    }
    return { add, del };
  }, [lines, patch, review]);
  const dur = fmtDuration(tool.durationMs);
  const hasInput = tool.input != null && tool.input !== "" &&
    (typeof tool.input !== "object" || Object.keys(tool.input).length > 0);

  return (
    <div className={`chat-step-row chat-tool-row st-${tool.status}`} data-chat-id={tool.id}>
      {!solo && (
        <button type="button" className="chat-tool-head" aria-expanded={open} aria-label={review ? tool.label : undefined}
                onClick={() => setUserOpen(!open)}>
          <span className={`chat-tool-dot st-${tool.status}`} aria-hidden="true" />
          <span className="chat-tool-label" title={tool.label}>{tool.label}</span>
          {review && (tool.status !== "done" ?
            <span className="chat-edit-status">{tool.status === "error" ? "Failed" : "In progress"}</span> :
            counts && <span className="chat-edit-stats">
              {counts.add > 0 && <span className="add">+{counts.add}</span>}
              {counts.del > 0 && <span className="del">−{counts.del}</span>}
            </span>)}
          {review ? tool.at > 0 && <time className="chat-time">{chatTime(tool.at)}</time> :
            dur && <span className="chat-tool-dur">{dur}</span>}
          <span className="chat-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
        </button>
      )}
      {open && (
        <div className="chat-tool-detail">
          {tool.diff && lines.length ? (
            <DiffBlock path={tool.label.includes(tool.diff.path) ? "" : tool.diff.path} lines={lines} review={review} />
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

const ReplyMessage = ({ item, agent = "Agent", aside = false, awaiting = false, folded = false, onToggle, onOpenView, onSectionJump }: {
  item: Reply;
  agent?: string;
  /** Answers another agent or a timer, not the person. */
  aside?: boolean;
  /** Nothing from the person since: a question here is still open. */
  awaiting?: boolean;
  folded?: boolean;
  onToggle?: () => void;
  onOpenView: Props["onOpenView"];
  onSectionJump?: () => void;
}) => {
  const row = useRef<HTMLElement>(null);
  const parts = useMemo(() => replyParts(item.markdown), [item.markdown]);
  const more = aside && !!onToggle && hasMore(item.markdown) && !(awaiting && parts.ask);
  const short = more && folded;
  const [sections, setSections] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    // Use actual Markdown headings, including their rendered link and code
    // labels. A line starting with # in a code sample isn't a section.
    const headings = row.current?.querySelectorAll<HTMLElement>(".chat-assistant-body > :is(h4,h5)");
    setSections((prev) => headings && headings.length >= 3 && !item.progress ? Array.from(headings) : prev.length ? [] : prev);
  }, [item.markdown, item.progress]);

  return (
    <article ref={row} className={"chat-msg assistant" + (item.progress ? " progress" : "") + (aside ? " aside" : "") + (short ? " short" : "")} data-chat-id={item.id}>
      <div className={"chat-msg-meta" + (sections.length && !short ? " with-sections" : "")}>
        <strong className="chat-agent-name">{item.progress ? "Update" : agent}</strong>
        {item.at > 0 && <span className="chat-time">{chatTime(item.at)}</span>}
        <ChatCopy text={item.markdown} />
        {sections.length > 0 && !short && (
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
      <div className={"prose chat-assistant-body" + (!item.progress && !aside && opensBriefly(item.markdown) ? " leads" : "")}>
        {awaiting && parts.ask ? <>
          {parts.before && <ChatContent source={parts.before} markdown />}
          <div className="chat-for-you" role="note" aria-label="Question for you"><ChatContent source={parts.ask} markdown /></div>
          {parts.after.trim() && <ChatContent source={parts.after} markdown />}
        </> : <ChatContent source={item.markdown} markdown />}
      </div>
      {more && <button type="button" className="chat-fold-btn" aria-expanded={!short} onClick={onToggle}>
        {short ? "Show the rest" : "Show less"}
      </button>}
      {!!item.views?.length && (
        <div className="chat-views-strip">
          {item.views.map((v) => <ViewButton key={v.href} view={v} onOpen={onOpenView} full />)}
        </div>
      )}
    </article>
  );
};

const ActivityCluster = ({
  items,
  replyAt,
  isLive,
  detailed,
  onOpenView
}: {
  items: WorkItem[];
  replyAt?: number;
  isLive: boolean;
  detailed?: boolean;
  onOpenView?: (s: string, n: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [allSteps, setAllSteps] = useState(false);
  const wasLiveRef = useRef(isLive);

  useEffect(() => {
    if (wasLiveRef.current && !isLive) setOpen(false);
    wasLiveRef.current = isLive;
  }, [isLive]);

  const merged = useMemo(() => mergeWorkItems(items), [items]);
  const summary = useMemo(() => summarizeActivity(items, isLive), [items, isLive]);
  const hasRunning = isLive || items.some((i) => i.kind === "tool" && i.status === "running");
  const errors = items.filter((i) => i.kind === "tool" && i.status === "error").length;
  const status = hasRunning ? "running" : errors ? "error" : "done";
  const label = open || detailed ? summary.label : isLive ? "Working…" : foldedActivity(items, replyAt);
  const soloThinking = merged.length === 1 && merged[0].kind === "thinking";
  const earlierSteps = isLive && !allSteps && merged.length > 6 ? merged.length - 5 : 0;
  const soloTool = merged.length === 1 && merged[0].kind === "tool" ? merged[0] : null;

  // Hoist any hop view deliverables published inside tools so they stay 1 click away even when folded.
  const hoistedViews = useMemo(() => viewLinks(items), [items]);

  return (
    <div className={"chat-activity st-" + status + (open ? " open" : " folded") + (isLive ? " live" : "")} data-chat-id={items[0]?.id}>
      <button
        type="button"
        className="chat-activity-row"
        aria-label={!open && errors ? label + ", step failed" : undefined}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChatIcon name="right" />
        {hasRunning && <span className="chat-tool-dot st-running" aria-hidden="true" />}
        <span className="chat-activity-summary">
          <span className="chat-activity-label">{label}</span>
        </span>
        {errors > 0 && <span className="chat-errors">{open ? errors + " failed" : "Step failed"}</span>}
        {open && soloTool && <span className="chat-tool-dur">{fmtDuration(soloTool.durationMs)}</span>}
        {open && summary.stepCount > 1 && <span className="chat-tool-count">{summary.stepCount} steps</span>}
      </button>

      {open && (
        <div className={"chat-activity-body" + (soloThinking ? " solo-think" : "")}>
          {earlierSteps > 0 && <button type="button" className="chat-fold-btn chat-earlier-steps" onClick={() => setAllSteps(true)}>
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
                solo={!!soloTool && !isLive}
                quiet={isLive}
                live={isLive && (step.status === "running" || (isLast && !!step.output))}
                onOpenView={onOpenView}
              />
            );
          })}
        </div>
      )}

      {!open && hoistedViews.length > 0 && (
        <div className="chat-views-strip compact">
          {hoistedViews.map((v) => (
            <ViewButton key={v.href} view={v} onOpen={onOpenView} />
          ))}
        </div>
      )}
    </div>
  );
};

const UserMessage = ({ item, readOnly, expanded, onToggle }: {
  item: Extract<ChatItem, { kind: "user" }>;
  readOnly: boolean;
  expanded: boolean;
  onToggle: () => void;
}) => {
  const { author, tags, text } = promptParts(item, readOnly);
  const isLong = text.length > LONG_USER_CHARS || text.split("\n").length > LONG_USER_LINES;
  const own = personalPrompt(item);
  const preview = useMemo(() => own ? "" : oneLinePreview(chatText(text), 320), [own, text]);
  // Another agent's words are context, not the thread: one line until opened.
  if (!own) return (
    <article className={`chat-msg user aside origin-${item.origin && item.origin !== "you" ? item.origin : "agent"}`} data-chat-id={item.id}>
      <button type="button" className="chat-aside-row" aria-expanded={expanded} onClick={onToggle}>
        <ChatIcon name="right" />
        <span className="chat-origin-tag">{author}</span>
        {tags.map((tag, i) => <span key={i} className="chat-prompt-tag" title={tag}>{tag}</span>)}
        <span className="chat-row-preview">{expanded ? "" : preview}</span>
        {item.at > 0 && <span className="chat-time">{chatTime(item.at)}</span>}
      </button>
      {expanded && text && <div className="chat-user-bubble"><div className="chat-user-text prose"><ChatContent source={text} /></div></div>}
    </article>
  );
  const brief = text.length <= 220 && text.split("\n").length <= 3;
  return (
    <article className={"chat-msg user origin-you" + (brief ? " brief" : "")} data-chat-id={item.id}>
      <div className="chat-msg-meta">
        <span className="chat-origin-tag">{author}</span>
        {tags.map((tag, i) => <span key={i} className="chat-prompt-tag" title={tag}>{tag}</span>)}
        {item.at > 0 && <span className="chat-time">{chatTime(item.at)}</span>}
      </div>
      <div className={"chat-user-bubble" + (isLong && !expanded ? " clamped" : "")}>
        {text && <div className="chat-user-text prose"><ChatContent source={text} /></div>}
        {isLong && (
          <button type="button" className="chat-fold-btn" aria-expanded={expanded} onClick={onToggle}>
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
      </div>
    </article>
  );
};

const FailedSteps = ({ count }: { count: number }) => count > 0
  ? <span className="chat-errors">{count} step{count === 1 ? "" : "s"} failed</span> : null;

const AgentActivity = ({ run, live, open, onToggle, onOpenView, children }: {
  run: AgentRun; live: boolean; open: boolean; onToggle: () => void; onOpenView: Props["onOpenView"]; children: ReactNode;
}) => {
  const summary = useMemo(() => activitySummary(run.items), [run]);
  const views = useMemo(() => viewLinks(run.items), [run]);
  return (
    <div className="chat-run" data-run-id={run.id}>
      <button type="button" className="chat-run-head" aria-expanded={open} onClick={onToggle}>
        <ChatIcon name="right" />
        <span className="chat-run-title">
          {live && <span className="chat-working-dot" />}
          {live ? "Agent working" : "Agent activity"}{summary.duration && " · " + summary.duration}
        </span>
        <span className="chat-run-counts">{summary.counts}</span>
        <FailedSteps count={summary.errors} />
        {!open && summary.result && <span className="chat-run-preview">{summary.result}</span>}
        {!open && live && summary.live && summary.live !== summary.result &&
          <span className="chat-run-preview live">{summary.live}</span>}
      </button>
      {!open && views.length > 0 && <div className="chat-views-strip compact">
        {views.map((v) => <ViewButton key={v.href} view={v} onOpen={onOpenView} />)}
      </div>}
      {open && <div className="chat-run-body">{children}</div>}
    </div>
  );
};

// The observer shares the feed's data. It can follow new work while the
// reader stays on a different part of the conversation.
const ActivityMonitor = memo(({ items, working, agent, onOpenView, onClose }: {
  items: ChatItem[]; working: boolean; agent: string; onOpenView: Props["onOpenView"]; onClose: () => void;
}) => {
  const list = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const work = useMemo(() => {
    let automated = false;
    return items.filter((it) => {
      if (it.kind === "user") automated = !personalPrompt(it);
      return automated || it.kind === "tool" || it.kind === "thinking" || (it.kind === "assistant" && it.progress);
    });
  }, [items]);
  useLayoutEffect(() => {
    if (following && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [work, following]);
  return (
    <aside className="chat-monitor" aria-label="Agent activity">
      <header><strong>Agent activity</strong>
        {!following && <button type="button" className="chat-fold-btn" onClick={() => setFollowing(true)}>Latest</button>}
        <button type="button" className="chat-term-btn" aria-label="Close activity pane" onClick={onClose}>×</button>
      </header>
      <div className="chat-monitor-list" ref={list} tabIndex={0} onScroll={(e) => {
        const el = e.currentTarget;
        setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight <= 2);
      }}>
        {!work.length && <p>No agent activity yet.</p>}
        {work.map((item, i) => {
          if (item.kind === "tool") return <ToolRow key={item.id} tool={item} live={item.status === "running"} onOpenView={onOpenView} />;
          if (item.kind === "thinking") return <ThinkingStep key={item.id} item={{ ...item, count: 1 }} solo={false} live={working && i === work.length - 1} />;
          if (item.kind === "assistant") return <ReplyMessage key={item.id} item={item} agent={agent} onOpenView={onOpenView} />;
          return <UserMessage key={item.id} item={item} readOnly expanded={expanded.has(item.id)} onToggle={() => {
            const next = new Set(expanded);
            if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
            setExpanded(next);
          }} />;
        })}
      </div>
    </aside>
  );
});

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
  onOpenView,
  onSent,
  queued: queuedProp,
  queuedCount: queuedCountProp,
  onQueueOp,
  initial,
  pollMs = 1800,
  readFrom
}: Props) => {
  const [snap, setSnap] = useState<ChatSnapshot | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(160);
  const [earlier, setEarlier] = useState<"ready" | "loading" | "failed">("ready");
  const loadingEarlier = useRef(false);
  const editPages = useRef(0);
  const contextPages = useRef(0);
  const hasHistory = useRef(false);
  const previousScroll = useRef(0);
  const requestNumber = useRef(0);
  const visitKey = (readFrom ? "partner:" : "session:") + session;
  const [filter, setFilter] = useState<ChatFilter>(() => defaultTimeline(visitKey));
  const timeline = filter === "conversation" || filter === "full";
  const [monitor, setMonitor] = useState(false);
  const closeMonitor = useCallback(() => setMonitor(false), []);
  const [openRuns, setOpenRuns] = useState(() => new Set<string>());
  const [expandedPrompts, setExpandedPrompts] = useState(() => new Set<string>());
  const [finding, setFinding] = useState<false | "find" | "chapters">(false);
  const [chapter, setChapter] = useState("");
  const [destination, setDestination] = useState<ChatJump | null>(null);
  const finder = useRef<HTMLDivElement>(null);
  const [draft, setDraft, beginSend] = useChatDraft(readFrom ? null : session);
  const recalled = useRef<string | null>(null);
  // While an agent is busy/queued, user can pick Direct (CLI default) vs Queue (wait for turn end).
  const [deliveryMode, setDeliveryMode] = useState<"direct" | "queue">("direct");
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

  const revRef = useRef<string | null>(initial?.rev ?? null);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const feedWidth = useRef(0);
  const position = useRef<ReturnType<typeof readingPosition>>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const { active, arrive, recap, dismiss } = useChatVisit(visitKey, hidden, timeline && pausedAt === null, snap, feedRef);
  useLayoutEffect(() => { if (initial && active) arrive(initial); }, [initial, active, arrive]);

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
    const row = Array.from(feed.children).find((el) =>
      el.matches(prepending ? ".chat-msg, .chat-tool-row" : ".chat-msg, .chat-activity, .chat-tool-row, .chat-run") &&
      el.getBoundingClientRect().bottom > top);
    if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
  }, []);

  const load = useCallback((force = false) => {
    const request = ++requestNumber.current;
    const qs = new URLSearchParams({ ...(readFrom ? {} : { name: session }), limit: String(limit) });
    if (!force && revRef.current) qs.set("rev", revRef.current);
    return fetch(readFrom ? `${readFrom}&${qs.toString()}` : `/api/sessions/chat?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: ChatSnapshot) => {
        if (!d || request !== requestNumber.current) return;
        arrive(d);
        if (typeof d.rev === "string") revRef.current = d.rev;
        if (!d.unchanged) {
          rememberRow();
          const keep = hasHistory.current || position.current !== null;
          setSnap((prev) => {
            // Poll only the live tail. Keep older pages and the line under
            // the reader even when that tail advances mid-scroll.
            if (!keep || !prev?.items.length || !d.items?.length || prev.session !== d.session) return d;
            const start = prev.items.findIndex((it) => it.id === d.items[0].id);
            if (start <= 0) return d;
            return { ...d, items: [...prev.items.slice(0, start), ...d.items],
              older: prev.older, hasMore: prev.hasMore };
          });
          setOptimistic((prev) => prev.filter((o) => !d.items?.some((it) => it.kind === "user" && it.text.trim() === o.text.trim() && it.at >= o.at - 15_000)));
          const serverQ = Array.isArray(d.queued) ? d.queued : null;
          if (serverQ) {
            setLocalQueued((prev) => prev.filter((lq) => !serverQ.some((sq) => sq.id === lq.id || sq.message === lq.message)));
          }
        }
        setFailed(false);
      })
      .catch(() => { if (request === requestNumber.current) setFailed(true); });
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
    const preview = chatText(q.message);
    return { ...q, preview, structured: preview !== q.message };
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
  const askTitle = ask?.type === "plan" ? "Plan ready for review" : approval ? "Approval requested" : "Question in Terminal";
  const isWorking = snap?.phase === "working" && !ask;
  const hasQueued = queuedList.length > 0;
  const canChooseDelivery = !!snap?.agent && (isWorking || hasQueued);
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

  const transcript = useMemo(() => {
    const base = (snap?.items ?? []).map((it) => {
      if (it.kind === "tool") return { ...it, label: chatText(it.label) };
      if (it.kind === "thinking") return { ...it, text: chatText(it.text) };
      return it;
    });
    return optimistic.length
      ? [...base, ...optimistic.map((o): ChatItem => ({ id: o.id, kind: "user", at: o.at, text: o.text, origin: "you" }))]
      : base;
  }, [snap?.items, optimistic]);

  const items = useMemo(() => {
    if (filter === "replies") return transcript.filter((it) => it.kind === "user" || it.kind === "assistant");
    if (filter === "edits") return transcript.filter((it) => it.kind === "tool" && (it.category === "edit" || !!it.diff));
    return transcript;
  }, [transcript, filter]);

  const entries = useMemo(() => filter === "conversation" ? conversation(items) : items, [items, filter]);
  const grouped = useMemo(() => groupItems(entries, filter === "conversation", pausedAt), [entries, filter, pausedAt]);

  // Tail cluster is live when it sits at the very end while the agent is still working or a tool is still running.
  const lastEntry = grouped[grouped.length - 1];
  const tailIsLiveActivity =
    timeline && !ask &&
    (lastEntry?.kind === "activity" || lastEntry?.kind === "run") &&
    (isWorking || lastEntry.items.some((i) => i.kind === "tool" && i.status === "running"));

  const tailId = items[items.length - 1]?.id ?? "";
  const lastAnswer = lastEntry?.kind === "run" ? grouped[grouped.length - 2] : lastEntry;
  const readyItem = filter === "edits" ? tailId : !isWorking && !ask && lastAnswer?.kind === "message" &&
    lastAnswer.item.kind === "assistant" && !lastAnswer.item.progress ? lastAnswer.item.id : null;
  const jumpBottom = useCallback(() => {
    setPausedAt(null);
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    const feed = feedRef.current;
    const saved = anchor.current;
    anchor.current = null;
    if (!feed) return;
    const firstLook = readyItem && openedItem.current !== readyItem;
    if (readyItem) openedItem.current = readyItem;
    if (pausedAt === null) {
      feed.scrollTop = feed.scrollHeight;
      // Open a long answer or diff at its beginning once. Latest, live output and
      // subsequent polls must never send the reader back to the first line.
      if (firstLook && feed.clientHeight && feed.scrollTop > 0) {
        let row = feed.lastElementChild;
        if (filter === "edits") {
          while (row && !row.matches(".chat-tool-row")) row = row.previousElementSibling;
        } else if (row?.matches(".chat-run")) row = row.previousElementSibling;
        if (row?.matches(".chat-msg.assistant, .chat-tool-row")) {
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
  }, [snap, items, pausedAt, tailId, readyItem, filter, grouped]);

  const selectFilter = (next: ChatFilter) => {
    if (next === filter) return;
    saveTimeline(visitKey, next);
    if (next === "edits") editPages.current = 0;
    setDestination(null);
    const feed = feedRef.current;
    if (feed && pausedAt !== null && next !== "edits" && filter !== "edits") {
      const top = feed.getBoundingClientRect().top;
      const row = Array.from(feed.children).find((el) =>
        el.matches(".chat-msg, .chat-run, .chat-activity") && el.getBoundingClientRect().bottom > top);
      if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
    } else {
      openedItem.current = null;
      setPausedAt(null);
    }
    setFilter(next);
  };

  const openChapters = () => {
    if (finding === "chapters") { setFinding(false); return; }
    const feed = feedRef.current;
    if (!feed) return;
    const top = feed.getBoundingClientRect().top;
    const prompts = Array.from(feed.querySelectorAll<HTMLElement>(".chat-msg.origin-you"));
    const last = feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 2;
    const current = last ? prompts[prompts.length - 1] : prompts.reverse().find((p) => p.getBoundingClientRect().top <= top + 56);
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
    if (entryFor(grouped, item.id)?.kind === "run") setOpenRuns((prev) => new Set(prev).add(item.id));
    else if (filter === "edits" || (filter === "conversation" && item.kind === "assistant" && item.progress)) setFilter("replies");
    if (jump.query || (item.kind === "assistant" && !item.progress)) setExpandedPrompts((prev) => {
      const next = new Set(prev).add(item.id);
      next.delete("full:" + item.id);
      return next;
    });
    setDestination(jump);
  };

  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (!destination || !feed) return;
    feed.focus({ preventScroll: true });
    const clear = revealMessage(feed, destination);
    position.current = readingPosition(feed);
    setPausedAt(feed.scrollHeight - feed.clientHeight - feed.scrollTop > 2 ? tailId : null);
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
      setLimit((n) => Math.min(1000, n + 200));
      return;
    }
    loadingEarlier.current = true;
    setEarlier("loading");
    try {
      const qs = new URLSearchParams({ name: session, before: snap.older, limit: "160" });
      const res = await fetch(`/api/sessions/chat?${qs}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const page: ChatSnapshot = await res.json();
      if (!Array.isArray(page.items) || page.older === snap.older) throw new Error();
      rememberRow(true);
      hasHistory.current = true;
      setSnap((current) => {
        if (!current || current.older !== snap.older) return current;
        const ids = new Set(current.items.map((it) => it.id));
        const items = [...page.items.filter((it) => !ids.has(it.id)), ...current.items];
        return { ...current, items, older: page.older, hasMore: !!page.older };
      });
      setEarlier("ready");
    } catch {
      setEarlier("failed");
    } finally {
      loadingEarlier.current = false;
    }
  } : undefined;

  // A whole page of background work can shrink to a single row. Look for
  // the last exchange, with the same bound as looking for the last edit.
  const canSeek = !!snap?.older && !readFrom && !!loadEarlier && earlier === "ready";
  const seekEdit = canSeek && filter === "edits" && !items.length && editPages.current < 3;
  const seekContext = canSeek && filter === "conversation" && contextPages.current < 3 &&
    grouped.some((e) => e.kind === "run") && !grouped.some((e) => e.kind === "message" && e.item.kind === "user");
  useEffect(() => {
    if ((!seekEdit && !seekContext) || !active || loadingEarlier.current) return;
    if (seekEdit) editPages.current++; else contextPages.current++;
    void loadEarlier?.();
  }, [seekEdit, seekContext, active, loadEarlier]);

  const noteQuestion = useCallback(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const top = feed.getBoundingClientRect().top;
    const prompts = feed.querySelectorAll<HTMLElement>(":scope > .chat-msg.origin-you");
    let row: HTMLElement | undefined;
    for (let i = prompts.length - 1; i >= 0 && !row; i--) if (prompts[i].getBoundingClientRect().top < top) row = prompts[i];
    const id = row && row.getBoundingClientRect().bottom <= top + 8 ? row.dataset.chatId! : "";
    const text = id ? oneLinePreview(row!.querySelector(".chat-user-text")?.textContent || "", 240) : "";
    setQuestion((prev) => !text ? null : prev?.id === id && prev.text === text ? prev : { id, text });
  }, []);
  useLayoutEffect(noteQuestion, [noteQuestion, items, pausedAt, filter, hidden, expandedPrompts, fontSize]);
  const goToQuestion = () => {
    const feed = feedRef.current;
    const row = question && Array.from(feed?.querySelectorAll<HTMLElement>("[data-chat-id]") ?? []).find((r) => r.dataset.chatId === question.id);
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
    setPausedAt((prev) => atBottom ? null : prev ?? tailId);
  }, [tailId]);

  const onFeedScroll = () => {
    const el = feedRef.current;
    if (!el || hidden) return;
    const up = el.scrollTop < previousScroll.current;
    if (up && el.scrollHeight > el.clientHeight + 2 && el.scrollTop <= Math.min(360, el.clientHeight * 0.55) &&
        earlier === "ready" && (!feedWidth.current || feedWidth.current === el.clientWidth)) void loadEarlier?.();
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

  // Match hop's CLI behavior:
  //  - Defaults to "direct" (adopts the underlying CLI's native Enter behavior via mode="now").
  //  - When an agent is working or has queued messages, the user can switch between Direct and Queue.
  //  - Tab (with text in the box while working/queued) or ⌘⌥⏎ always queues (mode="queue").
  //  - Typing is never locked while working or while messages are queued.
  const submit = async (overrideIntent?: "direct" | "queue") => {
    const text = draft.trim();
    if (!text) return;
    const chosen: "direct" | "queue" = overrideIntent ?? (canChooseDelivery ? deliveryMode : "direct");
    const mode: "now" | "queue" | undefined =
      chosen === "queue" ? "queue" : (isWorking || hasQueued ? "now" : undefined);

    inputRef.current?.focus({ preventScroll: true });
    setSending(true);
    setSendNote(null);
    const now = Date.now();
    const optId = `opt-${now}`;
    recalled.current = null;
    const finishSend = beginSend();
    jumpBottom();

    if (chosen === "direct" && !isWorking && !hasQueued) {
      setOptimistic((prev) => [...prev, { id: optId, text, at: now }]);
    }

    const r = await sendToSession(session, text, "you", mode);
    finishSend(!!r.status);
    setSending(false);
    if (!r.status) {
      setOptimistic((prev) => prev.filter((o) => o.id !== optId));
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
    } else if (chosen === "direct" && (isWorking || hasQueued)) {
      setOptimistic((prev) => [...prev, { id: optId, text, at: now }]);
    }
    onSent?.();
    if (!initial) window.setTimeout(() => { if (viewRef.current && !viewRef.current.inert) void load(true); }, 350);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // Empty-box history only. Never take the arrow keys from someone
    // editing a draft, selecting text or composing with an IME.
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.nativeEvent.isComposing &&
        !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && (!draft || recalled.current) &&
        e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
      const history = transcript.filter((item) => item.kind === "user" && personalPrompt(item) &&
        item.text && chatText(item.text) === item.text);
      const at = recalled.current ? history.findIndex((item) => item.id === recalled.current) : history.length;
      const next = at + (e.key === "ArrowUp" ? -1 : 1);
      if (next >= 0 && next <= history.length) {
        e.preventDefault();
        const item = history[next];
        recalled.current = item?.id ?? null;
        setDraft(item?.kind === "user" ? item.text : "");
        return;
      }
    }
    // ⌘⌥⏎ / Ctrl+Alt+Enter queues just like in the CLI.
    if (isQueueChord(e) && snap?.agent) {
      e.preventDefault();
      if (draft.trim()) void submit("queue");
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
      void submit("queue");
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    // On touch keyboards Enter inserts a newline; the action button submits (or Cmd/Ctrl+Enter).
    if (window.matchMedia?.("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    void submit();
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
    toggledRun.current = true;
    setOpenRuns((prev) => {
      const next = new Set(prev);
      // Use a member, since loading older messages can extend the run at
      // either end and change the key of its first row.
      if (run.items.some((i) => prev.has(i.id))) run.items.forEach((i) => next.delete(i.id));
      else next.add(run.items[run.items.length - 1].id);
      return next;
    });
  }, []);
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

  const rows = useMemo(() => {
    const lastOwn = grouped.reduce((at, e, i) =>
      e.kind === "message" && e.item.kind === "user" && personalPrompt(e.item) ? i : at, -1);
    const renderEntries = (list: GroupedEntry[], live: boolean, nested = false): ReactNode => {
      let aside = false;
      return list.map((entry, idx) => {
        const liveHere = live && idx === list.length - 1;
        if (entry.kind === "run") {
          const open = entry.items.some((it) => openRuns.has(it.id));
          return <AgentActivity key={"run:" + entry.id} run={entry} live={liveHere} open={open}
                    onToggle={() => toggleRun(entry)} onOpenView={onOpenView}>
            {open && renderEntries(groupItems(entry.items, false, null), liveHere, true)}
          </AgentActivity>;
        }
        if (entry.kind === "activity") {
          if (filter === "edits") {
            return entry.items.map((it) => it.kind === "tool" && (
              <ToolRow key={it.id} tool={it} live={it.status === "running"} review onOpenView={onOpenView} />
            ));
          }
          const next = list[idx + 1];
          return <ActivityCluster key={entry.id} items={entry.items} detailed={filter === "full" || nested}
            replyAt={next?.kind === "message" && next.item.kind === "assistant" ? next.item.at : undefined}
            isLive={liveHere} onOpenView={onOpenView} />;
        }
        const it = entry.item;
        if (it.kind === "user") {
          aside = !personalPrompt(it);
          const showAll = aside && filter === "full";
          const key = showAll ? "full:" + it.id : it.id;
          return <UserMessage key={it.id} item={it} readOnly={!!readFrom} expanded={showAll !== expandedPrompts.has(key)}
            onToggle={() => togglePrompt(key)} />;
        }
        const brief = aside && (nested || filter === "replies") && idx < list.length - 1;
        return <ReplyMessage key={it.id} item={it} agent={agentBadge || "Agent"} aside={aside && (nested || filter === "replies")}
          awaiting={!readFrom && !nested && idx > lastOwn}
          folded={brief && !expandedPrompts.has(it.id)} onToggle={brief ? () => togglePrompt(it.id) : undefined}
          onOpenView={onOpenView} onSectionJump={updatePosition} />;
      });
    };
    return renderEntries(grouped, tailIsLiveActivity);
  }, [grouped, filter, tailIsLiveActivity, readFrom, expandedPrompts, togglePrompt, openRuns, toggleRun, agentBadge, onOpenView, updatePosition]);

  const queueMode = canChooseDelivery && deliveryMode === "queue";

  return (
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
        <div className="chat-head-left">
          <div className="chat-session">
            {!inSession && <span className="chat-head-title" title={sessionLabel}>{sessionLabel}</span>}
            {isWorking && <span className="chat-live"><span className="chat-working-dot" />Working</span>}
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
        <div className="chat-filter" role="radiogroup" aria-label="Filter items">
          {(["conversation", "full", "replies", "edits"] as const).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={filter === f}
                    onClick={() => selectFilter(f)}>
              {f === "conversation" ? "Conversation" : f === "full" ? "Full timeline" : f === "replies" ? "Replies" : "Edits"}
            </button>
          ))}
        </div>
        <div className="chat-find" ref={finder}>
          <button type="button" className="chat-term-btn chat-monitor-toggle"
            aria-label="Monitor agent activity" title="Monitor agent activity alongside the conversation"
            aria-pressed={monitor} onClick={() => setMonitor((value) => !value)}><ChatIcon name="monitor" /><span>Activity</span></button>
          {!readFrom && <button type="button" className="chat-term-btn" aria-label="Chapters" title="Chapters from your prompts"
                  aria-haspopup="dialog" aria-expanded={finding === "chapters"} onClick={openChapters}>
            <ChatIcon name="chapters" /><span>Chapters</span>
          </button>}
          <button type="button" className="chat-term-btn" aria-label="Find in chat" title="Find in chat (⌘F or Ctrl+F)"
                  aria-haspopup="dialog" aria-expanded={finding === "find"} onClick={() => setFinding(finding === "find" ? false : "find")}>
            <ChatIcon name="find" /><span>Find</span>
          </button>
          {finding && <ChatFind key={finding} chapter={finding === "chapters" ? chapter : undefined} items={transcript} agent={agentBadge || "Agent"} readOnly={!!readFrom}
                               onGo={goToMessage} onClose={closeFind} onEarlier={loadEarlier} loadingEarlier={earlier === "loading"} />}
        </div>
        <div className="chat-head-right">
          {sheet && !readFrom && <SessionModeSwitch mode="chat" onChange={(mode) => {
            if (mode === "terminal") onOpenTerminal();
          }} />}
          {onToggleSide && !sheet && <SideToggle side={side} onToggle={onToggleSide} />}
          {side && (
            <button type="button" className="views-close" aria-label="Close chat" onClick={onClose}>×</button>
          )}
        </div>
      </header>

      {timeline && recap && <div className="chat-since">
        <button type="button" className="chat-since-jump" onClick={reviewNew} title="Go to the first new activity">
          <strong>Since you last looked</strong>
          <span>{recap.partial && "Recent · "}{recap.counts}</span>
          <FailedSteps count={recap.errors} />
          <span className="chat-since-text">{recap.result || recap.latest || recap.live}</span>
          <ChatIcon name="right" />
        </button>
        <button type="button" aria-label="Dismiss recap" onClick={dismiss}>×</button>
      </div>}
      {monitor && <ActivityMonitor items={transcript} working={isWorking} agent={agentBadge || "Agent"}
        onOpenView={onOpenView} onClose={closeMonitor} />}

      <div className="chat-feed" role="region" aria-label="Conversation" tabIndex={0} ref={feedRef} onScroll={onFeedScroll}>
        {loadEarlier && (
          <div className="chat-more-row">
            <button type="button" className="chat-more-btn" onClick={loadEarlier} disabled={earlier === "loading"}>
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

        {snap?.transcriptFound && items.length === 0 && timeline && !isWorking && !readFrom && (
          <div className="chat-empty">
            <p>Start a conversation with {sessionLabel}</p>
            <p>Send a message below or switch to Terminal.</p>
          </div>
        )}

        {snap && snap.transcriptFound && items.length === 0 && !timeline && !seekEdit && earlier !== "loading" && (
          <div className="chat-empty">
            <p>No {filter === "edits" ? "file edits" : "replies"} {loadEarlier ? "in the loaded messages" : "recorded"}.</p>
            {filter === "edits" && <p className="chat-empty-sub">Edits shows changes recorded by file tools. Shell commands appear in Full timeline.</p>}
            <button type="button" className="chat-term-btn" onClick={() => selectFilter(defaultTimeline(visitKey))}>Back to chat</button>
          </div>
        )}

        {rows}

        {isWorking && !tailIsLiveActivity && (
          <div className="chat-working-row" aria-live="polite">
            <span className="chat-working-dot" />
            <span>{agentBadge || "Agent"} is working…</span>
          </div>
        )}

        {ask && (
          <div className="chat-ask-banner" role="status">
            <div>
              <strong>{readFrom ? "Waiting for the session owner" : askTitle}</strong>
              {ask.at > 0 && <time>{chatTime(ask.at)}</time>}
              {ask.reason && <p>{chatText(ask.reason)}</p>}
            </div>
            {!readFrom && <button type="button" className="chat-ask-btn" onClick={onOpenTerminal}>
              {approval ? "Review in Terminal" : "Answer in Terminal"}
            </button>}
          </div>
        )}
      </div>

      {readFrom && pausedAt !== null && (
        <div className="chat-read-foot">
          <button type="button" className="chat-jump-btn" onClick={jumpBottom} aria-label="Jump to latest">
            <ChatIcon name="latest" />{pausedAt !== tailId && tailId ? "New activity" : "Latest"}
          </button>
        </div>
      )}
      {!readFrom && <footer className="chat-composer-wrap">
        {pausedAt !== null && (
          <button type="button" className="chat-jump-btn" onClick={jumpBottom} aria-label="Jump to latest">
            <ChatIcon name="latest" />{pausedAt !== tailId && tailId ? "New activity" : "Latest"}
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
                  ? oneLinePreview(queueRows[0].preview, 64)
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
                                void runQueueOp("edit", q.id, editingQueueDraft.trim()).then(() => setEditingQueueId(null));
                              }
                            }
                          }}
                        />
                        <div className="chat-queue-acts">
                          <button type="button" className="chat-queue-btn primary"
                                  disabled={!editingQueueDraft.trim() || queueBusyId === q.id}
                                  onClick={() => void runQueueOp("edit", q.id, editingQueueDraft.trim()).then(() => setEditingQueueId(null))}>
                            Save
                          </button>
                          <button type="button" className="chat-queue-btn" onClick={() => setEditingQueueId(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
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
                                    onClick={() => { setEditingQueueDraft(q.structured ? "" : q.message); setEditingQueueId(q.id); }}>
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
        {sendNote && <div className="chat-send-note" role="alert">{chatText(sendNote)}</div>}
        <div className={"chat-composer" + (canChooseDelivery ? "" : " direct-only")}>
          <AutoGrowTextarea
            textSize={fontSize}
            ref={inputRef}
            className="chat-input"
            maxHeight={200}
            aria-label={`Message ${sessionLabel}`}
            placeholder={queueMode ? `Queue for after ${agentBadge || "the agent"} finishes…` : `Message ${sessionLabel}…`}
            value={draft}
            onChange={(e) => { recalled.current = null; setDraft(e.target.value); }}
            onKeyDown={onKeyDown}
          />
          <div className="chat-composer-actions">
            {canChooseDelivery && (
              <div className="chat-delivery-mode" role="radiogroup" aria-label="Delivery mode">
                <button
                  type="button"
                  role="radio"
                  aria-checked={deliveryMode === "direct"}
                  title={`Deliver directly to ${agentBadge || "the CLI"} now (CLI default)`}
                  onClick={() => setDeliveryMode("direct")}
                >
                  Direct
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={deliveryMode === "queue"}
                  title={`Hold in hop queue until ${agentBadge || "the agent"}'s turn ends`}
                  onClick={() => setDeliveryMode("queue")}
                >
                  Queue
                </button>
              </div>
            )}
            <span className="chat-shortcuts" aria-hidden="true">
              {queueMode ? "Enter queues" : canChooseDelivery ? "Enter sends · Tab queues" : "Enter sends · Shift + Enter for a new line"}
            </span>
            <button
              type="button"
              className="chat-send-btn"
              disabled={!draft.trim()}
              title={queueMode ? "Queue for when the turn ends" : "Send message"}
              onClick={() => void submit()}
            >
              {sending && !draft.trim() ? "Sending…" : queueMode ? "Queue" : "Send"}
              <ChatIcon name={queueMode ? "queue" : "send"} />
            </button>
          </div>
        </div>
      </footer>}
    </div>
  );
};
