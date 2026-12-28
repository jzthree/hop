import React, { MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { relativeTime } from "../utils/switcherModel";
import { menuIsOpen } from "./ContextMenu";
import { SideHandle, SideToggle, keyStartsInside } from "./SideColumn";
import { PdfReader } from "./PdfReader";
import { ZoomFrame } from "./ZoomFrame";
import { ZoomImage } from "./ZoomImage";
import { ViewReply, type ThreadCount } from "./ViewReply";
import { postRead, useViewReading, type ReadState } from "../utils/viewReading";
import { useViewBridge, type OpenView as OpenLinkedView, type Proposal } from "../utils/viewBridge";
import { typingIn, zoomKey, type ZoomCommand } from "../utils/zoom";
import { inMacApp, newPlace } from "../utils/nativeApp";

// Views: the results an agent hands a human that a terminal cannot draw — a
// plot, a PDF, a rendered write-up, a live dev server.
//
// A GALLERY, then a READER. Results are mostly visual, and a list of 500
// filenames hid that: the gallery shows them as cards — figures as their own
// thumbnails, documents as typographic cards — grouped by day, the way a lab
// notebook reads. Filters by kind and a search narrow it; a session's own
// Views open filtered to that session (with "all" one click away). Opening a
// card fills the panel with the result: ‹ › and ← → step through what the
// filters show, a filmstrip of the neighbours runs along the bottom, Esc
// goes back to the gallery. Opened straight on one result (a link in a
// terminal, an inline card) Esc closes instead: there was no gallery before.
//
// Three placements of that one shape:
//
// - PAGE (beside the docked sidebar): Views is a place, like the wall, and
//   it shares the sidebar with Sessions — one selection, two places. The
//   session selected there is the filter (no toggle of Views' own), and
//   clearing it shows every session's results. A session's results — a
//   link in its terminal, an inline card, ⌘⇧V — are this page filtered to
//   it.
// - SIDE (an option, beside a session): a column to the right of the
//   terminal, its width dragged at its edge. Side by side, not over: the
//   terminal gives up the width and refits. Its keys are its own only once
//   you are in it — Esc and the arrows are the shell's otherwise.
// - MODAL where there is no sidebar.
//
// Results read in place (an iframe, or native media): navigating would tear
// down the terminal's WebSocket. A new tab is always a choice — ↗, ⌘-click,
// middle click — never the only way to see a result.

type ViewItem = {
  // The session's internalName — the key /api/sessions reports views under,
  // so seen-markers written here line up with the switcher's counts.
  session: string;
  name: string;
  title?: string;
  path: string;
  bytes?: number;
  // Epoch SECONDS (the manifest stores unix time, not ms).
  mtime?: number;
  // "server" is a LIVE proxied localhost server (`hop port`), not a stored
  // file; "link" points at another app (a Nebula notebook) at `target`.
  kind?: "file" | "server" | "link" | "found";
  app?: string;
  target?: string;
  // A FOUND file (the shelf below the published ones): one the session's
  // agent wrote or named, read in place. `id` is hop's handle on it, `file`
  // where it lives (`where`, home-shortened), `at` when the agent made or
  // named it (ms).
  id?: string;
  file?: string;
  where?: string;
  how?: "wrote" | "mentioned";
  at?: number;
  // Shared with a public link: its token (the link is shareBase/shared/token).
  share?: string;
};

type FoundFile = { id: string; name: string; file: string; where?: string; how: "wrote" | "mentioned"; at: number; mtime: number; bytes: number; path: string };

type Props = {
  // Scope to one session — set when opened from that session's own affordance.
  session?: string;
  // Translates internalName into the name the user renamed it to.
  sessions?: { name: string; displayName?: string; internalName?: string }[];
  // Where the reader sits (see above).
  placement?: "modal" | "page" | "side";
  // Switch between full page and side by side (offered beside a session).
  onToggleSide?: () => void;
  // Side by side: drag the column's edge (a width), double-click (null).
  onResizeSide?: (width: number | null) => void;
  // Open straight on this result (its file name within `session`).
  item?: string;
  // …or on one of the session's found files (its id).
  found?: string;
  // Scoped as a page (a session picked in the sidebar): go into it.
  onOpenSession?: (session: string) => void;
  // As a page, the sidebar's selection is the scope: this clears it.
  onClearSession?: () => void;
  // The page is a full-screen session's Views tab: under its header, and
  // the Terminal tab is the way back (no "Open session").
  inSession?: boolean;
  onClose: () => void;
};

// Per-session high-water mark: the newest mtime this browser has looked at.
const SEEN_KEY = "hop_views_seen";

export const loadViewsSeen = (): Record<string, number> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, number>;
  } catch { return {}; }  // private mode, or a half-written value
};

const saveLocal = (seen: Record<string, number>) => {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* private mode */ }
};
const postSeen = (seen: Record<string, number>) =>
  fetch("/api/views/seen", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seen }), keepalive: true })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null) as Promise<{ seen?: Record<string, number> } | null>;
const saveViewsSeen = (seen: Record<string, number>) => {
  saveLocal(seen);
  void postSeen(seen);
};

/** Seen-markers are shared through hop (every browser, the Mac app, the
 *  phone): fold hop's into this browser's, and hand back any this browser
 *  has that hop lacks. True when this browser's changed. */
export const syncViewsSeen = async (): Promise<boolean> => {
  const local = loadViewsSeen();
  const theirs = await fetch("/api/views/seen", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { seen?: Record<string, number> } | null;
  if (!theirs?.seen) return false;
  let changed = false, ahead = false;
  for (const [k, v] of Object.entries(theirs.seen)) if (v > (local[k] || 0)) { local[k] = v; changed = true; }
  for (const [k, v] of Object.entries(local)) if (v > (theirs.seen[k] || 0)) ahead = true;
  if (changed) saveLocal(local);
  if (ahead) void postSeen(local);
  return changed;
};

/**
 * Whether a session has published something since this browser last looked.
 * A session with no marker counts as unseen — a first-time reader HAS results
 * waiting, and silently baselining them would hide the feature.
 */
export const hasUnseenViews = (
  key: string,
  latestAt: number | undefined,
  seen: Record<string, number>
) => (latestAt || 0) > (seen[key] || 0);

const extOf = (name: string) => (name.split(".").pop() || "").toLowerCase();
const isImage = (name: string) => ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extOf(name));

// An image view as PNG bytes, the one image type every clipboard takes: PNGs
// as they are, anything else (JPEG, WebP, SVG) drawn once at its own size.
async function imageAsPng(src: string): Promise<Blob> {
  const res = await fetch(src, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`image ${res.status}`);
  const blob = await res.blob();
  if (blob.type === "image/png") return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || 1600;   // an SVG without a size
    canvas.height = img.naturalHeight || 1200;
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no png"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
const isVideo = (name: string) => ["mp4", "mov", "webm", "m4v", "ogv"].includes(extOf(name));
const isAudio = (name: string) => ["mp3", "m4a", "wav", "flac", "aac", "ogg", "oga", "opus"].includes(extOf(name));
const isPdf = (name: string) => extOf(name) === "pdf";
// Kinds the daemon renders into a full HTML page — the only ones where a
// theme exists to pass.
const isRendered = (name: string) => ["md", "markdown", "csv", "tsv", "json"].includes(extOf(name));

// A short type tag: emoji coverage for document glyphs differs too much
// between platforms, and the tag survives a monospace column.
const kindTag = (item: ViewItem) => {
  if (item.kind === "server") return "LIVE";
  if (item.kind === "link") return "NB";
  const ext = extOf(item.name);
  if (ext === "ipynb") return "NB";
  if (["csv", "tsv"].includes(ext)) return "TBL";
  if (isAudio(item.name)) return "AUD";
  if (ext === "pdf") return "PDF";
  if (isImage(item.name) || ext === "ico") return "IMG";
  if (isVideo(item.name)) return "VID";
  if (["md", "markdown"].includes(ext)) return "MD";
  if (["html", "htm"].includes(ext)) return "WEB";
  if (["txt", "log", "json"].includes(ext)) return "TXT";
  return "FILE";
};

export type ViewFilter = "all" | "unread" | "figures" | "docs" | "pages" | "live";
export const filterOf = (item: { name: string; kind?: string }): Exclude<ViewFilter, "all" | "unread"> => {
  if (item.kind === "server") return "live";
  const ext = extOf(item.name);
  if (isImage(item.name) || isVideo(item.name) || isAudio(item.name)) return "figures";
  if (ext === "html" || ext === "htm") return "pages";
  return "docs";
};
const FILTERS: Array<[ViewFilter, string]> = [["all", "All"], ["unread", "Unread"], ["figures", "Figures"], ["docs", "Docs"], ["pages", "Pages"], ["live", "Live"]];

const AGENT_NAME: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/** The day a result belongs to, as a notebook would head it. */
export const dayLabel = (mtimeSec: number, now = Date.now()): string => {
  const d = new Date(mtimeSec * 1000);
  const start = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const days = Math.round((start(new Date(now)) - start(d)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: "long", day: "numeric" } : { month: "long", day: "numeric", year: "numeric" });
};

const formatBytes = (n?: number) => {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

const hrefFor = (item: ViewItem) =>
  (item.kind === "server" || item.kind === "link") && item.target ? item.target : item.path;

// The stored file itself, as an attachment (the markdown an agent wrote, not
// the page it renders into). Only files — a server has nothing to save.
const downloadHrefFor = (item: ViewItem) =>
  item.kind === "server" || item.kind === "link" ? null : item.path.replace(/\/inline$/, "") + "/download";

// A hidden same-origin anchor with `download`: window.open would show the
// file, not save it, and cards are anchors already (anchors cannot nest).
const triggerDownload = (item: ViewItem) => {
  const href = downloadHrefFor(item);
  if (!href) return;
  const a = document.createElement("a");
  a.href = href;
  a.download = item.name;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
};

// The wall's theme is a USER CHOICE (data-theme on the root); only "system"
// defers to the OS. The rendered document inside the iframe follows it.
const pageTheme = (): "light" | "dark" => {
  const t = document.documentElement.getAttribute("data-theme");
  if (t === "light" || t === "dark") return t;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

const previewSrc = (item: ViewItem) =>
  isRendered(item.name) && item.kind !== "server"
    ? `${item.path}?theme=${pageTheme()}`
    : hrefFor(item);

const thumbSrc = (item: ViewItem) => item.path.replace(/\/inline$/, "/thumb");

// Where the reader was, for a refresh to come back to (this browser tab):
// the result open, the filter, the search, "all" — for the same scope.
const UI_KEY = "hop_views_ui_v1";
type SavedViews = { scope?: string | null; open?: string | null; filter?: ViewFilter; query?: string; showAll?: boolean };
const loadSavedViews = (scope: string | undefined): SavedViews => {
  try {
    const v = JSON.parse(sessionStorage.getItem(UI_KEY) || "{}") as SavedViews;
    return (v.scope ?? null) === (scope ?? null) ? v : {};
  } catch { return {}; }
};

/** A Nebula link on this machine's localhost, as the same page through hop's relay. */
export const nebulaRelayUrl = (target?: string): string | null => {
  try {
    const u = new URL(target || "");
    if (u.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return null;
    return `/nebula/${u.port || "80"}${u.pathname || "/"}${u.search}${u.hash}`;
  } catch { return null; }
};

export const ViewsPanel = ({ session, item, found: foundId, sessions = [], placement, onOpenSession, onClearSession, inSession = false, onToggleSide, onResizeSide, onClose }: Props) => {
  const [saved] = useState(() => (item || foundId ? {} : loadSavedViews(session)));
  const [items, setItems] = useState<ViewItem[] | null>(null);
  // The session's found files (null: not asked — every session's Views, or
  // still loading).
  const [found, setFound] = useState<ViewItem[] | null>(null);
  const [pinning, setPinning] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Who sent them, as hop knows it: a closed session is in here too.
  const [senders, setSenders] = useState<Record<string, { name?: string; agent?: string | null }>>({});
  // The result being read; null is the gallery.
  const [open, setOpen] = useState<ViewItem | null>(null);
  // The notebook being run live (its path), rather than read.
  const [liveNotebook, setLiveNotebook] = useState<string | null>(null);
  // A PDF pdf.js could not read: the browser's own viewer instead.
  const [pdfFallback, setPdfFallback] = useState<string | null>(null);
  // ↻: the open view loaded again (a page its agent rewrote, an app that needs a fresh start).
  const [reloadN, setReloadN] = useState(0);
  // Opened straight on a result: Esc closes rather than "going back".
  const [direct, setDirect] = useState(!!item || !!foundId);
  const [showAll, setShowAll] = useState(!!saved.showAll);
  const [filter, setFilter] = useState<ViewFilter>(saved.filter || "all");
  const [query, setQuery] = useState(saved.query || "");
  // The keyboard's place in the gallery.
  const [sel, setSel] = useState(0);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  const [armedClear, setArmedClear] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  // Public links: where they live (hop's outside address), the item whose
  // share bar is open (its path), a request in flight, and what went wrong.
  const [shareBase, setShareBase] = useState<string | null>(null);
  const [sharePanel, setSharePanel] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  // Frozen at open: the mark-seen effect fires as soon as the list lands,
  // and reading live storage during render would clear every "new" dot in
  // the frame that exists to show them.
  const [seenAtOpen] = useState(loadViewsSeen);
  const asPage = placement === "page";
  const asSide = placement === "side";
  const panelRef = useRef<HTMLDivElement | null>(null);
  // The open document's, image's or PDF's zoom, for ⌘+ / ⌘− / ⌘0 pressed anywhere in the reader.
  const zoomCmdRef = useRef<((c: ZoomCommand) => void) | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const now = Date.now();

  // The scope arrives as whatever identifier the opener had (a display name
  // from the URL, an internalName from the wall); the manifest keys by
  // internalName, so resolve through the sessions list.
  const resolvedSession = useMemo(() => {
    if (!session) return undefined;
    const lc = session.toLowerCase();
    const hit = sessions.find((s) =>
      (s.internalName || "").toLowerCase() === lc
      || (s.name || "").toLowerCase() === lc
      || (s.displayName || "").toLowerCase() === lc);
    return hit?.internalName || session;
  }, [session, sessions]);
  const effectiveScope = showAll ? undefined : resolvedSession;
  // A new scope from outside (another session picked in the sidebar): its
  // results, from the gallery, with any "all" widening undone.
  const firstScope = useRef(session);
  useEffect(() => {
    if (firstScope.current === session) return;
    firstScope.current = session;
    setShowAll(false);
    setOpen(null);
    setDirect(false);
    setQuery("");
  }, [session]);

  useEffect(() => {
    try {
      sessionStorage.setItem(UI_KEY, JSON.stringify({ scope: session ?? null, open: open?.path ?? null, filter, query, showAll }));
    } catch { /* private window */ }
  }, [session, open, filter, query, showAll]);

  const label = (internalName: string) => {
    const hit = sessions.find((s) => (s.internalName || s.name) === internalName)
      || sessions.find((s) => (s.internalName || s.name).toLowerCase() === internalName.toLowerCase());
    return hit ? (hit.displayName || hit.name) : senders[internalName]?.name || internalName;
  };
  // What has been read (see utils/viewReading): none for one published
  // before hop kept track; those go by "new since last looked", as before.
  const [reads, setReads] = useState<Record<string, ReadState>>({});
  const readOf = (i: ViewItem): ReadState | undefined => (i.kind === "found" ? undefined : reads[`${i.session}/${i.name}`]);
  const setReadOf = (i: { session: string; name: string }, s: ReadState) => setReads((cur) => (cur[`${i.session}/${i.name}`] === s ? cur : { ...cur, [`${i.session}/${i.name}`]: s }));
  const previewRef = useRef<HTMLDivElement | null>(null);
  useViewReading(open && open.kind !== "found" ? open : null, previewRef, setReadOf);
  // What the page on show asks of hop: its controls, a link, a message.
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [sentFromPage, setSentFromPage] = useState(0);
  useViewBridge(open && (!open.kind || open.kind === "file") ? open : null, previewRef, {
    open: (s, n) => {
      const hit = items?.find((i) => i.session === s && i.name === n);
      if (hit) setOpen(hit); else (window as { __hopOpenView?: OpenLinkedView }).__hopOpenView?.(s, n);
    },
    propose: setProposal, sent: () => setSentFromPage((n) => n + 1) });
  const markRead = (i: ViewItem, state: "read" | "unread") => void postRead(i, { state }).then((s) => { if (s) setReadOf(i, s); });
  // The conversations on views (see ViewReply), for their cards.
  const [threads, setThreads] = useState<Record<string, ThreadCount>>({});
  const threadOf = (i: ViewItem) => (i.kind === "found" ? undefined : threads[`${i.session}/${i.name}`]);
  const agentOf = (i: ViewItem): string | null => {
    const a = senders[i.session]?.agent;
    return a ? AGENT_NAME[a] || a : null;
  };

  const loadViews = () => fetch("/api/views", { cache: "no-store", credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((d: { items?: ViewItem[]; shareBase?: string; senders?: Record<string, { name?: string; agent?: string | null }>; threads?: Record<string, ThreadCount>; reads?: Record<string, ReadState> }) => {
      if (d?.reads && typeof d.reads === "object") setReads(d.reads);
      if (d?.threads && typeof d.threads === "object") setThreads(d.threads);
      if (d?.senders && typeof d.senders === "object") setSenders(d.senders);
      if (typeof d?.shareBase === "string") setShareBase(d.shareBase);
      return Array.isArray(d?.items) ? d.items : [];
    });
  useEffect(() => {
    let cancelled = false;
    loadViews()
      .then((list) => { if (!cancelled) setItems(list); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A reply out there: its card says so when the answer lands.
  const awaiting = !open && Object.values(threads).some((t) => t.waiting > 0);
  useEffect(() => {
    if (!awaiting) return;
    const t = window.setInterval(() => { if (document.visibilityState !== "hidden") void loadViews().then(setItems).catch(() => { /* next time */ }); }, 15000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaiting]);

  // One session's Views also shelve the files its agent wrote or named but
  // never published — read in place, no badge, one click to pin.
  const loadFound = (scope: string) => fetch(`/api/sessions/files?name=${encodeURIComponent(scope)}`, { cache: "no-store", credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { items?: FoundFile[] } | null) => (Array.isArray(d?.items) ? d!.items : [])
      .filter((f) => f && f.id && f.file && f.path)
      .map((f): ViewItem => ({
        session: scope, name: f.name, path: f.path, bytes: f.bytes, mtime: f.mtime,
        kind: "found", id: f.id, file: f.file, where: f.where, how: f.how, at: f.at
      })))
    .catch(() => [] as ViewItem[]);
  useEffect(() => {
    if (!effectiveScope) { setFound(null); return; }
    let cancelled = false;
    void loadFound(effectiveScope).then((list) => { if (!cancelled) setFound(list); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveScope]);

  // Take focus once so the keyboard works at once (Esc, arrows): the page
  // and the modal sit over a terminal that had it.
  useEffect(() => { panelRef.current?.focus(); }, []);

  // In scope: newest first (the manifest's own order).
  const scoped = useMemo(() => {
    const scope = effectiveScope?.toLowerCase();
    return (items || []).filter((i) => i?.path && i?.name
      && (!scope || String(i.session || "").toLowerCase() === scope));
  }, [items, effectiveScope]);

  const counts = useMemo(() => {
    const all = [...scoped, ...(found || [])];
    const c: Record<ViewFilter, number> = { all: all.length, unread: all.filter((i) => readOf(i) === "unread").length, figures: 0, docs: 0, pages: 0, live: 0 };
    for (const i of all) c[filterOf(i)] += 1;
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, found, reads]);

  // What the Unread list has shown stays in it, read or not, until the list
  // is left or asked for again: nothing goes while its person is at it.
  const keepUnread = useRef(new Set<string>());
  if (filter !== "unread") keepUnread.current.clear();
  else if (open) keepUnread.current.add(open.path);
  const refilter = (f: ViewFilter) => { keepUnread.current.clear(); setFilter(f); if (f === filter) setReads((r) => ({ ...r })); };
  const matches = (i: ViewItem) => {
    const q = query.trim().toLowerCase();
    return (filter === "all" || (filter === "unread" ? readOf(i) === "unread" || i.path === open?.path || keepUnread.current.has(i.path) : filterOf(i) === filter))
      && (!q || (i.title || "").toLowerCase().includes(q) || i.name.toLowerCase().includes(q)
        || (i.file || "").toLowerCase().includes(q) || label(i.session).toLowerCase().includes(q));
  };
  const shown = useMemo(() => scoped.filter(matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scoped, filter, query, sessions, reads, open]);
  if (filter === "unread") for (const i of shown) keepUnread.current.add(i.path);
  const foundShown = useMemo(() => (found || []).filter(matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [found, filter, query, sessions]);
  // What the keyboard and ‹ › walk: the published, then the shelf.
  const navList = useMemo(() => [...shown, ...foundShown], [shown, foundShown]);

  const days = useMemo(() => {
    const out: Array<{ day: string; rows: ViewItem[] }> = [];
    for (const i of shown) {
      const day = dayLabel(i.mtime || 0, now);
      const last = out[out.length - 1];
      if (last && last.day === day) last.rows.push(i);
      else out.push({ day, rows: [i] });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  useEffect(() => { setSel(0); }, [filter, query, effectiveScope]);

  // Opened on one result: read it as soon as the index lands.
  useEffect(() => {
    // Back from a refresh: the result that was open.
    if (items && !item && !open && saved.open) {
      const was = items.find((r) => r.path === saved.open);
      saved.open = null;
      if (was) setOpen(was);
      return;
    }
    if (!items || !item || open) return;
    const asked = scoped.find((r) => r.name === item);
    if (asked) setOpen(asked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);
  // The same for a found file, when the shelf lands.
  useEffect(() => {
    if (!found || open) return;
    if (foundId) {
      const asked = found.find((r) => r.id === foundId);
      if (asked) setOpen(asked);
      return;
    }
    if (saved.open) {
      const was = found.find((r) => r.path === saved.open);
      if (was) { saved.open = null; setOpen(was); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found]);
  // A result that disappears (deleted, filtered away) closes the reader.
  useEffect(() => {
    if (!open) return;
    const pool = open.kind === "found" ? found : items;
    if (pool && !pool.some((r) => r.path === open.path)) setOpen(null);
  }, [items, found, open]);

  const at = open ? navList.findIndex((r) => r.path === open.path) : -1;
  const step = (dir: 1 | -1) => {
    if (!navList.length) return;
    const next = at < 0 ? 0 : Math.min(navList.length - 1, Math.max(0, at + dir));
    setOpen(navList[next]);
  };
  const backToGallery = () => {
    if (open) setSel(Math.max(0, navList.findIndex((r) => r.path === open.path)));
    setOpen(null);
    setDirect(false);
    window.setTimeout(() => panelRef.current?.focus(), 0);
  };

  // Grid columns, read from the layout: the cards sharing the first's top.
  const columns = () => {
    const cards = gridRef.current?.querySelectorAll<HTMLElement>(".vg-card");
    if (!cards || !cards.length) return 1;
    const top = cards[0].offsetTop;
    let n = 0;
    for (const c of Array.from(cards)) { if (c.offsetTop !== top) break; n++; }
    return Math.max(1, n);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (menuIsOpen()) return;
      // The find bar over a page (FrameFind) keeps its keys: Esc closes it, not the reader.
      if ((document.activeElement as HTMLElement | null)?.closest?.(".frame-find")) return;
      // Side by side, the terminal beside the column is live and Esc is a
      // real key there (vim!): answer only keys that start inside Views.
      if (asSide && !keyStartsInside(panelRef.current, event)) return;
      // A box outside Views (the sidebar's search) keeps its keys: ⏎ there
      // picks a session, it does not open a card.
      const typing = document.activeElement as HTMLElement | null;
      if (typing && !panelRef.current?.contains(typing)
          && (typing.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(typing.tagName))) return;
      // The reply box keeps its keys (its Esc leaves the box, not the reader).
      if (typing?.closest(".views-reply-row")) return;
      const inSearch = document.activeElement === searchRef.current;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (inSearch && query) { setQuery(""); return; }
        if (open && !direct) { backToGallery(); return; }
        onClose();
        return;
      }
      if (open) {
        // ⌘C / Ctrl-C on an open image with nothing selected: the picture.
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "c"
            && open.kind !== "server" && open.kind !== "link" && isImage(open.name)
            && !(window.getSelection()?.toString())) {
          event.preventDefault();
          event.stopPropagation();
          copyImage(open);
          return;
        }
        // ⌘+ / ⌘− / ⌘0 (and + − 0 when no box has the keys): the open result's zoom.
        const zc = event.altKey ? null : zoomKey(event.key);
        if (zc && zoomCmdRef.current && (event.metaKey || event.ctrlKey || !typingIn(document.activeElement))) {
          event.preventDefault();
          event.stopPropagation();
          zoomCmdRef.current(zc);
          return;
        }
        const dir = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
          : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
        if (dir) { event.preventDefault(); event.stopPropagation(); step(dir); }
        return;
      }
      if (event.key === "/" && !inSearch) { event.preventDefault(); searchRef.current?.focus(); return; }
      if (!navList.length) return;
      const horiz = event.key === "ArrowLeft" || event.key === "ArrowRight";
      if (inSearch && horiz && query) return; // ← → edit the query
      const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1
        : event.key === "ArrowDown" ? columns() : event.key === "ArrowUp" ? -columns() : 0;
      if (delta) {
        event.preventDefault();
        event.stopPropagation();
        if (inSearch) searchRef.current?.blur();
        setSel((i) => Math.max(0, Math.min(navList.length - 1, i + delta)));
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const pick = navList[Math.min(sel, navList.length - 1)];
        if (pick) { setOpen(pick); setDirect(false); }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, open, navList, direct, query, sel, asSide]);

  // Keep the keyboard's card on screen.
  useEffect(() => {
    if (open) return;
    const card = gridRef.current?.querySelectorAll<HTMLElement>(".vg-card")[sel];
    card?.scrollIntoView?.({ block: "nearest" });
  }, [sel, open]);

  // Opening the panel IS the act of seeing what it shows.
  useEffect(() => {
    if (!items) return;
    const seen = loadViewsSeen();
    let dirty = false;
    const newest = new Map<string, number>();
    for (const i of scoped) newest.set(i.session, Math.max(newest.get(i.session) || 0, i.mtime || 0));
    for (const [key, m] of newest) {
      if (m > (seen[key] || 0)) { seen[key] = m; dirty = true; }
    }
    // Only a fleet-wide reading knows the full population; pruning from a
    // scoped open would make every other session's results "new" again.
    if (!effectiveScope) {
      for (const key of Object.keys(seen)) {
        if (!newest.has(key)) { delete seen[key]; dirty = true; }
      }
    }
    if (dirty) saveViewsSeen(seen);
  }, [items, scoped, effectiveScope]);

  const isFresh = (i: ViewItem) => (readOf(i) ? readOf(i) === "unread" : (i.mtime || 0) > (seenAtOpen[i.session] || 0));

  // Cards are real anchors: ⌘-click, middle-click and "copy link address"
  // keep their browser meaning; a plain click reads the result here.
  const onCardClick = (event: MouseEvent, i: ViewItem) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setOpen(i);
    setDirect(false);
  };

  const copyLink = (i: ViewItem) => {
    const href = hrefFor(i);
    const url = /^https?:\/\//.test(href) ? href : location.origin + href;
    navigator.clipboard?.writeText(url).then(() => {
      setCopied(i.path);
      window.setTimeout(() => setCopied((c) => (c === i.path ? null : c)), 1400);
    }).catch(() => { /* clipboard denied — ↗ still carries the URL */ });
  };

  // The picture alone, as Preview copies it. A browser's own Copy Image also
  // puts HTML naming the image's URL on the clipboard; Google Docs pastes
  // from that by fetching the URL from Google's servers, which hop's login
  // turns away, so nothing pastes. (The Mac app's Copy Image is cleaned the
  // same way natively.) Async ClipboardItem: built inside the click so Safari
  // keeps the gesture; the PNG is made after.
  const copyImage = (i: ViewItem) => {
    const key = "img:" + i.path;
    const done = (ok: boolean) => {
      setCopied(ok ? key : "img-failed:" + i.path);
      window.setTimeout(() => setCopied((c) => (c === key || c === "img-failed:" + i.path ? null : c)), 1600);
    };
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) { done(false); return; }
    navigator.clipboard.write([new ClipboardItem({ "image/png": imageAsPng(i.path) })])
      .then(() => done(true), () => done(false));
  };

  // A public link to one view: made, copied, and stopped here. hop keeps one
  // link per view, so sharing again after a stop makes a new one.
  const shareUrlOf = (i: ViewItem) => (i.share
    ? `${(shareBase || location.origin).replace(/\/+$/, "")}/shared/${i.share}`
    : null);
  const copyShare = (url: string) => {
    navigator.clipboard?.writeText(url).then(() => {
      setCopied(url);
      window.setTimeout(() => setCopied((c) => (c === url ? null : c)), 1400);
    }).catch(() => { /* the link is selectable text */ });
  };
  const setShare = (i: ViewItem, on: boolean) => {
    if (sharing) return;
    setSharing(true);
    setShareError(null);
    fetch("/api/views/share", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session: i.session, name: i.name, share: on })
    }).then(async (r) => {
      const d = await r.json().catch(() => null) as { ok?: boolean; token?: string; url?: string; error?: string } | null;
      if (!r.ok || !d?.ok) { setShareError(d?.error || "That didn't work. Try again."); return; }
      const token = on ? d.token : undefined;
      const swap = (x: ViewItem) => (x.path === i.path ? { ...x, share: token } : x);
      setItems((cur) => (cur || []).map(swap));
      setOpen((o) => (o ? swap(o) : o));
      if (on && d.url) copyShare(d.url);
    }).catch(() => setShareError("hop didn't answer. Try again."))
      .finally(() => setSharing(false));
  };

  // Clear the scope's published COPIES: `hop view` copies files into the
  // daemon's store, so this frees exactly what the feature uses and cannot
  // touch an agent's originals; live servers stay.
  const clearScope = () => {
    if (!armedClear) { setArmedClear(true); return; }
    setArmedClear(false);
    const scope = effectiveScope;
    fetch("/api/views", {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scope ? { session: scope, all: true } : { all: true })
    }).then((r) => {
      if (!r.ok) return;
      setItems((cur) => (cur || []).filter((i) => i.kind === "server"
        || (scope ? i.session.toLowerCase() !== scope.toLowerCase() : false)));
    }).catch(() => { /* nothing claimed to be cleared */ });
  };

  const deleteItem = (i: ViewItem) => {
    if (armedDelete !== i.path) { setArmedDelete(i.path); return; }
    setArmedDelete(null);
    fetch("/api/views", {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session: i.session, name: i.name })
    }).then((r) => {
      if (!r.ok) return;
      setItems((cur) => (cur || []).filter((x) => x.path !== i.path));
    }).catch(() => { /* nothing claimed to be deleted */ });
  };

  // Page ⇄ the column beside the session (see SideColumn).
  const sideToggle = onToggleSide && <SideToggle side={asSide} onToggle={onToggleSide} />;

  const metaOf = (i: ViewItem) => i.kind === "server"
    ? [label(i.session), agentOf(i), "live server"].filter(Boolean).join(" · ")
    : i.kind === "found"
      ? [i.how === "wrote" ? "wrote" : "named", relativeTime(i.at || (i.mtime || 0) * 1000, now)].filter(Boolean).join(" · ")
      : [label(i.session), agentOf(i), relativeTime((i.mtime || 0) * 1000, now)].filter(Boolean).join(" · ");

  // Every view leads back to the session that made it, if that session is
  // still around: in the all-sessions gallery its name is the only sign of
  // where a result came from. Not a session's own results inside its tab.
  const sessionOf = (i: ViewItem): string | null => {
    if (!onOpenSession || !i.session || i.kind === "found") return null;
    const lc = i.session.toLowerCase();
    if (inSession && resolvedSession && resolvedSession.toLowerCase() === lc) return null;
    const hit = sessions.find((s) => [s.internalName, s.name, s.displayName].some((n) => (n || "").toLowerCase() === lc));
    return hit ? (hit.internalName || hit.name) : null;
  };
  const openSessionOf = (event: MouseEvent, i: ViewItem) => {
    const key = sessionOf(i);
    if (!key || !onOpenSession) return;
    event.preventDefault();
    event.stopPropagation();
    onOpenSession(key);
  };

  // A found file becomes a view: copied into the session's Views (its
  // original stays where the agent left it), and read there from now on.
  const pinFound = (i: ViewItem) => {
    if (!i.id || !effectiveScope || pinning) return;
    setPinning(i.id);
    fetch("/api/sessions/files/pin", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: effectiveScope, id: i.id })
    }).then((r) => (r.ok ? r.json() : null)).then(async (d: { path?: string } | null) => {
      if (!d?.path) return;
      const [views, shelf] = await Promise.all([loadViews().catch(() => null), loadFound(effectiveScope)]);
      if (views) setItems(views);
      setFound(shelf);
      const pinned = views?.find((v) => v.path === d.path);
      if (pinned && open?.path === i.path) setOpen(pinned);
    }).catch(() => { /* still on the shelf */ }).finally(() => setPinning(null));
  };

  // ── The gallery ──
  const card = (i: ViewItem, index: number) => (
    <a key={i.path}
       className={"vg-card" + (index === sel ? " kbd" : "") + (i.kind !== "found" && isFresh(i) ? " fresh" : "") + (i.kind === "found" ? " found" : "")}
       href={hrefFor(i)} target="_blank" rel="noopener"
       onClick={(e) => onCardClick(e, i)}
       onMouseEnter={() => setSel(index)}
       title={i.where || i.file || i.title || i.name}>
      <span className={"vg-thumb" + (isImage(i.name) && i.kind !== "server" ? " image" : ` doc ${filterOf(i)}`)}>
        {isImage(i.name) && i.kind !== "server"
          // A small server-made thumbnail: the plots scannable at a glance
          // without pulling every full image through the tunnel.
          ? <img className="views-thumb" src={thumbSrc(i)} loading="lazy" decoding="async" alt="" />
          : (<>
              <span className="views-kind" aria-hidden="true">{kindTag(i)}</span>
              <span className="vg-doc-title" aria-hidden="true">{i.title || i.name}</span>
              <span className="vg-doc-rule" aria-hidden="true" />
            </>)}
        {i.kind !== "found" && isFresh(i) && <span className="views-dot" aria-label={readOf(i) ? "Unread" : "New"} />}
        {readOf(i) === "skimmed" && <span className="views-dot skimmed" aria-label="Skimmed" title="Opened, not read through" />}
        {i.share && <span className="vg-shared" title="Shared with a public link">Shared</span>}
        {threadOf(i) && (
          <span className={"vg-thread" + (threadOf(i)!.unread ? " new" : "")}>
            {threadOf(i)!.unread ? "New answer" : threadOf(i)!.waiting ? "Replied" : `${threadOf(i)!.n} messages`}
          </span>
        )}
      </span>
      <span className="vg-caption">
        <span className="views-title">{i.title || i.name}</span>
        {sessionOf(i) ? (
          <span className="views-meta">
            <span className="vg-session" role="link" title={`Open ${label(i.session)}`}
                  onClick={(e) => openSessionOf(e, i)}>{label(i.session)}</span>
            {agentOf(i) && <span className="vg-agent">{` · ${agentOf(i)}`}</span>}
            {i.kind === "server" ? " · live server" : ` · ${relativeTime((i.mtime || 0) * 1000, now)}`}
          </span>
        ) : <span className="views-meta">{metaOf(i)}</span>}
      </span>
    </a>
  );

  let index = 0;
  const shelfHas = (found?.length || 0) > 0;
  const gallery = (
    <div className="vg-scroll">
      {failed ? (
        <p className="views-empty">Couldn't reach the view index.</p>
      ) : !items ? (
        <p className="views-empty">Loading…</p>
      ) : (
        <div ref={gridRef}>
          {scoped.length === 0 ? (
            shelfHas ? (
              <p className="views-empty">Nothing published by this session yet.</p>
            ) : (
              <div className="views-empty views-empty-page">
                <p>Nothing published yet{effectiveScope ? " by this session" : ""}. Agents
                hand over results a terminal can't draw — plots, PDFs, rendered
                write-ups, live dev servers — and they land here, by day.</p>
                <pre className="views-empty-cmds">{"hop view --title \"ROC curve\" plot.png\nhop port 5173"}</pre>
              </div>
            )
          ) : shown.length === 0 && foundShown.length === 0 ? (
            <p className="views-empty">Nothing here matches{query ? ` “${query.trim()}”` : ""}.</p>
          ) : days.map((d) => (
            <section key={d.day} className="vg-day">
              <h4 className="vg-day-head">{d.day}<span className="vg-day-count">{d.rows.length}</span></h4>
              <div className="vg-grid">{d.rows.map((r) => card(r, index++))}</div>
            </section>
          ))}
          {foundShown.length > 0 && (
            // Not published: files the agent wrote or named, read where they
            // are. Quiet — no "new" dots, no badge — and one click from a view.
            <section className="vg-day vg-shelf" aria-label="Files from this session">
              <h4 className="vg-day-head">Files from this session<span className="vg-day-count">{foundShown.length}</span></h4>
              <p className="vg-shelf-note">Written or named by the agent, not published. Pin one to keep it in Views.</p>
              <div className="vg-grid">{foundShown.map((r) => card(r, index++))}</div>
            </section>
          )}
        </div>
      )}
    </div>
  );

  // ── The reader ──
  const linkFile = (() => {
    if (!open || open.kind !== "link") return "";
    try { return new URL(open.target || "").searchParams.get("file") || ""; } catch { return ""; }
  })();
  // Media gets native elements (an iframed raw image sits tiny in a corner;
  // native <video> gives real controls); a PDF, hop's own reader (zoom,
  // pinch, selectable text — the iframed browser viewer can't zoom in the
  // Mac app and shows one still page on a phone). Documents are iframes — sandboxed
  // only for LIVE servers; our own files skip the sandbox, which would
  // disable the browser's PDF viewer. Images, documents and PDFs all zoom
  // (ZoomImage, ZoomFrame, PdfReader); a live Nebula keeps its own. A Nebula notebook reads here,
  // read-only (hop's saved copy, refreshed from Nebula when it answers);
  // running it is the bar's one click into Nebula.
  // Running it: the live Nebula, in place, through hop's relay — when the
  // link names a Nebula this machine reaches on localhost (else a new tab).
  const liveSrc = open && open.kind === "link" && open.app === "nebula" ? nebulaRelayUrl(open.target) : null;
  const isLive = !!open && liveNotebook === open.path && !!liveSrc;
  const page = open && (
    open.kind === "link" && open.app === "nebula" ? (
      <div className={"views-notebook" + (isLive ? " live" : "")}>
        <div className="views-notebook-bar">
          <span className="views-notebook-tag">{isLive ? "Live · Nebula" : "Read-only"}</span>
          {linkFile && <code className="views-link-path" title={linkFile}>{linkFile}</code>}
          {isLive ? (
            <button type="button" className="views-notebook-back" onClick={() => setLiveNotebook(null)} title="Back to hop's read-only copy">Read-only</button>
          ) : liveSrc ? (
            <button type="button" className="views-notebook-open" onClick={() => setLiveNotebook(open.path)} title="Run it here, in Nebula">Open in Nebula</button>
          ) : null}
          <a className={liveSrc ? "views-notebook-out" : "views-notebook-open"} href={liveSrc || open.target} target="_blank" rel="noopener"
             title="Nebula in its own tab">{liveSrc ? "↗" : "Open in Nebula ↗"}</a>
        </div>
        {isLive
          ? <iframe className="views-frame" key={"live:" + open.path + ":" + reloadN} src={liveSrc!} title={`${open.title || open.name} — Nebula`} allow="clipboard-read; clipboard-write" />
          : <ZoomFrame key={open.path} src={open.path.replace(/\/inline$/, "/notebook")} title={open.title || open.name} commandRef={zoomCmdRef} />}
      </div>
    ) : open.kind === "link" ? (
      <div className="views-link-card">
        <div className="views-link-app">{open.app === "nebula" ? "Nebula notebook" : "Link"}</div>
        <div className="views-link-title">{open.title || open.name}</div>
        {linkFile && <code className="views-link-path">{linkFile}</code>}
        <a className="views-link-open" href={open.target} target="_blank" rel="noopener">
          Open in {open.app === "nebula" ? "Nebula" : inMacApp() ? "your browser" : "a new tab"} ↗
        </a>
        <div className="views-link-host">{(() => { try { return new URL(open.target || "").host; } catch { return ""; } })()}</div>
      </div>
    ) : open.kind !== "server" && isImage(open.name) ? (
      <ZoomImage key={open.path + ":" + reloadN} src={open.path} alt={open.title || open.name} commandRef={zoomCmdRef} />
    ) : open.kind !== "server" && isVideo(open.name) ? (
      <div className="views-media"><video src={open.path} controls autoPlay={false} /></div>
    ) : open.kind !== "server" && isAudio(open.name) ? (
      <div className="views-media audio"><audio src={open.path} controls /></div>
    ) : open.kind !== "server" && isPdf(open.name) && pdfFallback !== open.path ? (
      <PdfReader key={open.path + ":" + reloadN} src={open.path} title={open.title || open.name} onFail={() => setPdfFallback(open.path)} commandRef={zoomCmdRef} />
    ) : (
      // A live server is an app: it starts at 100% and keeps its own bare keys.
      <ZoomFrame
        key={open.path + ":" + reloadN}
        src={previewSrc(open)}
        title={open.title || open.name}
        sandbox={open.kind === "server"
          ? "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals"
          : undefined}
        remember={open.kind !== "server"}
        bareKeys={open.kind !== "server"}
        nav={open.kind === "server" ? "always" : "auto"}
        commandRef={zoomCmdRef}
      />
    )
  );

  const reader = open && (
    <div className="vg-reader">
      <div className="views-nav">
        <button type="button" className="views-act vg-back" onClick={direct ? onClose : backToGallery}
                aria-label={direct ? "Close" : "Back to all views"} title={direct ? "Close (Esc)" : "All views (Esc)"}>
          {direct ? "×" : "←"}
        </button>
        <span className="views-nav-title" title={open.file || open.title || open.name}>
          {open.title || open.name}
          {open.kind !== "found" && (
            <span className="views-nav-from" aria-label="Sent by">
              From <b>{label(open.session)}</b>{agentOf(open) && ` · ${agentOf(open)}`}
            </span>
          )}
          <span className="views-nav-meta">{(open.kind === "found" ? [metaOf(open), open.where, formatBytes(open.bytes)]
            : [open.kind === "server" ? "live server" : relativeTime((open.mtime || 0) * 1000, now), formatBytes(open.bytes)]).filter(Boolean).join(" · ")}</span>
        </span>
        <span className="views-head-spacer" />
        <button type="button" className="views-act" aria-label="Previous view" title="Previous (←)"
                disabled={at <= 0} onClick={() => step(-1)}>‹</button>
        <span className="views-nav-pos">{at < 0 ? "–" : at + 1} / {navList.length}</span>
        <button type="button" className="views-act" aria-label="Next view" title="Next (→)"
                disabled={at < 0 || at >= navList.length - 1} onClick={() => step(1)}>›</button>
        <span className="views-nav-acts">
          {sessionOf(open) && (
            <button type="button" className="views-act vg-reader-session" title={`Open ${label(open.session)}`}
                    aria-label={`Open session ${label(open.session)}`} onClick={(e) => openSessionOf(e, open)}>
              {label(open.session)} →
            </button>
          )}
          {sideToggle}
          {open.kind !== "server" && open.kind !== "link" && (
            <button type="button" className="views-act" title="Download" aria-label={`Download ${open.name}`}
                    onClick={() => triggerDownload(open)}>⤓</button>
          )}
          <button type="button" className="views-act" title="Reload this view" aria-label="Reload"
                  onClick={() => setReloadN((n) => n + 1)}>↻</button>
          <button type="button" className="views-act" title={`Open in a ${newPlace()}`} aria-label={`Open in a ${newPlace()}`}
                  onClick={() => window.open(hrefFor(open), "_blank", "noopener")}>↗</button>
          {open.kind !== "server" && open.kind !== "link" && isImage(open.name) && (
            <button type="button" className="views-act views-copy-img"
                    title="Copy the image itself (⌘C), to paste into Google Docs, Slides, Keynote…"
                    aria-label="Copy image" onClick={() => copyImage(open)}>
              {copied === "img:" + open.path ? "✓ Copied" : copied === "img-failed:" + open.path ? "Copy failed" : "Copy image"}
            </button>
          )}
          <button type="button" className="views-act" title={copied === open.path ? "Copied" : "Copy link"} aria-label="Copy link"
                  onClick={() => copyLink(open)}>{copied === open.path ? "✓" : "⧉"}</button>
          {open.kind === "found" && (
            <button type="button" className="views-act views-pin" disabled={pinning === open.id}
                    title="Pin as a view: keep it in this session's Views" aria-label="Pin as a view"
                    onClick={() => pinFound(open)}>{pinning === open.id ? "…" : "Pin"}</button>
          )}
          {open.kind !== "found" && (
            <button type="button" className="views-act views-mark" onClick={() => markRead(open, readOf(open) === "likely_read" ? "unread" : "read")}
                    title={readOf(open) === "likely_read" ? "Keep it among the unread, to come back to" : "Done with this one"}>
              {readOf(open) === "likely_read" ? "Mark unread" : "Mark read"}
            </button>
          )}
          {open.kind !== "server" && open.kind !== "found" && open.kind !== "link" && (
            <button type="button" className={"views-act views-share" + (open.share ? " on" : "")}
                    aria-expanded={sharePanel === open.path}
                    title={open.share ? "Shared with a public link" : "Share with a public link"}
                    onClick={() => { setShareError(null); setSharePanel((p) => (p === open.path ? null : open.path)); }}>
              {open.share ? "Shared" : "Share"}
            </button>
          )}
          {open.kind !== "server" && open.kind !== "found" && (
            <button type="button" className={"views-act danger" + (armedDelete === open.path ? " armed" : "")}
                    title={armedDelete === open.path ? "Click again to delete" : "Delete"}
                    aria-label={armedDelete === open.path ? "Click again to delete" : "Delete"}
                    onMouseLeave={() => setArmedDelete((a) => (a === open.path ? null : a))}
                    onClick={() => deleteItem(open)}>
              {armedDelete === open.path ? "sure?" : "🗑"}
            </button>
          )}
        </span>
      </div>
      {sharePanel === open.path && open.kind !== "found" && (
        <div className="views-sharebar" role="region" aria-label="Public link">
          {open.share ? (<>
            <input className="views-share-url" readOnly value={shareUrlOf(open) || ""} aria-label="Public link"
                   onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="views-share-btn" onClick={() => copyShare(shareUrlOf(open) || "")}>
              {copied === shareUrlOf(open) ? "Copied" : "Copy"}
            </button>
            <button type="button" className="views-share-btn quiet" disabled={sharing} onClick={() => setShare(open, false)}>
              Stop sharing
            </button>
            <span className="views-share-note">Anyone with this link can open this view without signing in, while hop is running.</span>
          </>) : (<>
            <span className="views-share-note">A public link opens this view for anyone who has it, without signing in, while hop is running. You can stop sharing at any time.</span>
            <button type="button" className="views-share-btn primary" disabled={sharing} onClick={() => setShare(open, true)}>
              {sharing ? "Creating…" : "Create public link"}
            </button>
          </>)}
          {shareError && <span className="views-share-error" role="alert">{shareError}</span>}
        </div>
      )}
      <div className="views-preview" ref={previewRef}>{page}</div>
      {navList.length > 1 && (
        // The neighbours, in the order ← → walks: where you are in the set.
        <div className="vg-strip" role="list" aria-label="Other views">
          {navList.map((r) => (
            <button key={r.path} type="button" role="listitem"
                    className={"vg-strip-item" + (r.path === open.path ? " on" : "")}
                    ref={r.path === open.path ? (el) => el?.scrollIntoView?.({ block: "nearest", inline: "center" }) : undefined}
                    title={r.title || r.name} onClick={() => setOpen(r)}>
              {isImage(r.name) && r.kind !== "server"
                ? <img src={thumbSrc(r)} loading="lazy" decoding="async" alt="" />
                : <span className="views-kind">{kindTag(r)}</span>}
            </button>
          ))}
        </div>
      )}
      {open.kind !== "found" && (
        <ViewReply key={open.path} session={open.session} name={open.name} to={label(open.session)}
                   proposal={proposal} reloadKey={sentFromPage}
                   onCount={(c) => setThreads((cur) => ({ ...cur, [`${open.session}/${open.name}`]: c }))} />
      )}
    </div>
  );

  return (
    <>
      {/* Page and side have no backdrop: the sidebar, the terminal beside
          them stay live. */}
      {!asPage && !asSide && <div className="views-backdrop" onClick={onClose} />}
      <div className={"views-panel gallery reading" + (asPage ? " page" : "") + (asPage && inSession ? " in-session" : "") + (asSide ? " side" : "") + (open ? " is-reading" : "")}
           role="dialog" aria-label="Published views"
           ref={panelRef} tabIndex={-1}>
        {asSide && onResizeSide && <SideHandle label="Resize Views" onResize={onResizeSide} />}
        {open ? reader : (<>
          <div className="views-head">
            <span className="views-badge">Views</span>
            <span className="vg-count">{scoped.length}</span>
            {session && asPage && onClearSession && !inSession && (
              // The sidebar's selection, shown here; × lets it go.
              <span className="views-scope-chip">
                <span className="views-scope-chip-name">{label(resolvedSession || session)}</span>
                <button type="button" aria-label="Show every session's results" title="Every session's results"
                        onClick={onClearSession}>×</button>
              </span>
            )}
            {session && !(asPage && onClearSession) && (
              // A session's own results, or the fleet's — one click either way.
              <span className="views-scope-toggle" role="tablist">
                <button type="button" role="tab" aria-selected={!showAll}
                        className={showAll ? "" : "on"} onClick={() => setShowAll(false)}>{label(resolvedSession || session)}</button>
                <button type="button" role="tab" aria-selected={showAll}
                        className={showAll ? "on" : ""} onClick={() => setShowAll(true)}>all</button>
              </span>
            )}
            {session && !showAll && asPage && onOpenSession && resolvedSession && !inSession && (
              <button type="button" className="vg-open-session" onClick={() => onOpenSession(resolvedSession)}
                      title="Open this session">
                Open session →
              </button>
            )}
            <span className="views-head-spacer" />
            {sideToggle}
            {(items?.some((i) => i.kind !== "server") ?? false) && (
              <button type="button"
                      className={"views-act danger views-clear" + (armedClear ? " armed" : "")}
                      title="Free the space hop's published copies use — source files are never touched"
                      onMouseLeave={() => setArmedClear(false)}
                      onClick={clearScope}>
                {armedClear ? "release the copies?" : "clear"}
              </button>
            )}
            <button type="button" className="views-close" aria-label="Close views" onClick={onClose}>×</button>
          </div>
          {(scoped.length > 0 || shelfHas) && (
            <div className="vg-bar">
              <div className="vg-filters" role="tablist" aria-label="Kind">
                {FILTERS.filter(([f]) => f === "all" || f === filter || counts[f] > 0).map(([f, name]) => (
                  <button key={f} type="button" role="tab" aria-selected={filter === f}
                          className={filter === f ? "on" : ""} onClick={() => refilter(f)}>
                    {name}<span className="vg-filter-n">{counts[f]}</span>
                  </button>
                ))}
              </div>
              <input ref={searchRef} className="vg-search" type="search" placeholder="Search views  /"
                     value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search views" />
            </div>
          )}
          {gallery}
        </>)}
      </div>
    </>
  );
};
