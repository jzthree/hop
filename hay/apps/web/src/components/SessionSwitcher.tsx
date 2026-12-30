import { SessionOwners } from "./SessionOwners";
import { PartnerPreview } from "./PartnerLook";
import { partnerSessionMenuItems } from "./sessionMenu";
import { partnerNote, readPartnerKey, sessionsForOwner, useOwnerFilter, type OwnerFilter, type Partner } from "../utils/partnerRoster";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from "react";
import { createPortal } from "react-dom";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { keepAltScreenHeight } from "hay-shared";
import { enableMathHover } from "../utils/mathLinkProvider";
import { getMathTip } from "../utils/mathTooltip";
import { claimOnTileFocus, sizeIsForeign } from "../utils/sizeClaim";
import { openTerminalLink } from "../utils/viewLinks";
import { cardPhase, phaseLabel, phaseTitle } from "../utils/agentPhase";
import { installDragSelect } from "../utils/dragSelect";
import { enableViewBlocks } from "../utils/viewBlocks";
import { installTerminalLinks, terminalUrlAtPoint } from "../utils/terminalLinks";
import { codexDraftSelection, installTerminalCopy } from "../utils/terminalCopy";
import { attachScrollFlywheel, batchWheelInput } from "../utils/scrollFlywheel";
import { ContextMenu, menuIsOpen, type MenuRequest } from "./ContextMenu";
import * as actions from "../utils/sessionActions";
import { CwdField } from "./CwdField";
import { UpdateNotice } from "./UpdateNotice";
import { locateDroppedFiles, pasteableUploadPaths } from "../utils/fileDrop";
import { collectTerminalMatches, selectTerminalMatch } from "../utils/terminalSearch";
import { createVoiceHold, isClaudeSurface } from "../utils/voiceHold";
import {
  buildSwitcherModel,
  filterSessionsByOrigin,
  projectKey,
  relativeTime,
  type SessionOriginScope,
  type SwitcherFolder,
  type SwitcherSession,
  type SwitcherSortMode,
  insertAfter, describeAccount, type AgentHome, type AgentHomes, shortModelName,
  meaningfulTailIndices, phoneAttentionLabel, fleetSummaryCompact } from "../utils/switcherModel";
import { SessionActivity } from "./SessionActivity";
import { SessionBadges } from "./SessionBadges";
import { scanKeyboardProtocol } from "../utils/keyboardProtocol";
import { IS_MAC, isAppCtrlEnter, isFullscreenChord, isQueueChord } from "../utils/fullscreenChord";
import { queueTypedInput, tabQueues, terminalSaysWorking } from "../utils/queueInput";
import { TipCard } from "./TipCard";
import { chipWhen } from "../utils/checkbackText";
import { currentWsBase, noteSocketClosed } from "../utils/localLink";
import { watchLiveness } from "../utils/socketLiveness";
import { sendToSession } from "../utils/quickReply";
import { DigestCard } from "./DigestCard";
import { hasUnseenViews, loadViewsSeen } from "./ViewsPanel";
import { onAccountsMaybeChanged } from "../utils/accountsChanged";
import { sendColors } from "../utils/viewerColors";

// Full-screen, in-app session switcher (mobile-first). Hot sessions — current,
// attention, most recent — are preview cards; the tail is compact rows grouped
// by project. Long-press (or the ⋯ button) opens a per-session action sheet.
// Previews are fetched only for hero cards, only while the switcher is open
// and the tab visible, seeded from a cache so reopening paints instantly.

const LONG_PRESS_MS = 450;
const PREVIEW_REFRESH_MS = 5000;
const FILTER_THRESHOLD = 10;

// Mark the query terms inside a content-match snippet so the eye lands on WHY
// the line matched instead of re-scanning it. Terms mirror the server's
// AND-term split.
const highlightSnippet = (snippet: string, query: string): ReactNode => {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return snippet;
  const pattern = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const parts = snippet.split(new RegExp(`(${pattern})`, "ig"));
  return parts.map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part));
};

// Zoom ladder: one +/− press per step. Each level sets the grid's minimum
// tile width, the preview window height, and the preview font size (the
// focused terminal inherits the same metrics so preview → terminal stays a
// swap in place). How much of the ladder is REACHABLE depends on the
// viewport: the first level whose tiles lay out as a single full-width
// column is the ceiling — past it "+" has nothing left to grow into.
const ZOOM_LEVELS = [
  { min: 100, h: "40px", fs: "4px" },
  { min: 120, h: "56px", fs: "5px" }, // old S
  { min: 150, h: "84px", fs: "6px" }, // old M
  { min: 210, h: "130px", fs: "7.5px" },
  { min: 300, h: "200px", fs: "9.5px" }, // old L
  { min: 420, h: "300px", fs: "11px" }, // old XL — interactive from here up
  { min: 560, h: "min(46vh, 480px)", fs: "11px" },
  { min: 720, h: "min(56vh, 640px)", fs: "12px" },
  { min: 900, h: "min(66vh, 820px)", fs: "13px" }
];
// From this level up the type is legible enough to work in: clicking a tile
// focuses a real terminal in place instead of switching to the session.
const INTERACTIVE_ZOOM = 5;
const GRID_GAP = 10;
const DEFAULT_ZOOM = 2;
// Old persisted hay_tile_size values map onto the ladder.
const LEGACY_ZOOM: Record<string, number> = { s: 1, m: 2, l: 4, xl: 5 };

type Props = {
  open: boolean;
  sessions: SwitcherSession[];
  currentRoom: string | null;
  onClose: () => void;
  // False when the switcher IS the page (hop's landing/hub mode): hides the ✕
  // and disables Escape/backdrop dismissal — there is nothing behind to close to.
  dismissable?: boolean;
  onSwitch: (session: SwitcherSession) => void;
  onRefresh: () => void;
  onNotice: (message: string) => void;
  // Mobile-hub quick actions: the switcher is the front page there, so the
  // few one-tap-hot actions (keyboard, find) and the settings drawer hang off
  // its header. Omitted callbacks render no button.
  // WebSocket base + identity/theme for the XL focused tile (the one
  // interactive terminal in the wall). Absent => XL stays previews-only.
  // Interacting with a tile makes THAT session current: the chip moves, and
  // closing the wall lands full-screen in the terminal you were typing in.
  onFocusSession?: (session: SwitcherSession) => void;
  // The engaged tile is the wall's selected session — the one Views shows
  // when you switch to it. Reported on every change (null: none engaged).
  onFocusedChange?: (key: string | null) => void;
  // Engage this session's tile (back from Views with another session
  // picked in the sidebar). A new seq asks again.
  focusRequest?: { key: string; seq: number } | null;
  // User-authored folders (Manual mode only). Server-owned, so they follow
  // you across devices — unlike the drag ORDER, which is per-client taste.
  folders?: SwitcherFolder[];
  tileWsBase?: string;
  userName?: string;
  terminalTheme?: object;
  onOpenSettings?: () => void;
  /** Messages between the sessions' agents (read-only); fresh: something new. */
  onOpenMessages?: () => void;
  messagesFresh?: boolean;
  /** Replies to your questions, kept until read; how many are unread. */
  onOpenAnswers?: () => void;
  answersUnread?: number;
  // The Slack-style sidebar is docked beside the wall: it carries the
  // fleet-wide entries (Views, Scheduled, Codex app, Desktop, theme,
  // settings), so the header drops them, and the wall's filter box is
  // rendered into the sidebar's search slot — the same input (it is the
  // keyboard's focus home), just shown there. onFilterChange lets the
  // sidebar's list filter by what is typed.
  sidebarDocked?: boolean;
  /** Partner rows share this list, but only open the partner's conversation. */
  ownerFilter?: OwnerFilter;
  onPartnersChanged?: () => void;
  partners?: Partner[];
  onOpenPartnerSession?: (id: string) => void;
  searchPortal?: HTMLElement | null;
  // Another page (Views) is shown over the wall: the wall keeps its state
  // but stops answering keys, so typing reaches what is on top.
  covered?: boolean;
  // With the sidebar, the briefing, the pulse and the update notice are
  // places of their own; the wall leads with this slim pointer to them
  // instead of the full briefing card and the update banner.
  wallLead?: ReactNode;
  // Docked, the sidebar's You / Agents / All scopes the wall too: one
  // control, not two that disagree.
  scope?: SessionOriginScope;
  onFilterChange?: (query: string) => void;
  // Bumped by the sidebar's compose button: open the new-session form.
  createSignal?: number;
  // …with this name filled in (a search that matched nothing).
  createName?: string;
  // The page theme, a click away on the wall's header (as on the sidebar);
  // everything else about how hop looks is Settings (onOpenSettings).
  themeMode?: "system" | "light" | "dark";
  onThemeChange?: (mode: "system" | "light" | "dark") => void;
  onToggleKeyboard?: () => void;
  onFind?: () => void;
  // Open the Views panel. No argument = the whole fleet (header button); an
  // internalName = just that session (a card's chip).
  onOpenViews?: (session?: string, item?: string) => void;
  // The Codex desktop app's threads, continued in hop.
  onOpenCodexApp?: () => void;
  // This machine's own desktop (hop desktop on); absent while it is off.
  onOpenDesktop?: () => void;
  /** The ⏰ chip: what hop will type into this session, and when. */
  onOpenCheckbacks?: (session: string) => void;
};

type Sheet = {
  session: SwitcherSession;
  mode: "menu" | "rename" | "folder" | "account";
  // Viewport point the menu anchors to — the ... button or the long-press
  // finger position. A bottom sheet made the thumb travel the whole screen
  // for actions about the element it was already touching.
  anchor: { x: number; y: number };
};

// ── FOCUS RULES ───────────────────────────────────────────────────────────
// Focus moves only on these explicit actions, and nothing else:
//   → a tile's terminal:  clicking its terminal area, or ⌘⏎ (which blurs the
//                         filter first — the command legitimizes the steal)
//   → the filter box:     clicking it, ⌘K (open), ⌘F (unless a live tile
//                         owns the keyboard — then ⌘F is find-in-that-tile,
//                         scope follows focus), or ↑ from the top row
//   → the full screen:    ⌘⏎, the tile's ⛶, or the sheet's "Open full
//                         screen" — DELIBERATE only. Bare clicks and Enter
//                         engage the tile in place; full screen is a mode.
// Enforcement, not convention: a terminal REFUSES to take focus while any
// text input holds it (stealOk below), and editing the filter drops any live
// tile back to watch — so re-renders, remounts, reconnects, and polls can
// never move the cursor. Everything else in this file must stay focus-inert.
export const terminalMayTakeFocus = () => {
  const ae = document.activeElement as HTMLElement | null;
  if (!ae || ae === document.body) return true;
  if (ae.closest?.(".desktop-view")) return false; // the remote desktop has the keyboard
  if (ae.closest?.(".switcher-live-tile, .switcher-focus-tile")) return true;
  return !ae.matches?.("input, textarea, [contenteditable]");
};

const sessionKey = (s: SwitcherSession) => s.internalName || s.name;

// A restored session can come back sitting on Claude's own "resume from
// summary / full session" question — running, but waiting on a keypress that
// only the human should answer (the full-session choice can eat a large share
// of a usage limit). Restore reports it as up, so without this it looks live
// while nothing moves. Detected from the preview text the wall already has,
// so it costs no extra request.
const RESUME_PROMPT_RE = /Resume from summary|Resuming the full session|Don't ask me again/i;
const waitingOnUser = (frame?: PreviewFrame) => !!frame && RESUME_PROMPT_RE.test(frame.text);

// One styled span of preview text. The daemon reads these straight off the
// room's grid (a real terminal), so a tile shows the session's ACTUAL colors
// instead of the flattened text previews used before.
type PreviewRun = { t: string; f?: string; b?: string; d?: 1; o?: 1; i?: 1 };
type PreviewFrame = { text: string; color?: PreviewRun[][] | null; cols?: number; rows?: number };

// Base font previews render at before scaling. The scale factor normalizes
// the on-screen size, so this only affects crispness of the downscale.
const PREVIEW_BASE_FS = 12;
// Fewest columns a tile will reflow a session to. Below this a Claude
// composer and code blocks start wrapping into noise, so the font shrinks
// instead of the session getting narrower.
const MIN_TILE_COLS = 76;

// A person, drawn — not an eye. A viewer is someone who is HERE, and the
// emoji eye read as surveillance rather than company.
const PersonGlyph = () => (
  <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false">
    <circle cx="6" cy="3.4" r="2.4" fill="currentColor" />
    <path d="M1.4 11.2c0-2.6 2.1-4.2 4.6-4.2s4.6 1.6 4.6 4.2z" fill="currentColor" />
  </svg>
);
const PREVIEW_BASE_LH = PREVIEW_BASE_FS * 1.3;
// Measured advance width of one monospace cell at the base font — resolved
// lazily because the terminal font stack loads with the page.
let previewCharW = 0;
const advanceCache = new Map<number, number>();
if (typeof document !== "undefined") {
  document.fonts?.ready?.then(() => {
    previewCharW = 0;
    advanceCache.clear();
    charHeightCache.clear();
  }).catch(() => { /* no Font API */ });
}
const measureAdvanceAt = (fs: number) => {
  const hit = advanceCache.get(fs);
  if (hit) return hit;
  const el = document.createElement("span");
  el.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-size:${fs}px;line-height:1`;
  el.style.fontFamily = "var(--font-terminal)";
  el.textContent = "0".repeat(100);
  document.body.appendChild(el);
  const adv = el.getBoundingClientRect().width / 100 || fs * 0.6;
  el.remove();
  advanceCache.set(fs, adv);
  return adv;
};
const measurePreviewCharW = () => {
  if (previewCharW) return previewCharW;
  previewCharW = measureAdvanceAt(PREVIEW_BASE_FS);
  return previewCharW;
};
// The WebGL renderer — what live tiles actually use — FLOORS the cell width
// to whole device pixels: cell = floor(advance × dpr) / dpr (measured
// empirically at four font sizes across dpr 1 and 2; the DOM renderer
// instead rounds to hundredths, which is why matching THAT rule still left
// a shift). The preview's DOM text flows at the font's true fractional
// advance, so 76+ columns accumulate a visible right-edge disagreement in
// the preview → terminal swap. Fractional letter-spacing puts preview
// glyphs on exactly the grid the WebGL terminal will draw.
const tileLetterSpacing = (fs: number) => {
  const adv = measureAdvanceAt(fs);
  const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  return Math.floor(adv * dpr) / dpr - adv;
};

// Row height, the vertical half of the same story. xterm derives it from the
// FONT'S natural line box (line-height:normal), not from fontSize — at 12px
// Menlo that is 14px, so xterm's row is 18px while `fontSize * 1.3` says
// 15.6. The preview was ~15% short per row: bottom-anchored, so the newest
// lines looked right and everything above crept — the residual
// preview → terminal shift on sessions with content up the screen.
// Rule (probe-measured, exact at every size and dpr):
//   row = floor(naturalCharHeight × lineHeight × dpr) / dpr
const charHeightCache = new Map<number, number>();
const measureCharHeightAt = (fs: number) => {
  const hit = charHeightCache.get(fs);
  if (hit) return hit;
  const el = document.createElement("div");
  el.style.cssText = `position:absolute;visibility:hidden;white-space:pre;line-height:normal;font-size:${fs}px`;
  el.style.fontFamily = "var(--font-terminal)";
  el.textContent = "W";
  document.body.appendChild(el);
  const h = el.getBoundingClientRect().height || fs * 1.2;
  el.remove();
  charHeightCache.set(fs, h);
  return h;
};
const tileRowHeight = (fs: number) => {
  const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  return Math.floor(measureCharHeightAt(fs) * 1.3 * dpr) / dpr;
};

// ONE font for the whole wall at a given zoom, derived from the box width —
// never from any session's geometry. Both live tiles and static previews use
// this, which is what makes the wall read as one surface instead of a
// patchwork of magnifications. Sessions wider than the tile crop on the
// right; narrower ones leave margin. Apparent glyph size never varies.
const tileFontFor = (boxW: number) =>
  Math.max(6.5, Math.min(13, boxW / (MIN_TILE_COLS * (measurePreviewCharW() / PREVIEW_BASE_FS))));

// One observer sizes every preview box; per-tile observers would be waste.
const previewScaleObserver = typeof ResizeObserver !== "undefined"
  ? new ResizeObserver((entries) => {
      for (const entry of entries) {
        const box = entry.target as HTMLElement;
        const inner = box.firstElementChild as HTMLElement | null;
        if (!inner) continue;
        const fs2 = tileFontFor(box.clientWidth);
        const rowH = tileRowHeight(fs2);
        inner.style.fontSize = fs2 + "px";
        inner.style.lineHeight = rowH + "px";
        inner.style.letterSpacing = tileLetterSpacing(fs2) + "px";
        inner.style.setProperty("--tile-row-h", rowH + "px");
      }
    })
  : null;

// The WHOLE screen, scaled to fit the tile — the same geometry the focused
// terminal uses (observe-at-active-size, scaled), which is what makes the
// preview → terminal swap land on the same pixels instead of jumping from a
// clipped corner to a fitted screen. Rows are padded to the grid height so
// blank bottom rows keep the aspect honest.
const ScaledScreen = ({ frame }: { frame: PreviewFrame }) => {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const rows = frame.rows || 24;
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box || !previewScaleObserver) return;
    previewScaleObserver.observe(box);
    return () => previewScaleObserver.unobserve(box);
  }, []);
  const lines = frame.color || [];
  const padded = lines.length < rows ? [...lines, ...Array.from({ length: rows - lines.length }, () => [] as PreviewRun[])] : lines;
  return (
    <div className="switcher-preview-scalebox" ref={boxRef}>
      <div
        className="switcher-preview-screen"
        style={{
          fontSize: PREVIEW_BASE_FS,
          lineHeight: `${tileRowHeight(PREVIEW_BASE_FS)}px`,
          letterSpacing: `${tileLetterSpacing(PREVIEW_BASE_FS)}px`,
          ["--tile-row-h" as string]: `${tileRowHeight(PREVIEW_BASE_FS)}px`
        } as React.CSSProperties}
      >
        {renderPreviewRuns(padded)}
      </div>
    </div>
  );
};

// The phone layout follows the viewport, live: rotating or resizing the
// window must not leave a desktop wall squeezed onto a phone (or the reverse).
const PHONE_QUERY = "(max-width: 600px)";
const usePhoneLayout = () => {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(PHONE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE_QUERY);
    if (!mq) return;
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return phone;
};

// Monochrome line icons for the phone menu — the app's SF Symbols, not
// emoji (which arrive in colour and in the system's own style).
const PHONE_ICONS: Record<string, string> = {
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
  flame: "M12 21c3.9 0 6.5-2.6 6.5-6.2 0-3.6-2.6-5.8-4-8.8-.8 2-1.8 3-3 3.6.2-2.4-.6-4.6-2.4-6.6.2 3.4-4.6 6-4.6 11.6C4.5 18.6 8 21 12 21z",
  drive: "M3 13h18v6H3zM5 13l2.5-8h9L19 13M7 16h.01",
  folder: "M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  tray: "M3 13l3-8h12l3 8v6H3zM3 13h5l1.5 2.5h5L16 13h5",
  window: "M3 5h18v14H3zM3 9h18M6 7h.01M8.5 7h.01",
  display: "M3 4h18v12H3zM8 20h8M12 16v4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3",
  keyboard: "M2 6h20v12H2zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10",
  auto: "M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1",
  reply: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  chat: "M4 5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM16 9h4a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-1v3l-4-3h-4a1 1 0 0 1-1-1v-1",
  link: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
};
const PhoneIcon = ({ name, size = 20 }: { name: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PHONE_ICONS[name] || ""} />
  </svg>
);

// A screen row without its leading/trailing blanks, styling kept (iOS
// TileInk.trimmed): a row's preview lines start at their first character.
const trimRuns = (runs: PreviewRun[]): PreviewRun[] => {
  const out = runs.slice();
  while (out.length) {
    const t = out[0].t.replace(/^ +/, "");
    if (!t) { out.shift(); continue; }
    out[0] = { ...out[0], t };
    break;
  }
  while (out.length) {
    const last = out[out.length - 1];
    const t = last.t.replace(/ +$/, "");
    if (!t) { out.pop(); continue; }
    out[out.length - 1] = { ...last, t };
    break;
  }
  return out;
};

const renderRuns = (runs: PreviewRun[]) =>
  runs.map((r, i) => (
    <span
      key={i}
      style={{
        // Inverse swaps fg/bg the way the terminal does; unset sides fall
        // back to the tile's own colors.
        color: r.i ? r.b || "var(--terminal-bg)" : r.f,
        background: r.i ? r.f || "var(--ink)" : r.b,
        opacity: r.d ? 0.6 : undefined,
        fontWeight: r.o ? 600 : undefined
      }}
    >
      {r.t}
    </span>
  ));

const renderPreviewRuns = (lines: PreviewRun[][]) =>
  lines.map((runs, y) => (
    <div key={y} className="switcher-preview-row">
      {renderRuns(runs)}
    </div>
  ));

const shortDir = (p?: string) => {
  const parts = String(p || "").replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length === 0) return "";
  return parts.slice(-2).join("/");
};

const SHELL_PROCS = new Set(["zsh", "bash", "sh", "fish", "dash", "ksh", "tcsh", "nu", "xonsh", "login"]);
const runningApp = (s: SwitcherSession) => {
  const proc = (s.foregroundProcess || "").trim();
  return proc && !SHELL_PROCS.has(proc.toLowerCase()) ? proc : "";
};

// Focused tile: exactly ONE tile at a time is a real interactive terminal —
// full input, auto-fit to its box, instant rendering, connected as the user
// (it participates in presence like any client). Every other tile stays a
// cheap polled text preview, so the XL wall costs one websocket, not nine.
// ── One terminal per tile ─────────────────────────────────────────────────
// A tile at interactive zoom IS a terminal for its whole life on the wall.
// In "watch" mode it repaints from the daemon's serialized grid on the poll
// cadence; going live (a click) attaches the room's websocket and enables
// input ON THE SAME xterm instance. Nothing is created or destroyed at the
// boundary, so entering and leaving interaction changes exactly two things:
// responsiveness and whether keystrokes are accepted. The old design — an
// HTML preview swapped for a fresh xterm + socket behind a veil — is gone.
const LIVETILE_POLL_MS = 5000;
const LiveTile = ({ wsBase, room, userName, theme, live, deliberate, claudeApp, codexApp = false, agent = null, working = false, queued = [], claimSize, activeCols, activeRows, onFullscreen, onUnfocus, onNotice, onSender, onOpenView }: {
  /** The session's agent and whether a turn is running: Tab queues in Claude and Antigravity (utils/queueInput.ts). */
  agent?: string | null; working?: boolean;
  /** What hop holds for when the turn ends: shown on the tile, so a Tab that queued is seen to have. */
  queued?: { id: string; message: string }[];
  /** The wall keeps a registry of live tiles' input senders (file drops). */
  onSender?: (send: ((data: string) => void) | null) => void;
  /** An inline hop view card's Open: the reader for that session, on that item. */
  onOpenView?: (session: string, item: string) => void;
  wsBase: string; room: string; userName: string; theme: object | undefined;
  /**
   * `live` says the tile is the focused one; `deliberate` says the human
   * put it there (click, Enter, start, create) rather than the wall
   * pre-focusing the current session as it opened. Only a deliberate focus
   * takes the session's size — see claimOnTileFocus.
   */
  live: boolean; deliberate: boolean; claudeApp: boolean; codexApp?: boolean; claimSize: boolean; activeCols?: number; activeRows?: number;
  onFullscreen: () => void; onUnfocus: () => void; onNotice: (m: string) => void;
}) => {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const rescaleRef = useRef<() => void>(() => {});
  // Wired by the live effect; watch mode leaves them null so keys go nowhere.
  const sendInputRef = useRef<((data: string, wheel?: boolean) => void) | null>(null);
  const deliberateRef = useRef(deliberate);
  deliberateRef.current = deliberate;
  const kbdEnhancedRef = useRef(false);
  // Throttle gate for typing-driven size ownership (below) — same 500ms
  // budget as the full-screen terminal's fit-on-type, and for the same
  // reason: proposeDimensions() forces a layout read, and doing that on
  // every keystroke is what stalled touch input on phones there.
  const lastTypeFitAtRef = useRef(0);
  // null = watching; "live"/"down" = connected state for the chrome.
  const [conn, setConn] = useState<"live" | "down" | null>(null);
  // Last bytes from the session — paces the app-scroll coast (flywheel).
  const lastOutputAtRef = useRef(0);
  // Hold-space voice, same controller as the full screen — the tile is where
  // typing mostly happens now, and dictation not existing here was most of
  // "voice doesn't always work".
  const [voiceInterim, setVoiceInterim] = useState<string | null>(null);
  const voiceHoldRef = useRef<ReturnType<typeof createVoiceHold> | null>(null);
  // Is this tile showing Claude Code? Decides KEY ENCODING (Shift+Enter's
  // CSI-u) and voice eligibility, so it has to be right on restored
  // sessions too. The `claudeApp` prop reads the session's foreground
  // process, which an argv-launched restore reports as the wrapper shell
  // FOREVER (`shell -lc "claude …; exec shell -l"`) — so it is false for
  // every session that came back through `hop restore`. The buffer's own
  // chrome is the honest witness; both callers share it.
  const looksLikeClaude = () => isClaudeSurface(claudeAppRef.current, termRef.current as never);
  const codexAppRef = useRef(codexApp);
  codexAppRef.current = codexApp;
  const onOpenViewRef = useRef(onOpenView);
  onOpenViewRef.current = onOpenView;
  if (!voiceHoldRef.current) {
    voiceHoldRef.current = createVoiceHold({
      send: (data) => sendInputRef.current?.(data),
      notify: (m) => onNoticeRef.current?.(m),
      setOverlay: setVoiceInterim,
      eligible: () => looksLikeClaude()
    });
  }

  // In-tile find (⌘F while the tile is live): same engine as the full-screen
  // find bar. Scope follows focus — ⌘F in a live tile searches THIS session;
  // ⌘F anywhere else is the wall filter, which finds sessions.
  const [find, setFind] = useState<{ query: string; index: number; total: number } | null>(null);
  // The session's grid does not fit this tile — someone else (a full-screen
  // client, the CLI, another person) holds the size, and our claim was
  // declined or never made. The tile then crops silently, which reads as a
  // rendering bug rather than "this terminal is bigger than this box". Track
  // the overflow so the tile can SAY so, and let the user pan to the rest.
  const [offGrid, setOffGrid] = useState<{ x: number; y: number; cols: number; rows: number } | null>(null);
  const offGridRef = useRef<{ x: number; y: number; cols: number; rows: number } | null>(null);
  // User's pan offset within the oversized terminal (px, <= 0). Null = follow
  // the automatic bottom anchor.
  const panRef = useRef<{ x: number; y: number } | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const findIndexRef = useRef(-1);
  const runTileFind = (query: string, step = 0) => {
    const term = termRef.current;
    if (!term) return;
    if (!query) {
      term.clearSelection();
      findIndexRef.current = -1;
      setFind((f) => (f ? { ...f, query, index: 0, total: 0 } : f));
      return;
    }
    const matches = collectTerminalMatches(term as never, query);
    // Fresh query starts at the newest match; steps walk from the last one.
    const target = step === 0 ? matches.length - 1 : findIndexRef.current + step;
    const i = selectTerminalMatch(term as never, matches, target, query.length);
    findIndexRef.current = i;
    setFind({ query, index: i + 1, total: matches.length });
  };
  const closeTileFind = () => {
    setFind(null);
    findIndexRef.current = -1;
    termRef.current?.clearSelection();
    // Deliberate close returns the keyboard to the tile's terminal.
    findInputRef.current?.blur();
    window.setTimeout(() => { if (terminalMayTakeFocus()) termRef.current?.focus(); }, 0);
  };

  // Who else is attached, and who is currently driving the terminal.
  const myIdRef = useRef<string | null>(null);
  const [viewers, setViewers] = useState<Array<{ name: string }>>([]);
  const [driver, setDriver] = useState<{ name: string; color: string } | null>(null);
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  const claudeAppRef = useRef(claudeApp);
  claudeAppRef.current = claudeApp;
  const liveRef = useRef(live);
  liveRef.current = live;
  const onFullscreenRef = useRef(onFullscreen);
  // A new queued message: the chip says so loudly for a moment.
  const [queuedFresh, setQueuedFresh] = useState(false);
  const queuedCountRef = useRef(queued.length);
  useEffect(() => {
    const grew = queued.length > queuedCountRef.current;
    queuedCountRef.current = queued.length;
    if (!grew) return;
    setQueuedFresh(true);
    const t = window.setTimeout(() => setQueuedFresh(false), 2400);
    return () => window.clearTimeout(t);
  }, [queued.length]);
  const tabQueueRef = useRef({ agent, working, room });
  tabQueueRef.current = { agent, working, room };
  onFullscreenRef.current = onFullscreen;
  const onUnfocusRef = useRef(onUnfocus);
  onUnfocusRef.current = onUnfocus;

  // The terminal itself: created once per room, never per mode.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const monoStack = getComputedStyle(document.documentElement).getPropertyValue("--font-terminal").trim() || "monospace";
    const term = new Terminal({
      cols: activeCols && activeCols > 1 ? activeCols : 80,
      rows: activeRows && activeRows > 1 ? activeRows : 24,
      scrollback: 2000,
      macOptionClickForcesSelection: true,
      // Decorations (inline hop view cards, utils/viewBlocks.ts) are a
      // proposed xterm API; this is the switch that lets them register.
      allowProposedApi: true,
      // Same scroll feel as the full-screen terminal: one wheel notch moves
      // 4 lines (xterm's default of 1 is the "tiles feel sluggish" report),
      // Shift+wheel blasts. Momentum is attached below.
      scrollSensitivity: 4,
      fastScrollSensitivity: 12,
      fontSize: PREVIEW_BASE_FS,
      lineHeight: 1.3,
      fontFamily: monoStack,
      cursorBlink: false,
      disableStdin: true,
      theme: theme as never
    });
    keepAltScreenHeight(term);
    const fit = new FitAddon();
    term.loadAddon(fit);
    enableMathHover(term, getMathTip()); // rendered math on hover, here too
    const uninstallViewBlocks = enableViewBlocks(term as never, (b) => onOpenViewRef.current?.(b.session, b.name));
    term.open(box);
    const uninstallLinks = installTerminalLinks(term, (session, name) => onOpenViewRef.current?.(session, name));
    const uninstallCopy = installTerminalCopy(
      term,
      () => codexAppRef.current ? codexDraftSelection(term) : "",
      {
        canPaste: () => liveRef.current,
        paste: (text, fallback) => {
          if (!fallback || !liveRef.current) return false;
          term.paste(text);
          return true;
        }
      }
    );
    // Plain drag selects in Claude/Codex/Antigravity tiles even when they track
    // the mouse; the wheel still reaches them. See utils/dragSelect.ts.
    const uninstallDragSelect = installDragSelect(term as never, box, () =>
      looksLikeClaude() || codexAppRef.current || tabQueueRef.current.agent === "antigravity");
    termRef.current = term;
    fitRef.current = fit;
    const inner = box.querySelector(".xterm") as HTMLElement | null;
    const rescale = () => {
      // FILL THE WIDTH, SHOW THE BOTTOM. A terminal preview has a strong
      // reading order: the newest lines are at the bottom and the width is
      // what makes text legible. The old policy (fit entirely, never magnify,
      // anchor top-left) got both backwards — a session smaller than its tile
      // rendered as a postage stamp in a sea of white, and a session taller
      // than its tile had its NEWEST lines cropped away.
      //
      // Magnification changes the FONT, not a transform: upscaling a canvas
      // blurs, while re-rendering at a larger font is crisp. The transform is
      // then only the sub-font-size remainder. Hysteresis (0.75px) keeps the
      // font from oscillating against the resize observer it triggers.
      const screen = box.querySelector(".xterm-screen") as HTMLElement | null;
      const term = termRef.current;
      if (!inner || !screen || !term) return;
      const boxW = box.clientWidth;
      const boxH = box.clientHeight;
      if (boxW <= 0 || boxH <= 0) return;
      let w = screen.offsetWidth;
      let h = screen.offsetHeight;
      if (w <= 0 || h <= 0) return;
      // ONE font per zoom, from the box alone (tileFontFor) — and NO
      // per-session transform. The transform was the last variance source:
      // it rescaled each session by its column count (within the claim
      // tolerance, far more for foreign sizes), so tiles still showed
      // different apparent glyph sizes. Now: uniform font, width overflow
      // crops on the right, underfill leaves margin, bottom stays anchored.
      void w;
      void h;
      const font = term.options.fontSize || PREVIEW_BASE_FS;
      const wanted = tileFontFor(boxW);
      if (Math.abs(wanted - font) >= 0.25) {
        term.options.fontSize = wanted;
        // A font-size change invalidates the GPU glyph atlas. Without an
        // explicit rebuild, already-drawn cells can keep pointing at stale
        // slots and paint BLANK until something forces re-rasterisation —
        // which is exactly the "renders wrong until I scroll" report, and
        // why a plain refresh() never cured it. The wall changes font size
        // on every zoom and resize, so this is the hottest trigger there is.
        const withAtlas = term as unknown as { clearTextureAtlas?: () => void };
        if (typeof withAtlas.clearTextureAtlas === "function") withAtlas.clearTextureAtlas();
        requestAnimationFrame(() => rescaleRef.current());
        return;
      }
      // BOTTOM-ANCHOR the live terminal, same rule as the preview.
      //
      // A session's grid rarely divides evenly into a tile: measured on the
      // real wall, a 40-row session rendered 475px tall inside a 460px box,
      // so the last row — Claude's composer, the newest output — sat below
      // the clip and was simply invisible. Going live didn't help (identical
      // geometry) and only full screen "fixed" it, by refitting. Autofit
      // can't save it either: a one-row overflow is well inside the claim
      // tolerance, so no resize is ever asked for and the crop is permanent.
      // Translate so the LAST row is flush with the box bottom; overflow now
      // crops the oldest rows off the top, which is what scrollback is for.
      // WHICH ELEMENT CLIPS, measured rather than assumed (both earlier
      // attempts got this wrong). `.switcher-focus-term` is the clip: 450px
      // tall with overflow:hidden. `.xterm` is NOT — it sizes to its content
      // (475px for a 25-row grid), so its own overflow:hidden clips nothing,
      // and measuring against it made the overflow compute as ZERO and the
      // anchor a no-op. Measure the CLIP, move the terminal inside it.
      inner.style.transform = "";
      screen.style.transform = "";
      inner.style.transformOrigin = "bottom left";
      const boxRect = box.getBoundingClientRect(); // the clip
      const screenRect = screen.getBoundingClientRect(); // reads after the reset above
      const overflowX = Math.max(0, Math.round(screenRect.width - boxRect.width));
      const overflowY = Math.max(0, Math.round(screenRect.height - boxRect.height));
      // Auto anchor: last row flush with the box bottom, left edge shown.
      const autoY = Math.round(boxRect.bottom - screenRect.bottom);
      const pan = panRef.current;
      // A pan is clamped to whatever is actually off-screen right now — the
      // tile may have been resized since the user dragged.
      const px = pan ? Math.max(-overflowX, Math.min(0, pan.x)) : 0;
      const py = pan ? Math.max(autoY, Math.min(0, pan.y)) : autoY;
      if (pan) panRef.current = { x: px, y: py };
      if (px !== 0 || py !== 0) inner.style.transform = `translate(${px}px, ${py}px)`;
      // Only publish on CHANGE: rescale runs from a ResizeObserver, and
      // setting a fresh object every pass would re-render (and re-observe)
      // in a loop.
      const next = overflowX > 1 || overflowY > 1
        ? { x: overflowX, y: overflowY, cols: term.cols, rows: term.rows }
        : null;
      const prev = offGridRef.current;
      const same = (!next && !prev)
        || (!!next && !!prev && next.x === prev.x && next.y === prev.y
            && next.cols === prev.cols && next.rows === prev.rows);
      if (!same) {
        offGridRef.current = next;
        setOffGrid(next);
      }
    };
    rescaleRef.current = rescale;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(rescale) : null;
    ro?.observe(box);
    // The screen element resizes on font measure and every cols/rows change —
    // each needs a refit, and the box itself never moves while the wall is up.
    const screenEl = box.querySelector(".xterm-screen") as HTMLElement | null;
    if (screenEl) ro?.observe(screenEl);
    else if (inner) ro?.observe(inner);
    window.setTimeout(rescale, 30);
    document.fonts?.ready?.then(() => rescale()).catch(() => { /* no Font API */ });
    // Keys route through refs so the handler survives mode flips untouched.
    term.attachCustomKeyEventHandler((ev) => {
      if (!liveRef.current) return false; // watching: the terminal takes no keys
      {
        const verdict = voiceHoldRef.current?.handleKey(ev);
        if (verdict !== undefined) return verdict;
      }
      if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "f") {
        // Scope follows focus: find in THIS terminal. (The wall filter stays
        // one ⌘K away; ⌘. still unfocuses the tile.)
        if (ev.type === "keydown") {
          setFind((f) => f ?? { query: "", index: 0, total: 0 });
          window.setTimeout(() => findInputRef.current?.focus(), 0);
        }
        return false;
      }
      // Shift+Enter → CSI 13;2u (newline in Claude's composer instead of
      // submit). Claude parses CSI-u unconditionally but no longer
      // advertises the kitty protocol at boot, so keyboardEnhanced is
      // legitimately false — detection of Claude ITSELF is the gate, and it
      // must survive a restore (see looksLikeClaude). A plain shell would
      // render raw CSI-u as junk text, so the gate stays.
      if (ev.key === "Enter" && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey
          && (kbdEnhancedRef.current || looksLikeClaude() || tabQueueRef.current.agent === "antigravity")) {
        if (ev.type === "keydown") sendInputRef.current?.("\x1b[13;2u");
        return false;
      }
      // ⌘⌥⏎, or Tab while Claude or Antigravity works: what is typed goes
      // when the turn ends (Codex does Tab itself).
      if (isQueueChord(ev) || tabQueues(ev, tabQueueRef.current.agent, () => tabQueueRef.current.working || terminalSaysWorking(termRef.current as never))) {
        if (ev.type === "keydown") {
          ev.preventDefault();
          void queueTypedInput(tabQueueRef.current.room, { viaTab: ev.key === "Tab", notice: (m) => onNoticeRef.current?.(m) });
        }
        return false;
      }
      // On a Mac only ⌘⏎ — Ctrl⏎ goes to the app (see fullscreenChord.ts).
      if (isFullscreenChord(ev)) {
        if (ev.type === "keydown") onFullscreenRef.current();
        return false;
      }
      if (isAppCtrlEnter(ev) && (kbdEnhancedRef.current || looksLikeClaude())) {
        if (ev.type === "keydown") sendInputRef.current?.("\x1b[13;5u");
        return false;
      }
      if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key === ".") {
        if (ev.type === "keydown") onUnfocusRef.current();
        return false;
      }
      return true;
    });
    const sub = term.onData(batchWheelInput((data, wheel) => sendInputRef.current?.(data, wheel)));
    // ⌥-drag pans an oversized terminal inside its tile. The modifier matters:
    // a plain drag belongs to the session (text selection, or mouse reports
    // to a tracking app like Claude), so panning must not steal it.
    let panning: { sx: number; sy: number; ox: number; oy: number } | null = null;
    const panBounds = () => {
      const screen = box.querySelector(".xterm-screen") as HTMLElement | null;
      if (!screen) return null;
      const boxRect = box.getBoundingClientRect(); // same clip rescale uses
      const scrRect = screen.getBoundingClientRect();
      return {
        overflowX: Math.max(0, scrRect.width - boxRect.width),
        overflowY: Math.max(0, scrRect.height - boxRect.height),
        autoY: Math.round(boxRect.bottom - scrRect.bottom)
      };
    };
    const onPanDown = (e: PointerEvent) => {
      if (!e.altKey || e.button !== 0) return;
      const b = panBounds();
      if (!b || (b.overflowX < 1 && b.overflowY < 1)) return;
      const cur = panRef.current || { x: 0, y: b.autoY };
      panRef.current = cur;
      panning = { sx: e.clientX, sy: e.clientY, ox: cur.x, oy: cur.y };
      try { box.setPointerCapture(e.pointerId); } catch { /* not captureable */ }
      e.preventDefault();
      e.stopPropagation();
    };
    const onPanMove = (e: PointerEvent) => {
      if (!panning) return;
      panRef.current = {
        x: panning.ox + (e.clientX - panning.sx),
        y: panning.oy + (e.clientY - panning.sy)
      };
      rescaleRef.current(); // clamps to the current overflow and repaints
      e.preventDefault();
    };
    const endPan = (e: PointerEvent) => {
      if (!panning) return;
      panning = null;
      try { box.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    };
    // The natural gesture: a two-finger SIDEWAYS swipe pans a terminal that
    // is wider than its tile. Horizontal wheel deltas are otherwise unused
    // here (vertical belongs to scrolling the session), so this costs no
    // other interaction and needs no modifier. Capture + non-passive because
    // xterm would otherwise consume the event on a tracking app.
    const onPanWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return; // vertical = scroll
      const b = panBounds();
      if (!b || b.overflowX < 1) return;
      const cur = panRef.current || { x: 0, y: b.autoY };
      panRef.current = { x: cur.x - e.deltaX, y: cur.y };
      rescaleRef.current();
      e.preventDefault();
      e.stopPropagation();
    };
    box.addEventListener("wheel", onPanWheel, { capture: true, passive: false });
    box.addEventListener("pointerdown", onPanDown, true);
    box.addEventListener("pointermove", onPanMove, true);
    box.addEventListener("pointerup", endPan, true);
    box.addEventListener("pointercancel", endPan, true);

    const detachFlywheel = attachScrollFlywheel(box, () => termRef.current as never, {
      lastOutputAt: () => lastOutputAtRef.current,
      connection: () => sendInputRef.current,
      linesPerNotch: 4,
      lineHeightPx: () => Math.max(1, ((term as never as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } } } })._core
        ?._renderService?.dimensions?.css?.cell?.height) || PREVIEW_BASE_FS * 1.3)
    });
    return () => {
      box.removeEventListener("wheel", onPanWheel, { capture: true } as EventListenerOptions);
      box.removeEventListener("pointerdown", onPanDown, true);
      box.removeEventListener("pointermove", onPanMove, true);
      box.removeEventListener("pointerup", endPan, true);
      box.removeEventListener("pointercancel", endPan, true);
      detachFlywheel();
      ro?.disconnect();
      sub.dispose();
      uninstallLinks();
      uninstallCopy();
      uninstallViewBlocks();
      uninstallDragSelect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, theme]);

  // Autofit: while the wall is visible, each tile SIZES its session to the
  // tile grid — a real reflow, so tile content is readable and fills the
  // tile, not a scaled postage stamp. Opening the wall (and resizing it) is
  // a deliberate act, so the claim rides the room's normal election with the
  // user flag; entering a session full-screen re-asserts that surface's size
  // on the way back (the wall-close deliberate attach). Local-CLI sessions
  // are exempt: a real terminal window's size is physical truth.
  const lastClaimRef = useRef<{ cols: number; rows: number; at: number } | null>(null);
  const claimTileSize = (onDone?: () => void) => {
    if (!claimSize) return;
    const fitAddon = fitRef.current;
    const boxEl = boxRef.current;
    if (!fitAddon || !boxEl || boxEl.clientWidth < 60 || boxEl.clientHeight < 40) return;
    const dims = fitAddon.proposeDimensions();
    if (!dims?.cols || !dims?.rows || dims.cols < 20 || dims.rows < 5) return;
    // Dedupe on the SESSION's size, never on what we last sent. Keying the
    // skip to the last claim meant: visit the wall (claim 85 cols), leave to
    // full screen (which re-asserts ~180), come back — the tile proposes 85
    // again, matches the remembered claim, and returns without claiming. The
    // session stayed at full-screen width and the tile rendered it as a wall
    // of microscopic text, permanently, no matter what you typed.
    const prev = lastClaimRef.current;
    const repeatSoon = prev && prev.cols === dims.cols && prev.rows === dims.rows
      && performance.now() - prev.at < 1500;
    if (repeatSoon) return;
    // CLOSE ENOUGH is the right size. Requiring exact dims made every wall
    // fight every other wall: two browsers whose tile grids differ by a few
    // cells (laptop vs phone, or layout jitter between opens) re-claimed the
    // same sessions back and forth on every open — "the tile shows at
    // terminal shape, then resizes" forever. Within tolerance the tile just
    // renders the session scaled (~0.9), which is visually free; a claim is
    // for sizes that are genuinely foreign (full-screen leftovers), not for
    // disagreements about rounding.
    const cur = termRef.current;
    if (cur && !sizeIsForeign({ cols: cur.cols, rows: cur.rows }, { cols: dims.cols, rows: dims.rows })) {
      lastClaimRef.current = { cols: dims.cols, rows: dims.rows, at: performance.now() };
      return;
    }
    lastClaimRef.current = { cols: dims.cols, rows: dims.rows, at: performance.now() };
    const base = currentWsBase(wsBase);
    const sep = base.includes("?") ? "&" : "?";
    // Claim-only socket: no replay, closed as soon as the claim is sent. The
    // watch poll then repaints at the new size.
    const sock = new WebSocket(
      base + sep + "room=" + encodeURIComponent(room)
      + "&name=" + encodeURIComponent((userName || "user") + " (wall)")
      + "&source=monitor&replay=0&cols=" + dims.cols + "&rows=" + dims.rows
    );
    sock.onopen = () => {
      try {
        sock.send(JSON.stringify({ type: "resize", cols: dims.cols, rows: dims.rows, claim: "attach", user: true }));
      } catch { /* closing */ }
      // The election confirms to the winner (active_size) — close on that,
      // with a timeout fallback, so the repaint chase starts immediately.
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try { sock.close(); } catch { /* closed */ }
        onDone?.();
      };
      sock.onmessage = finish;
      window.setTimeout(finish, 300);
    };
    sock.onerror = () => { try { sock.close(); } catch { /* closed */ } };
  };
  const claimRef = useRef(claimTileSize);
  claimRef.current = claimTileSize;
  // Set by the watch effect so an explicit claim can chase the new size.
  const settleRef = useRef<((attempt: number) => void) | null>(null);

  // Watch mode: full-screen repaints from the daemon grid. One request, one
  // parse pass (RIS + serialized screen), no flicker — the same bytes the
  // live socket would eventually deliver.
  useEffect(() => {
    if (live) return;
    let cancelled = false;
    // Only a tile on screen repaints: every tile on the wall fetched and
    // redrew its whole screen every 5s whether or not anyone could see it
    // (50 tiles: ~10 full redraws a second). One scrolled into view paints
    // at once.
    let onScreen = true;
    const paint = async () => {
      if (cancelled || document.hidden || !onScreen) return;
      try {
        const res = await fetch("/api/sessions/screen?name=" + encodeURIComponent(room));
        if (!res.ok) return;
        const data = await res.json();
        const term = termRef.current;
        if (cancelled || !term || typeof data.data !== "string") return;
        if (Number.isInteger(data.cols) && Number.isInteger(data.rows)
            && (term.cols !== data.cols || term.rows !== data.rows)) {
          term.resize(data.cols, data.rows);
          window.setTimeout(() => rescaleRef.current(), 30);
        }
        term.write("\x1bc" + data.data, () => {
          const t = termRef.current;
          if (!t) return;
          // Pin to the newest line. A repaint can leave the viewport parked
          // where it was, so the tile showed older rows and the live part of
          // the session — a Claude composer, a running command — sat below
          // the fold with nothing indicating it. A preview is a window on
          // NOW; scrollback belongs to the focused terminal.
          t.scrollToBottom();
          t.refresh(0, t.rows - 1);
          rescaleRef.current();
        });
      } catch { /* keep the last frame */ }
    };
    // CHASE a claim: poll the grid on a fast schedule until it reports the
    // claimed dims (the PTY resize → app redraw → grid ingest pipeline takes
    // a few hundred ms). One straggling 5s poll slot per tile is what made
    // refits look one-by-one. Only the ⤢ button claims from here now — a
    // tile the user is merely looking at must not resize the session.
    const settle = (attempt: number) => {
      if (cancelled) return;
      const claimed = lastClaimRef.current;
      const term = termRef.current;
      if (!claimed || !term) return;
      if (term.cols === claimed.cols && term.rows === claimed.rows) return;
      paint();
      if (attempt < 5) window.setTimeout(() => settle(attempt + 1), 200 + attempt * 250);
    };
    settleRef.current = settle;
    paint();
    const id = window.setInterval(paint, LIVETILE_POLL_MS);
    // Tile geometry changes (zoom step, window resize) re-render this tile at
    // the session's true grid, scaled. They used to re-CLAIM, which meant
    // opening or resizing the wall silently resized every session on it —
    // sessions ended up wearing the tile grid (121x32, 132x34) that nobody
    // had ever typed in. The size follows what you act in, not what you look
    // at; the ⤢ badge is how you hand a tile's shape to the session.
    let resizeDebounce = 0;
    const ro = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          window.clearTimeout(resizeDebounce);
          resizeDebounce = window.setTimeout(() => {
            if (!cancelled) paint();
          }, 350);
        })
      : null;
    if (boxRef.current) ro?.observe(boxRef.current);
    const io = typeof IntersectionObserver !== "undefined" && boxRef.current
      ? new IntersectionObserver(([entry]) => {
          const was = onScreen;
          onScreen = !!entry?.isIntersecting;
          if (onScreen && !was) paint();
        })
      : null;
    if (boxRef.current) io?.observe(boxRef.current);
    return () => {
      cancelled = true;
      settleRef.current = null;
      window.clearInterval(id);
      window.clearTimeout(resizeDebounce);
      ro?.disconnect();
      io?.disconnect();
    };
  }, [live, room]);

  // Live mode: the same terminal, now fed by the room's websocket. Size is
  // handled by the wall-level autofit claim above (never per-keystroke — an
  // earlier version that claimed on typing shrank sessions under their other
  // surfaces with no re-assert path); here input flows and the tile follows
  // the room's elected size.
  useEffect(() => {
    if (!live) return;
    const term = termRef.current;
    const box = boxRef.current;
    if (!term || !box) return;
    term.options.disableStdin = false;
    term.options.cursorBlink = true;
    // GPU rendering for the tile you are actually using — the full-screen
    // terminal has had it all along, which is most of why a live tile felt
    // less responsive than full screen. Only the live tile: browsers cap
    // concurrent WebGL contexts (~16) and a wall can hold more tiles.
    // ONE renderer for the wall, in BOTH modes. WebGL used to load only when
    // a tile went live, so the flip changed glyph quantization mid-swap (the
    // WebGL renderer floors cell widths to device pixels; the DOM renderer
    // doesn't) — a size change no metric-matching could fully erase, plus a
    // browser cap of ~16 WebGL contexts a big wall can exceed, plus the
    // texture-atlas blank-cell class. Tiles are small; the DOM renderer is
    // plenty, and preview → live becomes the SAME renderer painting the same
    // bytes at the same geometry. Full screen keeps WebGL.
    setConn("live");
    const wsUrl = () => {
      const base = currentWsBase(wsBase);
      return base + (base.includes("?") ? "&" : "?") + "room=" + encodeURIComponent(room) + "&name=" + encodeURIComponent(userName || "user")
      + "&replay=65536&nudge=0&cols=" + term.cols + "&rows=" + term.rows;
    };
    let ws: WebSocket | null = null;
    let disposed = false;
    let reconnectTimer = 0;
    let reconnectAttempt = 0;
    const pendingInput: Array<{ data: string; at: number }> = [];
    // Engaging a tile is an act on it, the same as opening the session full
    // screen, and takes the size the same way — through THIS socket, as an
    // attach claim, so ownership moves here and the election's active_size
    // confirms the fit (the handler below resizes the tile to it). Until
    // now a clicked tile only ever attached at the session's current size
    // and fitted itself on the first keystroke; a session wearing a
    // full-screen size stayed a wall of tiny text when clicked ("clicking
    // the tile does not enter the terminal, but full screen does"). Once
    // per focus: a reconnect is the same socket healing, not a new act.
    let focusClaimDone = false;
    const claimFitOnFocus = (sock: WebSocket) => {
      if (focusClaimDone) return;
      focusClaimDone = true;
      const fitAddon = fitRef.current;
      const boxEl = boxRef.current;
      const t = termRef.current;
      if (!fitAddon || !boxEl || !t || boxEl.clientWidth < 60 || boxEl.clientHeight < 40) return;
      const dims = fitAddon.proposeDimensions();
      const natural = dims?.cols && dims?.rows ? { cols: dims.cols, rows: dims.rows } : null;
      if (!natural || !claimOnTileFocus({ deliberate: deliberateRef.current, natural, current: { cols: t.cols, rows: t.rows } })) return;
      lastClaimRef.current = { cols: natural.cols, rows: natural.rows, at: performance.now() };
      try {
        sock.send(JSON.stringify({ type: "resize", cols: natural.cols, rows: natural.rows, claim: "attach", user: true }));
      } catch { /* closing; the next act re-claims */ }
    };
    // Sub-second drops stay invisible: the "reconnecting…" chrome waits out
    // a grace window, and the first retry goes immediately — a tunnel
    // restart or a waking laptop usually reconnects before either fires.
    let downChromeTimer = 0;
    const markDown = () => {
      if (disposed) return;
      window.clearTimeout(downChromeTimer);
      downChromeTimer = window.setTimeout(() => { if (!disposed) setConn("down"); }, 1200);
    };
    const markLive = () => {
      window.clearTimeout(downChromeTimer);
      downChromeTimer = 0;
      setConn("live");
    };
    const scheduleReconnect = () => {
      if (disposed) return;
      markDown();
      window.clearTimeout(reconnectTimer);
      const delay = reconnectAttempt === 0 ? 0 : Math.min(1000 * 2 ** (reconnectAttempt - 1), 15000);
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(() => connect(), delay);
    };
    const connect = () => {
      if (disposed) return;
      window.clearTimeout(reconnectTimer);
      if (ws) { try { ws.close(); } catch { /* replacing */ } }
      const url = wsUrl();
      const sock = new WebSocket(url);
      watchLiveness(sock); // a hung or silently dead socket closes, and so reconnects
      ws = sock;
      let opened = false;
      sock.onopen = () => {
        opened = true;
        if (disposed || ws !== sock) return;
        reconnectAttempt = 0;
        markLive();
        sendColors(sock, theme as { background?: string; foreground?: string } | undefined);
        claimFitOnFocus(sock);
        window.setTimeout(() => rescaleRef.current(), 30);
        const cutoff = Date.now() - 15000;
        for (const pend of pendingInput) {
          if (pend.at >= cutoff) sock.send(JSON.stringify({ type: "input", data: pend.data }));
        }
        pendingInput.length = 0;
      };
      sock.onmessage = (ev) => {
        try {
          const m = JSON.parse(String(ev.data));
          if (m.type === "snapshot") {
            // In-band RIS: clear and repaint in one parse pass. A separate
            // reset() painted an empty frame before the snapshot landed —
            // the blink that made preview → terminal feel like a switch.
            //
            // Then re-assert the remote app's modes from the flags: a
            // serialized snapshot carries the SCREEN but not private modes
            // (the raw tail incidentally did), and this terminal's own state
            // is what gates wheel forwarding vs local scrollback and
            // plain-drag vs shift-drag selection — without it every tile
            // guessed "no tracking" and scrolling/selection went wrong
            // per-session.
            const modes = (m.mouseReporting ? "\x1b[?1002h" + (m.mouseSgr ? "\x1b[?1006h" : "") : "")
              + (m.bracketedPaste ? "\x1b[?2004h" : "")
              + (m.cursorHidden ? "\x1b[?25l" : "");
            term.write("\x1bc" + m.data + modes, () => {
              term.scrollToBottom();
              term.refresh(0, term.rows - 1);
              rescaleRef.current();
            });
            kbdEnhancedRef.current = typeof m.keyboardEnhanced === "boolean"
              ? m.keyboardEnhanced
              : scanKeyboardProtocol(String(m.data || ""), false);
          } else if (m.type === "output") {
            lastOutputAtRef.current = performance.now();
            term.write(m.data);
            kbdEnhancedRef.current = scanKeyboardProtocol(String(m.data || ""), kbdEnhancedRef.current);
          } else if (m.type === "active_size") {
            // Follow the room's elected size — the tile mirrors reality.
            if (m.cols !== term.cols || m.rows !== term.rows) {
              term.resize(m.cols, m.rows);
              window.setTimeout(() => rescaleRef.current(), 30);
            }
          } else if (m.type === "hello") {
            myIdRef.current = String(m.clientId || "");
          } else if (m.type === "presence" && Array.isArray(m.clients)) {
            const others = (m.clients as Array<{ id?: string; name?: string; color?: string; typing?: boolean }>)
              .filter((c) => String(c.id || "") !== myIdRef.current);
            setViewers(others.map((c) => ({ name: String(c.name || "viewer") })));
            const active = others.find((c) => c.typing);
            setDriver(active ? { name: String(active.name || "someone"), color: String(active.color || "#8b5cf6") } : null);
          }
        } catch { /* non-JSON frame */ }
      };
      sock.onclose = () => {
        noteSocketClosed(url, opened);
        if (disposed || ws !== sock) return;
        scheduleReconnect();
      };
      sock.onerror = () => {
        try { sock.close(); } catch { /* already closing */ }
      };
    };
    connect();
    // Registered below, once the sender exists.
    sendInputRef.current = (data: string, wheel = false) => {
      if (wheel) {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "input", data, ...(document.hasFocus() ? {} : { passive: true }) }));
        }
        return;
      }
      // A keystroke INTO this tile is a genuine user action on it — per the
      // size-ownership model, it should take the size and fit the tile it
      // was typed into. Until now the tile only ever declared the SESSION's
      // mirrored size (from wsUrl's cols/rows, unchanged since connect), so
      // the server's keystroke ownership-transfer had nothing to apply: the
      // tile "won" but never actually resized to itself. Declare the tile's
      // own box fit as an ordinary resize (no claim, no monitor tag) before
      // the input — same pattern as SecondaryPane's fitFocused(), applied on
      // typing here since a wall tile has no separate focus/blur moment.
      const nowFit = performance.now();
      if (ws && ws.readyState === WebSocket.OPEN && nowFit - lastTypeFitAtRef.current > 500) {
        lastTypeFitAtRef.current = nowFit;
        const fitAddon = fitRef.current;
        const boxEl = boxRef.current;
        const t = termRef.current;
        if (fitAddon && boxEl && t && boxEl.clientWidth >= 60 && boxEl.clientHeight >= 40) {
          const dims = fitAddon.proposeDimensions();
          if (dims?.cols && dims?.rows && dims.cols >= 20 && dims.rows >= 5
            && (t.cols !== dims.cols || t.rows !== dims.rows)) {
            t.resize(dims.cols, dims.rows);
            ws.send(JSON.stringify({ type: "resize", cols: dims.cols, rows: dims.rows }));
          }
        }
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        pendingInput.push({ data, at: Date.now() });
        if (pendingInput.length > 200) pendingInput.shift();
        markDown();
        if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
          reconnectAttempt = 0;
          connect();
        }
        return;
      }
      ws.send(JSON.stringify({ type: "input", data, ...(document.hasFocus() ? {} : { passive: true }) }));
    };
    onSender?.(sendInputRef.current);
    const hiddenReconnect = { hiddenAt: 0 };
    const onVisibility = () => {
      if (document.hidden) { hiddenReconnect.hiddenAt = Date.now(); return; }
      // Same stale-canvas risk as the full-screen terminal: repaint on the
      // way back rather than waiting for a scroll to invalidate it.
      requestAnimationFrame(() => {
        const t = termRef.current;
        if (t) { try { t.refresh(0, t.rows - 1); } catch { /* disposed */ } }
      });
      const away = hiddenReconnect.hiddenAt ? Date.now() - hiddenReconnect.hiddenAt : 0;
      hiddenReconnect.hiddenAt = 0;
      if (!ws || ws.readyState !== WebSocket.OPEN || away > 60000) {
        reconnectAttempt = 0;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    const onWindowFocus = () => {
      if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        reconnectAttempt = 0;
        connect();
      }
    };
    window.addEventListener("focus", onWindowFocus);
    const focusTimer = window.setTimeout(() => { if (terminalMayTakeFocus()) term.focus(); }, 50);
    return () => {
      disposed = true;
      window.clearTimeout(focusTimer);
      window.clearTimeout(reconnectTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onWindowFocus);
      try { ws?.close(); } catch { /* closing */ }
      sendInputRef.current = null;
      onSender?.(null);
      term.options.disableStdin = true;
      term.options.cursorBlink = false;
      window.clearTimeout(downChromeTimer);
      setConn(null);
      setViewers([]);
      setDriver(null);
      voiceHoldRef.current?.dispose();
      setFind(null);
      findIndexRef.current = -1;
      term.blur();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, wsBase, room, userName]);

  return (
    <div
      className={"switcher-live-tile" + (live ? " is-live" : "")}
      // The terminal's own background: the partial-row remainder above the
      // bottom-anchored screen otherwise shows the CARD's background as a
      // pale strip — the "space on top".
      style={{ background: (theme as { background?: string } | undefined)?.background }}
      onClick={(e) => {
        if (live) {
          e.stopPropagation();
          return;
        }
        // Unfocused tiles ignore pointer events inside xterm. Open the
        // link on this first click as well as letting it focus the tile.
        const term = termRef.current;
        const url = term && terminalUrlAtPoint(term, e.clientX, e.clientY);
        if (url) openTerminalLink(url, onOpenViewRef.current, e);
      }}
      onPointerDown={live ? (e) => e.stopPropagation() : undefined}
    >
      <div className="switcher-focus-term" ref={boxRef} />
      {queued.length > 0 && (
        // Over the terminal, never beside it: taking room would resize the session.
        <button type="button" className={"switcher-tile-queued" + (queuedFresh ? " fresh" : "")}
                title={`Queued — goes when this turn ends:\n${queued.map((q) => `• ${q.message.slice(0, 140)}${q.message.length > 140 ? "…" : ""}`).join("\n")}\nClick to see, edit or cancel it.`}
                onClick={(e) => { e.stopPropagation(); onFullscreenRef.current(); }}>
          ⧗ {queued.length === 1 ? "1 queued" : `${queued.length} queued`} · sends when this turn ends
        </button>
      )}
      {voiceInterim !== null && (
        <div className="voice-overlay" aria-hidden="true">
          <span className="voice-dot" />
          <span className={voiceInterim ? "voice-text" : "voice-text muted"}>
            {voiceInterim || "Listening… release Space to insert"}
          </span>
        </div>
      )}
      {live && (
        <div className="switcher-live-chrome" onClick={(e) => e.stopPropagation()}>
          {/* At this zoom every tile is a terminal; "live" said nothing.
              Only a dropped link is worth a word. */}
          {conn === "down" && <span className="switcher-focus-label down">reconnecting…</span>}
          {driver && (
            <span className="switcher-live-driver" title={driver.name + " is typing in this session"}>
              <span className="driver-dot" style={{ background: driver.color }} />
              {driver.name}
            </span>
          )}
          {viewers.length > 0 && (
            <span
              className="switcher-live-viewers"
              title={viewers.map((v) => v.name).join(", ") + " also connected"}
            >
              <PersonGlyph />
              {viewers.length}
              {viewers.some((v) => /agent|hopa|\(pane\)/i.test(v.name)) && <b className="viewer-agent">AI</b>}
            </span>
          )}
          {offGrid && (
            // Say WHY the tile is cropped. Without this the session just
            // looks broken; with it, the size is visibly someone else's
            // choice, and both remedies are one gesture away.
            <button
              type="button"
              className="switcher-tile-offgrid"
              title={
                `This session's terminal is ${offGrid.cols}×${offGrid.rows}, larger than the tile`
                + (driver ? ` — ${driver.name} is using it right now` : viewers.length ? " — another client holds the size" : "")
                + ".\n⌥-drag to pan. Click to resize the session to fit this tile."
              }
              onClick={(e) => {
                e.stopPropagation();
                panRef.current = null; // back to the automatic anchor
                claimRef.current(() => settleRef.current?.(0));
              }}
            >
              <span className="offgrid-glyph" aria-hidden="true">⤢</span>
              {offGrid.cols}×{offGrid.rows}
            </button>
          )}
          {find && (
            <span className="switcher-tile-find" onClick={(e) => e.stopPropagation()}>
              <input
                ref={findInputRef}
                value={find.query}
                placeholder="Find…"
                onChange={(e) => runTileFind(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") { e.preventDefault(); closeTileFind(); }
                  else if (e.key === "Enter") { e.preventDefault(); runTileFind(find.query, e.shiftKey ? -1 : 1); }
                }}
              />
              <em>{find.total > 0 ? find.index + "/" + find.total : find.query ? "0" : ""}</em>
              <button type="button" aria-label="Close find" onClick={closeTileFind}>✕</button>
            </span>
          )}
          <button type="button" title="Full screen (⌘⏎)" aria-label="Open session full screen" onClick={onFullscreen}>⛶</button>
          <button type="button" title="Unfocus" aria-label="Unfocus tile" onClick={onUnfocus}>✕</button>
        </div>
      )}
    </div>
  );
};


const NO_PARTNERS: Partner[] = [];

export const SessionSwitcher = ({
  open,
  sessions,
  currentRoom,
  onClose,
  dismissable = true,
  onSwitch: switchLocal,
  onRefresh,
  onNotice,
  tileWsBase,
  onFocusSession,
  onFocusedChange,
  focusRequest,
  folders = [],
  userName,
  terminalTheme,
  onOpenSettings,
  onOpenMessages,
  messagesFresh,
  onOpenAnswers,
  answersUnread = 0,
  themeMode,
  onThemeChange,
  onToggleKeyboard,
  onFind,
  onOpenViews,
  onOpenCodexApp,
  onOpenDesktop,
  onOpenCheckbacks,
  sidebarDocked = false,
  partners = NO_PARTNERS,
  ownerFilter,
  onPartnersChanged,
  onOpenPartnerSession,
  covered = false,
  wallLead,
  searchPortal = null,
  onFilterChange,
  scope: scopeProp,
  createSignal = 0,
  createName
}: Props) => {
  // View state survives a REFRESH but not a new tab: sessionStorage, not
  // localStorage. Reloading the page (or hop reconnecting) used to dump the
  // filter you had typed, the tile you had focused, and where you were
  // scrolled — none of which is shareable state that belongs in the URL,
  // and all of which you expect to still be there afterwards.
  const [filter, setFilter] = useState(() => {
    try { return sessionStorage.getItem("hay_switcher_filter") || ""; } catch { return ""; }
  });
  useEffect(() => {
    try {
      if (filter) sessionStorage.setItem("hay_switcher_filter", filter);
      else sessionStorage.removeItem("hay_switcher_filter");
    } catch { /* private mode */ }
  }, [filter]);
  const onFilterChangeRef = useRef(onFilterChange);
  onFilterChangeRef.current = onFilterChange;
  useEffect(() => { onFilterChangeRef.current?.(open ? filter : ""); }, [filter, open]);
  const ownFilterState = useOwnerFilter(partners);
  const owners = ownerFilter ?? ownFilterState;
  const owner = owners.owner;
  const roster = useMemo(() => sessionsForOwner(sessions, onOpenPartnerSession ? partners : NO_PARTNERS, owner),
    [sessions, partners, owner, onOpenPartnerSession]);
  const onSwitch = (s: SwitcherSession) => s.partner ? onOpenPartnerSession?.(sessionKey(s)) : switchLocal(s);
  const partnerCtx = { notice: onNotice, refresh: () => { onRefresh(); onPartnersChanged?.(); } };
  const [originScope, setOriginScope] = useState<SessionOriginScope>(scopeProp ?? "user");
  // Tile zoom: bigger tiles show more of each terminal preview.
  const [zoom, setZoom] = useState(() => {
    const saved = localStorage.getItem("hay_tile_zoom");
    if (saved !== null && /^\d+$/.test(saved)) {
      return Math.min(Number(saved), ZOOM_LEVELS.length - 1);
    }
    const legacy = localStorage.getItem("hay_tile_size");
    if (legacy && legacy in LEGACY_ZOOM) return LEGACY_ZOOM[legacy];
    return DEFAULT_ZOOM;
  });
  // Grid content width, kept fresh across viewport/panel resizes — it decides
  // how far the zoom ladder is climbable on THIS screen.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Where you were scrolled on the wall, restored once the cards exist.
  const scrollRestoredRef = useRef(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      try { sessionStorage.setItem("hay_switcher_scroll", String(el.scrollTop)); } catch { /* private mode */ }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [open]);
  useEffect(() => {
    if (!open || scrollRestoredRef.current) return;
    let saved = 0;
    try { saved = Number(sessionStorage.getItem("hay_switcher_scroll") || 0); } catch { /* private mode */ }
    if (!saved) { scrollRestoredRef.current = true; return; }
    // Cards mount over a couple of frames; retry briefly until the wall is
    // tall enough for the offset to mean anything.
    let tries = 0;
    const tick = () => {
      const el = scrollRef.current;
      if (!el) return;
      if (el.scrollHeight > el.clientHeight + saved || tries++ > 20) {
        el.scrollTop = saved;
        scrollRestoredRef.current = true;
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [open]);
  const [gridWidth, setGridWidth] = useState(0);
  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const w = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      setGridWidth(w > 0 ? w : 0);
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);
  // Ceiling: the first level that lays out as ONE full-width column. A tile
  // already spanning the whole grid has nothing left to grow into.
  const maxZoom = useMemo(() => {
    if (!gridWidth) return ZOOM_LEVELS.length - 1;
    for (let i = 0; i < ZOOM_LEVELS.length; i++) {
      if (Math.floor((gridWidth + GRID_GAP) / (ZOOM_LEVELS[i].min + GRID_GAP)) <= 1) return i;
    }
    return ZOOM_LEVELS.length - 1;
  }, [gridWidth]);
  const effectiveZoom = Math.min(zoom, maxZoom);
  const zoomLevel = ZOOM_LEVELS[effectiveZoom];
  // Above the threshold every active tile is one click away from being a real
  // terminal (the focused tile below). Announced once per open via onNotice;
  // the ⌨ chip in the header is the standing indicator.
  const interactiveTiles = effectiveZoom >= INTERACTIVE_ZOOM && !!tileWsBase;
  // A tile becomes a terminal when it comes within half a screen of view,
  // and stays one while the wall is up; until then it shows its preview.
  // Opening the wall built every tile's terminal at once — 50 on Jian's
  // wall — and each one's font measure laid out all the tiles already
  // there: the Mac app froze for 1.5s or more on every open (measured in
  // WebKit with 50 sessions, 2026-11-26).
  const [termKeys, setTermKeys] = useState<ReadonlySet<string>>(() => new Set());
  const termObserverRef = useRef<IntersectionObserver | null>(null);
  useEffect(() => {
    if (!open || !interactiveTiles) {
      setTermKeys((prev) => (prev.size ? new Set() : prev));
      return;
    }
    if (typeof IntersectionObserver === "undefined") return;
    // One new terminal per frame: each one's font measure lays the page out,
    // and a row scrolled in at once made one long stall of several.
    const queue: string[] = [];
    let raf = 0;
    const pump = () => {
      raf = 0;
      const k = queue.shift();
      if (!k) return;
      setTermKeys((prev) => {
        if (prev.has(k)) return prev;
        const next = new Set(prev);
        next.add(k);
        return next;
      });
      if (queue.length) raf = requestAnimationFrame(pump);
    };
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const k = (e.target as HTMLElement).dataset.sessionKey;
        if (e.isIntersecting && k && !queue.includes(k)) queue.push(k);
      }
      if (queue.length && !raf) raf = requestAnimationFrame(pump);
    }, { rootMargin: "50% 0px 50% 0px" });
    termObserverRef.current = io;
    document.querySelectorAll<HTMLElement>(".switcher-card[data-session-key]").forEach((el) => io.observe(el));
    return () => { io.disconnect(); termObserverRef.current = null; if (raf) cancelAnimationFrame(raf); };
  }, [open, interactiveTiles]);
  // Cards that appear later (scrolling a filter, a new session) are watched
  // too; observing one already watched is a no-op.
  useEffect(() => {
    const io = termObserverRef.current;
    if (!io) return;
    document.querySelectorAll<HTMLElement>(".switcher-card[data-session-key]").forEach((el) => io.observe(el));
  });
  // No IntersectionObserver (very old engines): every tile is a terminal, as before.
  const tileIsTerminal = (key: string) =>
    typeof IntersectionObserver === "undefined" || termKeys.has(key);
  const noticedInteractiveRef = useRef(false);
  useEffect(() => { if (open) noticedInteractiveRef.current = false; }, [open]);
  const changeZoom = (next: number) => {
    const clamped = Math.max(0, Math.min(next, maxZoom));
    if (clamped === effectiveZoom) return;
    if (clamped >= INTERACTIVE_ZOOM && effectiveZoom < INTERACTIVE_ZOOM && tileWsBase && !noticedInteractiveRef.current) {
      noticedInteractiveRef.current = true;
      onNotice("Tiles are interactive at this zoom — click one to type in it (⌘⏎ full screen, ⌘. release)");
    }
    setZoom(clamped);
    localStorage.setItem("hay_tile_zoom", String(clamped));
  };
  // Organization mode: recent (tiers), project (grouped by workdir), or manual
  // (a persisted drag order). Persisted so the choice sticks across sessions.
  const [sortMode, setSortMode] = useState<SwitcherSortMode>(() => {
    const saved = localStorage.getItem("hay_sort_mode");
    return saved === "project" || saved === "manual" || saved === "used" ? saved : "recent";
  });
  const changeSortMode = (mode: SwitcherSortMode) => {
    setSortMode(mode);
    localStorage.setItem("hay_sort_mode", mode);
    // A deliberate re-sort is the one time reordering is EXPECTED — drop the
    // frozen capture so the new mode lays out fresh.
    frozenOrderRef.current = null;
  };
  // Project view density: sectional (a header per project) vs compact (one
  // continuous grid — the card's workdir line already names the project).
  // Sections waste rows when most projects hold one or two sessions.
  const [projectCompact, setProjectCompact] = useState(() => localStorage.getItem("hay_project_compact") === "1");
  const changeProjectCompact = (compact: boolean) => {
    setProjectCompact(compact);
    localStorage.setItem("hay_project_compact", compact ? "1" : "0");
  };
  // Manual drag order: the ordered list of session keys. Seeded lazily from
  // the current recency order the first time the user drags, so nothing jumps.
  const [manualOrder, setManualOrder] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("hay_manual_order_v1") || "[]");
      return Array.isArray(saved) ? saved.filter((k) => typeof k === "string") : [];
    } catch {
      return [];
    }
  });
  const persistManualOrder = (order: string[]) => {
    setManualOrder(order);
    try {
      localStorage.setItem("hay_manual_order_v1", JSON.stringify(order));
    } catch {
      /* quota — order is best-effort */
    }
  };
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  // A file dragged over a card: that card is the drop target (upload).
  const [fileDropKey, setFileDropKey] = useState<string | null>(null);
  const tileSendersRef = useRef(new Map<string, (data: string) => void>());
  const isFileDrag = (dt: DataTransfer | null) =>
    !!dt && (Array.from(dt.types || []).includes("Files") || Array.from(dt.items || []).some((i) => i.kind === "file"));
  // iOS Safari delivers a Files-app drop through items, with `files` empty;
  // desktop browsers fill both.
  const filesFrom = (dt: DataTransfer | null): File[] => {
    const files = Array.from(dt?.files || []);
    if (files.length === 0) {
      for (const item of Array.from(dt?.items || [])) {
        const f = item.kind === "file" ? item.getAsFile() : null;
        if (f) files.push(f);
      }
    }
    return files;
  };
  // Drop on a card = upload to THAT session, same endpoint the full-screen
  // terminal uses. The card's reorder handlers used to preventDefault a file
  // drop and do nothing with it — on a phone, where the wall is the whole
  // UI, that was "drag and drop does nothing". A live tile gets the paths
  // typed into it; anything else gets told where the file landed.
  const uploadFilesTo = async (s: SwitcherSession, files: File[]) => {
    if (files.length === 0) return;
    const key = sessionKey(s);
    onNotice(files.length === 1 ? `Adding ${files[0].name} to ${s.displayName}…` : `Adding ${files.length} files to ${s.displayName}…`);
    const landed: string[] = [];
    // Files already on this machine: their own paths, nothing copied.
    const located = await locateDroppedFiles(key, files);
    let uploaded = 0;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (located[i]) { landed.push(String(located[i])); continue; }
      try {
        const res = await fetch(`/api/sessions/upload?name=${encodeURIComponent(key)}&filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
        const data = await res.json().catch(() => null) as { path?: string; error?: string } | null;
        if (!res.ok) { onNotice(data?.error || `Upload failed (${res.status})`); return; }
        if (data?.path) { landed.push(String(data.path)); uploaded += 1; }
      } catch {
        onNotice("Upload failed");
        return;
      }
    }
    if (landed.length === 0) return;
    const paste = pasteableUploadPaths(landed);
    const send = tileSendersRef.current.get(key);
    if (send) {
      send(paste);
      onNotice(uploaded === 0 ? (landed.length === 1 ? `Pasted ${landed[0]}` : `${landed.length} paths pasted`)
        : landed.length === 1 ? `Uploaded to ${landed[0]}` : `${uploaded} of ${landed.length} uploaded — paths pasted`);
    } else {
      try { await navigator.clipboard?.writeText(paste); } catch { /* no clipboard: the notice still names the path */ }
      onNotice(`${uploaded === 0 ? "" : "Uploaded — "}${landed.join(", ")} — path copied; open ${s.displayName} to paste it`);
    }
  };
  const [menu, setMenu] = useState<MenuRequest>(null);

  // The wall's own background: the actions that create things, plus the view
  // controls that otherwise live only in the header. Same words as the
  // buttons — right-click is a shortcut, never a second vocabulary.
  const openWallMenu = (e: ReactMouseEvent) => {
    // Only the empty wall — a right-click on a card belongs to that card.
    if ((e.target as HTMLElement)?.closest?.(".switcher-card, .switcher-row, .switcher-group-label, .switcher-top")) return;
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "New session", onSelect: () => setCreating(true) },
        ...(sortMode === "manual" ? [{ label: "New folder", onSelect: () => { void createFolder(); } }] : []),
        { kind: "separator" as const },
        { label: "Sort by recent", onSelect: () => changeSortMode("recent"), disabled: sortMode === "recent" },
        { label: "Group by project", onSelect: () => changeSortMode("project"), disabled: sortMode === "project" },
        { label: "Sort by activity", onSelect: () => changeSortMode("used"), disabled: sortMode === "used" },
        { label: "Manual order", onSelect: () => changeSortMode("manual"), disabled: sortMode === "manual" },
        { kind: "separator" as const },
        { label: "Zoom in", onSelect: () => changeZoom(effectiveZoom + 1), hint: "+", disabled: effectiveZoom >= maxZoom },
        { label: "Zoom out", onSelect: () => changeZoom(effectiveZoom - 1), hint: "−", disabled: effectiveZoom <= 0 }
      ]
    });
  };

  const openFolderMenu = (e: ReactMouseEvent, folder: SwitcherFolder) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "Rename folder…", onSelect: () => { void renameFolder(folder); } },
        { label: "Delete folder", danger: true, onSelect: () => { void deleteFolder(folder); } },
        { kind: "separator" as const },
        { label: "New folder", onSelect: () => { void createFolder(); } }
      ]
    });
  };

  // Folder mutations go straight to the daemon: folders are shared structure,
  // not client preference, so they must not live in localStorage the way the
  // manual ORDER does.
  const folderApi = async (path: string, body: unknown, failure: string) => {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({} as { error?: string }));
        onNotice(data.error || failure);
        return false;
      }
      onRefresh();
      return true;
    } catch {
      onNotice(failure);
      return false;
    }
  };
  // Returns the created folder (the daemon mints the id) so "New folder…"
  // from a session's menu can file the session into it in the same gesture.
  const createFolderNamed = async (name: string): Promise<SwitcherFolder | null> => {
    try {
      const res = await fetch("/api/folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name })
      });
      const data = await res.json().catch(() => ({} as { error?: string; folder?: SwitcherFolder }));
      if (!res.ok || !data.folder?.id) {
        onNotice(data.error || "Could not create folder");
        return null;
      }
      onRefresh();
      return { id: data.folder.id, name: data.folder.name || name };
    } catch {
      onNotice("Could not create folder");
      return null;
    }
  };
  const createFolder = async () => {
    const name = window.prompt("Folder name")?.trim();
    if (!name) return;
    if (await createFolderNamed(name)) onNotice(`Created ${name}`);
  };
  const renameFolder = async (folder: SwitcherFolder) => {
    const name = window.prompt("Rename folder", folder.name)?.trim();
    if (!name || name === folder.name) return;
    await folderApi("/api/folders/rename", { id: folder.id, name }, "Could not rename folder");
  };
  const deleteFolder = async (folder: SwitcherFolder) => {
    // Deleting a folder releases its sessions; it never kills them, so this
    // needs no scarier confirmation than the sentence itself.
    if (!window.confirm(`Delete folder "${folder.name}"? Its sessions move back to unfiled.`)) return;
    await folderApi("/api/folders/delete", { id: folder.id }, "Could not delete folder");
  };
  const fileSession = async (key: string, folderId: string | null) => {
    const peer = readPartnerKey(key);
    if (peer) {
      const label = folders.find((f) => f.id === folderId)?.name || "";
      await actions.filePartnerSession(partnerCtx, peer.partner, peer.session, folderId, label);
      return;
    }
    await folderApi("/api/sessions/move", { internalName: key, folderId }, "Could not move session");
  };

  // Drag auto-scroll: a manual reorder often has to travel past a screenful
  // of tiles, and HTML5 drag blocks normal scrolling — so while a drag is
  // near the top/bottom edge, glide the wall's scroll container. Speed ramps
  // with edge proximity; dragEnter on newly revealed cards keeps reordering
  // live as the page moves under the drag.
  useEffect(() => {
    if (!dragKey) return;
    let pointerY = -1;
    let raf = 0;
    const EDGE = 110;
    const onDragOver = (e: DragEvent) => { pointerY = e.clientY; };
    const step = () => {
      const sc = scrollRef.current;
      if (sc && pointerY >= 0) {
        const rect = sc.getBoundingClientRect();
        if (pointerY < rect.top + EDGE) {
          sc.scrollTop -= Math.ceil(((rect.top + EDGE - pointerY) / EDGE) * 22);
        } else if (pointerY > rect.bottom - EDGE) {
          sc.scrollTop += Math.ceil(((pointerY - (rect.bottom - EDGE)) / EDGE) * 22);
        }
      }
      raf = requestAnimationFrame(step);
    };
    window.addEventListener("dragover", onDragOver);
    raf = requestAnimationFrame(step);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      cancelAnimationFrame(raf);
    };
  }, [dragKey]);
  // A focused tile is a live terminal: making the whole card draggable would
  // hijack text selection inside it. So it becomes draggable only while the
  // pointer is down on its HEADER — grab the title bar to move it, drag
  // inside the terminal to select text.
  const [dragArmKey, setDragArmKey] = useState<string | null>(null);
  useEffect(() => {
    if (!dragArmKey) return;
    const disarm = () => setDragArmKey(null);
    window.addEventListener("pointerup", disarm);
    window.addEventListener("dragend", disarm);
    return () => {
      window.removeEventListener("pointerup", disarm);
      window.removeEventListener("dragend", disarm);
    };
  }, [dragArmKey]);
  // Live reorder while dragging: dragging over a card moves the dragged
  // session to that card's index immediately, so the grid reflows in real
  // time and the drop is just a release. Index-move semantics keep this
  // stable (the classic sortable-hover pattern): after the move the hovered
  // card occupies the dragged card's old index, so re-entering it computes
  // from === to and no-ops instead of oscillating. Seeds the order from the
  // current visual sequence on first drag so untouched sessions keep place.
  const moveManual = (from: string | null, to: string) => {
    if (!from || from === to) return;
    // Seed and extend from EVERY session, never from what is on screen: a
    // first drag while a filter was active used to seed the order from the
    // visible matches alone, which silently banished every hidden session to
    // the end of the wall. The move itself is then computed in the full
    // order, so "put this next to that" survives clearing the filter.
    const current = orderedAllKeysRef.current;
    const base = manualOrder.length ? manualOrder.slice() : current.slice();
    for (const k of current) if (!base.includes(k)) base.push(k);
    const fromIdx = base.indexOf(from);
    const toIdx = base.indexOf(to);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
    base.splice(fromIdx, 1);
    base.splice(toIdx, 0, from);
    persistManualOrder(base);
  };
  const [sheet, setSheet] = useState<Sheet | null>(null);
  // The wall's single interactive tile. Cleared on close / zooming below the
  // interactive threshold.
  const [focusedKey, setFocusedKey] = useState<string | null>(() => {
    try { return sessionStorage.getItem("hay_switcher_focus"); } catch { return null; }
  });
  useEffect(() => {
    try {
      if (focusedKey) sessionStorage.setItem("hay_switcher_focus", focusedKey);
      else sessionStorage.removeItem("hay_switcher_focus");
    } catch { /* private mode */ }
  }, [focusedKey]);
  // The key the HUMAN focused (click, Enter, start, create), as opposed to
  // the wall pre-focusing the current session as it opens. The live tile
  // takes the session's size only for the former.
  const deliberateFocusRef = useRef<string | null>(null);
  // A session engaged in place owns the keyboard from the click, but its
  // terminal takes focus only once the tile has connected — on a busy wall
  // that can be a second or more. Keys typed in that gap were taken for
  // type-to-filter: they dropped the session and landed in the search box.
  // Until the tile's terminal has focus, they go to the session instead
  // (held here until its connection can take them).
  const engagingRef = useRef<{ key: string; at: number } | null>(null);
  const earlyKeysRef = useRef<{ key: string; data: string[] } | null>(null);
  const ENGAGE_GRACE_MS = 8000;
  useEffect(() => {
    if (engagingRef.current && engagingRef.current.key !== focusedKey) { engagingRef.current = null; earlyKeysRef.current = null; }
  }, [focusedKey]);
  useEffect(() => {
    // Ends when the keyboard lands somewhere on purpose: the tile's own
    // terminal (its guard takes over) or the search box.
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.(".switcher-live-tile, .switcher-focus-tile") || t === filterInputRef.current) engagingRef.current = null;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  useEffect(() => { if (!open) { setFocusedKey(null); deliberateFocusRef.current = null; } }, [open]);
  useEffect(() => { if (!interactiveTiles) setFocusedKey(null); }, [interactiveTiles]);
  const [renameDraft, setRenameDraft] = useState("");
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  creatingRef.current = creating;
  const [createDraft, setCreateDraft] = useState("");
  useEffect(() => {
    if (createSignal <= 0) return;
    setCreating(true);
    if (createName) setCreateDraft(createName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createSignal]);
  // Where the new session starts. Remembered across creates: several
  // sessions in a row usually belong to the same project.
  const [createCwd, setCreateCwd] = useState(() => {
    try { return localStorage.getItem("hay_create_cwd") || ""; } catch { return ""; }
  });
  const recentCwds = useMemo(() => {
    const seen = new Set<string>();
    return [...sessions]
      .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))
      .map((s) => (s.cwd || "").replace(/^\/Users\/[^/]+(?=\/|$)/, "~"))
      .filter((c) => c && !seen.has(c) && seen.add(c))
      .slice(0, 8);
  }, [sessions]);
  // What a new session boots into: a plain shell, or straight into an agent.
  // Maps to the create API's `startup` command.
  const [createType, setCreateType] = useState<"terminal" | "claude" | "codex" | "antigravity">("terminal");
  // The agents' logins on the host (one per config root). Fetched when the
  // wall opens; labels and pickers appear only where there is a choice.
  const [agentHomes, setAgentHomes] = useState<AgentHomes>({ claude: [], codex: [] });
  const loadAgentHomes = () => {
    fetch("/api/agent-homes", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d && Array.isArray(d.claude) && Array.isArray(d.codex)) setAgentHomes({ ...d, antigravity: Array.isArray(d.antigravity) ? d.antigravity : [] }); })
      .catch(() => { /* no accounts info: nothing labelled */ });
  };
  useEffect(() => { loadAgentHomes(); return onAccountsMaybeChanged(loadAgentHomes); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const homesFor = (agent?: string | null): AgentHome[] =>
    (agent === "claude" || agent === "codex" ? agentHomes[agent] : agent === "antigravity" ? agentHomes.antigravity || [] : []);
  // The account a NEW agent session starts in; "" = the agent's default.
  const [createHome, setCreateHome] = useState("");
  const startupFor = (t: "terminal" | "claude" | "codex" | "antigravity") => (t === "claude" ? "claude" : t === "codex" ? "codex" : t === "antigravity" ? "agy" : "");
  // Rendered by BOTH create forms. submitCreate has always sent createType, but
  // only the top-bar form let you set it, so creating a session inside a folder
  // silently produced whatever was last chosen — a plain terminal by default,
  // with no way to ask for claude or codex from the ＋ on a folder.
  const createTypePicker = () => (
    <div className="switcher-create-type" role="radiogroup" aria-label="Session type">
      {(["terminal", "claude", "codex", "antigravity"] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={createType === t}
          className={"create-type" + (createType === t ? " on" : "")}
          onClick={() => setCreateType(t)}
        >{t === "terminal" ? "Terminal" : t === "claude" ? "Claude" : t === "codex" ? "Codex" : "Antigravity"}</button>
      ))}
      {createType !== "terminal" && homesFor(createType).length > 1 && (
        <select
          className="create-account"
          aria-label={`${createType === "claude" ? "Claude" : createType === "codex" ? "Codex" : "Antigravity"} account`}
          title="Which login this session runs as (its config directory)"
          value={createHome}
          onChange={(e) => setCreateHome(e.target.value)}
        >
          {homesFor(createType).some((h) => h.keepLast) && <option value="">Account with room</option>}
          {homesFor(createType).map((h) => (
            <option key={h.dir} value={h.isDefault && !h.keepLast ? "" : h.dir}>{describeAccount(h)}{h.keepLast ? " · used last" : ""}</option>
          ))}
        </select>
      )}
    </div>
  );
  // When set, the next created session is filed here (the folder header's +).
  const [createInFolder, setCreateInFolder] = useState<SwitcherFolder | null>(null);
  const [, setTick] = useState(0);
  // Preview cache survives page reloads via sessionStorage: a freshly loaded
  // page paints last-known screens instantly instead of a wall of blanks.
  const previewCacheRef = useRef<Map<string, PreviewFrame> | null>(null);
  if (!previewCacheRef.current) {
    const seeded = new Map<string, PreviewFrame>();
    try {
      const saved = JSON.parse(sessionStorage.getItem("hop_preview_cache_v1") || "[]") as Array<[string, string]>;
      // Text-only on purpose: the reload seed just needs to paint something
      // instantly; color arrives with the first live refresh.
      for (const [k, v] of saved) seeded.set(k, { text: v });
    } catch { /* corrupt or absent — start empty */ }
    previewCacheRef.current = seeded;
  }
  const persistPreviewCache = () => {
    try {
      const entries = Array.from(previewCacheRef.current!.entries()).map(
        ([k, v]) => [k, v.text.length > 4000 ? v.text.slice(-4000) : v.text] as [string, string]
      );
      sessionStorage.setItem("hop_preview_cache_v1", JSON.stringify(entries));
    } catch { /* quota — previews are best-effort */ }
  };
  const longPressRef = useRef<{ timer: number; startX: number; startY: number } | null>(null);
  // Set when a long-press opened the sheet, so the click that fires on finger
  // release doesn't also switch sessions.
  const suppressTapRef = useRef(false);

  const visibleSessions = useMemo(
    () => filterSessionsByOrigin(roster, originScope),
    [roster, originScope]
  );
  // Read once per session-list refresh rather than per card: every tile on a
  // 30-session wall hitting localStorage on each of the wall's frequent
  // re-renders is a synchronous cost the tile previews cannot absorb. The
  // 5s poll's new array is also what re-reads markers the panel just wrote.
  const viewsSeen = useMemo(() => loadViewsSeen(), [sessions]);
  const unseenViewSessions = useMemo(
    () => visibleSessions.filter((s) => hasUnseenViews(sessionKey(s), s.views?.latestAt, viewsSeen)).length,
    [visibleSessions, viewsSeen]
  );
  // Parked sessions leave the wall but stay one glance away in a collapsed
  // section — and the FILTER still searches them, so a parked session is
  // never more than ⌘K + a few letters from coming back.
  const wallSessions = useMemo(() => visibleSessions.filter((s) => !s.parked), [visibleSessions]);
  const parkedSessions = useMemo(() => visibleSessions.filter((s) => s.parked), [visibleSessions]);
  const [parkedOpen, setParkedOpen] = useState(false);
  // While the switcher is OPEN the wall's ORDER freezes at what the user
  // first saw: attention/recency resorting yanked tiles around mid-scan
  // (and out from under a focused tile's hands). Contents still refresh —
  // fresh session objects are looked up by key — and activity shows IN
  // PLACE (the active-now glow + attention dots) instead of as movement.
  // The order recaptures on reopen or when the user changes scope/sort;
  // sessions that vanish drop out; brand-new ones append at the end rather
  // than reshuffling the wall.
  const frozenOrderRef = useRef<{ mode: "tiers" | "project"; hero: string[]; groups: Array<{ label: string; rows: string[] }> } | null>(null);
  // The sidebar's scope, when it owns it. Like a click on the wall's own
  // control: a different population, so the frozen order goes too.
  useEffect(() => {
    if (!scopeProp || scopeProp === originScope) return;
    setOriginScope(scopeProp);
    frozenOrderRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeProp]);
  // Search results freeze the same way, per QUERY: the order you see is the
  // order at the moment you searched. Score ties break on attention and
  // recency, and manual mode's unplaced rows sort by name, so without this a
  // bell, an activity tick, a rename, or a fresh tagline re-sorted the
  // results under the cursor. New matches join at the end; matches that
  // stop matching drop; a new query, or the user's own drag, recaptures.
  const frozenQueryRef = useRef<
    | { mode: "filter"; query: string; manualOrder: string[]; rows: string[] }
    | { mode: "manual"; query: string; manualOrder: string[]; loose: string[]; folders: Array<{ id: string; rows: string[] }> }
    | null
  >(null);
  useEffect(() => { if (!open) { frozenOrderRef.current = null; frozenQueryRef.current = null; } }, [open]);
  const frozenOwner = useRef(owner);
  // A non-empty query, whichever render branch the model picks for it.
  const searching = filter.trim().length > 0;
  const model = useMemo(() => {
    // A filter query searches EVERYTHING — parked sessions, and every
    // origin whatever the You / Agents tab says (an agent's session was not
    // found from the user tab: Jian, 2026-12-26, "often a empty result while
    // it should return something"). The browsing wall shows only unparked
    // sessions of the chosen origin.
    if (frozenOwner.current !== owner) {
      frozenOrderRef.current = null;
      frozenQueryRef.current = null;
      frozenOwner.current = owner;
    }
    const pool = filter.trim() ? roster : wallSessions;
    const live = buildSwitcherModel(pool, currentRoom, filter, sortMode, manualOrder, folders);
    if (!open) return live;
    const query = filter.trim();
    if (live.mode === "filter" || (live.mode === "manual" && query)) {
      const fq = frozenQueryRef.current;
      const stale = !fq || fq.mode !== live.mode || fq.query !== query || fq.manualOrder !== manualOrder;
      if (stale) {
        frozenQueryRef.current = live.mode === "filter"
          ? { mode: "filter", query, manualOrder, rows: live.rows.map(sessionKey) }
          : {
              mode: "manual", query, manualOrder,
              loose: live.rows.map(sessionKey),
              folders: live.folders.map((f) => ({ id: f.folder.id, rows: f.rows.map(sessionKey) }))
            };
        return live;
      }
      // Membership is as frozen as order. The filter also matches a
      // session's running process and its tagline, and both change under
      // the user's hands — a command typed into the session, an hourly
      // tagline — so a session that matched at search time could stop
      // matching mid-work and vanish from these rows (to reappear, moved,
      // among the screen-text matches below). Frozen keys resolve against
      // the POOL: a session stays where it was until the query changes or
      // the session itself is gone; genuinely new matches join at the end.
      const pin = (frozenKeys: string[], liveRows: SwitcherSession[], poolRows: SwitcherSession[]) => {
        const byKey = new Map(poolRows.map((r) => [sessionKey(r), r]));
        const known = new Set(frozenKeys);
        return [
          ...frozenKeys.map((k) => byKey.get(k)).filter((r): r is SwitcherSession => !!r),
          ...liveRows.filter((r) => !known.has(sessionKey(r)))
        ];
      };
      if (live.mode === "filter" && fq.mode === "filter") {
        return { mode: "filter" as const, rows: pin(fq.rows, live.rows, pool) };
      }
      if (live.mode === "manual" && fq.mode === "manual") {
        const folderIDs = new Set(live.folders.map((f) => f.folder.id));
        const loosePool = pool.filter((r) => !r.folderId || !folderIDs.has(r.folderId));
        return {
          mode: "manual" as const,
          rows: pin(fq.loose, live.rows, loosePool),
          folders: live.folders.map((f) => {
            const fz = fq.folders.find((x) => x.id === f.folder.id);
            return fz ? { folder: f.folder, rows: pin(fz.rows, f.rows, pool.filter((r) => r.folderId === f.folder.id)) } : f;
          })
        };
      }
      return live;
    }
    if (live.mode !== "tiers" && live.mode !== "project") return live;
    let frozen = frozenOrderRef.current;
    if (!frozen || frozen.mode !== live.mode) {
      frozen = live.mode === "tiers"
        ? {
            mode: "tiers",
            hero: live.hero.map(sessionKey),
            groups: live.groups.map((g) => ({ label: g.label, rows: g.rows.map(sessionKey) }))
          }
        : {
            mode: "project",
            hero: [],
            groups: live.groups.map((g) => ({ label: g.label, rows: g.rows.map(sessionKey) }))
          };
      frozenOrderRef.current = frozen;
      return live;
    }
    const byKey = new Map(pool.map((s) => [sessionKey(s), s]));
    const knownKeys = new Set([...frozen.hero, ...frozen.groups.flatMap((g) => g.rows)]);
    const fresh = pool.filter((s) => !knownKeys.has(sessionKey(s)));
    const resolve = (keys: string[]) => keys.map((k) => byKey.get(k)).filter((s): s is SwitcherSession => !!s);
    if (live.mode === "tiers") {
      return {
        mode: "tiers" as const,
        // New sessions join at the end of the hero wall — visible without
        // displacing anything the user is already looking at.
        hero: [...resolve(frozen.hero), ...fresh],
        groups: frozen.groups
          .map((g) => ({ label: g.label, rows: resolve(g.rows) }))
          .filter((g) => g.rows.length > 0),
        currentInHero: live.currentInHero
      };
    }
    // Project mode: a new session lands in its own project's frozen group
    // when one exists, otherwise in a trailing group.
    const groups = frozen.groups.map((g) => ({ label: g.label, rows: resolve(g.rows) }));
    for (const s of fresh) {
      const label = s.type === "port" ? "Ports" : projectKey(s.cwd);
      const g = groups.find((x) => x.label === label);
      if (g) g.rows.push(s);
      else groups.push({ label, rows: [s] });
    }
    return { mode: "project" as const, groups: groups.filter((g) => g.rows.length > 0) };
  }, [open, roster, owner, wallSessions, currentRoom, filter, sortMode, manualOrder, originScope, folders]);

  // ── Keyboard-first palette: ⌘K → type to filter → ↑↓ → Enter, no mouse. ──
  const filterInputRef = useRef<HTMLInputElement>(null);
  const [kbdIndex, setKbdIndex] = useState(0);
  const finePointer = typeof window !== "undefined" && !!window.matchMedia?.("(pointer: fine)").matches;

  // Phone width: the wall becomes the iOS app's screen — one toolbar row
  // (scope · summary · ⋯ · ＋), a pinned search field, and a single column
  // of rows (name, why it wants you, tagline, five lines of screen). The
  // tile wall stays one menu toggle away, as it is in the app.
  const phone = usePhoneLayout();
  const [phoneTiles, setPhoneTiles] = useState(() => {
    try { return localStorage.getItem("hay_phone_tiles") === "1"; } catch { return false; }
  });
  const togglePhoneTiles = () => setPhoneTiles((v) => {
    try { localStorage.setItem("hay_phone_tiles", v ? "0" : "1"); } catch { /* per-device nicety */ }
    return !v;
  });
  const [phoneMenuOpen, setPhoneMenuOpen] = useState(false);
  const phoneRows = phone && !phoneTiles;

  // Content-aware matches: debounced grep over each session's recent screen
  // text (daemon-side, over already-retained output — no index, no polling).
  // Screen-text hits for the current query, as keys: the daemon answers
  // newest-activity first, and re-asking on every poll made the section
  // re-sort under the user's hands — the session being typed in has the
  // newest activity, so it jumped to the front on each keystroke's poll.
  // Hits keep the order they first appeared in for this query; a slow
  // refresh still lets new hits join (at the end) and stale ones leave.
  const [contentHits, setContentHits] = useState<Array<{ key: string; snippet: string }>>([]);
  const contentOrderRef = useRef<{ q: string; keys: string[] }>({ q: "", keys: [] });
  const [contentRefreshTick, setContentRefreshTick] = useState(0);
  // Output matches come from every session too, as name matches do.
  const allSessionsRef = useRef(sessions);
  allSessionsRef.current = sessions;
  const contentMatches = useMemo(() => {
    const byKey = new Map(roster.filter((s) => !s.partner).map((s) => [sessionKey(s), s]));
    return contentHits
      .map((h) => { const session = byKey.get(h.key); return session ? { session, snippet: h.snippet } : null; })
      .filter((m): m is { session: SwitcherSession; snippet: string } => !!m);
  }, [contentHits, roster]);
  // The server caps how many sessions it greps per keystroke; when the fleet
  // exceeds the cap, say so — silence would read as "searched everything".
  const [contentTruncated, setContentTruncated] = useState(false);
  useEffect(() => {
    const q = filter.trim();
    if (!open || q.length < 3) return;
    const t = window.setInterval(() => setContentRefreshTick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [open, filter]);
  useEffect(() => {
    const q = filter.trim();
    if (!open || q.length < 3) {
      setContentHits([]);
      setContentTruncated(false);
      contentOrderRef.current = { q: "", keys: [] };
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/sessions/search?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (cancelled) return;
        const byKey = new Map(allSessionsRef.current.map((s) => [sessionKey(s), s]));
        const hits = new Map<string, string>();
        for (const m of (Array.isArray(data?.matches) ? data.matches : []) as Array<{ internalName?: string; name?: string; snippet?: string }>) {
          const session = byKey.get(m.internalName || "") || byKey.get(m.name || "");
          if (session) hits.set(sessionKey(session), m.snippet || "");
        }
        const frozen = contentOrderRef.current.q === q ? contentOrderRef.current.keys : [];
        const keys = [...frozen.filter((k) => hits.has(k)), ...[...hits.keys()].filter((k) => !frozen.includes(k))];
        contentOrderRef.current = { q, keys };
        setContentHits(keys.map((key) => ({ key, snippet: hits.get(key) || "" })));
        setContentTruncated(data?.truncated === true);
      } catch {
        if (!cancelled) {
          setContentHits([]);
          setContentTruncated(false);
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, filter, contentRefreshTick]);

  // Full-history search: greps ENTIRE transcripts server-side (ripgrep), so
  // it runs only when the user explicitly asks — never per keystroke. Results
  // are pinned to the query they answered; editing the filter discards them.
  const [deepSearch, setDeepSearch] = useState<{
    q: string;
    status: "loading" | "done" | "unavailable";
    rows: Array<{ session: SwitcherSession; snippet: string }>;
  } | null>(null);
  useEffect(() => {
    if (deepSearch && deepSearch.q !== filter.trim()) setDeepSearch(null);
  }, [filter, deepSearch]);
  const runDeepSearch = async () => {
    const q = filter.trim();
    if (q.length < 3) return;
    setDeepSearch({ q, status: "loading", rows: [] });
    try {
      const res = await fetch(`/api/sessions/search?q=${encodeURIComponent(q)}&deep=1`);
      const data = await res.json();
      const byKey = new Map(sessions.map((s) => [s.internalName || s.name, s]));
      const rows = (Array.isArray(data?.matches) ? data.matches : [])
        .map((m: { internalName?: string; name?: string; snippet?: string }) => {
          const session = byKey.get(m.internalName || "") || byKey.get(m.name || "");
          return session ? { session, snippet: m.snippet || "" } : null;
        })
        .filter(Boolean) as Array<{ session: SwitcherSession; snippet: string }>;
      setDeepSearch({ q, status: data?.deepUnavailable ? "unavailable" : "done", rows });
    } catch {
      setDeepSearch({ q, status: "unavailable", rows: [] });
    }
  };

  // Content matches the name filter didn't already surface.
  const extraContentMatches = useMemo(() => {
    // Content hits surface in EVERY mode under a query. They were rendered
    // only by the score-ranked filter branch — which Manual mode never uses
    // (its filter narrows in place) — so anyone living in Manual simply
    // never saw the terminal-output search they were promised.
    if (!filter.trim()) return [];
    const seen = new Set<string>();
    if (model.mode === "filter") model.rows.forEach((r) => seen.add(sessionKey(r)));
    else if (model.mode === "manual") {
      model.rows.forEach((r) => seen.add(sessionKey(r)));
      model.folders.forEach((f) => f.rows.forEach((r) => seen.add(sessionKey(r))));
    } else if (model.mode === "project") {
      model.groups.forEach((g) => g.rows.forEach((r) => seen.add(sessionKey(r))));
    } else {
      model.hero.forEach((r) => seen.add(sessionKey(r)));
      model.groups.forEach((g) => g.rows.forEach((r) => seen.add(sessionKey(r))));
    }
    return contentMatches.filter((m) => !seen.has(sessionKey(m.session)));
  }, [model, contentMatches, filter]);

  // History hits the shallower tiers already showed are noise here — only
  // sessions the user hasn't been offered yet earn a history card.
  const extraDeepMatches = useMemo(() => {
    if (!deepSearch || deepSearch.status !== "done" || deepSearch.q !== filter.trim()) return [];
    const seen = new Set<string>();
    if (model.mode === "filter") model.rows.forEach((r) => seen.add(sessionKey(r)));
    else if (model.mode === "manual") {
      model.rows.forEach((r) => seen.add(sessionKey(r)));
      model.folders.forEach((f) => f.rows.forEach((r) => seen.add(sessionKey(r))));
    }
    extraContentMatches.forEach((m) => seen.add(sessionKey(m.session)));
    const out: Array<{ session: SwitcherSession; snippet: string }> = [];
    const allowed = new Set(roster.map(sessionKey));
    for (const m of deepSearch.rows) {
      if (!allowed.has(sessionKey(m.session))) continue;
      const key = sessionKey(m.session);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(m);
    }
    return out;
  }, [deepSearch, model, extraContentMatches, filter, roster]);

  // Flat navigation order = exactly the visual order: heroes, then group rows
  // (and under a filter: name matches, then on-screen content matches).
  const flatNav = useMemo<SwitcherSession[]>(
    () => {
      if (model.mode === "filter") return [...model.rows, ...extraContentMatches.map((m) => m.session), ...extraDeepMatches.map((m) => m.session)];
      // Folder rows come first because that is their visual order; keyboard
      // ↑/↓ and Enter must traverse what the eye sees, foldered included.
      if (model.mode === "manual") return [...model.folders.flatMap((f) => f.rows), ...model.rows, ...extraContentMatches.map((m) => m.session), ...extraDeepMatches.map((m) => m.session)];
      if (model.mode === "project") return model.groups.flatMap((g) => g.rows);
      return [...model.hero, ...model.groups.flatMap((g) => g.rows)];
    },
    [model, extraContentMatches, extraDeepMatches]
  );
  const navIndexByKey = useMemo(() => {
    const m = new Map<string, number>();
    flatNav.forEach((s, i) => m.set(sessionKey(s), i));
    return m;
  }, [flatNav]);
  // Opening the wall focuses the session the app is ON — once. A deep link
  // like /s/<name>/?view=wall names a session, so landing with nothing
  // focused loses what the URL asked for.
  //
  // ONCE is load-bearing: flatNav changes on every filter keystroke, so an
  // unguarded effect re-anchored the selection to the current session while
  // you typed — and ⌘⏎ then opened THAT instead of the match you were
  // looking at. Filtering owns the selection (top match); this only seeds it.
  const initialFocusDoneRef = useRef(false);
  useEffect(() => { if (!open) initialFocusDoneRef.current = false; }, [open]);
  useEffect(() => {
    if (!open || focusedKey || !currentRoom) return;
    if (initialFocusDoneRef.current || filter) return;
    const current = flatNav.find((s) => (s.internalName || s.name) === currentRoom || s.name === currentRoom);
    if (!current) return;
    initialFocusDoneRef.current = true;
    const key = sessionKey(current);
    deliberateFocusRef.current = null; // the wall's own pre-focus, not an act
    setFocusedKey(key);
    const idx = navIndexByKey.get(key);
    if (typeof idx === "number") {
      setKbdIndex(idx);
      requestAnimationFrame(() => {
        document.querySelector(`[data-nav-index="${idx}"]`)?.scrollIntoView({ block: "center" });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, currentRoom, flatNav, navIndexByKey, filter, focusedKey]);
  // Latest visual order, for reorderManual (defined earlier in the component).
  // Every session in the current scope, in manual order — the canonical list
  // reordering works against, regardless of what the filter is showing.
  const orderedAllKeysRef = useRef<string[]>([]);
  {
    const full = buildSwitcherModel(wallSessions, currentRoom, "", "manual", manualOrder, folders);
    orderedAllKeysRef.current = full.mode === "manual"
      ? [...full.folders.flatMap((f) => f.rows), ...full.rows].map(sessionKey)
      : [];
  }
  // Manual means manual — including for sessions nobody has dragged yet.
  // Placed cards were always immune to activity, but UNPLACED ones sorted by
  // display name at the tail, so the wall still rearranged itself with no
  // user action: creating a session inserted it alphabetically between
  // existing cards, and renaming one (an agent may) slid it somewhere else.
  // Give every newcomer a permanent index the first time the manual wall
  // sees it; after that only a drag can move anything.
  useEffect(() => {
    if (!open || sortMode !== "manual") return;
    const visual = orderedAllKeysRef.current;          // full wall, filter-independent
    if (visual.length === 0) return;
    const placed = new Set(manualOrder);
    if (visual.every((k) => placed.has(k))) return;    // nothing new to pin
    // Keep the order the user is looking at right now, then freeze it.
    const next = [...manualOrder];
    for (const key of visual) if (!placed.has(key)) next.push(key);
    persistManualOrder(next);
  }, [open, sortMode, manualOrder, wallSessions, folders]);

  const flatNavRef = useRef(flatNav);
  flatNavRef.current = flatNav;

  // Default selection: the first session that isn't the current one (Enter on
  // open = jump to most relevant other session); with a filter, the top match.
  useEffect(() => {
    if (!open) return;
    // Anchor the selection on the CURRENT session: a stable, predictable start
    // (arrow keys move from there). Auto-selecting the first OTHER session
    // saved one keypress but made every open feel like the cursor teleported.
    const currentIdx = flatNav.findIndex((s) => currentRoom !== null && (s.internalName === currentRoom || s.name === currentRoom));
    setKbdIndex(filter ? 0 : Math.max(0, currentIdx));
    document.querySelector(".switcher-scroll")?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, filter, originScope, owner]);
  // Background refreshes may shrink the list — keep the selection in range.
  useEffect(() => {
    setKbdIndex((i) => Math.min(i, Math.max(0, flatNav.length - 1)));
  }, [flatNav.length]);

  // Focus the filter on open (fine-pointer devices only — autofocus on mobile
  // would pop the system keyboard over the grid).
  // Not when it opened to create a session (the sidebar's ✎): the name
  // field already has the keyboard, and taking it 40ms later sent the rest
  // of the name being typed into the search box — the create form seemed to
  // fight you. Nor when any other text field has the keyboard.
  useEffect(() => {
    if (!open || !finePointer || covered) return;
    const t = window.setTimeout(() => {
      const a = document.activeElement as HTMLElement | null;
      const typing = !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA") && !a.classList.contains("xterm-helper-textarea") && a !== filterInputRef.current;
      if (creatingRef.current || typing) return;
      filterInputRef.current?.focus();
    }, 40);
    return () => window.clearTimeout(t);
  }, [open, finePointer, covered]);

  // Every visit starts on user-owned sessions. Agent sessions stay one toggle
  // away without competing for the default view.
  const restoredFilterRef = useRef<string>((() => {
    try { return sessionStorage.getItem("hay_switcher_filter") || ""; } catch { return ""; }
  })());
  const openedOnceRef = useRef(false);
  useLayoutEffect(() => {
    if (!open) return;
    // OPENING the wall resets it — but a page that LOADS with the wall
    // already up is not an open, it is a refresh, and it must keep the
    // filter/focus/scroll it restored. Without this the reset ran on mount
    // and wiped the restore a frame after it happened.
    if (!openedOnceRef.current) {
      openedOnceRef.current = true;
      if (restoredFilterRef.current) {
        setSheet(null);
        setCreating(false);
        setCreateDraft("");
        return;
      }
    }
    setOriginScope("user");
    setFilter("");
    setSheet(null);
    setCreating(false);
    setCreateDraft("");
  }, [open]);


  // Keep relative times fresh while open.
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 10000);
    return () => window.clearInterval(id);
  }, [open]);

  useEffect(() => {
    if (!open || covered) return;
    const onKey = (event: KeyboardEvent) => {
      // While the focused tile owns the keyboard, Escape belongs to the
      // remote app (vim, claude) — unfocus is the ✕ or a click outside.
      if (document.activeElement?.closest?.(".switcher-live-tile, .switcher-focus-tile")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        // Escape unwinds one layer at a time, innermost first. A typed query
        // is a layer: Escape clears it and leaves you on the full wall.
        // Dismissing the whole switcher out from under a search meant losing
        // your place to undo one word.
        if (sheet) setSheet(null);
        else if (focusedKey) setFocusedKey(null);
        else if (filter) setFilter("");
        else if (dismissable) onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, covered, sheet, focusedKey, filter]);

  // Tile previews: EVERY session gets a preview tile. Hot tiles (the
  // attention/recency heroes) refresh each tick; the long tail refreshes at a
  // quarter of that rate — 30+ tiles stay cheap, and the daemon only renders
  // previews on demand anyway. Paused while the tab is hidden.
  const lastColdRefreshRef = useRef(0);
  // Which sessions preview, and which of them are hot. Hot = the hero tiles
  // in recency mode. A filter's result set is small, so every match is hot
  // — its preview is the evidence the user is scanning. The other modes have
  // no hero tier; everything refreshes at the cold rate. EVERY session
  // previews — dead ones serve their retained last screen from the daemon,
  // so a tile is never a blank box.
  const previewPlan = useMemo(() => {
    // At interactive zoom a tile on screen is a terminal that repaints
    // itself (LiveTile); its preview only feeds the card's chips, which the
    // cold rate keeps fresh enough. Every session there read as hot on a
    // busy wall, so all 50 were fetched every 5s.
    const hot = new Set(
      interactiveTiles ? []
      : model.mode === "tiers" ? model.hero.map(sessionKey)
      : model.mode === "filter" ? [...model.rows.map(sessionKey), ...contentMatches.map((m) => sessionKey(m.session))]
      : []
    );
    const all: string[] = [];
    const seenKeys = new Set<string>();
    for (const s of (
      model.mode === "tiers" ? [...model.hero, ...model.groups.flatMap((g) => g.rows)]
      : model.mode === "project" ? model.groups.flatMap((g) => g.rows)
      : model.mode === "filter" ? [...model.rows, ...contentMatches.map((m) => m.session)]
      : model.rows
    )) {
      if (s.type === "port" || s.partner) continue;
      const key = sessionKey(s);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      all.push(key);
    }
    return { all, hot, signature: all.map((k) => (hot.has(k) ? `*${k}` : k)).join("\n") };
  }, [model, contentMatches, interactiveTiles]);
  const previewPlanRef = useRef(previewPlan);
  previewPlanRef.current = previewPlan;
  // The loop restarts only when WHICH sessions preview changes. Keyed on the
  // model itself, it restarted — fetching at once — on every session-list
  // update, and a busy fleet updates that list several times a second: the
  // wall asked for ~12 previews a second where ~4 were meant (measured with
  // 50 sessions, 2026-11-26).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const refresh = async () => {
      const { all, hot: hotKeys } = previewPlanRef.current;
      if (cancelled || document.hidden || all.length === 0) return;
      // Time-based cold tier (not tick-based: the first mount often races the
      // sessions fetch and would consume the cold slot on an empty list).
      const coldToo = Date.now() - lastColdRefreshRef.current > 15000;
      const targets = all.filter((key) => hotKeys.has(key) || coldToo);
      await Promise.all(
        targets.map(async (key) => {
          try {
            const res = await fetch(`/api/sessions/preview?name=${encodeURIComponent(key)}`);
            if (!res.ok) return;
            const data = await res.json();
            const text = typeof data.text === "string" ? data.text.replace(/\s+$/, "") : "";
            // The daemon serves exact grid screens now (or its own cached
            // good frame), so tiny frames are real screens — a fresh shell's
            // bare prompt must fill the tile, not be filtered as junk. Only
            // an empty frame never replaces existing content.
            if (!cancelled && text.trim().length > 0) {
              previewCacheRef.current!.set(key, {
                text,
                color: Array.isArray(data.color) ? (data.color as PreviewRun[][]) : null,
                cols: Number.isInteger(data.cols) ? data.cols : undefined,
                rows: Number.isInteger(data.rows) ? data.rows : undefined
              });
            }
          } catch {
            /* keep the cached preview */
          }
        })
      );
      if (cancelled) return;
      // Consume the cold slot only after an uncancelled sweep: a model change
      // mid-sweep otherwise burned the slot and left cold tiles blank for
      // another 15s, repeatedly.
      if (coldToo) lastColdRefreshRef.current = Date.now();
      persistPreviewCache();
      setTick((t) => t + 1);
    };
    refresh();
    const id = window.setInterval(refresh, PREVIEW_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [open, previewPlan.signature]);

  const startLongPress = (event: ReactPointerEvent, session: SwitcherSession) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    cancelLongPress();
    const pressX = event.clientX;
    const pressY = event.clientY;
    const timer = window.setTimeout(() => {
      longPressRef.current = null;
      suppressTapRef.current = true;
      openSheet(session, { x: pressX, y: pressY });
    }, LONG_PRESS_MS);
    longPressRef.current = { timer, startX: pressX, startY: pressY };
  };

  const cancelLongPress = () => {
    if (longPressRef.current) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  };

  // Finger jitter shouldn't cancel a long-press; a real drag/scroll should.
  const moveLongPress = (event: ReactPointerEvent) => {
    const pending = longPressRef.current;
    if (!pending) return;
    if (Math.abs(event.clientX - pending.startX) > 10 || Math.abs(event.clientY - pending.startY) > 10) {
      cancelLongPress();
    }
  };

  // Engage a session IN PLACE — the wall's default action. Full screen is a
  // mode you enter on purpose (⌘⏎, the ⛶ button, or the sheet), never a side
  // effect of clicking around or pressing Enter.
  const focusInPlace = (session: SwitcherSession) => {
    const key = sessionKey(session);
    filterInputRef.current?.blur();
    deliberateFocusRef.current = key;
    engagingRef.current = { key, at: Date.now() };
    earlyKeysRef.current = null;
    setFocusedKey(key);
    onFocusSession?.(session);
    const idx = flatNav.findIndex((x) => sessionKey(x) === key);
    if (idx >= 0) setKbdIndex(idx);
  };
  const canFocusInPlace = (session: SwitcherSession) =>
    interactiveTiles && !session.partner && session.active && session.type !== "port";

  const handleTap = (session: SwitcherSession) => {
    // Same immediacy when the tap switches sessions: focus leaves the filter
    // at the moment of intent, not when the terminal finishes connecting.
    filterInputRef.current?.blur();
    cancelLongPress();
    if (suppressTapRef.current) {
      suppressTapRef.current = false;
      return;
    }
    if (session.partner) { onSwitch(session); return; }
    if (currentRoom !== null && (session.internalName === currentRoom || session.name === currentRoom)) {
      onClose();
      return;
    }
    // Opening a parked session IS unparking it. Best-effort and not awaited
    // for a parked one; a STOPPED one waits for it, because the daemon
    // refuses to restart a stopped session until it is unparked (a viewer's
    // reconnect must not undo "Stop & park").
    if (session.parked) {
      const unparked = fetch("/api/sessions/park", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ internalName: sessionKey(session), parked: false })
      }).catch(() => { /* daemon will still show it parked; harmless */ });
      if (session.archived) {
        onNotice("Resuming " + (session.displayName || session.name) + "…");
        void unparked.then(() => handleTap({ ...session, parked: false, archived: false }));
        return;
      }
    }
    // A DEAD terminal session starts IN PLACE instead of falling through to
    // full screen — the last accidental door into the mode. Attaching is what
    // starts a known session, so a claim-free throwaway socket kicks it
    // alive; the tile is pre-focused and goes live the moment the session
    // reports active. Ports still open full screen (they are web pages), and
    // without live tiles (no wsBase / small zoom) the old switch stands.
    if (session.type !== "port" && !session.active && interactiveTiles && tileWsBase) {
      const key = sessionKey(session);
      try {
        const base = currentWsBase(tileWsBase);
        const sep = base.includes("?") ? "&" : "?";
        const kick = new WebSocket(
          base + sep + "room=" + encodeURIComponent(key)
          + "&name=" + encodeURIComponent((userName || "user") + " (start)")
          + "&replay=0&nudge=0&cols=80&rows=24"
        );
        kick.onopen = () => { window.setTimeout(() => { try { kick.close(); } catch { /* done */ } }, 400); };
        kick.onerror = () => { try { kick.close(); } catch { /* refused */ } };
      } catch { /* daemon will surface it as starting on the next poll */ }
      onNotice("Starting " + (session.displayName || session.name) + "…");
      deliberateFocusRef.current = key;
      setFocusedKey(key);
      onFocusSession?.(session);
      onRefresh();
      return;
    }
    onSwitch(session);
  };

  const onFocusedChangeRef = useRef(onFocusedChange);
  onFocusedChangeRef.current = onFocusedChange;
  // Below the live-tile zoom nothing is engaged: the keyboard's tile is.
  const kbdKey = kbdIndex >= 0 && flatNav[kbdIndex] ? sessionKey(flatNav[kbdIndex]) : null;
  const selectedKey = open ? ((interactiveTiles ? focusedKey : null) ?? kbdKey) : null;
  useEffect(() => { onFocusedChangeRef.current?.(selectedKey && readPartnerKey(selectedKey) ? null : selectedKey); }, [selectedKey]);
  const doneRequestRef = useRef(0);
  useEffect(() => {
    if (!open || !focusRequest || doneRequestRef.current === focusRequest.seq) return;
    const lc = focusRequest.key.toLowerCase();
    const target = flatNav.find((x) => [x.internalName, x.name, x.displayName].some((n) => (n || "").toLowerCase() === lc));
    if (!target) return; // not in the list yet: try again when it is
    doneRequestRef.current = focusRequest.seq;
    const idx = flatNav.indexOf(target);
    if (canFocusInPlace(target)) focusInPlace(target);
    // Not running: started in place, as a click on its tile would.
    else if (interactiveTiles && target.type !== "port" && !target.active) handleTap(target);
    else { setFocusedKey(null); setKbdIndex(idx); }
    requestAnimationFrame(() => { document.querySelector(`[data-nav-index="${idx}"]`)?.scrollIntoView?.({ block: "nearest" }); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, focusRequest, flatNav]);

  // Arrow/Enter navigation + type-anywhere filtering. The action sheet and
  // the create form own the keyboard while open.
  useEffect(() => {
    if (!open || covered) return;
    const onNavKey = (event: KeyboardEvent) => {
      if (menuIsOpen()) return;
      if (sheet || creating) return;
      // ⌘F/Ctrl+F: the switcher's find IS the filter box — never browser
      // find. Handled BEFORE the focused-tile guard so it's the rescue hatch
      // when a tile owns the keyboard: unfocus, jump to the filter.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFocusedKey(null);
        filterInputRef.current?.focus();
        setKbdIndex(-1);
        return;
      }
      if (document.activeElement?.closest?.(".switcher-live-tile, .switcher-focus-tile")) return;
      // Keys typed into something beside the wall (Views side by side, the
      // sidebar's search) are that box's own.
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== filterInputRef.current
          && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.closest?.(".views-panel"))) return;
      // ⌘⏎ (Ctrl⏎): enter FULL SCREEN on the selected session — the one
      // deliberate keyboard route into the mode. Plain Enter engages the
      // tile in place; full screen never happens by accident.
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        const target = flatNav[kbdIndex];
        if (target) {
          event.preventDefault();
          filterInputRef.current?.blur();
          onSwitch(target);
        }
        return;
      }
      // ⌥↑/⌥↓ move the selected session in manual order — the keyboard (and
      // touch-friendly) counterpart to dragging, and the only way to reorder
      // precisely while a filter hides the neighbours you'd drag past. The
      // move lands relative to the previous/next VISIBLE match, so it means
      // the same thing as dropping there.
      if (event.altKey && !event.metaKey && !event.ctrlKey
          && (event.key === "ArrowUp" || event.key === "ArrowDown") && sortMode === "manual") {
        const target = flatNav[kbdIndex];
        const neighbour = flatNav[kbdIndex + (event.key === "ArrowUp" ? -1 : 1)];
        if (target && neighbour) {
          event.preventDefault();
          moveManual(sessionKey(target), sessionKey(neighbour));
          setKbdIndex((i) => i + (event.key === "ArrowUp" ? -1 : 1));
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // The engaged session's keys, before its terminal has focus.
      const engaging = engagingRef.current;
      if (engaging && Date.now() - engaging.at < ENGAGE_GRACE_MS
          && document.activeElement !== filterInputRef.current
          && (event.key.length === 1 || event.key === "Backspace" || event.key === "Enter" || event.key === "Tab")) {
        const data = event.key === "Backspace" ? "\x7f" : event.key === "Enter" ? "\r" : event.key === "Tab" ? "\t" : event.key;
        event.preventDefault();
        const send = tileSendersRef.current.get(engaging.key);
        if (send) send(data);
        else {
          const held = earlyKeysRef.current?.key === engaging.key ? earlyKeysRef.current : { key: engaging.key, data: [] };
          held.data.push(data);
          earlyKeysRef.current = held;
        }
        return;
      }
      // +/− step the tile zoom — but never while editing the filter text
      // ("-" is a legal character in session names).
      if (document.activeElement !== filterInputRef.current) {
        if (event.key === "+" || event.key === "=") {
          event.preventDefault();
          changeZoom(effectiveZoom + 1);
          return;
        }
        if (event.key === "-") {
          event.preventDefault();
          changeZoom(effectiveZoom - 1);
          return;
        }
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "ArrowLeft" || event.key === "ArrowRight") {
        // ←→ must keep editing the filter text when there is any.
        if (
          (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
          document.activeElement === filterInputRef.current &&
          (filterInputRef.current?.value || "").length > 0
        ) {
          return;
        }
        event.preventDefault();
        setKbdIndex((i) => {
          // Selection parked in the filter box (-1): ↓ re-enters the wall at
          // the top; the other arrows stay in the box.
          if (i === -1) {
            if (event.key === "ArrowDown") {
              requestAnimationFrame(() => {
                document.querySelector('[data-nav-index="0"]')?.scrollIntoView({ block: "nearest" });
              });
              return 0;
            }
            return -1;
          }
          // Geometric navigation: the wall is a grid, the tail is rows — pick
          // the nearest tile in the pressed direction from real layout, so
          // all four arrows work in every mode without column bookkeeping.
          const els = Array.from(document.querySelectorAll<HTMLElement>("[data-nav-index]"));
          if (els.length === 0) return 0;
          const cur = els.find((el) => Number(el.dataset.navIndex) === i) ?? els[0];
          const cr = cur.getBoundingClientRect();
          const cx = cr.left + cr.width / 2;
          const cy = cr.top + cr.height / 2;
          let best: { idx: number; score: number } | null = null;
          for (const el of els) {
            const idx = Number(el.dataset.navIndex);
            if (idx === i || Number.isNaN(idx)) continue;
            const r = el.getBoundingClientRect();
            const dx = r.left + r.width / 2 - cx;
            const dy = r.top + r.height / 2 - cy;
            let primary: number;
            let cross: number;
            if (event.key === "ArrowDown") { primary = dy; cross = Math.abs(dx); }
            else if (event.key === "ArrowUp") { primary = -dy; cross = Math.abs(dx); }
            else if (event.key === "ArrowRight") { primary = dx; cross = Math.abs(dy); }
            else { primary = -dx; cross = Math.abs(dy); }
            if (primary < 4) continue; // wrong direction (or same row/col slot)
            const score = primary + cross * 3;
            if (!best || score < best.score) best = { idx, score };
          }
          // ↑ with nothing above: the search box sits above the wall — park
          // the selection there so the top row flows into the filter.
          if (!best && event.key === "ArrowUp") {
            requestAnimationFrame(() => filterInputRef.current?.focus());
            return -1;
          }
          const next = best ? best.idx : i;
          requestAnimationFrame(() => {
            document.querySelector(`[data-nav-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
          });
          return next;
        });
        return;
      }
      // Plain Enter only: Shift+Enter is a terminal keystroke (newline in
      // claude) — when a focused tile has lost DOM focus it must fall
      // through to NOTHING here, not switch the session to full screen.
      if (event.key === "Enter" && !event.shiftKey) {
        const target = flatNav[kbdIndex];
        if (target) {
          event.preventDefault();
          if (canFocusInPlace(target)) focusInPlace(target);
          else handleTap(target); // ports, dead sessions, non-interactive zoom
          return;
        }
        // A name no session has: ⏎ starts one with it — the keyboard's way
        // to a new session (⌘K, type, ⏎), no mouse needed.
        // The box's live value: this listener can outlive the render that
        // made it while two no-match spellings both leave the wall empty.
        const typed = (filterInputRef.current?.value ?? filter).trim();
        if (typed && flatNav.length === 0 && originScope !== "agent") {
          event.preventDefault();
          setCreateDraft(typed);
          setCreating(true);
        }
        return;
      }
      // Type-to-filter from anywhere: stray printables land in the filter box.
      const inputFocused = document.activeElement === filterInputRef.current;
      if (!inputFocused && (event.key.length === 1 || event.key === "Backspace")) {
        event.preventDefault();
        setFocusedKey(null);
        filterInputRef.current?.focus();
        setFilter((f) => (event.key === "Backspace" ? f.slice(0, -1) : f + event.key));
      }
    };
    window.addEventListener("keydown", onNavKey);
    return () => window.removeEventListener("keydown", onNavKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, covered, sheet, creating, flatNav, kbdIndex, effectiveZoom, maxZoom, interactiveTiles]);

  const openSheet = (session: SwitcherSession, anchor?: { x: number; y: number }) => {
    cancelLongPress();
    if (session.partner) {
      setMenu({
        ...(anchor || { x: window.innerWidth / 2, y: window.innerHeight / 3 }),
        title: session.displayName, subtitle: `on ${session.partner}'s hop`,
        items: partnerSessionMenuItems({ ...session, partner: session.partner }, {
          ctx: partnerCtx, folders, onOpen: () => onSwitch(session)
        })
      });
      return;
    }
    // A missing anchor must degrade to a centered menu, never crash the render.
    setSheet({
      session,
      mode: "menu",
      anchor: anchor ?? { x: window.innerWidth / 2 + 132, y: window.innerHeight / 3 }
    });
  };

  // Fork (same tool) or hand off (target names the other tool). One call
  // for both so the two can never disagree about the endpoint.
  const actionCtx = { notice: onNotice, refresh: onRefresh };
  const switchAccount = (s: SwitcherSession, home: AgentHome) => { setSheet(null); return actions.switchAccount(actionCtx, s, home); };
  const handOffToApp = (s: SwitcherSession, app: "codex" | "claude") => { setSheet(null); return actions.handOffToApp(actionCtx, s, app); };
  const takeFromCodexApp = (s: SwitcherSession) => { setSheet(null); return actions.takeFromCodexApp(actionCtx, s); };
  const forkSession = async (s: SwitcherSession, target?: actions.AgentTarget) => {
    setSheet(null);
    const made = await actions.forkSession(actionCtx, s, target);
    // The new session belongs beside its source: the daemon files it in
    // the same folder; on a hand-arranged wall it takes the next slot.
    if (typeof made?.internalName === "string" && made.internalName) {
      persistManualOrder(insertAfter(manualOrder, sessionKey(s), made.internalName));
    }
  };

  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    if (!sheet) return;
    if (await actions.renameSession(actionCtx, sheet.session, renameDraft)) setSheet(null);
  };

  const toggleAgentAccess = async () => {
    if (!sheet) return;
    if (await actions.toggleAgentAccess(actionCtx, sheet.session)) setSheet(null);
  };

  const killSessionByRef = async (s: SwitcherSession) => {
    if (await actions.killSession(actionCtx, s)) setSheet(null);
  };
  const toggleOrigin = async () => {
    if (!sheet) return;
    if (await actions.toggleOrigin(actionCtx, sheet.session)) setSheet(null);
  };
  const killSession = async () => {
    if (!sheet) return;
    await killSessionByRef(sheet.session);
  };
  const togglePark = async () => {
    if (!sheet) return;
    if (await actions.togglePark(actionCtx, sheet.session)) setSheet(null);
  };
  const archiveSession = async () => {
    if (!sheet) return;
    setSheet(null);
    await actions.stopAndPark(actionCtx, sheet.session);
  };
  const startRename = (s: SwitcherSession, anchor?: { x: number; y: number }) => {
    setRenameDraft(s.displayName || s.name);
    // Anchor is REQUIRED by the sheet's positioning math — a missing one
    // crashed the render (the ⋯ gray-screen bug's sibling). Default centers.
    setSheet({
      session: s,
      mode: "rename",
      anchor: anchor ?? { x: window.innerWidth / 2 + 132, y: window.innerHeight / 3 }
    });
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    const next = createDraft.trim();
    if (!next) return;
    if (!/^[a-zA-Z0-9_-]+$/.test(next)) {
      onNotice("Only letters, numbers, - and _ allowed");
      return;
    }
    try {
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: next, type: "terminal", port: null, startup: startupFor(createType), cwd: createCwd.trim() || undefined,
          agentHome: createType !== "terminal" && createHome && homesFor(createType).some((h) => h.dir === createHome) ? createHome : undefined
        })
      });
      const data = await res.json().catch(() => ({} as { name?: string; displayName?: string; internalName?: string; error?: string }));
      if (!res.ok || !data.name) {
        // A name collision is the common failure, and "already in use" alone
        // leaves the user hunting: the holder may be filed in another folder,
        // or be an agent-created session they never opened. Name it, say
        // where it lives, and put it on screen — the answer to "it doesn't
        // work" should be the session that was in the way.
        // Search the WHOLE fleet, not the visible wall: the holder may be
        // hidden — parked, or an agent-created session on the other tab
        // (the mybot incident: create "failed", the explanation was a
        // session the user could not see). A silent 409 with an invisible
        // cause reads as "it just doesn't work"; the answer must be the
        // session that was in the way, revealed.
        const taken = res.status === 409
          ? sessions.find((s) => (s.displayName || s.name).toLowerCase() === next.toLowerCase())
          : null;
        if (taken) {
          const home = folders.find((f) => f.id === taken.folderId);
          const visible = wallSessions.some((s) => sessionKey(s) === sessionKey(taken));
          const hiddenByOrigin = !visibleSessions.some((s) => sessionKey(s) === sessionKey(taken));
          const where = taken.parked
            ? " — it was hidden among the parked sessions"
            : hiddenByOrigin
              ? " — it was hidden on the Agent sessions tab"
              : home ? ` in ${home.name}` : "";
          onNotice(`"${taken.displayName || taken.name}" already exists${where} — showing it`);
          setCreating(false);
          setCreateDraft("");
          setCreateInFolder(null);
          // Reveal before focusing: flip whatever filter is hiding it.
          if (hiddenByOrigin) setOriginScope("all");
          if (taken.parked) setParkedOpen(true);
          const key = sessionKey(taken);
          deliberateFocusRef.current = key;
          setFocusedKey(key);
          if (visible) {
            const idx = navIndexByKey.get(key);
            if (typeof idx === "number") {
              setKbdIndex(idx);
              requestAnimationFrame(() => {
                document.querySelector(`[data-nav-index="${idx}"]`)?.scrollIntoView({ block: "center" });
              });
            }
          } else {
            // It enters the wall on the NEXT render (scope/park state just
            // changed); scroll once the card exists.
            window.setTimeout(() => {
              const el = document.querySelector(`[data-session-key="${CSS.escape(key)}"]`)
                || document.querySelector(`[data-nav-index]`);
              el?.scrollIntoView({ block: "center" });
            }, 120);
          }
          return;
        }
        onNotice(data.error || "Failed to create session");
        return;
      }
      setCreating(false);
      setCreateDraft("");
      try { localStorage.setItem("hay_create_cwd", createCwd.trim()); } catch { /* per-device convenience only */ }
      if (createInFolder) {
        // File it first: the move endpoint is the one place membership is
        // persisted durably.
        await fetch("/api/sessions/move", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ internalName: data.internalName || data.name, folderId: createInFolder.id })
        }).catch(() => { /* filing is best-effort; the session exists */ });
        setCreateInFolder(null);
      }
      // Straight into the new session, as opening a tile does (in place from
      // a session; its page from the overview; into the pane being filled).
      // Creating used to stay on the wall with the new tile focused (July:
      // full screen was being demoted), so the session ran unseen behind the
      // overview — at the usual tile size a static preview — until you went
      // and opened it: the "lag" after Create (Jian, 2026-11-10). It is
      // connected in ~0.15s; you are in it at once.
      // The id is minted server-side; the display name is what the user typed.
      onSwitch({ name: data.displayName || data.name, displayName: data.displayName || data.name, active: true, starting: true, internalName: data.internalName || data.name } as SwitcherSession);
      onRefresh();
    } catch {
      onNotice("Failed to create session");
    }
  };

  if (!open) return null;

  const now = Date.now();

  // WHY the bell rang, so an amber dot on a Codex session — which rings at
  // the end of every turn — reads "finished", not "needs your input".
  const bellWhy = (s: SwitcherSession) => {
    switch (s.attentionReason) {
      case "ask": return s.attentionNote ? `Asking: ${s.attentionNote}` : "Asking you something";
      case "finished": return "Finished a turn (bell)";
      case "view": return s.attentionNote ? `Published: ${s.attentionNote}` : "Published a view";
      case "working": return "Still working — rang mid-turn, nothing needs you yet";
      default: return "Bell rung since last viewed";
    }
  };
  const dots = (s: SwitcherSession) =>
    (s.bellUnseen || s.unread) && (
      <span
        className={`attention-dot ${s.bellUnseen ? "bell" : "output"}`}
        title={s.bellUnseen ? bellWhy(s) : "New output since last viewed"}
      />
    );

  // Claude Code titles its process with a bare version number — label it.
  const appLabel = (s: SwitcherSession) => {
    // The daemon knows from the hooks' records; the process name reports
    // codex as "node" and a restored session as its wrapper shell.
    if (s.agent) return s.agent;
    const app = runningApp(s);
    if (!app) return "";
    return /^\d+\.\d+\.\d+$/.test(app) ? "claude" : app;
  };

  // Home-shortened path, full tail preserved: the workdir IS the identity of a
  // session, so it gets its own flexible span (left-ellipsized in CSS — the
  // END of the path is the part that matters).
  const dirPath = (s: SwitcherSession) => {
    const p = s.cwd || "";
    if (!p) return "";
    return p.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~").replace(/^\/root(?=\/|$)/, "~");
  };

  // Compact right-side meta: time first, app demoted to last (least important).
  const meta = (s: SwitcherSession) => {
    // The model chip already names the agent ("opus" is claude); the app
    // name only adds something where no model is known.
    const app = s.agentModel ? "" : appLabel(s);
    return <><SessionActivity session={s} />{app && (s.lastActivityAt || s.turnAt) ? " · " : ""}{app}</>;
  };

  const isCurrentSession = (s: SwitcherSession) =>
    currentRoom !== null && (s.internalName === currentRoom || s.name === currentRoom);

  const pressHandlers = (s: SwitcherSession) => ({
    onPointerDown: (e: ReactPointerEvent) => startLongPress(e, s),
    onPointerUp: cancelLongPress,
    onPointerLeave: cancelLongPress,
    onPointerMove: moveLongPress,
    onContextMenu: (e: ReactMouseEvent) => {
      e.preventDefault();
      suppressTapRef.current = false;
      openSheet(s, { x: e.clientX, y: e.clientY });
    }
  });

  // `snippet` (search content hits): the matching output line, shown under
  // the preview so the card says WHY it matched.
  const renderCard = (s: SwitcherSession, snippet?: string) => {
    if (phoneRows) return renderPhoneRow(s, snippet);
    const key = sessionKey(s);
    const preview = previewCacheRef.current!.get(key);
    const current = isCurrentSession(s);
    const kbdSelected = navIndexByKey.get(key) === kbdIndex;
    // The frozen wall trades movement for a signal-in-place: a session
    // producing output RIGHT NOW glows instead of jumping to the top.
    // Window comfortably exceeds the 10s relative-time tick so a busy
    // session's glow holds steady rather than flickering between polls.
    // Agent sessions wear their PHASE (working / done / read) instead of the
    // generic "output right now" ring: the daemon's verdict is the sharper
    // signal, and two rings on one card were unreadable.
    const phase = cardPhase(s);
    const activeNow = !current && !phase && now - (s.lastActivityAt || 0) < 12000;
    // A question waiting on you is the card's colour too (amber), over the phase.
    const needsYou = s.attentionReason === "ask" || waitingOnUser(preview);
    // Freshness: recency the eye can read WITHOUT the row moving. A left-edge
    // bar whose intensity decays from full (just active) to nothing over
    // ~10 minutes — bright means "just now", faint means "a while ago",
    // absent means stale. This is what lets the wall hold a stable order and
    // still answer "what changed" at a glance. The bar re-renders on the same
    // ~10s tick as the relative-time labels, so it fades smoothly on its own.
    const freshLevel = current ? 0
      : Math.max(0, 1 - (now - (s.lastActivityAt || 0)) / 600000);
    // Manual mode: cards are draggable to reorder. The focused tile drags
    // from its header only (see dragArmKey) so its terminal keeps the
    // pointer for text selection; every other card drags from anywhere.
    const isFocusedCard = focusedKey === key;
    const draggable = sortMode === "manual" && (!isFocusedCard || dragArmKey === key);
    return (
      <div
        key={key}
        role="button"
        tabIndex={0}
        data-nav-index={navIndexByKey.get(key)}
        data-session-key={key}
        className={`switcher-card${current ? " current" : ""}${activeNow ? " active-now" : ""}${phase ? ` phase-${phase}` : ""}${needsYou ? " needs-you" : ""}${kbdSelected ? " kbd-selected" : ""}${focusedKey === key ? " focused" : ""}${dragKey === key ? " dragging" : ""}${draggable ? " draggable" : ""}${fileDropKey === key ? " file-drop" : ""}${originScope === "all" && s.createdBy === "agent" ? " agent-made" : ""}`}
        draggable={draggable}
        onDragStart={draggable ? (e) => { setDragKey(key); e.dataTransfer.effectAllowed = "move"; } : undefined}
        onDragEnter={draggable ? () => { if (dragKey && dragKey !== key) moveManual(dragKey, key); } : undefined}
        onDragOver={(e) => {
          if (isFileDrag(e.dataTransfer)) {
            e.preventDefault();
            if (s.partner) { e.dataTransfer.dropEffect = "none"; return; }
            e.dataTransfer.dropEffect = "copy";
            if (fileDropKey !== key) setFileDropKey(key);
            return;
          }
          if (draggable) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }
        }}
        onDragLeave={(e) => {
          const to = e.relatedTarget;
          if (fileDropKey === key && !(to instanceof Node && e.currentTarget.contains(to))) setFileDropKey(null);
        }}
        // Order was already applied live during the drag — drop/end just clean up.
        // The release click after a drag must NEVER act — reordering ending
        // with "you are now inside a terminal" is a drag that went off a
        // cliff. Same suppression the long-press sheet uses.
        onDrop={(e) => {
          if (isFileDrag(e.dataTransfer)) {
            e.preventDefault();
            setFileDropKey(null);
            // No suppressTapRef here: a file dragged in from outside ends
            // with no release click to swallow, so the flag would eat the
            // person's NEXT click on a card instead.
            if (!s.partner) void uploadFilesTo(s, filesFrom(e.dataTransfer));
            return;
          }
          if (draggable) { e.preventDefault(); suppressTapRef.current = true; setDragKey(null); }
        }}
        onDragEnd={draggable ? () => { suppressTapRef.current = true; setDragKey(null); window.setTimeout(() => { suppressTapRef.current = false; }, 250); } : undefined}
        onClick={(e) => {
          // Post-drag / post-long-press release: not a click.
          if (suppressTapRef.current) {
            suppressTapRef.current = false;
            return;
          }
          // Only a click on the TERMINAL AREA focuses the tile — clicking
          // the header/name/meta switches. A whole-card focus target meant
          // any stray click at interactive zoom silently rerouted the
          // keyboard into that session ("typing goes to a terminal").
          const el = e.target as HTMLElement | null;
          if (el?.closest?.("button, a, input")) return; // controls own their clicks
          // The WHOLE card engages in place — clicking the header used to
          // switch to full screen, which made the mode trivially easy to
          // enter by accident. Full screen is ⌘⏎ / ⛶ / the sheet, only.
          if (canFocusInPlace(s)) focusInPlace(s);
          else handleTap(s);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            // ⌘⏎ = full screen (deliberate); plain Enter engages in place.
            if (e.metaKey || e.ctrlKey) { onSwitch(s); return; }
            if (canFocusInPlace(s)) focusInPlace(s);
            else handleTap(s);
          }
        }}
        {...pressHandlers(s)}
      >
        {freshLevel > 0.02 && (
          <span
            className="switcher-card-fresh"
            style={{ opacity: 0.2 + 0.8 * freshLevel }}
            aria-hidden="true"
            title={`Active ${relativeTime(s.lastActivityAt || 0, now) || "recently"}`}
          />
        )}
        <div
          className={`switcher-card-head${sortMode === "manual" && isFocusedCard ? " drag-handle" : ""}`}
          onPointerDown={sortMode === "manual" && isFocusedCard ? () => setDragArmKey(key) : undefined}
        >
          {dots(s)}
          <span className="switcher-card-name" title={s.partner ? s.name : undefined}>{s.displayName}</span>
          {s.partner && zoomLevel.min >= 210 && <span className="hop-tag" title={s.name}>{s.partner}</span>}
          {current && <span className="switcher-chip current">CURRENT</span>}
          {originScope === "all" && s.createdBy === "agent" && (
            <span
              className={"switcher-chip agent" + (s.createdVia === "cli-agent-env" ? " inferred" : "")}
              title={
                s.createdVia === "mcp" ? "Started by an agent over MCP"
                  : s.createdVia === "hopa" ? "Started by an agent via the hopa CLI"
                  : s.createdVia === "cli-agent-env" ? "Guessed from the hop CLI's environment (CLAUDECODE) — not a dedicated agent interface, so this label can be wrong"
                  : "Marked as an agent session"
              }
            >
              AGENT{s.createdVia === "cli-agent-env" ? "?" : ""}
            </span>
          )}
          {!current && s.starting && !s.active && <span className="switcher-chip starting">STARTING</span>}
          {waitingOnUser(preview) && (
            <span className="switcher-chip waiting" title="Claude is asking how to resume this conversation — open it and choose">
              NEEDS YOU
            </span>
          )}
          {inlineActions(s)}
        </div>
        {/* Tagline sits directly under the name: it explains the session the
            way the name can't. Hidden at dense zooms where the card has no
            room for a second text line. */}
        {s.tagline && <div className="switcher-card-tagline" title={s.tagline}>{s.tagline}</div>}
        <SessionBadges badges={s.badges} className="switcher-card-badges" />
        {s.partner ? (
          <PartnerPreview id={key} active={s.active} canView={!!s.partnerView} covered={covered} theme={terminalTheme} />
        ) : interactiveTiles && tileWsBase && s.active && s.type !== "port" && (tileIsTerminal(key) || focusedKey === key || current) ? (
          <div className="switcher-preview switcher-preview-live">
            <LiveTile
              wsBase={tileWsBase}
              room={key}
              userName={userName || "user"}
              theme={terminalTheme}
              live={focusedKey === key}
              deliberate={deliberateFocusRef.current === key}
              claudeApp={appLabel(s) === "claude"}
              codexApp={appLabel(s) === "codex"}
              agent={s.agent ?? null}
              working={s.agentPhase === "working"}
              queued={s.queued ?? []}
              claimSize={s.hasLocalCli !== true}
              activeCols={preview?.cols}
              activeRows={preview?.rows}
              onFullscreen={() => onSwitch(s)}
              onUnfocus={() => setFocusedKey(null)}
              onNotice={onNotice}
              onSender={(fn) => {
                if (!fn) { tileSendersRef.current.delete(key); return; }
                tileSendersRef.current.set(key, fn);
                const held = earlyKeysRef.current;
                if (held && held.key === key && held.data.length) { earlyKeysRef.current = null; fn(held.data.join("")); }
              }}
              onOpenView={(scope, item) => onOpenViews?.(scope, item)}
            />
          </div>
        ) : (
          <pre className="switcher-preview" aria-hidden="true">
            {preview?.color?.length && preview.cols && preview.rows && effectiveZoom >= INTERACTIVE_ZOOM
              ? <ScaledScreen frame={preview} />
              : preview?.color?.length
                ? renderPreviewRuns(preview.color)
                : (preview?.text || " ")}
          </pre>
        )}
        {snippet && <div className="switcher-card-snippet" title={snippet}>{highlightSnippet(snippet, filter.trim())}</div>}
        {/* The card's facts sit in its footer — status, model, results,
            what is scheduled — so the name above keeps the header's width
            (with them up there it was cut to two letters). The folder path
            gives way first; the time always shows. */}
        <div className="switcher-card-meta">
          <span className="switcher-card-chips">
              {(!!s.checkbacks || !!s.codexAutomations) && (() => {
                // What is scheduled here, hop's and Codex's own: the chip says WHEN
                // the next timed one is due ("in 12m", "4:30 PM"), or that it is
                // waiting on something (a job, a file) when nothing has a time.
                const total = (s.checkbacks || 0) + (s.codexAutomations || 0);
                const when = s.checkbackNext ? chipWhen(s.checkbackNext, Date.now()) : "waiting";
                return (
                  <button
                    type="button"
                    className="switcher-chip checkback"
                    title={`${total} scheduled${s.codexAutomations ? ` (${s.codexAutomations} Codex automation${s.codexAutomations === 1 ? "" : "s"})` : ""}${s.checkbackNext ? ` — next ${when}` : " — waiting on a condition"}. Click to see the list.`}
                    aria-label={`${total} scheduled on ${s.displayName}`}
                    onClick={(e) => { e.stopPropagation(); onOpenCheckbacks?.(key); }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" />
                    </svg>
                    <span>{when}</span>
                    {total > 1 && <span className="checkback-count">{total}</span>}
                  </button>
                );
              })()}
              {(s.agentModel || (s.agentHome && homesFor(s.agent).length > 1)) && (() => {
                // The MODEL is what tells sessions apart ("opus", "astra",
                // "sol"); the login it runs as is added only when it isn't the
                // default one, and stays in the hover text.
                const known = homesFor(s.agent).find((h) => h.dir === s.agentHome?.dir);
                const out = known?.login && !known.login.loggedIn;
                const model = shortModelName(s.agentModel);
                const account = s.agentHome && !s.agentHome.isDefault && homesFor(s.agent).length > 1 ? s.agentHome.label : null;
                const text = [model, account].filter(Boolean).join(" · ") || s.agentHome?.label || "";
                const runsAs = s.agentHome ? `Runs as ${known ? describeAccount(known) : s.agentHome.label} — ${s.agentHome.dir}` : "";
                return (
                  <span
                    className={"switcher-chip account" + (account ? "" : " default") + (out ? " logged-out" : "")}
                    title={[s.agentModel ? `Model: ${s.agentModel}` : "", runsAs, out ? "Logged out: run /login in the session, or switch it to another account." : ""].filter(Boolean).join("\n")}
                  >
                    {out ? "⚠ " : ""}{text}
                  </span>
                );
              })()}
              {phase && (
                <span className={`switcher-chip phase ${phase}`} title={phaseTitle(phase)}>
                  <span className="phase-dot" aria-hidden="true" />{phaseLabel(phase)}
                </span>
              )}
              {/* Docked, results live in Views (the sidebar's strip, its sessions
              as filters), so the tiles drop this chip.
              A result waiting on this session is worth as much as its status:
                  a published PDF or write-up was otherwise invisible from the wall.
                  stopPropagation on pointerdown keeps the long-press sheet out of
                  it, the same way the inline action buttons do. */}
              {!sidebarDocked && onOpenViews && s.views && s.views.count > 0 && (
                <button
                  type="button"
                  className={"switcher-chip views" + (hasUnseenViews(key, s.views.latestAt, viewsSeen) ? " fresh" : "")}
                  title={s.views.latestTitle || s.views.latestName || "Published views"}
                  aria-label={`${s.views.count} published view${s.views.count === 1 ? "" : "s"} in ${s.displayName}`}
                  onClick={(e) => { e.stopPropagation(); onOpenViews(key); }}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  ◧ <span className="views-word">Views · </span>{s.views.count}
                </button>
              )}
          </span>
          <span className="switcher-card-dir" title={s.cwd || undefined}>{dirPath(s) ? `\u200E${dirPath(s)}\u200E` : "\u00a0"}</span>
          {s.partner && zoomLevel.min < 210
            ? <span className="hop-tag" title={s.name}>{s.partner}</span>
            : <span className="switcher-card-when">{meta(s)}</span>}
        </div>
      </div>
    );
  };

  // ── Phone layout (iOS parity) ──
  // A row is the app's SessionRow: the dot owns attention (amber with a
  // halo), then name · app · check-backs · time, WHY it wants you, the
  // tagline (or the folder), and the screen's last five meaningful lines.
  const renderPhoneRow = (s: SwitcherSession, snippet?: string) => {
    const key = sessionKey(s);
    const preview = previewCacheRef.current!.get(key);
    const wants = !!s.bellUnseen && !s.parked;
    const phase = cardPhase(s);
    const app = appLabel(s);
    const scheduled = (s.checkbacks || 0) + (s.codexAutomations || 0);
    const dot = wants ? "wants" : phase === "working" ? "working" : phase === "done-unread" ? "done" : s.active ? "live" : "off";
    const lines = preview?.text ? meaningfulTailIndices(preview.text, 5) : [];
    const plain = preview?.text ? preview.text.split("\n") : [];
    return (
      <div
        key={key}
        role="button"
        tabIndex={0}
        data-nav-index={navIndexByKey.get(key)}
        data-session-key={key}
        className={`phone-row${wants ? " wants" : ""}${originScope === "all" && s.createdBy === "agent" ? " agent-made" : ""}${isCurrentSession(s) ? " current" : ""}${finePointer && navIndexByKey.get(key) === kbdIndex ? " kbd-selected" : ""}`}
        onClick={(e) => {
          if ((e.target as HTMLElement | null)?.closest?.("button, a, input")) return;
          handleTap(s);
        }}
        onKeyDown={(e) => { if (e.key === "Enter") handleTap(s); }}
        {...pressHandlers(s)}
      >
        <span className={`phone-row-dot ${dot}`} aria-hidden="true"><span /></span>
        <div className="phone-row-body">
          <div className="phone-row-head">
            <span className="phone-row-name">{s.displayName}</span>
            {s.partner && <span className="hop-tag" title={s.name}>{s.partner}</span>}
            {originScope === "all" && s.createdBy === "agent" && <span className="switcher-chip agent" title="Started by an agent">AGENT</span>}
            {app && <span className={`phone-row-app app-${app.replace(/[^a-z0-9]/gi, "")}`}>{app}</span>}
            {scheduled > 0 && (
              <button type="button" className="phone-row-checkbacks"
                      aria-label={`${scheduled} scheduled on ${s.displayName}`}
                      onClick={(e) => { e.stopPropagation(); onOpenCheckbacks?.(key); }}
                      onPointerDown={(e) => e.stopPropagation()}>
                ⏰ {scheduled}
              </button>
            )}
            {s.createdBy === "agent" ? <span className="phone-row-glyph" title="Started by an agent">⚙</span>
              : s.agentPermitted ? <span className="phone-row-glyph permitted" title="Agents may drive this session">⚙</span> : null}
            {!sidebarDocked && onOpenViews && s.views && s.views.count > 0 && (
              <button type="button"
                      className={"phone-row-views" + (hasUnseenViews(key, s.views.latestAt, viewsSeen) ? " fresh" : "")}
                      aria-label={`${s.views.count} published view${s.views.count === 1 ? "" : "s"} in ${s.displayName}`}
                      onClick={(e) => { e.stopPropagation(); onOpenViews(key); }}
                      onPointerDown={(e) => e.stopPropagation()}>
                ◧ {s.views.count}
              </button>
            )}
            <SessionActivity session={s} className="phone-row-time" compact />
          </div>
          {wants && <div className="phone-row-why">{phoneAttentionLabel(s)}</div>}
          {s.partner && <div className="phone-row-tagline">{!s.active ? "Offline" : s.partnerView ? "View and message" : "Messages only"}</div>}
          {s.tagline ? <div className="phone-row-tagline">{s.tagline}</div>
            : dirPath(s) ? <div className="phone-row-tagline dir">{`\u200E${dirPath(s)}\u200E`}</div> : null}
          <SessionBadges badges={s.badges} className="phone-row-badges" />
          {lines.length > 0 && (
            <pre className="phone-row-preview" aria-hidden="true">
              {lines.map((i) => {
                const runs = preview?.color?.[i];
                return (
                  <div key={i} className="phone-row-line">
                    {runs?.length ? renderRuns(trimRuns(runs)) : (plain[i] || "").trim()}
                  </div>
                );
              })}
            </pre>
          )}
          {snippet && <div className="phone-row-snippet">{highlightSnippet(snippet, filter.trim())}</div>}
        </div>
        <span className="phone-row-chevron" aria-hidden="true">›</span>
      </div>
    );
  };

  // The app's toolbar summary: counts across the WHOLE fleet, so narrowing
  // the scope never reports "quiet" while another scope is waiting on you.
  const fleet = roster.filter((s) => s.type !== "port" && !s.parked);
  const fleetWanting = fleet.filter((s) => s.bellUnseen);
  const shownWall = wallSessions.filter((s) => s.type !== "port");
  // Every check-back pending on the sessions in this scope (the ⏰ entry).
  const scheduledTotal = visibleSessions.reduce((k, s) => k + (s.checkbacks || 0), 0);
  const phoneSummary = fleetSummaryCompact(
    shownWall.length, fleet.length, fleetWanting.length,
    fleetWanting.length - shownWall.filter((s) => s.bellUnseen).length,
    roster.filter((s) => s.type !== "port" && s.parked).length
  );
  const scopeLabel = { user: "You", agent: "Agents", all: "All" } as const;
  const changeScope = (scope: SessionOriginScope) => {
    setOriginScope(scope);
    setCreating(false);
    frozenOrderRef.current = null;
  };
  const menuItem = (label: string, onClick: () => void, opts: { checked?: boolean; icon?: string; note?: string } = {}) => (
    <button type="button" role="menuitem" className="phone-menu-item"
            onClick={() => { setPhoneMenuOpen(false); onClick(); }}>
      <span className="phone-menu-check" aria-hidden="true">{opts.checked ? "✓" : ""}</span>
      <span className="phone-menu-label">{label}</span>
      {opts.note && <span className="phone-menu-note">{opts.note}</span>}
      {opts.icon && <span className="phone-menu-icon"><PhoneIcon name={opts.icon} /></span>}
    </button>
  );
  const renderPhoneTop = () => (
    <>
      <header className="phone-bar">
        <div className="phone-pill">
          <svg className="phone-logo" width="30" height="22" viewBox="0 0 30 22" aria-hidden="true">
            {/* The app's hare.fill, drawn: crouched body, head, two ears back. */}
            <ellipse cx="12" cy="14.5" rx="9" ry="6" fill="currentColor" />
            <circle cx="21.5" cy="10.5" r="4.6" fill="currentColor" />
            <path d="M19.5 7.5C17 3.5 14 1.2 12.2 1.6c-1 .9 2.6 4.6 5.6 7.3z" fill="currentColor" />
            <path d="M21.8 6.6C21 2.6 22.4.4 24 .6c1.2.8.2 4.4-.9 6.6z" fill="currentColor" />
            <circle cx="3.6" cy="12.6" r="2.4" fill="currentColor" />
            <path d="M6 19.6h6.5M17 19.4l4.5.6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="23" cy="9.6" r="0.9" fill="var(--phone-pill)" />
          </svg>
          <label className="phone-scope">
            <span>{scopeLabel[originScope]}</span>
            <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            <select aria-label={`Scope: ${scopeLabel[originScope]}`} value={originScope}
                    onChange={(e) => changeScope(e.target.value as SessionOriginScope)}>
              <option value="user">You</option>
              <option value="agent">Agents</option>
              <option value="all">All</option>
            </select>
          </label>
        </div>
        {fleetWanting.length > 0 ? (
          <button type="button" className="phone-summary wants" title="Open the session that wants you"
                  onClick={() => handleTap(fleetWanting[0])}>{phoneSummary}</button>
        ) : (
          <span className="phone-summary">{phoneSummary}</span>
        )}
        <div className="phone-pill">
          <button type="button" className="phone-pill-btn" aria-label="Settings" aria-haspopup="menu"
                  aria-expanded={phoneMenuOpen} onClick={() => setPhoneMenuOpen((v) => !v)}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" /><circle cx="7.6" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="16.4" cy="12" r="1.1" fill="currentColor" stroke="none" />
            </svg>
          </button>
          {originScope !== "agent" && (
            <button type="button" className="phone-pill-btn" aria-label="New session" onClick={() => setCreating(true)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 4v16M4 12h16" /></svg>
            </button>
          )}
          {dismissable && (
            <button type="button" className="phone-pill-btn" aria-label="Close switcher" onClick={onClose}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          )}
        </div>
        {phoneMenuOpen && (
          <>
            <div className="phone-menu-backdrop" onClick={() => setPhoneMenuOpen(false)} />
            <div className="phone-menu" role="menu" aria-label="Settings">
              <div className="phone-menu-section">
                {([
                  ["recent", "Recent", "clock"],
                  ["used", "Active", "flame"],
                  ["project", "By project", "drive"],
                  ["manual", "By folder", "folder"]
                ] as const).map(([mode, label, icon]) => menuItem(label, () => changeSortMode(mode), { checked: sortMode === mode, icon }))}
              </div>
              <div className="phone-menu-section">
                {menuItem("Tile view", togglePhoneTiles, { checked: phoneTiles, icon: "grid" })}
              </div>
              <div className="phone-menu-section">
                {onOpenViews && menuItem("Views", () => onOpenViews(), { icon: "tray", note: unseenViewSessions > 0 ? `${unseenViewSessions} new` : undefined })}
                {onOpenCheckbacks && menuItem("Calendar", () => onOpenCheckbacks("*"), { icon: "clock", note: scheduledTotal > 0 ? String(scheduledTotal) : undefined })}
                {onOpenAnswers && menuItem("Answers", onOpenAnswers, { icon: "reply", note: answersUnread > 0 ? String(answersUnread) : undefined })}
                {onOpenMessages && menuItem("Messages", onOpenMessages, { icon: "chat", note: messagesFresh ? "new" : undefined })}
                {onOpenCodexApp && menuItem("Codex app threads", onOpenCodexApp, { icon: "window" })}
                {onOpenDesktop && menuItem("Desktop", onOpenDesktop, { icon: "display" })}
                {onFind && menuItem("Find in terminal", onFind, { icon: "search" })}
                {onToggleKeyboard && menuItem("Keyboard", onToggleKeyboard, { icon: "keyboard" })}
              </div>
              {/* Theme, text size, notifications, sign-in: one page. */}
              {onOpenSettings && (
                <div className="phone-menu-section">
                  {menuItem("Settings", onOpenSettings, { icon: "gear" })}
                </div>
              )}
            </div>
          </>
        )}
      </header>
      <div className="phone-search">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
        <input
          ref={filterInputRef}
          type="search"
          enterKeyHint="search"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Search sessions by name"
          value={filter}
          onChange={(e) => { setFocusedKey(null); setFilter(e.target.value); }}
          aria-label="Filter sessions"
        />
        {filter && (
          <button type="button" className="phone-search-clear" aria-label="Clear search" onClick={() => setFilter("")}>✕</button>
        )}
      </div>
    </>
  );

  // Inline quick actions (desktop hover): rename + kill without the sheet.
  const inlineActions = (s: SwitcherSession) => (
    <span className="switcher-inline-actions">
      {!s.partner && <>
        <button
          type="button"
          className="switcher-icon-btn"
          aria-label={`Rename ${s.displayName}`}
          title="Rename"
          onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); startRename(s, { x: r.right, y: r.bottom }); }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
        </button>
        <button
          type="button"
          className="switcher-icon-btn danger"
          aria-label={`Kill ${s.displayName}`}
          title="Kill session"
          onClick={(e) => { e.stopPropagation(); killSessionByRef(s); }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>
        </button>
      </>}
      <button
        type="button"
        className="switcher-icon-btn"
        aria-label={`More actions for ${s.displayName}`}
        title="More"
        onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openSheet(s, { x: r.right, y: r.bottom }); }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        ⋯
      </button>
    </span>
  );

  const sheetSession = sheet?.session;
  const sheetAgentPermitted = sheetSession?.agentPermitted === true;

  // Content/history hits plus the full-history row, rendered below whatever
  // the mode showed. Manual mode keeps its own branch under a query (filtering
  // narrows the user's order in place), so this tail must ride along there
  // too — search reaches past the name tier in every mode, not just Recent.
  const searchTail = filter.trim() ? (
    <>
      {extraContentMatches.length > 0 && (
        <section className="switcher-group">
          <h3 className="switcher-group-label">found in terminal output{contentTruncated ? " · most recent sessions only" : ""}</h3>
          <div className="switcher-grid">
            {extraContentMatches.map(({ session: s, snippet }) => renderCard(s, snippet))}
          </div>
        </section>
      )}
      {extraDeepMatches.length > 0 && (
        <section className="switcher-group">
          <h3 className="switcher-group-label">found in full history</h3>
          <div className="switcher-grid">
            {extraDeepMatches.map(({ session: s, snippet }) => renderCard(s, snippet))}
          </div>
        </section>
      )}
      {filter.trim().length >= 3 && (
        <div className="switcher-deep-row">
          {!deepSearch ? (
            <button type="button" className="switcher-deep-btn" onClick={runDeepSearch}>
              Search full history for “{filter.trim()}”
            </button>
          ) : deepSearch.status === "loading" ? (
            <span className="switcher-deep-note">searching full history…</span>
          ) : deepSearch.status === "unavailable" ? (
            <span className="switcher-deep-note">full-history search unavailable on this host</span>
          ) : (
            <span className="switcher-deep-note">
              {extraDeepMatches.length > 0
                ? `${extraDeepMatches.length} more in full history`
                : "nothing further back matches"}
            </span>
          )}
        </div>
      )}
    </>
  ) : null;

  return (
    <div
      // tile-dense: too narrow for inline actions. tile-micro: too short for
      // a second text line at all — the tagline shows from the DEFAULT zoom
      // up (hiding it there meant nobody ever saw one).
      className={`switcher-overlay${phone ? " switcher-phone" : ""}${phoneRows ? " phone-list" : ""}${zoomLevel.min < 300 ? " tile-dense" : ""}${zoomLevel.min < 150 ? " tile-micro" : ""}${dismissable ? "" : " switcher-hub"}${dismissable ? " switcher-fullscreen" : ""}`}
      style={{ "--tile-min": `${zoomLevel.min}px`, "--tile-h": zoomLevel.h, "--tile-fs": zoomLevel.fs } as CSSProperties}
      role="dialog"
      aria-label="Sessions"
      // Always fullscreen: there is no backdrop, and a stray click must not
      // dismiss the wall and flash the terminal behind it. Escape/✕ close.
    >
      <div className="switcher-top">
        {phone ? renderPhoneTop() : (<>
        <header className="switcher-header">
          <h2>Sessions</h2>
          <span className="switcher-count">{visibleSessions.length}</span>
          {originScope !== "agent" && (
            <button
              type="button"
              className="switcher-new-top"
              title="New session"
              aria-label="New session"
              onClick={() => setCreating(true)}
            >
              ＋<span className="switcher-new-label"> New</span>
            </button>
          )}
          <div className="switcher-tilesize" role="group" aria-label="Tile zoom">
            <button
              type="button"
              aria-label="Smaller tiles"
              title="Smaller tiles (−)"
              disabled={effectiveZoom <= 0}
              onClick={() => changeZoom(effectiveZoom - 1)}
            >
              −
            </button>
            <span className="switcher-zoom-readout" aria-hidden="true">
              {effectiveZoom + 1}
            </span>
            <button
              type="button"
              aria-label="Bigger tiles"
              title={effectiveZoom >= maxZoom ? "Tiles already span the full width" : "Bigger tiles (+)"}
              disabled={effectiveZoom >= maxZoom}
              onClick={() => changeZoom(effectiveZoom + 1)}
            >
              +
            </button>
          </div>
          {interactiveTiles && (
            <span
              className="switcher-chip live"
              title="Tiles are live terminals at this zoom — click one to type in it. ⌘⏎ opens it full screen, ⌘. releases it."
            >
              ⌨ interactive
            </span>
          )}
          <span className="switcher-header-spacer" />
          {onToggleKeyboard && (
            <button type="button" className="switcher-action" aria-label="Toggle keyboard" title="Toggle keyboard" onClick={onToggleKeyboard}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="4" width="20" height="14" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8"/>
              </svg>
            </button>
          )}
          {onFind && (
            <button type="button" className="switcher-action" aria-label="Find in terminal" title="Find in terminal" onClick={onFind}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>
              </svg>
            </button>
          )}
          {/* The hub renders this wall as the whole page, so this is the only
              fleet-wide way in to Views when no session is open. */}
          {!sidebarDocked && onOpenViews && (
            <button type="button" className="switcher-action views-entry" aria-label="Published views"
                    title="Results agents published with hop view" onClick={() => onOpenViews()}>
              <span aria-hidden="true">◧</span>
              Views
              {unseenViewSessions > 0
                ? <span className="views-entry-count fresh">{unseenViewSessions} new</span>
                : (() => { const n = visibleSessions.reduce((k, s) => k + (s.views?.count || 0), 0); return n > 0 ? <span className="views-entry-count">{n}</span> : null; })()}
            </button>
          )}
          {!sidebarDocked && onOpenDesktop && (
            <button type="button" className="switcher-action views-entry" aria-label="Remote desktop"
                    title="This machine's screen, through hop" onClick={() => onOpenDesktop()}>
              <span className="switcher-action-icon"><PhoneIcon name="display" size={15} /></span>
              Desktop
            </button>
          )}
          {!sidebarDocked && onOpenCheckbacks && scheduledTotal > 0 && (
            <button type="button" className="switcher-action views-entry" aria-label="Calendar of every session"
                    title="Every check-back hop will type, across your sessions" onClick={() => onOpenCheckbacks("*")}>
              <span className="switcher-action-icon"><PhoneIcon name="clock" size={15} /></span>
              Calendar
              <span className="views-entry-count">{scheduledTotal}</span>
            </button>
          )}
          {!sidebarDocked && onOpenCodexApp && (
            <button type="button" className="switcher-action views-entry" aria-label="Codex app threads"
                    title="Continue a Codex desktop app thread in hop" onClick={onOpenCodexApp}>
              <span aria-hidden="true">⧉</span>
              Codex app
            </button>
          )}
          {!sidebarDocked && onThemeChange && themeMode && (() => {
            const next = themeMode === "system" ? "light" : themeMode === "light" ? "dark" : "system";
            const label = (m: string) => (m === "system" ? "Auto" : m === "light" ? "Light" : "Dark");
            return (
              <button type="button" className="switcher-action theme-entry" onClick={() => onThemeChange(next)}
                      aria-label={`Theme: ${label(themeMode)} — switch to ${label(next)}`}
                      title={`Theme: ${label(themeMode)} — click for ${label(next)}`}>
                <span aria-hidden="true">{themeMode === "light" ? "☀" : themeMode === "dark" ? "☾" : "◐"}</span>
                {label(themeMode)}
              </button>
            );
          })()}
          {!sidebarDocked && onOpenSettings && (
            <button type="button" className="switcher-action" aria-label="Settings" title="Settings" onClick={onOpenSettings}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
              </svg>
            </button>
          )}
          {dismissable && (
            <button type="button" className="switcher-close" aria-label="Close switcher" onClick={onClose}>
              ✕
            </button>
          )}
        </header>
        <div className="switcher-filter-row">
          {!scopeProp && <div className="switcher-origin" role="group" aria-label="Session origin">
            {([
              ["user", "User"],
              ["agent", "Agent"],
              ["all", "All"]
            ] as const).map(([scope, label]) => (
              <button
                key={scope}
                type="button"
                className={originScope === scope ? "active" : ""}
                aria-pressed={originScope === scope}
                onClick={() => {
                  setOriginScope(scope);
                  setCreating(false);
                  // Scope change relays a different population — refreeze.
                  frozenOrderRef.current = null;
                }}
              >
                {label}
              </button>
            ))}
          </div>}
          <div className="switcher-origin switcher-sort" role="group" aria-label="Organize sessions by">
            {([
              ["recent", "Recent", "Most recently active first"],
              ["used", "Active", "The sessions you interact with most first"],
              ["project", "Project", "Grouped by working directory"],
              ["manual", "Manual", "Your own drag order"]
            ] as const).map(([mode, label, title]) => (
              <button
                key={mode}
                type="button"
                className={sortMode === mode ? "active" : ""}
                aria-pressed={sortMode === mode}
                title={title}
                onClick={() => changeSortMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          {sortMode === "project" && (
            <div className="switcher-origin switcher-density" role="group" aria-label="Project view density">
              {([
                [false, "Sections", "A header per project"],
                [true, "Compact", "One continuous grid — the project is on each card"]
              ] as const).map(([compact, label, title]) => (
                <button
                  key={label}
                  type="button"
                  className={projectCompact === compact ? "active" : ""}
                  aria-pressed={projectCompact === compact}
                  title={title}
                  onClick={() => changeProjectCompact(compact)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {/* Always rendered: it is the palette's focus home. When it wasn't
              (coarse pointer + a short list) there was nowhere to put focus,
              so keystrokes fell through to the terminal behind. */}
          {(() => {
            const input = (
              <input
                ref={filterInputRef}
                className={searchPortal
                  ? "rail-search"
                  : `switcher-filter${finePointer || visibleSessions.length > FILTER_THRESHOLD || filter ? "" : " compact"}`}
                type={searchPortal ? "search" : undefined}
                placeholder={searchPortal ? "Search sessions…" : "Filter…"}
                value={filter}
                onChange={(e) => { setFocusedKey(null); setFilter(e.target.value); }}
                aria-label="Filter sessions"
              />
            );
            // hop's own clear button: WebKit's built-in one (the Mac app)
            // did nothing when pressed in this box.
            return searchPortal ? createPortal(
              <span className="search-clear-wrap rail-search-wrap">
                {input}
                {filter && (
                  <button type="button" className="search-clear-btn" aria-label="Clear search" title="Clear search"
                          onPointerDown={(e) => e.preventDefault()}
                          onClick={() => { setFocusedKey(null); setFilter(""); filterInputRef.current?.focus(); }}><svg width="8" height="8" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></button>
                )}
              </span>, searchPortal) : input;
          })()}
        </div>
        </>)}
        {!(sidebarDocked && wallLead !== undefined) && <UpdateNotice />}
        {/* Create form lives in the top bar so the header ＋ works from EVERY
            mode — the dashed grid card only exists in recent mode. */}
        {creating && !createInFolder && (
          <form className="switcher-create-row inline-edit" onSubmit={submitCreate}>
            <input
              placeholder="session-name"
              value={createDraft}
              onChange={(e) => setCreateDraft(e.target.value)}
              maxLength={64}
              autoFocus
              aria-label="New session name"
            />
            {createTypePicker()}
            <button type="submit">Create</button>
            <button type="button" onClick={() => { setCreating(false); setCreateDraft(""); setCreateInFolder(null); }}>✕</button>
            <CwdField value={createCwd} onChange={setCreateCwd} recent={recentCwds} />
          </form>
        )}
      </div>
      {!sidebarDocked && onOpenPartnerSession && <SessionOwners partners={partners} filter={owners} />}
      <div
        className="switcher-scroll"
        ref={scrollRef}
        onContextMenu={openWallMenu}
        // Pressing anything on the wall takes focus out of the search box AT
        // THE PRESS — capture phase, so no tile's own handler (or a session
        // still connecting) can delay it. Waiting for the click left the
        // caret in the box, and keys typed meanwhile went into the search.
        onPointerDownCapture={() => {
          if (document.activeElement === filterInputRef.current) filterInputRef.current?.blur();
        }}
      >
        {/* The host agent's briefing — same digest.json the phone renders.
            Hidden while filtering: search is about one session, the briefing
            is about the fleet. Keyed on the QUERY, not on model.mode: manual
            mode answers a query with mode "manual" (narrow-in-place, so the
            folders survive), never "filter", so a mode check left the
            briefing sitting on top of every search result in the folder
            layout. */}
        {!searching && sidebarDocked && wallLead !== undefined && wallLead}
        {!searching && !(sidebarDocked && wallLead !== undefined) && (
          <DigestCard
            sessions={sessions}
            onOpen={handleTap}
            phone={phone}
            onReply={tileWsBase ? async (t, text) => {
              // Through hop: now if the agent is free, else queued for when its turn ends.
              const r = await sendToSession(sessionKey(t), text, "you (briefing)");
              if (!r.status) onNotice(r.error || `Couldn't send to ${t.displayName}`);
              else if (r.status === "queued") onNotice(`Queued for ${t.displayName}: it goes when the turn ends`);
              return !!r.status;
            } : undefined}
          />
        )}
        {/* A tip a day: the small things nobody finds by looking. */}
        {!searching && <TipCard isMac={IS_MAC} />}
        {model.mode === "filter" ? (
          // Matches keep their terminal previews: search results are preview
          // cards at the current zoom, same as the wall — the screen content
          // is usually WHY you're looking for the session.
          <>
            {model.rows.length === 0 && extraContentMatches.length === 0 && extraDeepMatches.length === 0 ? (
              <div className="switcher-empty">
                No sessions match “{filter.trim()}”{originScope !== "agent" && <> — <kbd>⏎</kbd> starts one with that name</>}
              </div>
            ) : (
              <div className="switcher-grid">{model.rows.map((s) => renderCard(s))}</div>
            )}
            {searchTail}
          </>
        ) : model.mode === "project" ? (
          <>
            {originScope === "agent" && visibleSessions.length === 0 && (
              <div className="switcher-empty">No agent sessions</div>
            )}
            {projectCompact ? (
              // Compact: group ORDER is kept (recency-ranked projects), but
              // everything flows in one grid — the card's workdir line names
              // the project, so section headers only cost rows.
              <div className="switcher-grid">
                {model.groups.flatMap((group) => group.rows).map((s) => renderCard(s))}
              </div>
            ) : (
              model.groups.map((group) => (
                <section key={group.label} className="switcher-group">
                  <h3 className="switcher-group-label">{group.label}</h3>
                  <div className="switcher-grid">{group.rows.map((s) => renderCard(s))}</div>
                </section>
              ))
            )}
          </>
        ) : model.mode === "manual" ? (
          <>
            {model.rows.length === 0 && model.folders.every((f) => f.rows.length === 0) ? (
              extraContentMatches.length === 0 && extraDeepMatches.length === 0 && (
                <div className="switcher-empty">{filter.trim() ? "No matches" : "No sessions"}</div>
              )
            ) : (
              <>
                <p className="switcher-hint">
                  {filter.trim()
                    ? "Showing matches in your order — drag one next to another (or ⌥↑/⌥↓); the move applies to the full list"
                    : "Drag tiles to reorder, or onto a folder to file them"}
                  <button type="button" className="switcher-folder-new" onClick={createFolder}>+ New folder</button>
                </p>
                {model.folders.map(({ folder, rows }) => (
                  <section
                    key={folder.id}
                    className={"switcher-group switcher-folder" + (dropFolder === folder.id ? " drop-target" : "")}
                    onDragOver={(e) => { e.preventDefault(); setDropFolder(folder.id); }}
                    onDragLeave={() => setDropFolder((cur) => (cur === folder.id ? null : cur))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDropFolder(null);
                      suppressTapRef.current = true;
                      if (dragKey) fileSession(dragKey, folder.id);
                      setDragKey(null);
                    }}
                  >
                    <h3 className="switcher-group-label" onContextMenu={(e) => openFolderMenu(e, folder)}>
                      {folder.name}
                      <span className="switcher-folder-count">{rows.length}</span>
                      <button
                        type="button"
                        className="switcher-folder-add"
                        title={"New session in " + folder.name}
                        onClick={() => { setCreateInFolder(folder); setCreating(true); }}
                      >
                        +
                      </button>
                      <button type="button" onClick={() => renameFolder(folder)} title="Rename folder">✎</button>
                      <button type="button" onClick={() => deleteFolder(folder)} title="Delete folder">🗑</button>
                    </h3>
                    {creating && createInFolder?.id === folder.id && (
                      <form className="switcher-create-row inline-edit switcher-create-infolder" onSubmit={submitCreate}>
                        <input
                          placeholder={"new session in " + folder.name}
                          value={createDraft}
                          onChange={(e) => setCreateDraft(e.target.value)}
                          maxLength={64}
                          autoFocus
                          aria-label={"New session name in " + folder.name}
                        />
                        {createTypePicker()}
                        <button type="submit">Create</button>
                        <button type="button" onClick={() => { setCreating(false); setCreateDraft(""); setCreateInFolder(null); }}>✕</button>
                        <CwdField value={createCwd} onChange={setCreateCwd} recent={recentCwds} />
                      </form>
                    )}
                    {rows.length === 0 ? (
                      creating && createInFolder?.id === folder.id ? null : <p className="switcher-folder-empty">Drag a session here, or ＋ to create one</p>
                    ) : (
                      <div className="switcher-grid">{rows.map((s) => renderCard(s))}</div>
                    )}
                  </section>
                ))}
                {model.folders.length > 0 && model.rows.length > 0 && (
                  <h3
                    className={"switcher-group-label switcher-unfiled" + (dropFolder === "" ? " drop-target" : "")}
                    onDragOver={(e) => { e.preventDefault(); setDropFolder(""); }}
                    onDragLeave={() => setDropFolder((cur) => (cur === "" ? null : cur))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDropFolder(null);
                      suppressTapRef.current = true;
                      if (dragKey) fileSession(dragKey, null); // drop here to unfile
                      setDragKey(null);
                    }}
                  >
                    Unfiled
                  </h3>
                )}
                <div className="switcher-grid">{model.rows.map((s) => renderCard(s))}</div>
              </>
            )}
            {searchTail}
          </>
        ) : (
          <>
            {originScope === "agent" && visibleSessions.length === 0 && (
              <div className="switcher-empty">No agent sessions</div>
            )}
            <div className="switcher-grid">
              {model.hero.map((s) => renderCard(s))}
              {originScope !== "agent" && !creating && (
                <button type="button" className="switcher-card new" onClick={() => setCreating(true)}>
                  <span className="switcher-new-plus">+</span>
                  <span>New session</span>
                </button>
              )}
            </div>
            {model.groups.map((group) => (
              <section key={group.label || "tail"} className="switcher-group">
                {group.label && <h3 className="switcher-group-label">{group.label}</h3>}
                <div className="switcher-grid">{group.rows.map((s) => renderCard(s))}</div>
              </section>
            ))}
          </>
        )}
        {!sidebarDocked && originScope !== "agent" && !searching && owner !== "mine:" && onOpenPartnerSession && partners.map((p) => {
          const note = (!owner || owner === "shared:" || owner === p.name) && partnerNote(p);
          return note && <p key={p.name} className="rail-note">{p.name} · {note}</p>;
        })}
        {!searching && parkedSessions.length > 0 && (
          <section className="switcher-group switcher-parked">
            <button
              type="button"
              className="switcher-parked-toggle"
              aria-expanded={parkedOpen}
              onClick={() => setParkedOpen((v) => !v)}
            >
              {parkedOpen ? "▾" : "▸"} parked · {parkedSessions.length}
            </button>
            {parkedOpen && (
              <div className="switcher-rows">
                {parkedSessions.map((s) => {
                  const key = sessionKey(s);
                  return (
                    <div
                      key={key}
                      role="button"
                      tabIndex={0}
                      className="switcher-row parked"
                      onClick={() => handleTap(s)}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) handleTap(s); }}
                      {...pressHandlers(s)}
                    >
                      {dots(s)}
                      <span className="switcher-row-name">{s.displayName}</span>
                      {originScope === "all" && s.createdBy === "agent" && <span className="switcher-chip agent" title="Started by an agent">AGENT</span>}
                      <span className="switcher-chip">{s.active ? "PARKED" : "STOPPED"}</span>
                      {s.tagline && <span className="switcher-row-dir">{s.tagline}</span>}
                      <span className="switcher-row-meta">{meta(s)}</span>
                      {inlineActions(s)}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>
      {sheet && sheetSession && (
        <>
          <div className="switcher-sheet-backdrop" onClick={() => setSheet(null)} />
          <div
            className="switcher-sheet"
            role="menu"
            aria-label={`Actions for ${sheetSession.displayName}`}
            style={(() => {
              const width = 264;
              const estH = sheet.mode === "rename" ? 150
                : sheet.mode === "folder" ? 100 + 34 * (folders.length + 3)
                : sheet.mode === "account" ? 110 + 34 * homesFor(sheet.session.agent).length
                : 330;
              const left = Math.min(Math.max(8, sheet.anchor.x - width), window.innerWidth - width - 8);
              let top = sheet.anchor.y + 8;
              if (top + estH > window.innerHeight - 8) top = Math.max(8, sheet.anchor.y - estH - 8);
              return { left, top };
            })()}
          >
            <header className="switcher-sheet-head">
              <p className="switcher-sheet-title">{sheetSession.displayName}</p>
              {sheetSession.cwd && (
                <p className="switcher-sheet-sub" title={sheetSession.cwd}>
                  {sheetSession.cwd.replace(/^\/Users\/[^/]+/, "~")}
                </p>
              )}
            </header>
            {sheet.mode === "rename" ? (
              <form className="inline-edit" onSubmit={submitRename}>
                <input
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  maxLength={64}
                  autoFocus
                  aria-label="New session name"
                />
                <button type="submit">Save</button>
                <button type="button" onClick={() => setSheet({ session: sheetSession, mode: "menu", anchor: sheet.anchor })}>✕</button>
              </form>
            ) : sheet.mode === "account" ? (
              // Another login for this session: the daemon copies the
              // conversation into that account's config root and relaunches
              // the agent there (mid-turn: stopped first, and told to continue).
              <>
                <div className="switcher-sheet-note">
                  Run {sheetSession.displayName} as another {sheetSession.agent === "codex" ? "Codex" : sheetSession.agent === "antigravity" ? "Antigravity" : "Claude"} account.
                  The conversation comes along; the agent restarts.
                </div>
                {homesFor(sheetSession.agent).map((h) => {
                  const here = sheetSession.agentHome?.dir === h.dir;
                  return (
                    <button
                      key={h.dir}
                      type="button"
                      className={here ? "current" : undefined}
                      disabled={here}
                      title={h.dir}
                      onClick={() => { void switchAccount(sheetSession, h); }}
                    >
                      {describeAccount(h)}{here ? " ✓" : ""}
                    </button>
                  );
                })}
                <button type="button" className="back" onClick={() => setSheet({ session: sheetSession, mode: "menu", anchor: sheet.anchor })}>
                  ← Back
                </button>
              </>
            ) : sheet.mode === "folder" ? (
              // Filing from the menu: drag-and-drop needs a pointer, a free
              // hand, and the folder on screen at the same time as the card —
              // none of which a phone or a long wall reliably has. Same
              // /api/sessions/move the drop uses, so the two never disagree.
              <>
                {(() => {
                  const key = sessionKey(sheetSession);
                  const current = sheetSession.folderId || null;
                  const file = async (folderId: string | null, label: string) => {
                    setSheet(null);
                    if (folderId === current) return;
                    if (await folderApi("/api/sessions/move", { internalName: key, folderId }, "Could not move session")) {
                      // Folders only render in the Manual layout; filing from
                      // Recent or Project would otherwise look like a no-op.
                      const where = sortMode === "manual" ? "" : " — folders show in the Manual layout";
                      onNotice(folderId ? `Filed under ${label}${where}` : "Moved out of its folder");
                    }
                  };
                  return (
                    <>
                      <button type="button" className={current === null ? "on" : ""} onClick={() => { void file(null, ""); }}>
                        No folder
                      </button>
                      {folders.map((f) => (
                        <button key={f.id} type="button" className={current === f.id ? "on" : ""} onClick={() => { void file(f.id, f.name); }}>
                          {f.name}
                        </button>
                      ))}
                      <div className="switcher-sheet-sep" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={async () => {
                          const name = window.prompt("Folder name")?.trim();
                          if (!name) return;
                          const created = await createFolderNamed(name);
                          if (created) await file(created.id, created.name);
                        }}
                      >
                        New folder…
                      </button>
                      <button type="button" className="back" onClick={() => setSheet({ session: sheetSession, mode: "menu", anchor: sheet.anchor })}>
                        ← Back
                      </button>
                    </>
                  );
                })()}
              </>
            ) : (
              <>
                {!isCurrentSession(sheetSession) && (
                  <button type="button" onClick={() => { setSheet(null); onSwitch(sheetSession); }}>Open full screen</button>
                )}
                <button type="button" onClick={() => { void forkSession(sheetSession); }}>
                  Fork session
                </button>
                {/* Continue in an agent: the conversation is condensed to a
                    document the new agent reads first (a context handoff, not
                    a resume). Into the OTHER tool that is the only way across;
                    into the SAME tool it is a fresh start without the full,
                    context-heavy history. Offered for every terminal — the
                    daemon knows what a restored session runs better than the
                    process name here. */}
                {sheetSession.type !== "port" && actions.AGENT_TARGETS.map((target) => (
                  <button key={target} type="button" onClick={() => { void forkSession(sheetSession, target); }}>
                    {appLabel(sheetSession) === target ? "Continue in fresh " : "Continue in "}
                    {actions.agentName(target)}…
                  </button>
                ))}
                {(appLabel(sheetSession) === "codex" || appLabel(sheetSession) === "claude") && (
                  <button type="button" onClick={() => { void handOffToApp(sheetSession, appLabel(sheetSession) as "codex" | "claude"); }}>
                    Hand off to {appLabel(sheetSession) === "codex" ? "Codex" : "Claude"} app…
                  </button>
                )}
                {appLabel(sheetSession) === "codex" && (
                  <button type="button" title="Quits the Codex desktop app so this session can resume its conversation"
                          onClick={() => { void takeFromCodexApp(sheetSession); }}>
                    Take back from Codex app…
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setRenameDraft(sheetSession.displayName || sheetSession.name);
                    setSheet({ session: sheetSession, mode: "rename", anchor: sheet.anchor });
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  onClick={() => setSheet({ session: sheetSession, mode: "folder", anchor: sheet.anchor })}
                >
                  Move to folder…
                </button>
                {homesFor(sheetSession.agent).length > 1 && (
                  <button type="button" onClick={() => setSheet({ session: sheetSession, mode: "account", anchor: sheet.anchor })}>
                    Account: {sheetSession.agentHome?.label || "default"}…
                  </button>
                )}
                {sheetSession.type !== "port" && <div className="switcher-sheet-sep" aria-hidden="true" />}
                {sheetSession.type !== "port" && (
                  <button type="button" onClick={toggleAgentAccess}>
                    {sheetAgentPermitted ? "Disable agent access" : "Enable agent access"}
                  </button>
                )}
                {sheetSession.type !== "port" && (
                  <button type="button" onClick={toggleOrigin}>
                    {sheetSession.createdBy === "agent" ? "Move to user sessions" : "Move to agent sessions"}
                  </button>
                )}
                {sheetSession.type !== "port" && (
                  <button type="button" onClick={togglePark}>
                    {sheetSession.parked ? "Unpark session" : "Park session"}
                  </button>
                )}
                {sheetSession.type !== "port" && sheetSession.active && (
                  <button type="button" onClick={archiveSession}>
                    Stop &amp; park (resumable)
                  </button>
                )}
                <div className="switcher-sheet-sep" aria-hidden="true" />
                <button type="button" className="danger" onClick={killSession}>
                  Kill session
                </button>
              </>
            )}
          </div>
        </>
      )}
      <ContextMenu request={menu} onClose={() => setMenu(null)} />
    </div>
  );
};
