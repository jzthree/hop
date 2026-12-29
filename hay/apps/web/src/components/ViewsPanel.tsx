import React, { memo, MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import type { OpenView } from "../utils/viewLinks";

// Views: the results an agent hands a human that a terminal cannot draw — a
// plot, a PDF, a rendered write-up, a live dev server.
//
// One reader in every placement. When there is room, keep the index
// beside the document. With less room (or Grid chosen), back returns to
// the gallery. A direct link has no gallery to go back to. The counter
// opens the same strip of nearby views wherever the reader is shown.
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
  onOpenView?: OpenView;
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

const safeTarget = (raw?: string): string | null => {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^\/(?!\/)/.test(s)) return s;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
};

const hrefFor = (item: ViewItem) =>
  (item.kind === "server" || item.kind === "link") && safeTarget(item.target) ? safeTarget(item.target)! : item.path;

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

// A list as asked for again: what did not change keeps its object, and all of
// it unchanged keeps the list, so nothing is drawn again for no news.
export const reconcileViews = (cur: ViewItem[] | null, next: ViewItem[]): ViewItem[] => {
  if (!cur) return next;
  const was = new Map(cur.map((i) => [i.path, i]));
  const same = (a: ViewItem, b: ViewItem) => {
    const ka = Object.keys(a) as (keyof ViewItem)[];
    return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
  };
  const out = next.map((n) => { const w = was.get(n.path); return w && same(w, n) ? w : n; });
  return out.length === cur.length && out.every((i, at) => i === cur[at]) ? cur : out;
};

// Thousands of results: the cards near the screen are drawn, more as the
// list is scrolled (2026-12-28: 3,334 cards took 0.35 s for every one the
// pointer crossed).
const DRAW = 120;
const DRAW_AHEAD_PX = 1500;
// Room for the list beside the view being read.
const SPLIT_MIN_PX = 800;
const LAYOUT_KEY = "hop_views_layout";
type Layout = "read" | "grid";
const loadLayout = (): Layout => { try { return localStorage.getItem(LAYOUT_KEY) === "grid" ? "grid" : "read"; } catch { return "read"; } };

type TileActs = { click: (e: MouseEvent, i: ViewItem) => void; hover: (index: number) => void; session: (e: MouseEvent, i: ViewItem) => void };
type TileProps = {
  i: ViewItem; index: number; on: boolean; fresh: boolean; read?: ReadState;
  thread: string | null; threadNew: boolean;
  /** The session it leads to, by name; null: `meta` says it all. */
  from: string | null; agent: string | null; when: string; meta: string;
  acts: TileActs;
};
// Each draws again only when what it says changes: `acts` never does.
const ViewCard = memo(({ i, index, on, fresh, read, thread, threadNew, from, agent, when, meta, acts }: TileProps) => (
  <a className={"vg-card" + (on ? " kbd" : "") + (fresh ? " fresh" : "") + (i.kind === "found" ? " found" : "")}
     href={hrefFor(i)} target="_blank" rel="noopener"
     onClick={(e) => acts.click(e, i)}
     onMouseEnter={() => acts.hover(index)}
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
      {fresh && <span className="views-dot" aria-label={read ? "Unread" : "New"} />}
      {read === "skimmed" && <span className="views-dot skimmed" aria-label="Skimmed" title="Opened, not read through" />}
      {i.share && <span className="vg-shared" title="Shared with a public link">Shared</span>}
      {thread && <span className={"vg-thread" + (threadNew ? " new" : "")}>{thread}</span>}
    </span>
    <span className="vg-caption">
      <span className="views-title">{i.title || i.name}</span>
      {from !== null ? (
        <span className="views-meta">
          <span className="vg-session" role="link" title={`Open ${from}`} onClick={(e) => acts.session(e, i)}>{from}</span>
          {agent && <span className="vg-agent">{` · ${agent}`}</span>}
          {i.kind === "server" ? " · live server" : ` · ${when}`}
        </span>
      ) : <span className="views-meta">{meta}</span>}
    </span>
  </a>
));
// The same result as a line of the list beside the reader.
const ViewRow = memo(({ i, index, on, fresh, read, thread, threadNew, meta, acts }: TileProps) => (
  <a className={"vg-row" + (on ? " on" : "") + (fresh ? " fresh" : "")} href={hrefFor(i)} target="_blank" rel="noopener"
     aria-current={on ? "true" : undefined} data-index={index} onClick={(e) => acts.click(e, i)} title={i.title || i.name}>
    <span className="vg-row-thumb" aria-hidden="true">
      {isImage(i.name) && i.kind !== "server"
        ? <img src={thumbSrc(i)} loading="lazy" decoding="async" alt="" />
        : <span className="views-kind">{kindTag(i)}</span>}
    </span>
    <span className="vg-row-text">
      <span className="views-title">{i.title || i.name}</span>
      <span className="views-meta">{thread && <b className={threadNew ? "new" : ""}>{thread} · </b>}{meta}</span>
    </span>
    {fresh ? <span className="views-dot" aria-label={read ? "Unread" : "New"} />
      : read === "skimmed" ? <span className="views-dot skimmed" aria-label="Skimmed" title="Opened, not read through" /> : null}
  </a>
));

export const ViewsPanel = ({ session, item, found: foundId, sessions = [], placement, onOpenView, onOpenSession, onClearSession, inSession = false, onToggleSide, onResizeSide, onClose }: Props) => {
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
  // The keyboard moved it (or the reader came back to it): brought on screen.
  // Under the pointer it already is.
  const selByKey = useRef(false);
  // How far down the list is drawn.
  const [drawn, setDrawn] = useState(DRAW);
  // The available width, independent of which tab opened the reader.
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const setLayout = (l: Layout) => { setLayoutState(l); setOpen(null); setDirect(false); try { localStorage.setItem(LAYOUT_KEY, l); } catch { /* this time only */ } };
  const [wide, setWide] = useState(false);
  const [popover, setPopover] = useState<"actions" | "nearby" | null>(null);
  const actionsRef = useRef<HTMLButtonElement>(null);
  const nearbyRef = useRef<HTMLButtonElement>(null);
  const galleryTop = useRef(0);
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
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const now = Date.now();

  // The scope arrives as whatever identifier the opener had (a display name
  // from the URL, an internalName from the wall); the manifest keys by
  // internalName, so resolve through the sessions list.
  const resolvedSession = useMemo(() => {
    if (!session) return undefined;
    // An older link can name a file actually published under the display
    // name. Resolving that name to today's session would hide the file.
    if (item && items?.some((i) => i.session === session && i.name === item)) return session;
    const lc = session.toLowerCase();
    const hit = sessions.find((s) =>
      (s.internalName || "").toLowerCase() === lc
      || (s.name || "").toLowerCase() === lc
      || (s.displayName || "").toLowerCase() === lc);
    return hit?.internalName || session;
  }, [session, sessions, item, items]);
  const split = wide && layout === "read";
  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const measure = () => setWide(el.clientWidth >= SPLIT_MIN_PX);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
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

  // Looked up for every result: by map, and kept while the names stay.
  const namesKey = sessions.map((s) => `${s.internalName || ""}\t${s.name || ""}\t${s.displayName || ""}`).join("\n");
  const names = useMemo(() => {
    const byId = new Map<string, string>(), key = new Map<string, string>();
    for (const s of sessions) {
      const id = (s.internalName || s.name || "").toLowerCase();
      if (!byId.has(id)) byId.set(id, s.displayName || s.name);
      for (const n of [s.internalName, s.name, s.displayName]) if (n && !key.has(n.toLowerCase())) key.set(n.toLowerCase(), s.internalName || s.name);
    }
    return { byId, key };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namesKey]);
  const label = (internalName: string) => names.byId.get(String(internalName).toLowerCase()) ?? (senders[internalName]?.name || internalName);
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
  // A link within a document and a click in the index use the same
  // selection. Leave this panel only for a link outside the loaded index.
  const followView: OpenView = (s, n) => {
    const hit = items?.find((i) => i.session === s && i.name === n);
    if (hit) setOpen(hit);
    else (onOpenView || (window as { __hopOpenView?: OpenLinkedView }).__hopOpenView)?.(s, n);
  };
  useViewBridge(open && (!open.kind || open.kind === "file") ? open : null, previewRef, {
    open: followView,
    propose: setProposal, sent: () => setSentFromPage((n) => n + 1) });
  const markRead = (i: ViewItem, state: "read" | "unread") => void postRead(i, { state }).then((s) => { if (s) setReadOf(i, s); });
  // The conversations on views (see ViewReply), for their cards.
  const [threads, setThreads] = useState<Record<string, ThreadCount>>({});
  const threadOf = (i: ViewItem) => (i.kind === "found" ? undefined : threads[`${i.session}/${i.name}`]);
  const agentOf = (i: ViewItem): string | null => {
    const a = senders[i.session]?.agent;
    return a ? AGENT_NAME[a] || a : null;
  };

  const revRef = useRef<string | null>(null);
  const loadViews = () => fetch("/api/views", { cache: "no-store", credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((d: { items?: ViewItem[]; shareBase?: string; senders?: Record<string, { name?: string; agent?: string | null }>; threads?: Record<string, ThreadCount>; reads?: Record<string, ReadState>; rev?: string }) => {
      revRef.current = d?.rev ?? null;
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

  // What is published while this is open joins the list, and an answer to a
  // reply marks its view: asked of a few bytes, the list only when it moved.
  const loadedOnce = !!items;
  useEffect(() => {
    if (!loadedOnce) return;
    let busy = false, gone = false;
    const look = async () => {
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const d = await fetch("/api/views/rev", { cache: "no-store", credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)) as { rev?: string; threads?: Record<string, ThreadCount> } | null;
        if (gone || !d || typeof d.rev !== "string") return;
        if (d.threads) setThreads((cur) => (JSON.stringify(cur) === JSON.stringify(d.threads) ? cur : d.threads!));
        if (d.rev !== revRef.current) { const list = await loadViews(); if (!gone) setItems((cur) => reconcileViews(cur, list)); }
      } catch { /* next time */ } finally { busy = false; }
    };
    const t = window.setInterval(() => void look(), 5000);
    return () => { gone = true; window.clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedOnce]);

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
  const refilter = (f: ViewFilter) => { keepUnread.current.clear(); if (split && f !== filter) setOpen(null); setFilter(f); if (f === filter) setReads((r) => ({ ...r })); };
  const matches = (i: ViewItem) => {
    const q = query.trim().toLowerCase();
    return (filter === "all" || (filter === "unread" ? readOf(i) === "unread" || i.path === open?.path || keepUnread.current.has(i.path) : filterOf(i) === filter))
      && (!q || (i.title || "").toLowerCase().includes(q) || i.name.toLowerCase().includes(q)
        || (i.file || "").toLowerCase().includes(q) || label(i.session).toLowerCase().includes(q));
  };
  const shown = useMemo(() => scoped.filter(matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scoped, filter, query, names, senders, reads, open]);
  if (filter === "unread") for (const i of shown) keepUnread.current.add(i.path);
  const foundShown = useMemo(() => (found || []).filter(matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [found, filter, query, names]);
  // What the keyboard and ‹ › walk: the published, then the shelf.
  const navList = useMemo(() => [...shown, ...foundShown], [shown, foundShown]);

  const days = useMemo(() => {
    const out: Array<{ day: string; rows: ViewItem[] }> = [];
    const heads = new Map<string, string>(); // a date is worded once
    for (const i of shown) {
      const on = new Date((i.mtime || 0) * 1000), date = `${on.getFullYear()}-${on.getMonth()}-${on.getDate()}`;
      let day = heads.get(date);
      if (day === undefined) heads.set(date, day = dayLabel(i.mtime || 0, now));
      const last = out[out.length - 1];
      if (last && last.day === day) last.rows.push(i);
      else out.push({ day, rows: [i] });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  useEffect(() => {
    galleryTop.current = 0;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setSel(0);
    setDrawn(DRAW);
  }, [filter, query, effectiveScope, layout]);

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
    const now = pool?.find((r) => r.path === open.path);
    // Beside the list, the one that takes its place there.
    if (pool && !now) setOpen(split ? navList[Math.min(lastAt.current, navList.length - 1)] || null : null);
    else if (now && now !== open) setOpen(now);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, found, open]);
  // Beside the list there is always a view on show: the newest, unless one was asked for.
  useEffect(() => {
    if (foundId && !found) return; // the file asked for is still on its way
    if (split && !open && navList.length) setOpen((cur) => cur || navList[0]);
  }, [split, open, navList, foundId, found]);

  const at = useMemo(() => (open ? navList.findIndex((r) => r.path === open.path) : -1), [navList, open]);
  const lastAt = useRef(0);
  if (at >= 0) lastAt.current = at;
  const step = (dir: 1 | -1) => {
    if (!navList.length) return;
    const next = at < 0 ? 0 : Math.min(navList.length - 1, Math.max(0, at + dir));
    setOpen(navList[next]);
  };
  const backToGallery = () => {
    selByKey.current = true;
    if (open) setSel(Math.max(0, navList.findIndex((r) => r.path === open.path)));
    setOpen(null);
    setDirect(false);
    panelRef.current?.focus({ preventScroll: true });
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
      if (popover && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setPopover(null);
        (popover === "actions" ? actionsRef : nearbyRef).current?.focus({ preventScroll: true });
        return;
      }
      // Dismiss a conversation before stepping out of its view.
      if (event.key === "Escape" && panelRef.current?.querySelector(".views-reply-box")) {
        event.preventDefault();
        event.stopPropagation();
        panelRef.current.querySelector<HTMLButtonElement>(".views-reply-close")?.click();
        return;
      }
      if (typing?.closest(".views-reply-box")) return;
      if (sharePanel) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setSharePanel(null);
          actionsRef.current?.focus({ preventScroll: true });
          return;
        }
        if (typing?.closest(".views-sharebar")) return;
      }
      const inSearch = document.activeElement === searchRef.current;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (inSearch && query) { setQuery(""); return; }
        if (open && !direct && !split) { backToGallery(); return; }
        onClose();
        return;
      }
      if (open) {
        if (split && event.key === "/" && !typingIn(document.activeElement)) { event.preventDefault(); searchRef.current?.focus(); return; }
        // ← → edit the search; ↑ ↓ go through what it found.
        if (inSearch && (event.key === "ArrowLeft" || event.key === "ArrowRight")) return;
        if (inSearch && event.key === "Enter") { event.preventDefault(); if (at < 0) step(1); searchRef.current?.blur(); return; }
        // ⌘C / Ctrl-C on an open image with nothing selected: the picture.
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "c"
            && open.kind !== "server" && open.kind !== "link" && isImage(open.name)
            && !typingIn(typing) && !window.getSelection()?.toString()) {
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
        selByKey.current = true;
        setSel((i) => Math.max(0, Math.min(navList.length - 1, i + delta)));
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const pick = navList[Math.min(sel, navList.length - 1)];
        if (pick) {
          galleryTop.current = scrollRef.current?.scrollTop ?? 0;
          setOpen(pick);
          setDirect(false);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, open, navList, direct, query, sel, asSide, split, popover, sharePanel]);

  // Scroll the index itself, never the page or a parent terminal. Leave a
  // clicked row where it is, even if the first or last line is clipped.
  const openPath = open?.path;
  const clickedRow = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!split && !selByKey.current) return;
    if (!split && selByKey.current && galleryTop.current) el.scrollTop = galleryTop.current;
    selByKey.current = false;
    const clicked = clickedRow.current;
    clickedRow.current = null;
    if (split && clicked && clicked === openPath) return;
    const row = split ? el.querySelector(".vg-row.on") : el.querySelectorAll(".vg-card")[sel];
    if (!row) return;
    const box = el.getBoundingClientRect(), r = row.getBoundingClientRect();
    if (r.top < box.top) el.scrollTop += r.top - box.top;
    else if (r.bottom > box.bottom) el.scrollTop += r.bottom - box.bottom;
  }, [sel, openPath, split]);

  useLayoutEffect(() => {
    setPopover(null);
    setArmedDelete(null);
    setSharePanel(null);
  }, [openPath]);
  useEffect(() => {
    if (!popover) { setArmedDelete(null); return; }
    const outside = (e: Event) => {
      if (!(e.target instanceof Element && e.target.closest(".views-popover"))) setPopover(null);
    };
    const close = () => setPopover(null);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", close);
    };
  }, [popover]);
  useLayoutEffect(() => {
    if (popover !== "nearby") return;
    const current = panelRef.current?.querySelector<HTMLElement>(".vg-strip-item.on");
    const strip = current?.parentElement;
    if (strip && current) strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
  }, [popover]);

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
    if (split) clickedRow.current = i.path;
    else galleryTop.current = scrollRef.current?.scrollTop ?? 0;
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
    const lc = String(i.session).toLowerCase();
    if (inSession && resolvedSession && resolvedSession.toLowerCase() === lc) return null;
    return names.key.get(lc) || null;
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
  const actsRef = useRef<TileActs>(null!);
  actsRef.current = { click: onCardClick, hover: (n) => setSel(n), session: openSessionOf };
  const [acts] = useState<TileActs>(() => ({ click: (e, i) => actsRef.current.click(e, i), hover: (n) => actsRef.current.hover(n), session: (e, i) => actsRef.current.session(e, i) }));
  const tile = (i: ViewItem, index: number): TileProps => {
    const t = threadOf(i);
    const leads = !split && !!sessionOf(i);
    return {
      i, index, on: split ? i.path === open?.path : index === sel, fresh: i.kind !== "found" && isFresh(i), read: readOf(i),
      thread: t ? (t.unread ? "New answer" : t.waiting ? "Replied" : `${t.n} messages`) : null, threadNew: !!t?.unread,
      from: leads ? label(i.session) : null, agent: leads ? agentOf(i) : null,
      when: leads ? relativeTime((i.mtime || 0) * 1000, now) : "", meta: leads ? "" : metaOf(i), acts
    };
  };
  const card = (i: ViewItem, index: number) => (split ? <ViewRow key={i.path} {...tile(i, index)} /> : <ViewCard key={i.path} {...tile(i, index)} />);
  // Drawn: as far as was scrolled, and always past the keyboard's place.
  const upTo = Math.max(drawn, (split ? at : sel) + 60);
  const drawMore = () => {
    const el = scrollRef.current;
    if (el?.clientHeight && upTo < navList.length && el.scrollHeight - el.scrollTop - el.clientHeight < DRAW_AHEAD_PX) setDrawn(upTo + DRAW);
  };
  useEffect(drawMore);
  const drawnDays: typeof days = [];
  for (let left = upTo, d = 0; left > 0 && d < days.length; d++) {
    drawnDays.push(left >= days[d].rows.length ? days[d] : { ...days[d], rows: days[d].rows.slice(0, left) });
    left -= days[d].rows.length;
  }
  const dayCount = useMemo(() => new Map(days.map((d) => [d.day, d.rows.length])), [days]);
  const foundDrawn = foundShown.slice(0, Math.max(0, upTo - shown.length));

  let index = 0;
  const shelfHas = (found?.length || 0) > 0;
  const gallery = (
    <div className="vg-scroll" ref={scrollRef} onScroll={drawMore}>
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
          ) : drawnDays.map((d) => (
            <section key={d.day} className="vg-day">
              <h4 className="vg-day-head">{d.day}<span className="vg-day-count">{dayCount.get(d.day)}</span></h4>
              <div className={split ? "vg-rows" : "vg-grid"}>{d.rows.map((r) => card(r, index++))}</div>
            </section>
          ))}
          {foundDrawn.length > 0 && (
            // Not published: files the agent wrote or named, read where they
            // are. Quiet — no "new" dots, no badge — and one click from a view.
            <section className="vg-day vg-shelf" aria-label="Files from this session">
              <h4 className="vg-day-head">Files from this session<span className="vg-day-count">{foundShown.length}</span></h4>
              <p className="vg-shelf-note">Written or named by the agent, not published. Pin one to keep it in Views.</p>
              <div className={split ? "vg-rows" : "vg-grid"}>{foundDrawn.map((r) => card(r, index++))}</div>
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
          {(liveSrc || safeTarget(open.target)) && (
            <a className={liveSrc ? "views-notebook-out" : "views-notebook-open"} href={liveSrc || safeTarget(open.target)!} target="_blank" rel="noopener"
               title="Nebula in its own tab">{liveSrc ? "↗" : "Open in Nebula ↗"}</a>
          )}
        </div>
        {isLive
          ? <iframe className="views-frame" key={"live:" + open.path + ":" + reloadN} src={liveSrc!} title={`${open.title || open.name} — Nebula`} allow="clipboard-read; clipboard-write" />
          : <ZoomFrame key={open.path} src={open.path.replace(/\/inline$/, "/notebook")} title={open.title || open.name} commandRef={zoomCmdRef} onOpenView={followView} />}
      </div>
    ) : open.kind === "link" ? (
      <div className="views-link-card">
        <div className="views-link-app">{open.app === "nebula" ? "Nebula notebook" : "Link"}</div>
        <div className="views-link-title">{open.title || open.name}</div>
        {linkFile && <code className="views-link-path">{linkFile}</code>}
        {safeTarget(open.target) && (
          <a className="views-link-open" href={safeTarget(open.target)!} target="_blank" rel="noopener">
            Open in {open.app === "nebula" ? "Nebula" : inMacApp() ? "your browser" : "a new tab"} ↗
          </a>
        )}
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
        onOpenView={followView}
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
        {!split && <button type="button" className="views-act vg-back" onClick={direct ? onClose : backToGallery}
                aria-label={direct ? "Close" : "Back to all views"} title={direct ? "Close (Esc)" : "All views (Esc)"}>
          {direct ? "×" : "←"}
        </button>}
        <div className="views-nav-title" title={open.file || open.title || open.name}>
          <span className="views-nav-name">{open.title || open.name}</span>
          <div className="views-nav-detail">
            {open.kind !== "found" && (
              <span className="views-nav-from" aria-label="Sent by">
                From {sessionOf(open) ? (
                  <button type="button" className="vg-reader-session" title={`Open ${label(open.session)}`}
                          aria-label={`Open session ${label(open.session)}`} onClick={(e) => openSessionOf(e, open)}>
                    {label(open.session)}
                  </button>
                ) : <b>{label(open.session)}</b>}{agentOf(open) && ` · ${agentOf(open)}`}
              </span>
            )}
            <span className="views-nav-meta">{(open.kind === "found" ? [metaOf(open), open.where, formatBytes(open.bytes)]
              : [open.kind === "server" ? "live server" : relativeTime((open.mtime || 0) * 1000, now), formatBytes(open.bytes)]).filter(Boolean).join(" · ")}</span>
          </div>
        </div>
        <div className="views-nav-steps">
          <button type="button" className="views-act" aria-label="Previous view" title="Previous (←)"
                  disabled={at <= 0} onClick={() => step(-1)}>‹</button>
          <div className="views-popover">
            <button ref={nearbyRef} type="button" className="views-nav-pos" aria-expanded={popover === "nearby"}
                    title="Nearby views" disabled={navList.length < 2}
                    onClick={() => setPopover(popover === "nearby" ? null : "nearby")}>
              {at < 0 ? "–" : at + 1} / {navList.length}
            </button>
            {popover === "nearby" && (
              <div className="vg-strip" role="group" aria-label="Other views">
                {navList.slice(Math.max(0, at - 30), Math.max(0, at) + 31).map((r) => (
                  <button key={r.path} type="button" aria-label={r.title || r.name}
                          className={"vg-strip-item" + (r.path === open.path ? " on" : "")}
                          title={r.title || r.name} onClick={() => { setOpen(r); setPopover(null); }}>
                    {isImage(r.name) && r.kind !== "server"
                      ? <img src={thumbSrc(r)} loading="lazy" decoding="async" alt="" />
                      : <span className="views-kind">{kindTag(r)}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button type="button" className="views-act" aria-label="Next view" title="Next (→)"
                  disabled={at >= navList.length - 1} onClick={() => step(1)}>›</button>
        </div>
        {sideToggle}
        <div className="views-popover">
          <button type="button" className="views-act views-more" title="View actions" aria-label="View actions"
                  ref={actionsRef} aria-expanded={popover === "actions"}
                  onClick={() => setPopover(popover === "actions" ? null : "actions")}>•••</button>
          {popover === "actions" && (
            <div className="views-nav-acts" role="group" aria-label="View actions">
              {open.kind !== "server" && open.kind !== "link" && (
                <button type="button" className="views-act" title="Download" aria-label={`Download ${open.name}`}
                        onClick={() => { triggerDownload(open); setPopover(null); }}>Download</button>
              )}
              <button type="button" className="views-act" title="Reload this view" aria-label="Reload"
                      onClick={() => { setReloadN((n) => n + 1); setPopover(null); }}>Reload</button>
              <button type="button" className="views-act" title={`Open in a ${newPlace()}`} aria-label={`Open in a ${newPlace()}`}
                      onClick={() => { window.open(hrefFor(open), "_blank", "noopener"); setPopover(null); }}>Open in a {newPlace()}</button>
              {open.kind !== "server" && open.kind !== "link" && isImage(open.name) && (
                <button type="button" className="views-act views-copy-img"
                        title="Copy the image itself (⌘C), to paste into Google Docs, Slides, Keynote…"
                        aria-label="Copy image" onClick={() => copyImage(open)}>
                  {copied === "img:" + open.path ? "✓ Copied" : copied === "img-failed:" + open.path ? "Copy failed" : "Copy image"}
                </button>
              )}
              <button type="button" className="views-act" title={copied === open.path ? "Copied" : "Copy link"} aria-label="Copy link"
                      onClick={() => copyLink(open)}>{copied === open.path ? "Copied" : "Copy link"}</button>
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
                        onClick={() => { setPopover(null); setShareError(null); setSharePanel((p) => (p === open.path ? null : open.path)); }}>
                  {open.share ? "Shared" : "Share"}
                </button>
              )}
              {open.kind !== "server" && open.kind !== "found" && (
                <button type="button" className={"views-act danger" + (armedDelete === open.path ? " armed" : "")}
                        title={armedDelete === open.path ? "Click again to delete" : "Delete"}
                        aria-label={armedDelete === open.path ? "Click again to delete" : "Delete"}
                        onMouseLeave={() => setArmedDelete((a) => (a === open.path ? null : a))}
                        onClick={() => deleteItem(open)}>
                  {armedDelete === open.path ? "Confirm delete" : "Delete"}
                </button>
              )}
            </div>
          )}
        </div>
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
          <button type="button" className="views-share-btn quiet" aria-label="Close sharing" onClick={() => setSharePanel(null)}>Close</button>
          {shareError && <span className="views-share-error" role="alert">{shareError}</span>}
        </div>
      )}
      <div className="views-surface">
        <div className="views-preview" ref={previewRef}>{page}</div>
        {open.kind !== "found" && (
          <ViewReply key={open.path} session={open.session} name={open.name} to={label(open.session)}
                     proposal={proposal} reloadKey={sentFromPage}
                     onCount={(c) => setThreads((cur) => ({ ...cur, [`${open.session}/${open.name}`]: c }))} />
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Page and side have no backdrop: the sidebar, the terminal beside
          them stay live. */}
      {!asPage && !asSide && <div className="views-backdrop" onClick={onClose} />}
      <div className={"views-panel gallery reading" + (asPage ? " page" : "") + (asPage && inSession ? " in-session" : "") + (asSide ? " side" : "") + (open ? " is-reading" : "") + (split ? " split" : "")}
           role="dialog" aria-label="Published views"
           ref={panelRef} tabIndex={-1}>
        {asSide && onResizeSide && <SideHandle label="Resize Views" onResize={onResizeSide} />}
        {open && !split ? reader : (<div className={split ? "vg-side" : "vg-main"}>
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
            {!split && sideToggle}
            {wide && (
              <button type="button" className="views-act vg-layout" onClick={() => setLayout(split ? "grid" : "read")}
                      title={split ? "Every view as a card" : "Show the list beside the reader"}>
                {split ? "Grid" : "List"}
              </button>
            )}
            {!split && (items?.some((i) => i.kind !== "server") ?? false) && (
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
        </div>)}
        {split && (reader || <div className="vg-reader" />)}
      </div>
    </>
  );
};
