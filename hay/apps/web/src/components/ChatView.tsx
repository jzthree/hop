import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Prose } from "../utils/prose";
import { sendToSession } from "../utils/quickReply";
import { SideHandle, SideToggle } from "./SideColumn";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { normalizeQueued, type QueuedMessage } from "./QueueCard";
import { isQueueChord } from "../utils/fullscreenChord";

// Rich GUI / Chat view over an existing hop PTY session (local or linked machine).
// Reads the normalized transcript from /api/sessions/chat (Claude Code, Codex,
// Antigravity), groups consecutive thinking & tool steps into one live trail that
// grows incrementally while active and auto-collapses to a single compact row
// once settled, shows inline diffs and hop Views links, and sends prompts via
// hop's queue-aware delivery (/api/sessions/send).

export type ChatViewLink = { session: string; name: string; href: string };

export type ChatItem =
  | { id: string; kind: "user"; at: number; text: string; origin?: "you" | "agent" | "checkback" | "loop"; by?: string }
  | { id: string; kind: "thinking"; at: number; text: string; durationMs?: number }
  | { id: string; kind: "assistant"; at: number; markdown: string; views?: ChatViewLink[] }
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
  pendingAsk: { reason: string; at: number } | null;
  queued?: QueuedMessage[];
  queuedCount?: number;
};

type ChatFilter = "all" | "replies" | "edits";
type WorkItem = Extract<ChatItem, { kind: "thinking" | "tool" }>;
type MergedWorkItem =
  | { id: string; kind: "thinking"; at: number; text: string; durationMs?: number; count: number }
  | Extract<ChatItem, { kind: "tool" }>;

type Props = {
  session: string;
  sessionLabel: string;
  placement: "tab" | "side" | "sheet";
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
  | { kind: "activity"; id: string; items: WorkItem[] };

const AGENT_LABEL: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity"
};

// Keep Markdown parsing off the keystroke path, including when a poll
// returns new objects with the same reply text.
const ReplyBody = memo(Prose);

const icons = {
  terminal: "M4 6l6 6-6 6m9 0h7",
  copy: "M9 9h11v12H9zM15 6V3H4v12h2",
  check: "M4 12l5 5L20 6",
  send: "M12 20V4m-7 7 7-7 7 7",
  queue: "M4 5h16M4 11h9M4 17h6m8-3v7m-3.5-3.5h7",
  view: "M4 3h11l5 5v13H4zM14 3v6h6M8 13h8m-8 4h5",
  latest: "M12 4v16m-7-7 7 7 7-7"
};

const ChatIcon = ({ name }: { name: keyof typeof icons }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
       strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={icons[name]} />
  </svg>
);

const CopyReply = ({ text }: { text: string }) => {
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!note) return;
    const id = window.setTimeout(() => setNote(""), 1800);
    return () => window.clearTimeout(id);
  }, [note]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setNote("Copied");
    } catch {
      setNote("Copy failed");
    }
  };
  return (
    <button type="button" className="chat-copy" onClick={copy} title="Copy reply as Markdown"
            aria-label={note || "Copy reply"} aria-live="polite">
      <ChatIcon name={note === "Copied" ? "check" : "copy"} />
      {note}
    </button>
  );
};

const ViewButton = ({ view, onOpen, full }: { view: ChatViewLink; onOpen?: Props["onOpenView"]; full?: boolean }) => (
  <button type="button" className="chat-view-chip" title={view.name}
          onClick={() => onOpen ? onOpen(view.session, view.name) : window.open(view.href, "_blank", "noopener")}>
    <ChatIcon name="view" />
    <span>{full ? "Open view: " : ""}{view.name}</span>
  </button>
);

const LONG_USER_CHARS = 480;
const LONG_USER_LINES = 6;
const messageTime = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

const fmtTime = (at: number) => {
  const date = new Date(at);
  return at && Number.isFinite(date.getTime()) ? messageTime.format(date) : "";
};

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

/** Group every contiguous run of thinking + tool calls into one collapsible activity trail. */
const groupItems = (items: ChatItem[]): GroupedEntry[] => {
  const out: GroupedEntry[] = [];
  for (const item of items) {
    if (item.kind === "thinking" || item.kind === "tool") {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "activity") prev.items.push(item);
      else out.push({ kind: "activity", id: item.id, items: [item] });
    } else {
      out.push({ kind: "message", item });
    }
  }
  return out;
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

const summarizeActivity = (items: WorkItem[], isLive: boolean) => {
  const tools = items.filter((i): i is Extract<ChatItem, { kind: "tool" }> => i.kind === "tool");
  const thoughts = items.filter((i): i is Extract<ChatItem, { kind: "thinking" }> => i.kind === "thinking");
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

  const preview = tools.length === 0 && thoughts.length > 0
    ? oneLinePreview(thoughts[thoughts.length - 1].text)
    : isLive && last?.kind === "tool" && last.status === "running"
      ? last.label
      : "";

  return { label: parts.join(" · ") || "Working", preview, stepCount: tools.length + (thoughts.length > 0 && tools.length > 0 ? thoughts.length : 0) };
};

const DiffBlock = ({ path, patch }: { path: string; patch: string }) => {
  const lines = patch.split("\n");
  return (
    <div className="chat-diff">
      {path && <div className="chat-diff-head">{path}</div>}
      <pre className="chat-diff-body">
        {lines.map((line, i) => {
          const cls = line.startsWith("+") && !line.startsWith("+++")
            ? "add"
            : line.startsWith("-") && !line.startsWith("---")
              ? "del"
              : line.startsWith("@@") || line.startsWith("***")
                ? "hunk"
                : undefined;
          return <div key={i} className={cls ? `chat-diff-line ${cls}` : "chat-diff-line"}>{line || " "}</div>;
        })}
      </pre>
    </div>
  );
};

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
  onOpenView
}: {
  tool: Extract<ChatItem, { kind: "tool" }>;
  live: boolean;
  solo?: boolean;
  onOpenView?: (s: string, n: string) => void;
}) => {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = solo || (userOpen ?? (live || !!tool.diff));
  const dur = fmtDuration(tool.durationMs);
  const inputText = useMemo(() => {
    if (tool.input == null) return "";
    if (typeof tool.input === "string") return tool.input;
    try { return JSON.stringify(tool.input, null, 2); } catch { return String(tool.input); }
  }, [tool.input]);

  return (
    <div className={`chat-step-row chat-tool-row st-${tool.status}`}>
      {!solo && (
        <button type="button" className="chat-tool-head" aria-expanded={open} onClick={() => setUserOpen(!open)}>
          <span className={`chat-tool-dot st-${tool.status}`} aria-hidden="true" />
          <span className="chat-tool-label" title={tool.label}>{tool.label}</span>
          {dur && <span className="chat-tool-dur">{dur}</span>}
          <span className="chat-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
        </button>
      )}
      {open && (
        <div className="chat-tool-detail">
          {tool.diff ? (
            <DiffBlock path={tool.label.includes(tool.diff.path) ? "" : tool.diff.path} patch={tool.diff.patch} />
          ) : inputText ? (
            <pre className="chat-tool-io">{inputText.slice(0, 3000)}</pre>
          ) : null}
          {tool.output && (
            <pre className={"chat-tool-io out" + (tool.status === "error" ? " err" : "")}>
              {tool.output}
            </pre>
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

const ActivityCluster = ({
  items,
  isLive,
  onOpenView
}: {
  items: WorkItem[];
  isLive: boolean;
  onOpenView?: (s: string, n: string) => void;
}) => {
  // null = automatic: open and incrementally growing while live, auto-collapses to ONE row when settled.
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const wasLiveRef = useRef(isLive);

  useEffect(() => {
    // When live work settles, return to automatic 1-row collapsed state unless user pinned it after settling.
    if (wasLiveRef.current && !isLive) {
      setUserOpen(null);
    }
    wasLiveRef.current = isLive;
  }, [isLive]);

  const merged = useMemo(() => mergeWorkItems(items), [items]);
  const summary = useMemo(() => summarizeActivity(items, isLive), [items, isLive]);
  const hasRunning = isLive || items.some((i) => i.kind === "tool" && i.status === "running");
  const hasError = items.some((i) => i.kind === "tool" && i.status === "error");
  const status = hasRunning ? "running" : hasError ? "error" : "done";
  const open = userOpen ?? isLive;
  const soloThinking = merged.length === 1 && merged[0].kind === "thinking";
  const soloTool = merged.length === 1 && merged[0].kind === "tool" ? merged[0] : null;

  // Hoist any hop view deliverables published inside tools so they stay 1 click away even when folded.
  const hoistedViews = useMemo(() => {
    const seen = new Set<string>();
    const out: ChatViewLink[] = [];
    for (const it of items) {
      if (it.kind !== "tool" || !it.views?.length) continue;
      for (const v of it.views) {
        if (seen.has(v.href)) continue;
        seen.add(v.href);
        out.push(v);
      }
    }
    return out;
  }, [items]);

  return (
    <div className={"chat-activity st-" + status + (open ? " open" : " folded") + (isLive ? " live" : "")}>
      <button
        type="button"
        className="chat-activity-row"
        aria-expanded={open}
        onClick={() => setUserOpen(!open)}
      >
        <span className={`chat-tool-dot st-${status}`} aria-hidden="true" />
        <span className="chat-activity-summary">
          <span className="chat-activity-label" title={summary.label}>{summary.label}</span>
          {!open && summary.preview && !soloTool && (
            <span className="chat-row-preview"> — {summary.preview}</span>
          )}
        </span>
        {soloTool && <span className="chat-tool-dur">{fmtDuration(soloTool.durationMs)}</span>}
        {summary.stepCount > 1 && <span className="chat-tool-count">{summary.stepCount} steps</span>}
        <span className="chat-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>

      {open && (
        <div className={"chat-activity-body" + (soloThinking ? " solo-think" : "")}>
          {merged.map((step, idx) => {
            const isLast = idx === merged.length - 1;
            if (step.kind === "thinking") {
              return <ThinkingStep key={step.id} item={step} live={isLive && isLast} solo={soloThinking} />;
            }
            return (
              <ToolRow
                key={step.id}
                tool={step}
                solo={!!soloTool}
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

const UserMessage = ({ item }: { item: Extract<ChatItem, { kind: "user" }> }) => {
  const [expanded, setExpanded] = useState(false);
  const isLong = item.text.length > LONG_USER_CHARS || item.text.split("\n").length > LONG_USER_LINES;
  const originLabel = item.origin === "agent"
    ? (item.by ? `From ${item.by}` : "From agent")
    : item.origin === "checkback"
      ? "Check-back"
      : item.origin === "loop"
        ? "Scheduled loop"
        : null;

  return (
    <article className={`chat-msg user origin-${item.origin || "you"}`} title={item.at > 0 ? fmtTime(item.at) : undefined}>
      {(originLabel || item.at > 0) && (
        <div className="chat-msg-meta">
          {originLabel && <span className="chat-origin-tag">{originLabel}</span>}
          {item.at > 0 && <span className="chat-time">{fmtTime(item.at)}</span>}
        </div>
      )}
      <div className={"chat-user-bubble" + (isLong && !expanded ? " clamped" : "")}>
        <div className="chat-user-text">{item.text}</div>
        {isLong && (
          <button type="button" className="chat-fold-btn" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
      </div>
    </article>
  );
};

export const ChatView = ({
  session,
  sessionLabel,
  placement,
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
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [draft, setDraft] = useState("");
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
  const anchor = useRef<{ row: Element; top: number } | null>(null);

  const revRef = useRef<string | null>(initial?.rev ?? null);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Phone keyboards can resize and pan just the visual viewport, leaving a
  // fixed footer underneath the keyboard. Leave pinch zoom to the browser.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const view = viewRef.current;
    if (placement !== "sheet" || !viewport || !view) return;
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
  }, [placement]);

  const load = useCallback((force = false) => {
    const qs = new URLSearchParams({ ...(readFrom ? {} : { name: session }), limit: String(limit) });
    if (!force && revRef.current) qs.set("rev", revRef.current);
    return fetch(readFrom ? `${readFrom}&${qs.toString()}` : `/api/sessions/chat?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: ChatSnapshot) => {
        if (!d) return;
        if (typeof d.rev === "string") revRef.current = d.rev;
        if (!d.unchanged) {
          // The API returns a sliding window. A refresh may remove rows from
          // the top even when the reader hasn't asked to load more history.
          const feed = feedRef.current;
          if (feed && feed.scrollHeight - feed.clientHeight - feed.scrollTop > 2) {
            const top = feed.getBoundingClientRect().top;
            const row = Array.from(feed.children).find((el) =>
              el.matches(".chat-msg, .chat-activity, .chat-tool-row") && el.getBoundingClientRect().bottom > top);
            if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
          }
          setSnap(d);
          setOptimistic((prev) => prev.filter((o) => !d.items?.some((it) => it.kind === "user" && it.text.trim() === o.text.trim() && it.at >= o.at - 15_000)));
          const serverQ = Array.isArray(d.queued) ? d.queued : null;
          if (serverQ) {
            setLocalQueued((prev) => prev.filter((lq) => !serverQ.some((sq) => sq.id === lq.id || sq.message === lq.message)));
          }
        }
        setFailed(false);
      })
      .catch(() => { setFailed(true); });
  }, [session, limit, readFrom]);

  const serverQueued = useMemo(() => {
    if (Array.isArray(snap?.queued)) return normalizeQueued(snap.queued) ?? [];
    return queuedProp ?? [];
  }, [snap?.queued, queuedProp]);

  const queuedList = useMemo(() => {
    if (!localQueued.length) return serverQueued;
    const seen = new Set(serverQueued.map((q) => q.id));
    return [...serverQueued, ...localQueued.filter((q) => !seen.has(q.id))];
  }, [serverQueued, localQueued]);

  const queuedTotal = Math.max(queuedList.length, snap?.queuedCount ?? queuedCountProp ?? 0);

  // Clear local optimistic queue entries once props/server reflect them.
  useEffect(() => {
    if (!localQueued.length || !serverQueued.length) return;
    setLocalQueued((prev) => prev.filter((lq) => !serverQueued.some((sq) => sq.id === lq.id || sq.message === lq.message)));
  }, [serverQueued, localQueued.length]);

  const isWorking = snap?.phase === "working";
  const hasQueued = queuedList.length > 0;
  const canChooseDelivery = !!snap?.agent && (isWorking || hasQueued);
  const effectivePollMs = !readFrom && (isWorking || hasQueued) ? Math.min(pollMs, 750) : pollMs;

  useEffect(() => {
    if (initial) return;
    revRef.current = null;
    void load(true);
    const id = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load(false);
    }, effectivePollMs);
    return () => window.clearInterval(id);
  }, [load, initial, effectivePollMs]);

  const items = useMemo(() => {
    const base = snap?.items ?? [];
    const combined = optimistic.length
      ? [...base, ...optimistic.map((o): ChatItem => ({ id: o.id, kind: "user", at: o.at, text: o.text, origin: "you" }))]
      : base;
    if (filter === "replies") return combined.filter((it) => it.kind === "user" || it.kind === "assistant");
    if (filter === "edits") return combined.filter((it) => it.kind === "tool" && (it.category === "edit" || !!it.diff));
    return combined;
  }, [snap?.items, optimistic, filter]);

  const grouped = useMemo(() => groupItems(items), [items]);

  // Tail cluster is live when it sits at the very end while the agent is still working or a tool is still running.
  const lastEntry = grouped[grouped.length - 1];
  const tailIsLiveActivity =
    filter === "all" &&
    lastEntry?.kind === "activity" &&
    (isWorking || lastEntry.items.some((i) => i.kind === "tool" && i.status === "running"));

  const tailId = items[items.length - 1]?.id ?? "";
  const jumpBottom = useCallback(() => {
    setPausedAt(null);
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    const feed = feedRef.current;
    const saved = anchor.current;
    anchor.current = null;
    if (!feed) return;
    if (pausedAt === null) {
      feed.scrollTop = feed.scrollHeight;
    } else if (saved && feed.contains(saved.row)) {
      feed.scrollTop += saved.row.getBoundingClientRect().top - saved.top;
    }
  }, [snap, items, pausedAt]);

  // Keep the tail visible as the input or queue grows. Expanding a tool
  // inside the transcript should never pull the reader away from that tool.
  useEffect(() => {
    if (pausedAt !== null || !feedRef.current || typeof ResizeObserver === "undefined") return;
    const feed = feedRef.current;
    let height = feed.clientHeight;
    let width = feed.clientWidth;
    const observer = new ResizeObserver(() => {
      // The initial observation isn't a resize. Don't swallow a scroll
      // immediately after the reader uses the jump button.
      if (feed.clientHeight === height && feed.clientWidth === width) return;
      height = feed.clientHeight;
      width = feed.clientWidth;
      jumpBottom();
    });
    observer.observe(feed);
    return () => observer.disconnect();
  }, [pausedAt, jumpBottom]);

  const onFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
    setPausedAt((prev) => atBottom ? null : prev ?? tailId);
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
    setDraft("");
    jumpBottom();

    if (chosen === "direct" && !isWorking && !hasQueued) {
      setOptimistic((prev) => [...prev, { id: optId, text, at: now }]);
    }

    const r = await sendToSession(session, text, "you", mode);
    setSending(false);
    if (!r.status) {
      setOptimistic((prev) => prev.filter((o) => o.id !== optId));
      setDraft((cur) => (cur ? `${text}\n${cur}` : text));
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
    if (!initial) window.setTimeout(() => void load(true), 350);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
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

  const queueMode = canChooseDelivery && deliveryMode === "queue";

  return (
    <div
      ref={viewRef}
      className={"place-page chat-view" + (inSession ? " in-session" : "") + (side ? " side" : "") + (sheet ? " sheet" : "") + (readFrom ? " read-only" : "")}
      data-agent={snap?.agent}
      role="region"
      aria-label={`Chat view for ${sessionLabel}`}
    >
      {side && onResizeSide && <SideHandle label="Resize chat column" onResize={onResizeSide} />}
      <header className="chat-head">
        <div className="chat-head-left">
          <div className="chat-session">
            <span className="chat-head-title" title={sessionLabel}>{sessionLabel}</span>
            {isWorking && !snap?.pendingAsk && <span className="chat-live"><span className="chat-working-dot" />Working</span>}
          </div>
          {(agentBadge || snap?.model || machine) && (
            <div className="chat-details">
              {agentBadge && <span className="chat-agent-name">{agentBadge}</span>}
              {machine && <span className="chat-machine" title={`Linked machine ${machine}`}>{machine}</span>}
              {snap?.model && <span className="chat-model" title={snap.model}>{snap.model}</span>}
            </div>
          )}
        </div>
        <div className="chat-filter" role="radiogroup" aria-label="Filter items">
          {(["all", "replies", "edits"] as ChatFilter[]).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={filter === f}
                    onClick={() => { setFilter(f); setPausedAt(null); }}>
              {f === "all" ? "All" : f === "replies" ? "Replies" : "Edits"}
            </button>
          ))}
        </div>
        <div className="chat-head-right">
          <button type="button" className="chat-term-btn" onClick={onOpenTerminal} title="Switch to Terminal">
            <ChatIcon name="terminal" /> Terminal
          </button>
          {onToggleSide && !sheet && <SideToggle side={side} onToggle={onToggleSide} />}
          {sheet && (
            <button type="button" className="views-close" aria-label="Close" onClick={onClose}>×</button>
          )}
        </div>
      </header>

      <div className="chat-feed" role="region" aria-label="Conversation" tabIndex={0} ref={feedRef} onScroll={onFeedScroll}>
        {snap?.hasMore && filter === "all" && limit < 1000 && (
          <div className="chat-more-row">
            <button type="button" className="chat-more-btn" onClick={() => setLimit((n) => Math.min(1000, n + 200))}>
              Load earlier messages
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

        {snap?.transcriptFound && items.length === 0 && filter === "all" && !isWorking && !readFrom && (
          <div className="chat-empty">
            <p>Start a conversation with {sessionLabel}</p>
            <p>Send a message below or switch to Terminal.</p>
          </div>
        )}

        {snap && snap.transcriptFound && items.length === 0 && filter !== "all" && (
          <div className="chat-empty">
            <p>No {filter === "edits" ? "file edits" : "replies"} in the messages shown.</p>
            <button type="button" className="chat-term-btn" onClick={() => { setFilter("all"); setPausedAt(null); }}>Show all</button>
          </div>
        )}

        {grouped.map((entry, idx) => {
          if (entry.kind === "activity") {
            if (filter === "edits") {
              return entry.items.map((it) => it.kind === "tool" && (
                <ToolRow key={it.id} tool={it} live={it.status === "running"} onOpenView={onOpenView} />
              ));
            }
            const liveHere = tailIsLiveActivity && idx === grouped.length - 1;
            return (
              <ActivityCluster
                key={entry.id}
                items={entry.items}
                isLive={liveHere}
                onOpenView={onOpenView}
              />
            );
          }
          const it = entry.item;
          if (it.kind === "user") {
            return <UserMessage key={it.id} item={it} />;
          }
          return (
            <article key={it.id} className="chat-msg assistant">
              <div className="chat-msg-meta">
                <strong className="chat-agent-name">{agentBadge || "Agent"}</strong>
                {it.at > 0 && <span className="chat-time">{fmtTime(it.at)}</span>}
                <CopyReply text={it.markdown} />
              </div>
              <ReplyBody className="chat-assistant-body" text={it.markdown} />
              {!!it.views?.length && (
                <div className="chat-views-strip">
                  {it.views.map((v) => (
                    <ViewButton key={v.href} view={v} onOpen={onOpenView} full />
                  ))}
                </div>
              )}
            </article>
          );
        })}

        {isWorking && !snap?.pendingAsk && !tailIsLiveActivity && (
          <div className="chat-working-row" aria-live="polite">
            <span className="chat-working-dot" />
            <span>{agentBadge || "Agent"} is working…</span>
          </div>
        )}

        {snap?.pendingAsk && (
          <div className="chat-ask-banner" role="status">
            <div>
              <strong>{readFrom ? "Waiting for its person" : "Waiting for your input"}</strong>
              <p>{snap.pendingAsk.reason}</p>
            </div>
            {!readFrom && <button type="button" className="chat-ask-btn" onClick={onOpenTerminal}>
              Answer in Terminal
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
                  ? oneLinePreview(queuedList[0].message, 64)
                  : `After ${agentBadge || "the agent"} finishes`}
              </span>
              <span className="chat-caret" aria-hidden="true">{queueFolded ? "▸" : "▾"}</span>
            </button>
            {!queueFolded && (
              <div className="chat-queue-list">
                {queuedList.map((q) => (
                  <div key={q.id} className={"chat-queue-row" + (q.failed || q.paused ? " trouble" : "") + (q.sending ? " sending" : "")}>
                    {editingQueueId === q.id ? (
                      <div className="chat-queue-edit">
                        <AutoGrowTextarea
                          autoFocus
                          aria-label="Edit queued message"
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
                        <span className="chat-queue-text" title={q.message}>{q.message}</span>
                        {(q.sending || q.failed || q.paused) && (
                          <span className="chat-queue-state">
                            {q.sending ? "typing…" : q.failed ? (q.note || "failed") : q.paused}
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
                                    onClick={() => { setEditingQueueDraft(q.message); setEditingQueueId(q.id); }}>Edit</button>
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
        {sendNote && <div className="chat-send-note" role="alert">{sendNote}</div>}
        <div className={"chat-composer" + (canChooseDelivery ? "" : " direct-only")}>
          <AutoGrowTextarea
            ref={inputRef}
            className="chat-input"
            maxHeight={200}
            aria-label={`Message ${sessionLabel}`}
            placeholder={queueMode ? `Queue for after ${agentBadge || "the agent"} finishes…` : `Message ${sessionLabel}…`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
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
