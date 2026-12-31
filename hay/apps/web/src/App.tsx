import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, type CSSProperties, type FormEvent, type ReactElement } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { WebglAddon } from "@xterm/addon-webgl";
import {
  safeParseServerMessage,
  type PresenceClient,
  type ClientMessage,
  keepAltScreenHeight
} from "hay-shared";
import { activityLabel, sortPresence } from "./utils/presence";
import { readerTakesZoomKeys } from "./utils/zoom";
import { hasActiveOtherTypist } from "./utils/otherTypist";
import { installTypeAhead, type TypeAheadLayer } from "./utils/typeAheadLayer";
import { attachScrollFlywheel, batchWheelInput } from "./utils/scrollFlywheel";
import { collectTerminalMatches, selectTerminalMatch } from "./utils/terminalSearch";
import { createVoiceHold, speechRecognitionCtor } from "./utils/voiceHold";
import { HopMark } from "./components/HopMark";
import { adoptDraft, carryDraft } from "./utils/chatDraft";
import { tabTitle } from "./utils/tabTitle";
import { remoteAppOwnsScreen } from "./utils/echoGuard";
import { cellAtPoint } from "./utils/urlAtCell";
import { installTerminalLinks, terminalUrlAtPoint } from "./utils/terminalLinks";
import { codexDraftSelection, installTerminalCopy } from "./utils/terminalCopy";
import { enableMathHover } from "./utils/mathLinkProvider";
import { enablePathLinks } from "./utils/pathLinks";
import { getMathTip } from "./utils/mathTooltip";
import { scanKeyboardProtocol } from "./utils/keyboardProtocol";
import { locateDroppedFiles, originalPathHint, pasteableUploadPaths } from "./utils/fileDrop";
import { claimOnAttach, claimOnClick, isPlainClick } from "./utils/sizeClaim";
import { createResizeSchedule, type ResizeSchedule } from "./utils/resizeSchedule";
import { installDragSelect } from "./utils/dragSelect";
import { enableViewBlocks } from "./utils/viewBlocks";
import { CheckbacksPanel } from "./components/CheckbacksPanel";
import { addOwnHosts, installViewLinkClicks, openTerminalLink } from "./utils/viewLinks";
import { ShortcutsPanel } from "./components/ShortcutsPanel";
import { SessionRail, RailIcon, type ClosedSession, type RailNavItem, type Scope as RailScope } from "./components/SessionRail";
import { SessionActivity } from "./components/SessionActivity";
import { CodexAppPanel } from "./components/CodexAppPanel";
import { DesktopView } from "./components/DesktopView";
import { MobileKeyboard } from "./components/MobileKeyboard";
import { SessionSwitcher } from "./components/SessionSwitcher";
import { SecondaryPane } from "./components/SecondaryPane";
import { PaneLayout } from "./components/PaneLayout";
import {
  PRIMARY_PANE,
  findLeaf,
  leafIds,
  moveLeaf,
  neighborLeaf,
  newPaneId,
  paneTreeHasPrimary,
  paneTreeValid,
  removeLeaf,
  setLeafSession,
  setSplitRatio,
  splitLeaf,
  type Direction,
  type DropZone,
  type PaneNode,
  type Side
} from "./utils/paneTree";
import { ViewsPanel, hasUnseenViews, loadViewsSeen, syncViewsSeen } from "./components/ViewsPanel";
import { BriefingPage } from "./components/BriefingPage";
import { PulsePage } from "./components/PulsePage";
import { UpdatePop, useUpdateInfo, type UpdateInfo } from "./components/UpdateNotice";
import { SettingsPage } from "./components/SettingsPage";
import { UsagePanel } from "./components/UsagePanel";
import { AppPage, type PinnedApp } from "./components/AppPage";
import { UsageMark } from "./components/UsageMark";
import { useUsage } from "./components/useUsage";
import { usageMarks } from "./utils/usage";
import { MessagesPage } from "./components/MessagesPage";
import { AnswersPage } from "./components/AnswersPage";
import { watchPageUpdate } from "./utils/pageUpdate";
import { ChatView } from "./components/ChatView";
import { SessionModeSwitch, type SessionMode } from "./components/SessionMode";
import { PartnerChat } from "./components/PartnerChat";
import { readPartnerKey, useOwnerFilter, usePartners } from "./utils/partnerRoster";
import { noteNamesRev, useSay } from "./utils/sessionNames";
import { ContextMenu, type MenuItem, type MenuRequest } from "./components/ContextMenu";
import { sessionMenuItems, shortPath, type MenuSession, type SessionPlace } from "./components/sessionMenu";
import type { AgentHomes } from "./utils/switcherModel";
import { currentNames, renamer, threadFor, useBriefing } from "./utils/briefingFeed";
import { pulseItemsFor, usePulse, type PulseAction } from "./utils/pulseFeed";
import { QueueCard, normalizeQueued, type QueuedMessage } from "./components/QueueCard";
import { createSessionFeed, sameItems } from "./utils/sessionFeed";
import { sendToSession } from "./utils/quickReply";
import { agyCursorAt, agyWalkTo, boxIndexAt, clickTargetAfter, hasWideChars, inputBoxRows, mouseClick, selectedCharCount, selectionInBox, type Selection } from "./utils/inputBox";
import type { ViewsSummary, SessionBadge } from "./utils/switcherModel";
import { isAppCtrlEnter, isFullscreenChord, isQueueChord } from "./utils/fullscreenChord";
import { queueTypedInput, tabQueues, terminalSaysWorking } from "./utils/queueInput";
import { isLocalLinkUrl, localLinkFailed, localWsBase, startLocalLink } from "./utils/localLink";
import { watchLiveness } from "./utils/socketLiveness";
import { onAccountsMaybeChanged } from "./utils/accountsChanged";
import { sendColors } from "./utils/viewerColors";

const createRoomId = () => `room-${Math.random().toString(36).slice(2, 7)}`;

const isMacPlatform = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");

// Web haptics only exist where the Vibration API does (Android/Chromium). iOS
// Safari has no web haptic API — the old <input switch> trick was removed in
// iOS 17.4 — so we hide the toggle there rather than show a dead control.
const hapticsSupported = typeof navigator.vibrate === "function";

// Browser notifications are opt-in and only offered where the Notification
// API exists (iOS Safari lacks it outside installed PWAs) — hide the toggle
// elsewhere rather than show a dead control.
const notificationsSupported = typeof window !== "undefined" && "Notification" in window;

const parseSessionNameFromPath = (pathname: string) => {
  const match = pathname.match(/^\/s\/([^/]+)\/?$/);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
};

const getLocationRoom = () => {
  const pathRoom = parseSessionNameFromPath(window.location.pathname);
  if (pathRoom) {
    return pathRoom;
  }
  return new URLSearchParams(window.location.search).get("room");
};

const buildSessionPath = (sessionName: string) => `/s/${encodeURIComponent(sessionName)}/`;

// On the machine hop runs on, terminal sockets skip the tunnel.
const resolveWsUrl = () => localWsBase() ?? resolveTunnelWsUrl();

// The page's own socket url. Wall tiles and panes take this and choose the
// fast path per connect (currentWsBase), so a dead fast path never strands them.
const resolveTunnelWsUrl = () => {
  // Check for hop session config (when embedded in hop)
  const hopSession = (window as unknown as { __HOP_SESSION__?: { wsUrl?: string } }).__HOP_SESSION__;
  if (hopSession?.wsUrl) {
    const { protocol, host } = window.location;
    const wsProtocol = protocol === "https:" ? "wss" : "ws";
    return `${wsProtocol}://${host}${hopSession.wsUrl}`;
  }
  if (import.meta.env.VITE_WS_URL) {
    return import.meta.env.VITE_WS_URL as string;
  }
  const { protocol, hostname, host } = window.location;
  const wsProtocol = protocol === "https:" ? "wss" : "ws";
  if (import.meta.env.DEV) {
    return `${wsProtocol}://${hostname}:4001/ws`;
  }
  return `${wsProtocol}://${host}/ws`;
};

const formatStatus = (client: PresenceClient) => {
  const state = activityLabel(client);
  if (state === "typing") {
    return "typing";
  }
  if (state === "active") {
    return "active";
  }
  return "idle";
};

const createShareLink = (room: string) => {
  const url = new URL(window.location.href);
  url.searchParams.set("room", room);
  url.searchParams.delete("name");
  return url.toString();
};

const darkTerminalTheme = {
  // The page's own dark (styles.css --bg / --terminal-bg): a session reads as
  // one surface, as it does in the light theme, instead of a blue-black box
  // set into a grey page. Apps are told this background (OSC 11) and adapt.
  background: "#131218",
  foreground: "#e9e7ef",
  cursor: "#a78bfa",
  cursorAccent: "#131218",
  selectionBackground: "#3d3566",
  selectionForeground: "#f4f2fa",
  // ANSI palette: the VS Code Dark+ terminal colors. The previous set was
  // Tailwind pastels (red #f87171, green #4ade80 …) — pretty, but visibly
  // washed out next to a normal terminal, which is what made Claude Code
  // look duller in hop than in iTerm. These are saturated like a real
  // terminal while staying readable on the dark background.
  black: "#131218",
  red: "#cd3131",
  green: "#0dbc79",
  yellow: "#e5e510",
  blue: "#2472c8",
  magenta: "#bc3fbc",
  cyan: "#11a8cd",
  white: "#e5e5e5",
  brightBlack: "#6b7280",
  brightRed: "#f14c4c",
  brightGreen: "#23d18b",
  brightYellow: "#f5f543",
  brightBlue: "#3b8eea",
  brightMagenta: "#d670d6",
  brightCyan: "#29b8db",
  brightWhite: "#ffffff"
};

// Light theme modeled on iTerm2's "Light Background" profile
const lightTerminalTheme = {
  background: "#ffffff",
  foreground: "#000000",
  cursor: "#000000",
  cursorAccent: "#ffffff",
  selectionBackground: "#b5d5ff",
  selectionForeground: "#000000",
  selectionInactiveBackground: "#d0d0d0",
  black: "#000000",
  red: "#c91b00",
  green: "#00a600",
  yellow: "#c7c400",
  blue: "#0225c7",
  magenta: "#c930c7",
  cyan: "#00a6b2",
  white: "#c7c7c7",
  brightBlack: "#676767",
  brightRed: "#ff6d67",
  brightGreen: "#5ff967",
  brightYellow: "#fefb67",
  brightBlue: "#6871ff",
  brightMagenta: "#ff76ff",
  brightCyan: "#5ffdff",
  brightWhite: "#feffff"
};

// Contrast floor, applied ONLY on the light theme. xterm rewrites every
// foreground color to meet this ratio against the background, which visibly
// desaturates the mid-tones a TUI like Claude Code paints with — its output
// looked washed out next to the same app in iTerm. Agent palettes assume a
// dark background, so on our dark theme (#131218, close to that assumption)
// no correction is needed and colors render faithfully. The light theme
// still needs it, or dark-tuned near-white text lands on white.
// Contrast floor: 2 on light (rescues dark-tuned near-white text without
// repainting every mid-tone the app chose), none on dark. The real color
// story lives host-side: rooms answer terminal-identity probes (OSC 10/11,
// DA1, XTGETTCAP) when headless, and an attached xterm answers with the
// ACTUAL theme — so apps adapt to the background exactly as they do in
// iTerm, and the terminal simply follows the app theme.
// No contrast rewriting, either theme. Apps are now TOLD the real background
// (OSC 10/11, both live and headless) and pick colors that suit it, so
// second-guessing them is what produced the damage — a dim red status line
// darkened until it read as black on the light theme.
const contrastFloorFor = (_mode: string) => 1;

const resolveTerminalTheme = (mode: string) => {
  if (mode === "dark") return darkTerminalTheme;
  if (mode === "light") return lightTerminalTheme;
  // "system" — check media query
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return darkTerminalTheme;
  }
  return lightTerminalTheme;
};

// Passkeys (Touch ID / Face ID sign-in) need a real domain: WebAuthn refuses
// an IP address ("the effective domain … is not a valid domain"), and the
// Mac app signs itself in and has no use for them. Offered only where they
// can work.
const passkeysUsable = () => {
  if (typeof window === "undefined" || !("PublicKeyCredential" in window)) return false;
  if ((window as { hopNative?: unknown }).hopNative) return false;
  const host = window.location.hostname;
  return !/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && !host.includes(":") && host !== "";
};

const isMobileDevice = () => {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /iPhone|iPad|iPod|Android/i.test(ua) || window.innerWidth <= 768;
};

/** Shorten a path for display: replace home dir with ~ and truncate long paths. */
const shortenPath = (cwdPath: string) => {
  if (!cwdPath) return "";
  let display = cwdPath;
  const homeMatch = cwdPath.match(/^(\/(?:Users|home)\/[^/]+)(\/.*)?$/);
  if (homeMatch) {
    display = "~" + (homeMatch[2] || "");
  } else if (cwdPath === "/root") {
    display = "~";
  } else if (cwdPath.startsWith("/root/")) {
    display = "~" + cwdPath.slice(5);
  }
  return display;
};

type ConnectionStatus = "idle" | "connecting" | "connected" | "disconnected" | "ended";

// Latency compensation (type-ahead, utils/typeAhead.ts) and auto-fit-on-type are always on;
// kept as constants so the gated code paths stay obvious.
const LATENCY_COMP = true;
// A WebSocket handshake normally completes in well under a second. One still
// CONNECTING after this long has hung (a stalled tunnel upgrade) and must be
// aborted and retried — it will never resolve itself.
const STUCK_CONNECTING_MS = 8000;
const AUTO_FIT_ON_TYPE = true;

type SessionSwitchMode = "page" | "instant";
const DEFAULT_SESSION_SWITCH_MODE: SessionSwitchMode = "instant";
const SESSION_LIST_STALE_MS = 5000;
// Offline-typed input: replay window and buffer bound (see pendingInputRef).
const PENDING_INPUT_MAX_AGE_MS = 15000;
const PENDING_INPUT_MAX_ENTRIES = 200;

// What is open over the sessions, for a refresh to restore (sessionStorage:
// this browser tab only, gone with it).
const UI_KEY = "hop_ui_v1";
// Briefing, Pulse, Calendar or Answers in the column beside the session:
// the whole of it (session null) or one session's share.
type SideFeed = { kind: "briefing" | "pulse" | "calendar" | "answers" | "chat"; session: string | null };
type SavedUi = {
  place?: "briefing" | "pulse" | "calendar" | "settings" | "messages" | "answers" | "app" | "partner" | null;
  /** The partner's session open when the place is "partner" ("<partner>/<name>"). */
  partner?: string | null;
  /** The app open when the place is "app" (its port session's name). */
  app?: string | null;
  views?: { session?: string; dock?: boolean; item?: string; page?: boolean; side?: boolean } | null;
  mode?: SessionMode;
  sideTab?: "calendar" | "briefing" | "pulse" | "answers" | "chat" | null; calendar?: string | null;
  sideFeed?: SideFeed | null;
};
let savedUiCache: SavedUi | null = null;
const savedUi = (): SavedUi => {
  if (savedUiCache) return savedUiCache;
  try { savedUiCache = JSON.parse(sessionStorage.getItem(UI_KEY) || "{}") || {}; } catch { savedUiCache = {}; }
  return savedUiCache!;
};

// Opening a session from the landing wall loads its page. Until the new
// page's terminal is connected, the old wall is still there, and its
// type-to-filter took every key typed in the gap — the text landed in the
// search box (late, on a busy page) and never reached the session. From the
// click on, keys are held instead and carried across the load (this tab's
// sessionStorage), then sent once the session's terminal connects.
const TYPEAHEAD_KEY = "hop.typeahead";
const carryTypeaheadTo = (path: string) => {
  let data = "";
  const save = () => {
    try { sessionStorage.setItem(TYPEAHEAD_KEY, JSON.stringify({ path, data, at: Date.now() })); } catch { /* private window */ }
  };
  save();
  (document.activeElement as HTMLElement | null)?.blur?.();
  window.addEventListener("keydown", (e) => {
    const d = typeaheadKey(e);
    if (!d) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    data += d;
    save();
  }, true);
};
// The same gap on the session page itself: it loads fast, but its terminal
// takes the keyboard only once it has connected, and keys typed before that
// reached nothing. From load until the first connect they are held here.
const typeaheadKey = (e: KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return "";
  const k = e.key;
  return k === "Enter" ? "\r" : k === "Backspace" ? "\x7f" : k === "Tab" ? "\t" : k.length === 1 ? k : "";
};
const earlyTypeahead = (() => {
  if (typeof window === "undefined" || !/^\/s\/[^/]+\/?$/.test(window.location.pathname)) return null;
  // The page's inline script started holding them before this one loaded.
  const inline = (window as unknown as { __hopEarlyKeys?: { data: string; on: boolean } }).__hopEarlyKeys;
  if (inline) return { take: () => { if (!inline.on) return ""; inline.on = false; return inline.data; } };
  let data = "";
  let done = false;
  const onKey = (e: KeyboardEvent) => {
    // Only keys nothing else is taking: another field (a login box, the
    // wall's filter) keeps its own.
    const ae = document.activeElement as HTMLElement | null;
    if (ae && ae !== document.body && !ae.classList.contains("xterm-helper-textarea")) return;
    const d = typeaheadKey(e);
    if (!d) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    data += d;
  };
  window.addEventListener("keydown", onKey, true);
  const take = () => {
    if (done) return "";
    done = true;
    window.removeEventListener("keydown", onKey, true);
    return data;
  };
  window.setTimeout(() => { take(); }, PENDING_INPUT_MAX_AGE_MS);
  return { take };
})();
const takeTypeahead = (): string => {
  try {
    const raw = sessionStorage.getItem(TYPEAHEAD_KEY);
    if (!raw) return "";
    sessionStorage.removeItem(TYPEAHEAD_KEY);
    const t = JSON.parse(raw) as { path?: string; data?: string; at?: number };
    if (t.path !== window.location.pathname || !t.data || Date.now() - (t.at || 0) > PENDING_INPUT_MAX_AGE_MS) return "";
    return t.data;
  } catch { return ""; }
};

type SessionInfo = {
  name: string;
  displayName: string;
  /** Replies to its person's questions, not yet read (Answers). */
  answersUnread?: number;
  active: boolean;
  starting: boolean;
  type?: "terminal" | "port";
  port?: number;
  cwd?: string;
  internalName?: string;
  lastActivityAt?: number;
  turnAt?: number;
  bellSeq?: number;
  foregroundProcess?: string;
  agentPermitted?: boolean;
  createdBy?: "user" | "agent";
  createdVia?: string | null;
  agent?: "claude" | "codex" | "antigravity" | null;
  agentHome?: { dir: string; label: string; isDefault: boolean } | null;
  agentModel?: string | null;
  interactionScore?: number;
  // Server-decided: a turn in flight, or the last one finished — and whether
  // a human has opened the session since it finished (see lib/agent-phase.js).
  agentPhase?: "working" | "done" | null;
  turnSeen?: boolean;
  // Scheduled check-backs waiting on this session (hop checkback).
  checkbacks?: number;
  checkbackNext?: number;
  // Messages hop holds until the agent's turn ends (components/QueueCard).
  queued?: QueuedMessage[];
  /** How many wait, when the list carries only the first of them. */
  queuedCount?: number;
  codexAutomations?: number;
  attentionReason?: string;
  attentionNote?: string;
  cols?: number;
  rows?: number;
  folderId?: string | null;
  hasLocalCli?: boolean;
  // Computed against the local seen-markers: new output / an unseen bell since
  // this client last viewed the session.
  unread?: boolean;
  bellUnseen?: boolean;
  // Server-provided display metadata (see SwitcherSession).
  tagline?: string;
  machine?: string;
  badges?: SessionBadge[];
  parked?: boolean;
  archived?: boolean;
  views?: ViewsSummary;
};

// Unpark a session: what opening one means. A session stopped with "Stop &
// park" stays stopped until then — the daemon refuses to bring it back for a
// mere reconnect — so this goes first, and is waited for.
const unparkSession = (key: string): Promise<void> =>
  fetch("/api/sessions/park", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ internalName: key, parked: false })
  }).then(() => undefined).catch(() => undefined);

// Check if embedded in Hop
const getHopSession = () =>
  (window as unknown as { __HOP_SESSION__?: { room?: string; key?: string; wsUrl?: string; name?: string; viewHosts?: string[] } }).__HOP_SESSION__;
addOwnHosts(getHopSession()?.viewHosts);
// Any injected config means hop served this page (session pages carry a room;
// the landing/hub page carries none). Standalone hay has no injection at all.
const isEmbeddedInHop = () => !!getHopSession();

// Display name resolution: an explicit ?name= wins, then the name the user set
// on this device, then the login identity hop injects (never the legacy
// "Guest" placeholder), then a generic fallback.
const resolveInitialName = () => {
  const fromParams = new URLSearchParams(window.location.search).get("name");
  const stored = localStorage.getItem("hay_name");
  const injected = getHopSession()?.name;
  return fromParams ?? stored ?? (injected && injected !== "Guest" ? injected : null) ?? "User";
};

// Stable connection identity: device half persists per browser, tab half per
// tab — and a PAGE-LOAD nonce on the end, which is the part that actually
// scopes eviction. The server evicts a previous connection bearing the same
// key on attach, so a reconnect replaces its own ghost in presence. The
// ghost is by definition a connection this same page instance made (a
// network drop sends no close frame; a reload does), so an in-memory nonce
// matches every ghost that can exist — while "Duplicate Tab" and
// window.open, which CLONE sessionStorage, get a fresh nonce and coexist.
// Keying on device.tab alone made two such tabs on one session evict each
// other on every attach: with immediate reconnect on both sides, that was a
// full-speed connect-disconnect loop (measured: 557 reconnects in 20s).
const randomKeyPart = () =>
  (window.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 10);
const surfaceNonce = randomKeyPart();
const resolveDeviceKey = () => {
  try {
    let device = localStorage.getItem("hop_device_id");
    if (!device) {
      device = randomKeyPart();
      localStorage.setItem("hop_device_id", device);
    }
    let tab = sessionStorage.getItem("hop_tab_id");
    if (!tab) {
      tab = randomKeyPart();
      sessionStorage.setItem("hop_tab_id", tab);
    }
    return `${device}.${tab}.${surfaceNonce}`;
  } catch {
    return ""; // storage unavailable (private mode quota) — no eviction key
  }
};

// Per-session "seen" markers, shared with the session manager page via
// localStorage (same origin). Keyed by internal session name; values are the
// server's own lastActivityAt/bellSeq so no cross-device clock comparison
// ever happens.
type SeenMarker = { out: number; bell: number };
const SEEN_MARKERS_KEY = "hop_session_seen_v1";
const loadSeenMarkers = (): Record<string, SeenMarker> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_MARKERS_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};
const saveSeenMarkers = (markers: Record<string, SeenMarker>) => {
  try {
    localStorage.setItem(SEEN_MARKERS_KEY, JSON.stringify(markers));
  } catch {
    /* quota/private mode — indicators just stay baseline */
  }
};

// The classic iOS activity indicator: 12 tapered blades around a circle, each
// fading in turn so the "light" chases around the ring. Pure CSS/DOM — no image.
const IosSpinner = ({ size = 34 }: { size?: number }) => (
  <span className="ios-spinner" style={{ width: size, height: size }} aria-hidden="true">
    {Array.from({ length: 12 }).map((_, i) => (
      <span
        key={i}
        style={{
          transform: `rotate(${i * 30}deg) translate(0, -${size * 0.34}px)`,
          animationDelay: `${-(11 - i) / 12}s`
        }}
      />
    ))}
  </span>
);

const App = () => {
  const hopSession = getHopSession();
  const initialRoom = hopSession?.room ?? getLocationRoom() ?? createRoomId();

  const [name, setName] = useState(() => resolveInitialName());
  const [room, setRoom] = useState(() => initialRoom);
  // Auto-start session when embedded in Hop (skip join page)
  const [session, setSession] = useState<{ name: string; room: string } | null>(() => {
    if (hopSession?.room) {
      return { name: resolveInitialName(), room: initialRoom };
    }
    return null;
  });
  const [sessionLabel, setSessionLabel] = useState(() => initialRoom);
  // The room's invariant id, as the server reported it in `hello` — the
  // session.room string is just the display name the page was opened with.
  const [canonicalRoomId, setCanonicalRoomId] = useState<string | null>(null);
  const [liveCwd, setLiveCwd] = useState<string | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  // A move to another account (the rotation past a usage limit, or Switch
  // account) closes the terminal to relaunch the agent there. Shown as that —
  // never as "Session ended" — until the relaunched terminal is back.
  const [accountMove, setAccountMove] = useState<{ room: string; to: string; agent: string; why: string | null } | null>(null);
  // What the CHROME shows. Most drops (a tunnel restart, a laptop waking, an
  // edge blip) are healed by the immediate reconnect before a human could
  // read a banner — surfacing them bought nothing but flicker. Once a session
  // has connected, an outage must OUTLIVE the grace window to be seen;
  // "ended" and the first connect are real events and show at once. All
  // reconnect logic stays on the real `status`.
  const OUTAGE_GRACE_MS = 1200;
  const [visibleStatus, setVisibleStatus] = useState<ConnectionStatus>("idle");
  const visibleStatusRef = useRef<ConnectionStatus>("idle");
  visibleStatusRef.current = visibleStatus;
  const statusForChromeRef = useRef<ConnectionStatus>("idle");
  statusForChromeRef.current = status;
  const hadConnectedRef = useRef(false);
  const outageTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const clearOutageTimer = () => {
      if (outageTimerRef.current !== null) {
        window.clearTimeout(outageTimerRef.current);
        outageTimerRef.current = null;
      }
    };
    if (status === "connected" || status === "ended" || status === "idle") {
      hadConnectedRef.current = status === "connected";
      clearOutageTimer();
      setVisibleStatus(status);
      return;
    }
    // connecting / disconnected: the first connect shows honestly; after
    // that, hold the good face while the immediate retry gets its chance.
    if (!hadConnectedRef.current) {
      clearOutageTimer();
      setVisibleStatus(status);
      return;
    }
    if (outageTimerRef.current !== null) return; // grace runs from OUTAGE start
    outageTimerRef.current = window.setTimeout(() => {
      outageTimerRef.current = null;
      setVisibleStatus(statusForChromeRef.current);
    }, OUTAGE_GRACE_MS);
  }, [status]);
  // Back on the relaunched terminal: say where it runs now.
  useEffect(() => {
    if (status !== "connected" || !accountMove) return;
    if (activeSessionRoomRef.current === accountMove.room) pushNotice(`Now on the ${accountMove.to} ${accountMove.agent} account — the conversation carried over`);
    setAccountMove(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, accountMove]);
  const [presence, setPresence] = useState<PresenceClient[]>([]);
  const [collabMode, setCollabMode] = useState(true);
  const [controllerId, setControllerId] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimeout = useRef<number | null>(null);
  const [terminalReady, setTerminalReady] = useState(false);
  const [reconnectToken, setReconnectToken] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The Slack-style session rail (components/SessionRail.tsx).
  const [railOpen, setRailOpen] = useState(false);
  // Docked, it is Slack's sidebar: beside the wall (the main view) and
  // beside a session, on by default wherever it fits — a wide window with a
  // mouse. Unpinning is remembered; a narrow window shows it as an overlay.
  const [railPinned, setRailPinned] = useState(() => {
    try { return localStorage.getItem("hop_rail_docked") !== "0"; } catch { return true; }
  });
  // The wall's search box renders into the docked sidebar (a portal target),
  // and what it holds filters the sidebar's list too.
  const [railSearchEl, setRailSearchEl] = useState<HTMLDivElement | null>(null);
  // One scope for the sidebar and the wall (docked).
  const [railScope, setRailScope] = useState<RailScope>(() => {
    try { const v = localStorage.getItem("hop_rail_scope"); return v === "agent" || v === "all" ? v : "user"; } catch { return "user"; }
  });
  const changeRailScope = (next: RailScope) => {
    setRailScope(next);
    try { localStorage.setItem("hop_rail_scope", next); } catch { /* per-browser only */ }
  };
  // Width, dragged at its edge (null = the default).
  const RAIL_DEFAULT_W = 320;
  const [railWidth, setRailWidth] = useState<number>(() => {
    try { const v = Number(localStorage.getItem("hop_rail_width")); return v >= 240 && v <= 560 ? v : RAIL_DEFAULT_W; } catch { return RAIL_DEFAULT_W; }
  });
  const resizeRail = (w: number | null) => {
    const next = w === null ? RAIL_DEFAULT_W : Math.round(Math.max(240, Math.min(560, w)));
    setRailWidth(next);
    try { localStorage.setItem("hop_rail_width", String(next)); } catch { /* per-browser only */ }
  };
  const [wallFilter, setWallFilter] = useState("");
  const [createSignal, setCreateSignal] = useState(0);
  // Views side by side with the session (an option, remembered): a column
  // right of the terminal, which gives up the width and refits.
  const [viewsSide, setViewsSide] = useState(() => {
    try { return localStorage.getItem("hop_views_side") === "1"; } catch { return false; }
  });
  const VIEWS_SIDE_DEFAULT_W = 560;
  const [viewsSideW, setViewsSideW] = useState<number>(() => {
    try { const v = Number(localStorage.getItem("hop_views_side_w")); return v >= 340 && v <= 1400 ? v : VIEWS_SIDE_DEFAULT_W; } catch { return VIEWS_SIDE_DEFAULT_W; }
  });
  const [createName, setCreateName] = useState<string | undefined>(undefined);
  // The wall's engaged tile — on the wall, the selected session — and a
  // request to engage one (back from Views with another session picked).
  const [wallFocus, setWallFocus] = useState<string | null>(null);
  const [wallFocusReq, setWallFocusReq] = useState<{ key: string; seq: number } | null>(null);
  // The sidebar's own places beyond Sessions and Views: the briefing (with
  // the session it is narrowed to) and mybot's pulse; and the update panel.
  const [closedSessions, setClosedSessions] = useState<ClosedSession[]>([]);
  const [place, setPlace] = useState<null | "briefing" | "pulse" | "calendar" | "settings" | "messages" | "answers" | "app" | "partner">(() => {
    const u = savedUi();
    return (u.place === "app" && !u.app) || (u.place === "partner" && !u.partner) || (u.place as string) === "partners" ? null : (u.place ?? null);
  });
  // Sessions other people share: rows of the sidebar, each a conversation.
  const { partners, reload: reloadPartners } = usePartners();
  const ownerFilter = useOwnerFilter(partners);
  const [partnerOpen, setPartnerOpen] = useState<string | null>(() => savedUi().partner ?? null);
  const [settingsAt, setSettingsAt] = useState<string | null>(null);
  const openPartnerSession = useCallback((id: string) => {
    setRailOpen(false);
    setViewsOpen(null);
    setSideTab(null);
    setPartnerOpen(id);
    setPlace("partner");
  }, []);
  const openPartnerSetup = useCallback(() => { setRailOpen(false); setViewsOpen(null); setSettingsAt("partners"); setPlace("settings"); }, []);
  useEffect(() => { if (place !== "settings") setSettingsAt(null); }, [place]);
  const sayNames = useSay();
  // Apps in the sidebar: servers shown with hop port that were pinned (hop
  // pin). The one open (place "app"), and those opened so far — their frames
  // stay loaded, so coming back is where you left it.
  const [apps, setApps] = useState<PinnedApp[] | null>(null);
  const [appOpen, setAppOpen] = useState<string | null>(() => savedUi().app ?? null);
  const [appsLoaded, setAppsLoaded] = useState<string[]>(() => (savedUi().place === "app" && savedUi().app ? [savedUi().app as string] : []));
  // Answers: one session's (from its header's pill), or every session's.
  const [answersScope, setAnswersScope] = useState<string | null>(null);
  // Messages between sessions: the newest one's time (from the session
  // list) against the newest this device has shown — the strip's badge.
  const [messagesAt, setMessagesAt] = useState(0);
  const [messagesSeen, setMessagesSeen] = useState(() => { try { return Number(localStorage.getItem("hop_messages_seen")) || 0; } catch { return 0; } });
  const markMessagesSeen = (at: number) => {
    setMessagesSeen((prev) => {
      if (at <= prev) return prev;
      try { localStorage.setItem("hop_messages_seen", String(at)); } catch { /* private mode */ }
      return at;
    });
  };
  const [updateOpen, setUpdateOpen] = useState(false);
  // An update opened from Settings › About (shown even when its notice was put off).
  const [updateShown, setUpdateShown] = useState<UpdateInfo | null>(null);
  // The session's own menu (the header's ⋯): the sidebar's right-click menu
  // for it, led by what only an open terminal has.
  const [sessionMenu, setSessionMenu] = useState<MenuRequest>(null);
  const [agentHomes, setAgentHomes] = useState<AgentHomes>({ claude: [], codex: [] });
  const toggleSettingsRef = useRef<() => void>(() => {});
  const briefing = useBriefing();
  const pulse = usePulse();
  const { update, dismiss: dismissUpdate } = useUpdateInfo();
  // ⌘⇧V does what the strip's Views button does (set where it is built).
  const toggleViewsRef = useRef<() => void>(() => {});
  // ⌘⇧S: a full-screen session's Calendar tab, and back; elsewhere every
  // session's calendar.
  const toggleCalendarRef = useRef<() => void>(() => {});
  // ⌘⇧U: every account's usage over whatever is on screen (UsagePanel).
  const [usageOpen, setUsageOpen] = useState(false);
  const toggleUsageRef = useRef<() => void>(() => {});
  // Its chord works everywhere — in a session, on the wall, on the landing
  // page — so it has its own listener (the session's keys are set up only
  // with a session open).
  useEffect(() => {
    if (!isEmbeddedInHop()) return;
    const onKey = (event: KeyboardEvent) => {
      const mod = isMacPlatform
        ? event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
        : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey;
      if (!mod || event.key.toLowerCase() !== "u") return;
      event.preventDefault();
      event.stopPropagation();
      toggleUsageRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  // ⌘K in a session with the sidebar docked: search, not the whole wall.
  const [railFocusSignal, setRailFocusSignal] = useState(0);
  const railDockedRef = useRef(false);
  const dockQuery = "(min-width: 1100px) and (pointer: fine)";
  const [railCanDock, setRailCanDock] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(dockQuery).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(dockQuery);
    if (!mq) return;
    const on = () => setRailCanDock(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const setRailDocked = (on: boolean) => {
    setRailPinned(on);
    if (!on) setRailOpen(false);
    try { localStorage.setItem("hop_rail_docked", on ? "1" : "0"); } catch { /* per-browser only */ }
  };
  const [searchActive, setSearchActive] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchInfo, setSearchInfo] = useState({ index: 0, total: 0 });
  const searchMatchesRef = useRef<Array<{ row: number; col: number }>>([]);
  const searchIndexRef = useRef(-1);
  const lastMatchPosRef = useRef<{ row: number; col: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  // Default the drawer FAB to the top-right (clear of the status bar), mirroring
  // the drawer's close button. It stays draggable; clampFab keeps it on-screen.
  const [fabPosition, setFabPosition] = useState({ x: window.innerWidth - 72, y: 64 });
  const fabDragRef = useRef<{ dragging: boolean; startX: number; startY: number; startPosX: number; startPosY: number } | null>(null);
  const [isMobile, setIsMobile] = useState(() => isMobileDevice());
  // A Mac window can be phone-sized. The terminal keeps its input handlers
  // for its whole lifetime, even as the surrounding controls change layout.
  const [touchKeyboard] = useState(() => isMobileDevice() && !window.matchMedia?.("(pointer: fine)").matches);
  const [keyboardVisible, setKeyboardVisible] = useState(touchKeyboard);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [selectionMode, setSelectionMode] = useState(() => {
    const saved = localStorage.getItem("hay_selection_mode");
    return saved === "true";
  });
  const [hapticsEnabled, setHapticsEnabled] = useState(() => {
    const saved = localStorage.getItem("hay_haptics_enabled");
    return saved !== "false";
  });
  const [notifyBells, setNotifyBells] = useState(() => {
    const saved = localStorage.getItem("hay_notify_bells");
    return notificationsSupported && saved === "true";
  });
  type ThemeMode = "system" | "light" | "dark";
  // The device's own light/dark, for the "system" theme: the page's CSS
  // follows it by itself, the terminals only when told (a re-render).
  const [osDark, setOsDark] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const on = () => setOsDark(mq.matches);
    try { mq.addEventListener("change", on); } catch { mq.addListener?.(on); }
    return () => { try { mq.removeEventListener("change", on); } catch { mq.removeListener?.(on); } };
  }, []);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    return (localStorage.getItem("hay_theme") as ThemeMode) || "system";
  });
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsError, setSessionsError] = useState(false);
  // The desktop twin of the iOS swipe filmstrip: an on-demand HUD showing the
  // recency ring centred on the current session, target lit, that appears
  // while you cycle (⌘J/⌘L held / two-finger swipe) and commits on release — like
  // ⌘Tab. Frozen ring so neighbours don't reshuffle mid-cycle (same rule as
  // the iOS swipe order). Ref mirror for the keyup/wheel listeners.
  // via: how the HUD was opened. "keys" (⌘J/⌘L) lands on the modifier's
  // release — the hold IS the deciding time. "wheel" (a two-finger swipe)
  // has no release, so it waits: ⏎ or a click on a card switches, esc
  // cancels, and a quiet spell closes it without switching. It used to
  // commit 320ms after the swipe settled, i.e. while you were still looking.
  const [switchHud, setSwitchHud] = useState<{ ring: SessionInfo[]; index: number; via: "keys" | "wheel" } | null>(null);
  const switchHudRef = useRef<{ ring: SessionInfo[]; index: number; via: "keys" | "wheel" } | null>(null);
  const hudPickRef = useRef<((index: number) => void) | null>(null);
  switchHudRef.current = switchHud;
  // Server-owned folders (Manual mode). Kept in App because the sessions
  // fetch already carries them.
  const [folders, setFolders] = useState<Array<{ id: string; name: string }>>([]);
  // Attention plumbing: tab-title alert for a bell in the attached session
  // while the tab is hidden; inline editors for rename / create.
  const [titleAlert, setTitleAlert] = useState(false);
  const [renamingSession, setRenamingSession] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [creatingSession, setCreatingSession] = useState(false);
  const [newSessionName, setNewSessionName] = useState("");
  // On mobile the preview-grid switcher is the home screen: land on it so the
  // first thing you see is your sessions, not a single terminal. The current
  // session still connects underneath, so tapping its card is instant. Desktop
  // (persistent sidebar) and standalone (no session API) keep the terminal-first
  // landing.
  //
  // Deep links are the exception: opening /s/Venus/ names a session — go
  // straight to it instead of parking the visitor on the grid while every
  // other session's preview loads. The grid stays one FAB tap away.
  // ?home=1 overrides: the daemon redirects mobile roots to the most recent
  // session with that flag, so the grid is still the first paint on "home"
  // while the freshest session connects underneath.
  const [switcherOpen, setSwitcherOpen] = useState(() => {
    if (!isEmbeddedInHop()) return false;
    // ?home=1 = "this is the landing page": the daemon redirects / and
    // /sessions here so the switcher grid is the first paint on EVERY device,
    // with the freshest session already connecting underneath.
    if (new URLSearchParams(window.location.search).has("home")) return true;
    // The URL remembers the window state: refreshing while the wall was open
    // comes back to the wall, not to a surprise full screen.
    if (new URLSearchParams(window.location.search).get("view") === "wall") return true;
    return isMobileDevice() && !window.location.pathname.startsWith("/s/");
  });
  // Switching in place ("instant") has long been the only way anyone used;
  // the old page-load switch was a fallback while it was proven, and is no
  // longer offered (a saved choice of it is let go).
  const sessionSwitchMode: SessionSwitchMode = DEFAULT_SESSION_SWITCH_MODE;

  // The label is DERIVED, never copied: the room key is the session's
  // invariant id, which equals the display name only until the first rename.
  // This effect used to write the room key straight into the label, so the
  // footer (and tab title, share link, bell notification) showed the
  // pre-rename name forever on any renamed session. The list refresh is the
  // source of truth; session_renamed messages update it instantly in between.
  useEffect(() => {
    if (!session?.room) return;
    const entry = sessions.find((s) =>
      (s.internalName || s.name) === (canonicalRoomId || session.room)
      || (s.internalName || s.name) === session.room);
    setSessionLabel(entry ? (entry.displayName || entry.name) : session.room);
  }, [session?.room, sessions, canonicalRoomId]);
  const [fontSize, setFontSize] = useState(() => {
    const saved = localStorage.getItem("hay_font_size");
    return saved ? parseInt(saved, 10) : 14;
  });
  const [viewMode, setViewMode] = useState<"fit" | "full">(() => {
    const saved = localStorage.getItem("hay_view_mode");
    if (saved === "fit" || saved === "full") return saved;
    // Default to autofit on every platform so the terminal is readable on
    // connect without panning; fit re-runs on each session load (snapshot
    // replay). Switch to Manual in the drawer to keep the remote's own size.
    // (Autofit resizes the shared PTY, so other viewers follow this client.)
    return "fit";
  });

  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  // A delayed focus after a session switch or overlay dismissal must follow
  // the visible panel. Keep an active Chat search or draft where it is.
  const focusSession = useCallback(() => {
    const chat = document.querySelector<HTMLElement>(".app > .chat-view:not(.side):not([inert])");
    if (!chat) termRef.current?.focus();
    else if (!chat.contains(document.activeElement)) chat.focus({ preventScroll: true });
  }, []);
  // Last shared size announced by the server (the active typer's size). Used
  // to restore the remote's true shape when switching view mode to Manual —
  // fit mode may have resized the local terminal (and re-wrapped the buffer)
  // to this viewport in the meantime.
  const activeSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const typeAheadRef = useRef<TypeAheadLayer | null>(null);
  const typingTimeout = useRef<number | null>(null);
  const viewportTouchRef = useRef<{
    start?: (ev: TouchEvent) => void;
    move?: (ev: TouchEvent) => boolean;
  } | null>(null);

  // Keep isMobile in sync with the viewport. It's used to gate mobile-only
  // controls (keyboard toggle, Find, Touch, the virtual keyboard) which must
  // match the CSS mobile breakpoint (≤768px). Without this, loading wide then
  // resizing narrow leaves the JS in "desktop mode" while the CSS shows the
  // mobile drawer — so those controls silently disappear.
  useEffect(() => {
    const onResize = () => setIsMobile(isMobileDevice());
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("hay_selection_mode", selectionMode ? "true" : "false");
  }, [selectionMode]);
  useEffect(() => {
    localStorage.setItem("hay_haptics_enabled", hapticsEnabled ? "true" : "false");
  }, [hapticsEnabled]);
  useEffect(() => {
    localStorage.setItem("hay_notify_bells", notifyBells ? "true" : "false");
  }, [notifyBells]);
  useEffect(() => {
    localStorage.setItem("hay_theme", themeMode);
    // The Mac app's title bar follows hop's theme, not only the Mac's.
    try { (window as { hopNative?: { post?: (m: unknown) => void } }).hopNative?.post?.({ type: "theme", mode: themeMode }); } catch { /* not the app */ }
    const root = document.documentElement;
    if (themeMode === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", themeMode);
    }
    // Update terminal theme live
    if (termRef.current) {
      const t = termRef.current;
      const newTheme = resolveTerminalTheme(themeMode);
      t.options.theme = newTheme;
      // The floor is theme-dependent — switching themes must move it too.
      t.options.minimumContrastRatio = contrastFloorFor(themeMode);
      // xterm sets background-color inline on the viewport element — update it
      const viewport = containerRef.current?.querySelector('.xterm-viewport') as HTMLElement | null;
      if (viewport) {
        viewport.style.backgroundColor = newTheme.background ?? '';
      }
      // Force canvas re-render: clear the texture atlas and refresh all rows
      if (typeof (t as any).clearTextureAtlas === 'function') {
        (t as any).clearTextureAtlas();
      }
      t.refresh(0, t.rows - 1);
      sendColors(wsRef.current, newTheme);
    }
  }, [themeMode, osDark]);
  useEffect(() => {
    try { localStorage.removeItem("hay_session_switch_mode"); } catch { /* private window */ }
  }, []);

  const typingActive = useRef(false);
  const noticeTimeout = useRef<number | null>(null);
  const viewModeRef = useRef(viewMode);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const connectStartedAtRef = useRef<number>(0);
  const shouldReconnectRef = useRef(true);
  const connectNonceRef = useRef(0);
  const userScrolledUpRef = useRef(false);
  // Set by every write into the terminal; the render watchdog only spends a
  // refresh when something actually changed since its last tick.
  const outputSinceTickRef = useRef(true);
  // Timestamp of the last bytes from the session — the ack signal that
  // paces wheel reports in mouse-tracking apps.
  const lastOutputAtRef = useRef(0);
  // Late-bound hooks for the voice controller (created before these exist).
  const handleUserInputRef = useRef<((data: string) => void) | null>(null);
  const pushNoticeRef = useRef<((m: string) => void) | null>(null);
  const openPathRef = useRef<(p: string) => Promise<void>>(async () => {});
  const foregroundIsClaudeRef = useRef<(() => boolean) | null>(null);
  // ⌘⌥⏎: what is typed in the agent's box goes when its turn ends.
  const queueInputRef = useRef<(viaTab?: boolean) => void>(() => {});
  // The session on screen's agent and whether it is working: Tab queues there.
  const tabQueueRef = useRef<{ agent: string | null; working: boolean }>({ agent: null, working: false });
  // The input box's click and replace (utils/inputBox), reached from the
  // terminal's long-lived handlers.
  const hasBoxSelectionRef = useRef<() => boolean>(() => false);
  const replaceBoxSelectionRef = useRef<(text: string | null, paste?: boolean) => boolean>(() => false);
  // Input held while a replace in the box is under way (null: none is).
  const boxEditQueueRef = useRef<string[] | null>(null);
  const boxClickRef = useRef<(press: MouseEvent) => void>(() => {});
  const codexBoxPressRef = useRef<(press: MouseEvent) => boolean>(() => false);
  const agyBoxClickRef = useRef<(press: MouseEvent) => void>(() => {});
  // Custom overlay scrollbar (native overlay bars can't be styled, and styled
  // webkit bars reserve layout width): a floating semi-transparent thumb.
  const termScrollbarRef = useRef<HTMLDivElement | null>(null);
  const termScrollbarThumbRef = useRef<HTMLDivElement | null>(null);
  // Whether the remote app is on the alternate screen (vim/less/Claude fullscreen).
  // Seeded from the server snapshot (message.alternateScreen) and kept live via the
  // xterm ?h/?l CSI handlers below. The alt-screen buffer has no scrollback, so a
  // local viewport scroll is a no-op there — touch scrolling must instead send the
  // app its own scroll keys (PageUp/PageDown). See the mobile touch handler.
  const remoteAltScreenRef = useRef(false);
  // The other ways an app announces it owns the screen (see utils/echoGuard):
  // Codex draws in a DECSTBM scroll region on the normal screen inside DEC
  // 2026 synchronized-output frames, never entering the alternate screen.
  const remoteScrollRegionRef = useRef(false);
  const remoteSyncOutputSeenAtRef = useRef(0);
  // Mouse tracking requested by the remote app (?1000/1002/1003) + SGR
  // encoding (?1006). When both are on, touch scrolling drives the app with
  // per-line SGR wheel events (smooth, momentum-capable) instead of Page keys.
  const remoteMouseReportingRef = useRef(false);
  const remoteMouseModesRef = useRef<Set<number>>(new Set());
  const remoteMouseSgrRef = useRef(false);
  // Whether the remote app has enhanced keyboard reporting on (kitty keyboard
  // protocol / xterm modifyOtherKeys). xterm.js can't encode modified keys
  // itself, so when this is set we synthesize the sequences (e.g. Shift+Enter →
  // CSI 13;2u) that a protocol-aware terminal would send. Tracked from the
  // output/snapshot stream; the server's snapshot flag seeds reattach.
  const remoteKbdEnhancedRef = useRef(false);
  const lastDropToastRef = useRef(0);
  // Measured time from connect to snapshot on this client's link; null until
  // the first switch. Gates the fast-paint prefetch (see connect()).
  const lastSnapshotMsRef = useRef<number | null>(null);
  // Keystrokes typed while the socket is down are buffered per room and
  // replayed in order on reconnect — a mobile radio blip must not eat input.
  // Entries past the age cap are discarded rather than replayed: firing stale
  // keystrokes into a shell long after they were typed is worse than losing
  // them (the user has usually retyped by then).
  const pendingInputRef = useRef<Array<{ room: string; data: string; at: number }>>([]);
  // Set from an in-place switch until the new session's socket opens: keys
  // typed in between belong to the NEW session. Without it they were tagged
  // with the old one (and discarded) or, while the old socket was still
  // open, sent to the session just left.
  const switchingToRef = useRef<string | null>(null);
  // Presence re-render throttle (see the "presence" message handler).
  const presenceThrottleRef = useRef<number | null>(null);
  // Per-peer "last observed typing" — refreshed on every presence frame that
  // shows a peer typing. A live typist keeps advancing it (presence fires per
  // keystroke); a ghost that dropped mid-type stops, so its flag ages out
  // instead of pinning local echo off forever. See hasActiveOtherTypist.
  const typingLastSeenRef = useRef<Map<string, number>>(new Map());
  // Fresh mirrors of the echo-gating state, read at KEYSTROKE time (not from a
  // possibly-stale render), so a silent ghost never keeps echo disabled once
  // its typing flag has gone stale — no re-render is needed to recover.
  const presenceRef = useRef<PresenceClient[]>([]);
  const collabModeRef = useRef(true);
  const controllerIdRef = useRef<string | null>(null);
  const clientIdRef = useRef<string | null>(null);
  const presencePendingRef = useRef<PresenceClient[] | null>(null);
  const activeSessionRoomRef = useRef<string | null>(null);
  // Set each render once switchSession exists (defined later); the keyboard
  // layer calls through this ref to avoid declaration-order coupling.
  const switchSessionRef = useRef<((s: SessionInfo) => void) | null>(null);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  // Published views (`hop view`). `session` scopes the panel to one session;
  // an object with none open it fleet-wide. Null = closed.
  // `page`: Views as a place beside the docked sidebar even when scoped to
  // one session (picked in the sidebar while in Views).
  // `side`: opened in the column because the column was up (Views' own
  // choice of page or column is viewsSide).
  const [viewsOpen, setViewsOpen] = useState<{ session?: string; dock?: boolean; item?: string; found?: string; page?: boolean; side?: boolean } | null>(() => savedUi().views ?? null);
  const openView = useCallback((session: string, item: string) => setViewsOpen({ session, item }), []);
  useEffect(() => {
    // Older daemons supply the names only here. Recheck after reconnecting
    // in case the tunnel changed or the first fetch was offline.
    const refresh = () => {
      fetch("/api/instance", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => addOwnHosts(d?.viewHosts)).catch(() => {});
    };
    refresh();
    window.addEventListener("online", refresh);
    const uninstall = installViewLinkClicks(document, openView);
    return () => { uninstall(); window.removeEventListener("online", refresh); };
  }, [openView]);
  const [codexAppOpen, setCodexAppOpen] = useState(false);
  // The machine's desktop through hop: offered on the wall once `hop desktop
  // on` has been run there; checked on load and each time the wall opens.
  const [desktopOpen, setDesktopOpen] = useState(false);
  const [desktopEnabled, setDesktopEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/desktop", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setDesktopEnabled(!!d?.enabled); })
      .catch(() => { /* an older daemon: no desktop */ });
    return () => { live = false; };
  }, [switcherOpen]);
  // The ⏰ chip's window: what is waiting on a session.
  const [checkbacksOpen, setCheckbacksOpen] = useState<string | null>(() => savedUi().calendar ?? null);
  // The session has a mode underneath Views, Calendar and the other tabs.
  // Older windows saved Chat as a tab.
  const [sessionMode, setSessionMode] = useState<SessionMode>(() =>
    savedUi().mode === "chat" || savedUi().sideTab === "chat" ? "chat" : "terminal");
  const [sideTab, setSideTab] = useState<null | "calendar" | "briefing" | "pulse" | "answers">(() => {
    const tab = savedUi().sideTab;
    return tab === "chat" ? null : tab ?? null;
  });
  // Briefing, Pulse or Calendar in the column beside the session.
  const [sideFeed, setSideFeed] = useState<SideFeed | null>(() => savedUi().sideFeed ?? null);
  // A refresh comes back to exactly this: the place, Views (and the result
  // being read), the session's tab, the calendar — per browser tab, as the
  // wall's filter, focus and scroll already are.
  useEffect(() => {
    try {
      sessionStorage.setItem(UI_KEY, JSON.stringify({ place, app: place === "app" ? appOpen : null, partner: place === "partner" ? partnerOpen : null, views: viewsOpen, mode: sessionMode, sideTab, calendar: checkbacksOpen, sideFeed }));
    } catch { /* private window */ }
  }, [place, appOpen, viewsOpen, sessionMode, sideTab, checkbacksOpen, sideFeed]);
  const schedTab = sideTab === "calendar";
  const setSchedTab = (on: boolean) => setSideTab(on ? "calendar" : null);
  // The session header's height: a tab's page sits under it.
  const [topbarH, setTopbarH] = useState(52);
  const topbarObsRef = useRef<ResizeObserver | null>(null);
  const topbarRef = useCallback((el: HTMLElement | null) => {
    topbarObsRef.current?.disconnect();
    topbarObsRef.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(() => setTopbarH(Math.round(el.getBoundingClientRect().height)));
    obs.observe(el);
    topbarObsRef.current = obs;
  }, []);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  // Claude Code titles its process with a bare version number; hop's session
  // poll surfaces it as foregroundProcess. Used to unlock claude-specific key
  // encodings (Shift+Enter) without protocol negotiation.
  // Is Claude Code the thing on screen? The foreground PROCESS cannot answer
  // alone: a session relaunched by `hop restore` runs
  // `shell -lc "claude ...; exec shell -l"`, so the room reports the WRAPPER
  // SHELL for claude's whole life. Everything gated on this — Shift+Enter as
  // a newline, hold-space voice — silently stopped working in exactly the
  // sessions a restore brought back, which is why voice "does not always
  // work". The screen is the honest witness, so fall back to claude's own
  // chrome in the buffer (cached ~1s, since key handlers ask per keystroke).
  const claudeScreenRef = useRef<{ at: number; value: boolean }>({ at: 0, value: false });
  const screenLooksLikeClaude = () => {
    const now = performance.now();
    if (now - claudeScreenRef.current.at < 1000) return claudeScreenRef.current.value;
    let value = false;
    const t = termRef.current;
    if (t) {
      try {
        const buf = t.buffer.active;
        const end = buf.baseY + t.rows;
        let text = "";
        for (let i = Math.max(0, end - 30); i < end; i++) {
          text += (buf.getLine(i)?.translateToString(true) ?? "") + "\n";
        }
        value = /bypass permissions on|shift\+tab to cycle|esc to interrupt|\? for shortcuts/i.test(text);
      } catch { /* disposed mid-read */ }
    }
    claudeScreenRef.current = { at: now, value };
    return value;
  };
  const foregroundIsClaude = () => {
    const room = activeSessionRoomRef.current;
    if (room) {
      const lc = room.toLowerCase();
      const s = sessionsRef.current.find((x) => [x.internalName, x.name, x.displayName].some((n) => (n || "").toLowerCase() === lc));
      const proc = (s?.foregroundProcess || "").trim();
      if (proc === "claude" || /^\d+\.\d+\.\d+$/.test(proc)) return true;
    }
    return screenLooksLikeClaude();
  };
  foregroundIsClaudeRef.current = foregroundIsClaude;
  // Which agent the current session runs, by the daemon's hook records.
  const currentSessionAgentRef = useRef<(() => "claude" | "codex" | "antigravity" | null) | null>(null);
  currentSessionAgentRef.current = () => {
    const room = activeSessionRoomRef.current;
    if (!room) return null;
    // The room may be the session's display name (from the URL), not its
    // internal one: matched on internal only, a session whose names differ
    // (angler-codex / angler-codex-mechanistic) never read as Codex.
    const lc = room.toLowerCase();
    const s = sessionsRef.current.find((x) => [x.internalName, x.name, x.displayName].some((n) => (n || "").toLowerCase() === lc));
    if (s?.agent) return s.agent;
    const proc = (s?.foregroundProcess || "").trim().toLowerCase();
    if (proc === "agy") return "antigravity";
    if (proc === "codex") return "codex";
    return null;
  };
  const drawerOpenRef = useRef(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  const shortcutHelpRef = useRef(shortcutHelpOpen);
  shortcutHelpRef.current = shortcutHelpOpen;
  // The app-wide chords — they work on the wall (the main page, where no
  // session is open) as well as in a session: ⌘B sidebar,
  // ⌘/ the keyboard guide. Set each render (below), read by one listener.
  const appKeysRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => appKeysRef.current(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // ── Panes ──
  // Any binary nesting of splits; the primary leaf can sit anywhere in it
  // (PaneLayout keeps its DOM in place). Persisted per browser.
  const [paneTree, setPaneTree] = useState<PaneNode>(() => {
    try {
      const raw = localStorage.getItem("hay_pane_tree");
      if (raw) {
        const t = JSON.parse(raw);
        if (paneTreeValid(t) && paneTreeHasPrimary(t)) return t;
      }
    } catch { /* fall through */ }
    return PRIMARY_PANE;
  });
  const [focusedPaneId, setFocusedPaneId] = useState("primary");
  const focusedPaneIdRef = useRef(focusedPaneId);
  focusedPaneIdRef.current = focusedPaneId;
  // Zoom (iTerm's maximize): one pane fills the layout; the tree is kept.
  const [zoomedPaneId, setZoomedPaneId] = useState<string | null>(null);
  // Holds the empty pane id awaiting a session from the palette (split-first-
  // then-fill), or null when the palette is a normal session switch.
  const paneTargetRef = useRef<string | null>(null);
  useEffect(() => {
    try {
      if (paneTree.kind === "leaf") localStorage.removeItem("hay_pane_tree");
      else localStorage.setItem("hay_pane_tree", JSON.stringify(paneTree));
    } catch { /* ignore */ }
  }, [paneTree]);
  const paneTreeRef = useRef(paneTree);
  paneTreeRef.current = paneTree;

  // Split a pane on the given side, adding an EMPTY pane there. Returns the
  // new pane's id so the caller can focus it and open the palette to fill it
  // (split-first, then pick — tmux/iTerm muscle memory). Direct fill of an
  // existing empty pane is a separate op (fillPane).
  const splitPaneAt = (targetId: string, side: Side): string => {
    const freshId = newPaneId();
    setPaneTree((tree) => splitLeaf(tree, targetId, side, { kind: "leaf", id: freshId, session: "" }));
    return freshId;
  };
  const fillPane = (paneId: string, session: string) => {
    setPaneTree((tree) => setLeafSession(tree, paneId, session));
  };
  // Split + immediately open the palette targeting the new empty pane.
  const splitAndPick = (side: Side, targetId: string = focusedPaneIdRef.current) => {
    const id = splitPaneAt(targetId, side);
    setZoomedPaneId(null);
    setFocusedPaneId(id);
    paneTargetRef.current = id;
    setSwitcherOpen(true);
  };
  const closePane = (id: string) => {
    if (id === "primary") return;
    setZoomedPaneId((z) => (z === id ? null : z));
    setFocusedPaneId("primary");
    setPaneTree((tree) => removeLeaf(tree, id) || PRIMARY_PANE);
  };
  const setPaneRatio = (id: string, ratio: number) => {
    setPaneTree((tree) => setSplitRatio(tree, id, ratio));
  };
  // Re-dock: a pane dropped on another's edge splits it there; dropped on
  // the middle, the two trade places. The primary moves like any other leaf.
  const movePane = (id: string, targetId: string, where: DropZone) => {
    setPaneTree((tree) => moveLeaf(tree, id, targetId, where));
    setFocusedPaneId(id);
  };
  const toggleZoom = (id: string = focusedPaneIdRef.current) => {
    setZoomedPaneId((z) => (z === id ? null : id));
    setFocusedPaneId(id);
  };
  const focusNeighbor = (dir: Direction) => {
    const next = neighborLeaf(paneTreeRef.current, focusedPaneIdRef.current, dir);
    if (!next) return;
    setZoomedPaneId(null);
    setFocusedPaneId(next);
  };
  // Promote: the pane's session becomes the primary and the primary's session
  // moves into the pane. Pure connection retargeting — the primary terminal's
  // DOM never moves; the pane reconnects when its sessionName prop changes.
  const swapPaneWithPrimary = (paneId: string) => {
    const paneSession = findLeaf(paneTreeRef.current, paneId)?.session;
    const primaryRoom = activeSessionRoomRef.current;
    if (!paneSession || !primaryRoom || paneSession === primaryRoom) return;
    const target = sessionsRef.current.find((x) => x.name === paneSession || x.internalName === paneSession);
    if (!target) return;
    setPaneTree((tree) => setLeafSession(tree, paneId, primaryRoom));
    switchSessionRef.current?.(target);
    setFocusedPaneId("primary");
  };
  const paneOpsRef = useRef({ splitAndPick, closePane, swapPaneWithPrimary, toggleZoom, focusNeighbor });
  paneOpsRef.current = { splitAndPick, closePane, swapPaneWithPrimary, toggleZoom, focusNeighbor };
  const sessionListLoadedRef = useRef(false);
  const sessionListFetchedAtRef = useRef(0);
  // Monotonic fetch id so a stale in-flight /api/sessions response can't
  // overwrite a newer one (rename/kill refresh vs the periodic poll).
  const fetchSeqRef = useRef(0);
  // Bell-notification plumbing: the terminal effect that registers onBell runs
  // once per session, so it reads the live toggle/label through refs. The seq
  // map dedupes so each session notifies at most once per bellSeq value.
  const notifyBellsRef = useRef(notifyBells);
  const sessionLabelRef = useRef(sessionLabel);
  const prevBellUnseenRef = useRef<Record<string, boolean>>({});
  const notifiedBellSeqRef = useRef<Record<string, number>>({});

  useEffect(() => {
    notifyBellsRef.current = notifyBells;
  }, [notifyBells]);
  useEffect(() => {
    sessionLabelRef.current = sessionLabel;
  }, [sessionLabel]);

  const pushNotice = (message: string) => {
    setNotice(message);
    if (noticeTimeout.current) {
      window.clearTimeout(noticeTimeout.current);
    }
    noticeTimeout.current = window.setTimeout(() => {
      setNotice(null);
    }, 3000);
  };

  pushNoticeRef.current = pushNotice;
  // A path clicked in the terminal: hop finds the file where the session
  // works and the reader opens on it (a view, if it was published).
  openPathRef.current = async (p: string) => {
    const room = activeSessionRoomRef.current;
    if (!room) return;
    try {
      const r = await fetch("/api/sessions/files/resolve", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: room, path: p })
      });
      const d = await r.json().catch(() => ({})) as { session?: string; view?: string; item?: { id: string }; error?: string };
      if (d.view) setViewsOpen({ session: d.session || room, item: d.view });
      else if (d.item?.id) setViewsOpen({ session: d.session || room, found: d.item.id });
      else pushNotice(d.error || "Couldn't open that file");
    } catch {
      pushNotice("Couldn't reach hop");
    }
  };
  const showToast = (message: string, durationMs = 2000) => {
    setToast(message);
    if (toastTimeout.current) {
      window.clearTimeout(toastTimeout.current);
    }
    toastTimeout.current = window.setTimeout(() => {
      setToast(null);
    }, durationMs);
  };

  // Fire a browser notification for a bell. Clicking it focuses this tab and
  // runs the optional follow-up (e.g. switching to the session that rang).
  const fireBellNotification = (title: string, onClick?: () => void) => {
    if (!notificationsSupported || Notification.permission !== "granted") {
      return;
    }
    try {
      // silent: the attention is the notification itself — the dot in the
      // tab title, the card's badge, the banner. macOS played the system
      // alert sound for every bell on top of that, and a fleet of agents
      // ringing for attention turned the laptop into a pinball machine.
      // tag: a session that rings twice replaces its banner instead of
      // stacking a second one (Safari ignores both options; its sound
      // follows System Settings › Notifications).
      const notification = new Notification(title, { body: "Terminal bell", silent: true, tag: `hop-bell-${title}` });
      notification.onclick = () => {
        window.focus();
        onClick?.();
        notification.close();
      };
    } catch {
      /* constructor can throw (e.g. Android Chrome wants a service worker) */
    }
  };

  const getVisibleText = () => {
    const terminal = termRef.current;
    if (!terminal) return "";
    const buffer = terminal.buffer.active;
    const start = buffer.viewportY;
    const end = Math.min(start + terminal.rows, buffer.length);
    const lines: string[] = [];
    for (let i = start; i < end; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
    }
    return lines.join("\n").trimEnd();
  };

  const getBufferText = (maxLines = 0) => {
    const terminal = termRef.current;
    if (!terminal) return "";
    const buffer = terminal.buffer.active;
    const total = buffer.length;
    const start = maxLines > 0 ? Math.max(0, total - maxLines) : 0;
    const lines: string[] = [];
    for (let i = start; i < total; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
    }
    return lines.join("\n").trimEnd();
  };

  // ── Scrollback search ──
  // Shared engine with the live-tile find bar (utils/terminalSearch) — one
  // search behavior everywhere a terminal is.
  const jumpToSearchMatch = (idx: number, len: number) => {
    const terminal = termRef.current;
    const matches = searchMatchesRef.current;
    if (!terminal || matches.length === 0) return;
    const i = selectTerminalMatch(terminal as never, matches, idx, len);
    if (i < 0) return;
    searchIndexRef.current = i;
    lastMatchPosRef.current = { row: matches[i].row, col: matches[i].col };
    userScrolledUpRef.current = true; // keep the match in view; don't snap to bottom on output
    setSearchInfo({ index: i + 1, total: matches.length });
  };

  const collectMatches = (query: string) => {
    const terminal = termRef.current;
    if (!terminal || !query) return [];
    return collectTerminalMatches(terminal as never, query);
  };

  const runSearch = (query: string) => {
    const terminal = termRef.current;
    searchIndexRef.current = -1;
    lastMatchPosRef.current = null;
    const matches = collectMatches(query);
    searchMatchesRef.current = matches;
    if (!terminal || !query) {
      setSearchInfo({ index: 0, total: 0 });
      terminal?.clearSelection();
      return;
    }
    if (matches.length > 0) {
      // Start at the most recent match (bottom of the buffer)
      jumpToSearchMatch(matches.length - 1, query.length);
    } else {
      setSearchInfo({ index: 0, total: 0 });
      terminal.clearSelection();
    }
  };

  const searchStep = (dir: number) => {
    const terminal = termRef.current;
    const query = searchQuery;
    if (!terminal || !query) return;
    // Recompute on every navigation — rows shift as output streams in or scrollback trims
    const matches = collectMatches(query);
    searchMatchesRef.current = matches;
    if (matches.length === 0) {
      searchIndexRef.current = -1;
      lastMatchPosRef.current = null;
      setSearchInfo({ index: 0, total: 0 });
      terminal.clearSelection();
      return;
    }
    const prev = lastMatchPosRef.current;
    if (!prev) {
      jumpToSearchMatch(matches.length - 1, query.length);
      return;
    }
    let idx = matches.findIndex((m) => m.row === prev.row && m.col === prev.col);
    if (idx === -1) {
      // Buffer shifted under us — re-anchor at the nearest match at/after the old position
      idx = matches.findIndex((m) => m.row > prev.row || (m.row === prev.row && m.col >= prev.col));
      if (idx === -1) idx = matches.length - 1;
    }
    jumpToSearchMatch(idx + dir, query.length);
  };

  const openSearch = () => {
    setSearchActive(true);
    setTimeout(() => searchInputRef.current?.focus(), 0);
  };

  const closeSearch = () => {
    setSearchActive(false);
    setSearchQuery("");
    searchMatchesRef.current = [];
    searchIndexRef.current = -1;
    lastMatchPosRef.current = null;
    setSearchInfo({ index: 0, total: 0 });
    termRef.current?.clearSelection();
    if (!touchKeyboard) focusSession();
  };

  // The session's name, copied from its header (⧉): a ✓ for a moment says so.
  const [titleCopied, setTitleCopied] = useState(false);
  const copyTitle = () => {
    const name = sessionLabelRef.current || "";
    if (!name) return;
    navigator.clipboard?.writeText(name).then(() => {
      setTitleCopied(true);
      window.setTimeout(() => setTitleCopied(false), 1400);
    }).catch(() => pushNotice("Copy failed"));
  };
  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushNotice(`${label} copied (${text.split("\n").length} lines)`);
    } catch {
      pushNotice("Copy failed");
    }
  };

  // Visit order, most recent first — the alt-tab stack behind ⌘E. Recency of
  // OUTPUT is the wrong signal here: a session you have never opened can be
  // the busiest one on the machine, and "go back" must mean where YOU were.
  // Kept per tab (each tab has its own back-and-forth) and across reloads.
  const recentRoomsRef = useRef<string[]>((() => {
    try { return JSON.parse(sessionStorage.getItem("hop_recent_rooms_v1") || "[]"); }
    catch { return []; }
  })());

  // ── Stale-bundle self-healing ─────────────────────────────────────────
  // Deploys replace the hashed bundle, but an open tab reconnects forever on
  // the code it loaded — every fix shipped "didn't work" until each tab was
  // manually reloaded (the scroll dead-zone report was a tab three bundles
  // behind). Poll our own index.html for the bundle it now names; when it
  // differs from the one running, reload — but only while the tab is HIDDEN
  // and the terminal has no buffered input, so nobody ever sees it happen.
  // A window that is never hidden — a dedicated hop window, or the Mac app —
  // asks again the moment hop comes back from a restart, and takes the new
  // page as soon as no one is in the middle of something in it: a terminal
  // reconnects and lands where it was. See utils/pageUpdate.ts.
  const checkPageRef = useRef<() => void>(() => {});
  useEffect(() => {
    const watcher = watchPageUpdate({ loaded: import.meta.url, reload: () => window.location.reload() });
    checkPageRef.current = watcher.check;
    return watcher.stop;
  }, []);
  useEffect(() => { if (status === "connected") checkPageRef.current(); }, [status]);

  useEffect(() => {
    activeSessionRoomRef.current = session?.room ?? null;
    const room = session?.room;
    if (!room) return;
    const next = [room, ...recentRoomsRef.current.filter((r) => r !== room)].slice(0, 10);
    recentRoomsRef.current = next;
    try { sessionStorage.setItem("hop_recent_rooms_v1", JSON.stringify(next)); }
    catch { /* private mode — the stack just won't survive a reload */ }
  }, [session?.room]);

  const shareUrl = useMemo(() => {
    if (session) {
      return createShareLink(sessionLabel || session.room);
    }
    return createShareLink(room);
  }, [session, room, sessionLabel]);

  const sortedPresence = useMemo(() => sortPresence(presence, clientId), [presence, clientId]);

  const controllerName = useMemo(() => {
    if (!controllerId) {
      return "";
    }
    return presence.find((client) => client.id === controllerId)?.name ?? "Someone";
  }, [presence, controllerId]);

  // Local echo policy. Exclusive control keeps the old rule. In COLLAB mode
  // (the default for every shared session) echo used to be flatly OFF — so
  // each character waited a full round trip, tunnel RTT included, even when
  // you were the only person typing, which is the overwhelmingly common
  // case. Echo now stays on unless another client is ACTUALLY typing right
  // now (presence carries the flag), and drops the instant one starts. A
  // sub-second overlap before presence propagates is harmless: a guess the
  // buffer does not bear out is dropped (utils/typeAhead.ts).
  // Keep the keystroke-time mirrors current every render.
  presenceRef.current = presence;
  collabModeRef.current = collabMode;
  controllerIdRef.current = controllerId;
  // The single source of truth for "should local echo be on", evaluated from
  // refs so it can be recomputed at keystroke time. A peer only suppresses
  // echo if we've seen them typing RECENTLY (ghosts age out).
  const echoEnabledNow = () =>
    LATENCY_COMP && statusForChromeRef.current === "connected"
    // Not when a full-screen app owns the screen (Claude Code, Codex, vim):
    // its own repaint is the echo, and what a key does there is its business.
    && !remoteAppOwnsScreen({
      altScreen: remoteAltScreenRef.current,
      mouseReporting: remoteMouseReportingRef.current,
      scrollRegion: remoteScrollRegionRef.current,
      syncOutputSeenAt: remoteSyncOutputSeenAtRef.current
    }, Date.now())
    && !hasActiveOtherTypist(presenceRef.current, clientIdRef.current, typingLastSeenRef.current, Date.now())
    && (collabModeRef.current ? true : controllerIdRef.current === clientIdRef.current);

  useEffect(() => {
    viewModeRef.current = viewMode;
    localStorage.setItem("hay_view_mode", viewMode);
    // Switching to fit: if a peer owns the size, follow their grid scaled to
    // this viewport; otherwise local fit rules.
    if (viewMode === "fit" && termRef.current) {
      setTimeout(() => {
        const owner = activeOwnerRef.current;
        const active = activeSizeRef.current;
        if (owner && owner !== clientIdRef.current && active) {
          enterFollow(active.cols, active.rows);
          handleResize(); // declare the natural fit under the follow
        } else {
          fitToViewport();
          handleResize();
        }
      }, 0);
    }
    // Switching to Manual restores the shared (active) size: fit mode may have
    // shrunk the local terminal to this viewport, wrapping the buffer at a
    // width the PTY isn't. Back at the true size, overflow + panning work.
    if (viewMode === "full" && termRef.current) {
      exitFollow();
      if (activeSizeRef.current) {
        const { cols, rows } = activeSizeRef.current;
        if (termRef.current.cols !== cols || termRef.current.rows !== rows) {
          termRef.current.resize(cols, rows);
        }
      }
    }
  }, [viewMode]);

  const sendMessage = (message: ClientMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(message));
    }
  };

  // ── Drag-and-drop onto the terminal ──
  // A browser never reveals a dropped file's real path — but it does hand
  // over the BYTES, and hop's host is the machine the session runs on. So a
  // drop uploads: the file lands in a per-session staging dir on the host
  // and the terminal receives the path it can actually open. Dragged TEXT (a
  // path string from anywhere) still pastes as text. The old copy-path hint
  // remains the fallback for a host too old to have the upload endpoint.
  const [dropActive, setDropActive] = useState(false);
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const dragDepthRef = useRef(0);
  const platformString = `${navigator.platform || ""} ${navigator.userAgent || ""}`;

  const uploadDroppedFiles = async (files: File[]) => {
    const room = activeSessionRoomRef.current;
    if (!room) return;
    setUploading({ done: 0, total: files.length });
    // Where hop runs on the machine the files are on, their own paths are
    // pasted; only what is not found is uploaded — copying is what made a
    // drop feel frozen.
    const located = await locateDroppedFiles(room, files);
    const landed: string[] = [];
    let uploaded = 0;
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (located[i]) {
          landed.push(String(located[i]));
          setUploading((u) => (u ? { ...u, done: u.done + 1 } : u));
          continue;
        }
        const res = await fetch(
          `/api/sessions/upload?name=${encodeURIComponent(room)}&filename=${encodeURIComponent(file.name)}`,
          { method: "POST", body: file }
        );
        if (!res.ok) {
          // 404 means this host predates uploads: fall back to teaching the
          // OS copy-path gesture rather than failing silently.
          const detail = await res.json().catch(() => null);
          pushNotice(res.status === 404 ? originalPathHint(platformString) : (detail?.error || `Upload failed (${res.status})`));
          return;
        }
        const data = await res.json();
        if (data?.path) { landed.push(String(data.path)); uploaded += 1; }
        setUploading((u) => (u ? { ...u, done: u.done + 1 } : u));
      }
      if (landed.length > 0) {
        termRef.current?.paste(pasteableUploadPaths(landed));
        if (uploaded > 0) {
          pushNotice(landed.length === 1 ? `Uploaded to ${landed[0]}` : `${uploaded} of ${landed.length} uploaded; paths pasted`);
        }
      }
    } catch {
      pushNotice(originalPathHint(platformString));
    } finally {
      setUploading(null);
    }
  };
  // Without these guards a drop that misses the target navigates the whole
  // page to the file, killing the session view.
  useEffect(() => {
    const prevent = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, []);

  const sendTyping = (active: boolean) => {
    sendMessage({ type: "typing", active });
  };

  // ── Voice input: hold SPACE in a Claude session to dictate. ──
  // Shared controller (utils/voiceHold) — the live wall tiles run the same
  // machine, so dictation exists on every surface a Claude composer does.
  const [voiceOverlay, setVoiceOverlay] = useState<{ interim: string } | null>(null);
  const voiceHoldRef = useRef<ReturnType<typeof createVoiceHold> | null>(null);
  if (!voiceHoldRef.current) {
    voiceHoldRef.current = createVoiceHold({
      send: (data) => handleUserInputRef.current?.(data),
      notify: (m) => pushNoticeRef.current?.(m),
      setOverlay: (interim) => setVoiceOverlay(interim === null ? null : { interim }),
      eligible: () => foregroundIsClaudeRef.current?.() ?? false
    });
  }

  // ── The agent's input box (utils/inputBox), verified against the real
  // apps: a click moves the cursor (Claude and Codex); typing over a
  // selection made inside the box replaces it (Claude, by hop — Codex does
  // that itself, so presses in its box are left to it). Only while the app
  // reads the mouse: to one that does not, a click's escape sequence could
  // arrive as typed text.
  // The APP's mouse mode, not xterm's: while a drag's selection stands,
  // hop has switched tracking off locally (utils/dragSelect).
  const isAgy = () => currentSessionAgentRef.current?.() === "antigravity";
  const boxEditable = () =>
    !!termRef.current && remoteMouseReportingRef.current
    && (foregroundIsClaude() || currentSessionAgentRef.current?.() === "codex" || isAgy());
  // Antigravity's box in inline mode (no mouse reporting): the same edits,
  // made with arrow keys. In alt-screen mode agy reads the mouse, so clicks
  // and box-selection edits go through boxEditable() above (like Claude).
  const agyBox = () =>
    !!termRef.current && !remoteMouseReportingRef.current && isAgy();
  const sendKeysRaw = (data: string) => {
    if (!data || wsRef.current?.readyState !== WebSocket.OPEN) return;
    sendMessage({ type: "input", data });
  };
  type Box = { start: number; end: number };
  const agyShown = (t: Terminal, box: Box, line: (r: number) => string | undefined) => {
    const buf = t.buffer.active;
    return boxIndexAt(line, box, buf.baseY + buf.cursorY, buf.cursorX, t.cols);
  };
  const agyWalk = (t: Terminal, box: Box, line: (r: number) => string | undefined, want: number) =>
    agyWalkTo(agyShown(t, box, line), want);
  // A mouse report goes straight to the app — not through the typing path,
  // which would mark this window as typing.
  const sendMouseClick = (col: number, row: number) => {
    if (!termRef.current || wsRef.current?.readyState !== WebSocket.OPEN) return;
    const { press, release } = mouseClick(col, row, remoteMouseSgrRef.current ? "SGR" : "DEFAULT");
    const passive = document.hasFocus() ? {} : { passive: true };
    sendMessage({ type: "input", data: press, ...passive });
    window.setTimeout(() => sendMessage({ type: "input", data: release, ...passive }), 30);
  };
  // The selection, when it lies inside the agent's input box.
  const boxSelection = () => {
    const t = termRef.current;
    if (!t || !t.hasSelection() || !((boxEditable() && (foregroundIsClaude() || isAgy())) || agyBox())) return null;
    const pos = t.getSelectionPosition();
    if (!pos) return null;
    const buf = t.buffer.active;
    const line = (r: number) => buf.getLine(r)?.translateToString(true);
    const box = inputBoxRows(line, buf.baseY + buf.cursorY);
    // xterm's selection position: 0-based columns, absolute rows, end exclusive.
    const sel: Selection = { startRow: pos.start.y, startCol: pos.start.x, endRow: pos.end.y, endCol: pos.end.x };
    if (!box || !selectionInBox(sel, box)) return null;
    // Wide characters (CJK, emoji) make cell counts and text disagree.
    for (let r = box.start; r <= box.end; r++) if (hasWideChars(line(r) || "")) return null;
    const n = selectedCharCount(line, sel, box, t.cols);
    if (n <= 0) return null;
    return { t, buf, line, box, sel, n };
  };
  // Replace the box's selection: click after it (Claude puts its cursor
  // there), wait for the cursor to land — nothing is deleted if it does not —
  // delete the selected characters, then type `text` (null: Backspace/Delete).
  const replaceBoxSelection = (text: string | null, paste = false): boolean => {
    const hit = boxSelection();
    if (!hit) return false;
    const { t, buf, line, box, sel, n } = hit;
    const target = clickTargetAfter(line, sel, box);
    const row = target.row - buf.viewportY;
    if (row < 0 || row >= t.rows) return false;
    const agy = agyBox();
    const want = agy ? boxIndexAt(line, box, target.row, target.col, t.cols) : -1;
    t.clearSelection();
    // Keys typed while this is under way wait, and follow it in order —
    // sent at once they landed before the deletion, in the wrong place.
    boxEditQueueRef.current = [];
    const finish = (landed: boolean) => {
      const held = boxEditQueueRef.current || [];
      boxEditQueueRef.current = null;
      if (landed) {
        handleUserInput("\x7f".repeat(n));
        if (text) {
          if (paste) t.paste(text);
          else handleUserInput(text);
        }
      } else {
        pushNotice("Couldn't put the cursor at the selection, so nothing was replaced");
      }
      for (const d of held) handleUserInput(d);
    };
    if (!agy && buf.baseY + buf.cursorY === target.row && buf.cursorX === target.col) {
      finish(true);
      return true;
    }
    const walk = agy ? agyWalk(t, box, line, want) : "";
    if (agy) sendKeysRaw(walk);
    else sendMouseClick(target.col, row);
    void (async () => {
      const t0 = Date.now();
      // Claude redraws its cursor after the click; that can take a moment.
      // agy takes its arrows one at a time: a long box takes longer.
      while (Date.now() - t0 < 2500 + walk.length) {
        if (agy ? agyCursorAt(agyShown(t, box, line), want)
          : buf.baseY + buf.cursorY === target.row && buf.cursorX === target.col) { finish(true); return; }
        await new Promise((r) => window.setTimeout(r, 25));
      }
      finish(false);
    })();
    return true;
  };
  hasBoxSelectionRef.current = () => !!boxSelection();
  replaceBoxSelectionRef.current = replaceBoxSelection;
  // A press inside Codex's input box: Codex selects there itself.
  codexBoxPressRef.current = (press: MouseEvent) => {
    if (foregroundIsClaude() || currentSessionAgentRef.current?.() !== "codex") return false;
    const screen = containerRef.current?.querySelector(".xterm-screen") as HTMLElement | null;
    const t = termRef.current;
    if (!screen || !t) return false;
    const cell = cellAtPoint(screen, containerRef.current?.querySelector(".xterm-rows") as HTMLElement | null, t.cols, t.rows, press.clientX, press.clientY);
    if (!cell) return false;
    const buf = t.buffer.active;
    const box = inputBoxRows((r: number) => buf.getLine(r)?.translateToString(true), buf.baseY + buf.cursorY);
    const row = buf.viewportY + cell.row;
    return !!box && row >= box.start && row <= box.end;
  };
  // A click inside Antigravity's box: its cursor walked there.
  agyBoxClickRef.current = (press: MouseEvent) => {
    const t = termRef.current;
    if (!t || !agyBox() || t.hasSelection()) return;
    const screen = containerRef.current?.querySelector(".xterm-screen") as HTMLElement | null;
    if (!screen) return;
    const cell = cellAtPoint(screen, containerRef.current?.querySelector(".xterm-rows") as HTMLElement | null, t.cols, t.rows, press.clientX, press.clientY);
    if (!cell) return;
    const buf = t.buffer.active;
    const line = (r: number) => buf.getLine(r)?.translateToString(true);
    const box = inputBoxRows(line, buf.baseY + buf.cursorY);
    const row = buf.viewportY + cell.row;
    if (!box || row < box.start || row > box.end) return;
    for (let r = box.start; r <= box.end; r++) if (hasWideChars(line(r) || "")) return;
    sendKeysRaw(agyWalk(t, box, line, boxIndexAt(line, box, row, cell.col, t.cols)));
  };
  boxClickRef.current = (press: MouseEvent) => {
    if (!boxEditable()) return;
    const screen = containerRef.current?.querySelector(".xterm-screen") as HTMLElement | null;
    const t = termRef.current;
    if (!screen || !t) return;
    const cell = cellAtPoint(screen, containerRef.current?.querySelector(".xterm-rows") as HTMLElement | null, t.cols, t.rows, press.clientX, press.clientY);
    if (cell) sendMouseClick(cell.col, cell.row);
  };
  const handleUserInput = (data: string) => {
    // A replace in the agent's input box is under way: this follows it.
    if (boxEditQueueRef.current) { boxEditQueueRef.current.push(data); return; }
    // Typing is "I am at the prompt": any earlier scroll-up turned
    // follow-mode OFF, so the line you just submitted (and everything the
    // app printed after it) stayed below the fold — the "I hit enter and
    // can't see my prompt" report. Every real terminal snaps to the bottom
    // on input; do the same.
    if (userScrolledUpRef.current) {
      userScrolledUpRef.current = false;
      termRef.current?.scrollToBottom();
    }
    // Strip focus reporting sequences that can be echoed back as visible text
    const sanitized = data.replace(/\x1b\[I/g, '').replace(/\x1b\[O/g, '');
    if (!sanitized) {
      return;
    }
    // Buffer input while disconnected instead of dropping it; the reconnect
    // handler replays it in order (same room, age-capped).
    if (switchingToRef.current || wsRef.current?.readyState !== WebSocket.OPEN) {
      const room = switchingToRef.current || activeSessionRoomRef.current;
      if (room) {
        pendingInputRef.current.push({ room, data: sanitized, at: Date.now() });
        if (pendingInputRef.current.length > PENDING_INPUT_MAX_ENTRIES) {
          pendingInputRef.current.shift();
        }
      }
      const kbDiagBuf = (window as any).__hopKbDiag;
      if (kbDiagBuf) kbDiagBuf.buf++;
      const now = Date.now();
      if (now - lastDropToastRef.current > 2000) {
        lastDropToastRef.current = now;
        if (visibleStatusRef.current !== "connected") showToast("Reconnecting — input buffered");
      }
      return;
    }
    typeAheadRef.current?.onInput(sanitized, echoEnabledNow());
    // From a window the person is not in, input reaches the app but never
    // takes the shared size (two windows otherwise traded it back and forth).
    sendMessage({ type: "input", data: sanitized, ...(document.hasFocus() ? {} : { passive: true }) });
    const kbDiag = (window as any).__hopKbDiag;
    if (kbDiag) kbDiag.sent++;
    // Fit-on-type exists to reclaim the shared size when the user STARTS
    // typing (the input above makes this client the election winner) — once
    // per burst is enough. Running it on every keystroke forced a synchronous
    // layout (getComputedStyle/getBoundingClientRect) plus a resize message
    // per key, which on phones stalls the main thread long enough for iOS to
    // drop touches on the on-screen keyboard at normal typing speed.
    if (AUTO_FIT_ON_TYPE && viewModeRef.current === "fit") {
      const nowFit = Date.now();
      if (nowFit - lastTypeFitAtRef.current > 500) {
        lastTypeFitAtRef.current = nowFit;
        fitToViewport();
        // Typing transfers ownership server-side (the keystroke above lands
        // first) and the server snaps the PTY to our declared fit — this
        // refresh just makes sure that declaration is current. Force it
        // through the dedupe whenever the size isn't ours yet.
        if (activeOwnerRef.current && activeOwnerRef.current !== clientIdRef.current) {
          lastSentSizeRef.current = null;
        }
        handleResize();
      }
    }
    if (!typingActive.current) {
      typingActive.current = true;
      sendTyping(true);
    }
    if (typingTimeout.current) {
      window.clearTimeout(typingTimeout.current);
    }
    typingTimeout.current = window.setTimeout(() => {
      typingActive.current = false;
      sendTyping(false);
    }, 1200);
  };

  // One-shot: armed when a snapshot loads (fresh session open/switch), consumed
  // by the next resize so it goes out as an attach claim.
  handleUserInputRef.current = handleUserInput;
  const attachClaimPendingRef = useRef(false);
  // Throttle gate for fit-on-type (one fit per typing burst, not per key).
  const lastTypeFitAtRef = useRef(0);
  // Ctrl+Q double-press arm deadline (CLI-parity kill binding).
  const killArmedAtRef = useRef(0);
  // Set by an explicit session switch; the next attach claim carries
  // user:true (deliberate — wins the size election outright on new hosts).
  // A page load is the human opening this session, so the first attach may
  // claim the size. Every later attach must be re-armed by an actual act (a
  // switch, closing the wall into the session, a click, the Fit button) —
  // a reconnect is the socket healing itself, not a person.
  const deliberateAttachRef = useRef(true);
  // Where the last press on the terminal landed, so a click can be told
  // apart from the release of a drag.
  const clickDownRef = useRef<{ x: number; y: number } | null>(null);
  // A canvas that was HIDDEN can come back showing a stale frame: the wall
  // covers the terminal with visibility:hidden, browsers throttle or drop
  // WebGL contexts for hidden canvases, and xterm only repaints rows it
  // believes are damaged. Nothing marks the whole screen dirty on the way
  // back, so the terminal looked wrong until a scroll happened to invalidate
  // it — the persistent "I have to scroll before it renders" report. Every
  // transition back to visible now forces a full repaint instead.
  const forceRepaint = () => {
    const t = termRef.current;
    if (!t) return;
    try {
      // refresh() alone re-renders from the SAME GPU texture atlas, so it
      // cannot fix the failure people actually hit: cells that draw blank
      // because their glyphs are missing or stale in the atlas (font-size
      // changes and context restores are the usual triggers). Rebuild the
      // atlas first — the theme-change path has always done this, and it is
      // the local equivalent of what a scroll achieves by making the app
      // repaint from scratch.
      const withAtlas = t as unknown as { clearTextureAtlas?: () => void };
      if (typeof withAtlas.clearTextureAtlas === "function") withAtlas.clearTextureAtlas();
      t.refresh(0, t.rows - 1);
    } catch { /* terminal disposed mid-flight */ }
  };
  const forceRepaintRef = useRef(forceRepaint);
  forceRepaintRef.current = forceRepaint;

  // The explicit "redraw" — what a scroll does, on demand. Local half:
  // rebuild the glyph atlas and repaint (forceRepaint). Remote half: when
  // the app owns the mouse (claude, vim), send a net-zero wheel pair so the
  // APP repaints from scratch — that remote repaint is the thing scrolling
  // actually provides, and no amount of local refreshing can substitute for
  // it when rows never arrived. Manual only: it injects input, so it must
  // never run on a timer.
  const redrawSession = () => {
    forceRepaintRef.current();
    const t = termRef.current;
    if (!t || !remoteMouseReportingRef.current) return;
    const col = 1 + Math.floor((t.cols || 2) / 2);
    const row = 1 + Math.floor((t.rows || 2) / 2);
    // Order matters: UP then DOWN ends where the view started. (Down first
    // is a no-op at the bottom, and the up then leaves the app scrolled.)
    const pair = remoteMouseSgrRef.current
      ? `\x1b[<64;${col};${row}M\x1b[<65;${col};${row}M`
      : "";
    if (pair) handleUserInputRef.current?.(pair);
  };
  const redrawSessionRef = useRef(redrawSession);
  redrawSessionRef.current = redrawSession;
  // Mirror of the switcher-open state for callbacks that outlive a render.
  const switcherOpenRef = useRef(false);
  switcherOpenRef.current = switcherOpen;
  // Rooms the user asked full history for: their next connect replays the
  // server maximum instead of the fast bounded snapshot.
  const deepReplayRoomsRef = useRef(new Set<string>());
  // Guards for the automatic deep-history load. The buffer sits at viewport
  // 0 during every attach write (the terminal is reset before the snapshot
  // lands), so "y === 0" alone misfired the reload DURING attach on any
  // session busy enough to have a capped snapshot — which then restored the
  // viewport to old-top with follow-mode off: terminal parked above the
  // bottom, new output invisible until a manual scroll. The trigger now
  // requires a real gesture: a transition from scrolled-up to top, after the
  // snapshot has settled.
  const lastViewportYRef = useRef(0);
  const snapshotSettledAtRef = useRef(0);
  const snapshotWasCappedRef = useRef(false);
  // Set while an automatic deep-history reload is in flight: carries the old
  // buffer length so the post-reload snapshot can restore the reading
  // position (old line 0 sits at newLength - oldLength in the new buffer).
  const deepRestoreRef = useRef<{ room: string; oldLen: number } | null>(null);
  // The ws handler needs the latest fetchSessions (declared later); assigned
  // each render, same pattern as switchSessionRef.
  const fetchSessionsRef = useRef<((o?: { showLoading?: boolean }) => void) | null>(null);
  // Last size actually sent, to skip redundant resize messages. Reset when a
  // new connection opens so the server always learns the size once.
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  // Sizes sent and not yet confirmed, oldest first. A drag sends several; over
  // a slow link an earlier one's confirmation can land after a later fit, and
  // must not snap the terminal back to it (see active_size).
  const unconfirmedSizesRef = useRef<Array<{ cols: number; rows: number }>>([]);
  // Our own id per the server (from hello) — active_size carries the OWNER's
  // clientId, so "is this size ours" is an identity check, never a size
  // comparison (comparing sizes is how a follower gets fooled into thinking
  // an adopted grid is its own).
  // Who owns the shared size right now, per the latest active_size.
  const activeOwnerRef = useRef<string | null>(null);
  // Non-null while a PEER owns the size in fit mode: the local terminal is
  // resized to the owner's grid and scaled to this viewport. Our own natural
  // fit keeps flowing to the server as a declaration — the moment we type,
  // the server transfers ownership and applies it.
  const followSizeRef = useRef<{ cols: number; rows: number } | null>(null);

  // Measure the cols/rows this viewport would naturally hold at the current
  // font — WITHOUT touching the terminal. Null when not measurable yet
  // (render service not ready, or the container has no layout).
  const measureNaturalFit = (): { cols: number; rows: number } | null => {
    if (!termRef.current || !containerRef.current) return null;
    const core = (termRef.current as any)._core;
    if (!core?._renderService?.dimensions?.css?.cell) return null;
    const cellWidth = core._renderService.dimensions.css.cell.width;
    const cellHeight = core._renderService.dimensions.css.cell.height;
    if (!cellWidth || !cellHeight) return null;
    const scrollContainer = containerRef.current.closest(".terminal-scroll");
    if (!scrollContainer) return null;
    const rect = scrollContainer.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    const styles = window.getComputedStyle(scrollContainer);
    const paddingLeft = parseFloat(styles.paddingLeft) || 0;
    const paddingRight = parseFloat(styles.paddingRight) || 0;
    const paddingTop = parseFloat(styles.paddingTop) || 0;
    const paddingBottom = parseFloat(styles.paddingBottom) || 0;
    const availableWidth = rect.width - paddingLeft - paddingRight;
    const availableHeight = rect.height - paddingTop - paddingBottom;
    return {
      cols: Math.max(2, Math.floor(availableWidth / cellWidth)),
      rows: Math.max(1, Math.floor(availableHeight / cellHeight))
    };
  };

  const handleResize = () => {
    if (!termRef.current) {
      return;
    }
    const claim = attachClaimPendingRef.current ? ("attach" as const) : undefined;
    attachClaimPendingRef.current = false;
    // While following a peer's grid the terminal is THEIR size — declare
    // this viewport's natural fit instead. Sending the terminal's cols would
    // register the peer's own grid as our declared fit, and the next
    // keystroke's ownership transfer would "apply" it as a no-op.
    const natural = followSizeRef.current ? measureNaturalFit() : null;
    const cols = natural?.cols ?? termRef.current.cols;
    const rows = natural?.rows ?? termRef.current.rows;
    if (!claim && lastSentSizeRef.current && lastSentSizeRef.current.cols === cols && lastSentSizeRef.current.rows === rows) {
      return;
    }
    lastSentSizeRef.current = { cols, rows };
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      unconfirmedSizesRef.current = [...unconfirmedSizesRef.current.slice(-7), { cols, rows }];
    }
    const deliberate = claim === "attach" && deliberateAttachRef.current;
    if (deliberate) deliberateAttachRef.current = false;
    // An explicit Fit says "use MY size" even over someone typing now;
    // opening/clicking only takes the size from an idle or absent owner.
    const take = takeSizeRef.current;
    takeSizeRef.current = false;
    // A window the person is not in only reports its fit: two windows on
    // one session each sized it in turn, flipping it back and forth. The
    // window they are in takes the size when it gets focus (below).
    if (!document.hasFocus()) {
      sendMessage({ type: "resize", cols, rows, passive: true });
      return;
    }
    sendMessage({
      type: "resize",
      cols,
      rows,
      ...(claim ? { claim } : {}),
      ...(deliberate ? { user: true } : {}),
      ...(take ? { take: true } : {})
    });
  };

  /**
   * Take the session's size for THIS viewport, because the user just acted
   * here. Quiet when the session is already at our fit, so an ordinary click
   * (or a selection drag) never pushes a resize.
   */
  // Set by an explicit Fit: the next resize carries take:true.
  const takeSizeRef = useRef(false);
  const claimSizeHere = (force = false) => {
    if (!force && !claimOnClick({
      viewMode: viewModeRef.current,
      natural: measureNaturalFit(),
      active: activeSizeRef.current,
      owned: activeOwnerRef.current === clientIdRef.current
    })) return;
    attachClaimPendingRef.current = true;
    deliberateAttachRef.current = true;
    if (force) takeSizeRef.current = true;
    fitToViewport();
    handleResize();
  };

  // Scale the owner's grid to this viewport (letterboxed, centered
  // horizontally) — a follower renders the PTY's true grid, never rewraps
  // it. Transform only: bounds and cell metrics stay honest, so natural-fit
  // measurement keeps working underneath.
  const applyFollowScale = () => {
    const follow = followSizeRef.current;
    const inner = containerRef.current;
    if (!follow || !inner || !termRef.current) return;
    const core = (termRef.current as any)._core;
    const cell = core?._renderService?.dimensions?.css?.cell;
    if (!cell?.width || !cell?.height) return;
    const scrollContainer = inner.closest(".terminal-scroll");
    if (!scrollContainer) return;
    const rect = scrollContainer.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const gridW = follow.cols * cell.width;
    const gridH = follow.rows * cell.height;
    const scale = Math.min(rect.width / gridW, rect.height / gridH, 1.4);
    const offsetX = Math.max(0, (rect.width - gridW * scale) / 2);
    inner.style.transformOrigin = "top left";
    inner.style.transform = `translate(${offsetX}px, 0) scale(${scale})`;
  };

  const enterFollow = (cols: number, rows: number) => {
    followSizeRef.current = { cols, rows };
    const t = termRef.current;
    if (t && (t.cols !== cols || t.rows !== rows)) {
      t.resize(cols, rows);
    }
    applyFollowScale();
  };

  const exitFollow = () => {
    followSizeRef.current = null;
    const inner = containerRef.current;
    if (inner) {
      inner.style.transform = "";
      inner.style.transformOrigin = "";
    }
  };

  // Fit based on the scroll container viewport rather than the terminal element itself.
  // This ensures correct sizing across desktop padding and mobile full-bleed layouts.
  // Returns false when it couldn't measure yet (render service not ready, or the
  // container has no layout) so callers can retry on a later frame.
  const fitToViewport = (): boolean => {
    // Following a peer's grid: the terminal must stay at THEIR size; the
    // viewport is handled by the follow scale, not by resizing.
    if (followSizeRef.current) {
      applyFollowScale();
      return true;
    }
    const fitted = measureNaturalFit();
    if (!fitted) return false;
    const terminal = termRef.current!;
    if (terminal.cols !== fitted.cols || terminal.rows !== fitted.rows) {
      terminal.resize(fitted.cols, fitted.rows);
    }
    return true;
  };

  // Fit as soon as xterm can be measured, retrying across frames. A fresh session
  // load often calls fit before the render service has measured cell metrics (or
  // before the container is laid out), so a single pass silently bails and the
  // terminal is left at its stale size. Retrying until ready is what actually
  // makes "autofit after loading" reliable.
  const fitWhenReady = (attempts = 12, onFit?: () => void) => {
    if (viewModeRef.current !== "fit") return;
    if (fitToViewport()) {
      handleResize();
      onFit?.();
      return;
    }
    if (attempts > 0) {
      requestAnimationFrame(() => fitWhenReady(attempts - 1, onFit));
    }
  };

  const writeToTerminal = (data: string) => {
    if (!termRef.current) {
      return;
    }
    outputSinceTickRef.current = true;
    lastOutputAtRef.current = performance.now(); // same clock the flywheel compares

    // Filter focus reporting sequences that can leak as visible text
    const filtered = data.replace(/\x1b\[I/g, '').replace(/\x1b\[O/g, '');
    termRef.current.write(filtered, () => {
      typeAheadRef.current?.onParsed();
      // Auto-scroll to bottom unless the user has explicitly scrolled up
      if (!userScrolledUpRef.current) {
        termRef.current?.scrollToBottom();
      }
    });
  };

  // What hop says about a session being moved to another account (null: it is not).
  const fetchAccountMove = (name: string) =>
    fetch(`/api/sessions/account-switch?name=${encodeURIComponent(name)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => (d && d.switching ? (d.switching as { to: string; agent: string; why: string | null }) : null))
      .catch(() => null);
  // Until the relaunch is done (two minutes at most), then onto the new terminal.
  const waitForAccountMove = (name: string, room: string) => {
    const started = Date.now();
    const tick = () => {
      if (activeSessionRoomRef.current !== room) { setAccountMove(null); return; }
      void fetchAccountMove(name).then((move) => {
        if (activeSessionRoomRef.current !== room) { setAccountMove(null); return; }
        if (move && Date.now() - started < 120_000) { window.setTimeout(tick, 1000); return; }
        shouldReconnectRef.current = true;
        reconnectAttemptRef.current = 0;
        setReconnectToken((value) => value + 1);
      });
    };
    window.setTimeout(tick, 1000);
  };

  const scheduleReconnect = (nextSession: { name: string; room: string }) => {
    if (!shouldReconnectRef.current) return;

    // Immediately the first time — most disconnects (a tunnel blip, a laptop
    // waking up) are already gone by the time a socket would even finish
    // waiting to check. Backoff (1s, 2s, 4s, 8s, 16s, max 30s) only starts
    // once that immediate retry has already failed.
    const attempt = reconnectAttemptRef.current;
    const delay = attempt === 0 ? 0 : Math.min(1000 * Math.pow(2, attempt - 1), 30000);
    reconnectAttemptRef.current += 1;

    // The immediate retry stays silent — it usually wins before anyone could
    // read a notice. Only an outage that earned a backoff narrates itself.
    if (delay > 0) pushNotice(`Reconnecting in ${Math.round(delay / 1000)}s...`);

    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (shouldReconnectRef.current) {
        connect(nextSession);
      }
    }, delay);
  };

  const connect = (nextSession: { name: string; room: string }) => {
    const targetRoom = nextSession.room;
    // A new target invalidates the previous room's id; hello re-supplies it.
    setCanonicalRoomId(null);
    // Clear any pending reconnect
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    const connectionNonce = ++connectNonceRef.current;

    // A brand-new room may have no retained output, so the server sends no
    // snapshot. Reset at the connection boundary instead of relying on the
    // snapshot handler, or the previous room's screen and terminal modes can
    // survive and make the new prompt appear below old output (with mouse
    // reports rendered as junk text).
    remoteKbdEnhancedRef.current = false;
    remoteAltScreenRef.current = false;
    remoteMouseModesRef.current.clear();
    remoteMouseReportingRef.current = false;
    remoteMouseSgrRef.current = false;
    activeSizeRef.current = null;
    typeAheadRef.current?.reset();
    userScrolledUpRef.current = false;
    // reset() can emit onScroll(0). Clear the previous room's history guards
    // first so that event cannot masquerade as a real scroll-to-top gesture.
    lastViewportYRef.current = 0;
    snapshotSettledAtRef.current = 0;
    snapshotWasCappedRef.current = false;
    termRef.current?.reset();

    // Fast first paint: the daemon can serialize the session's CURRENT
    // screen from its preview grid in one small response — paint that
    // immediately so the switch shows content while the WS snapshot's
    // ~384KB download+parse is still in flight (the dominant switch cost on
    // a phone over the tunnel). The snapshot supersedes it; if the snapshot
    // wins the race the response is discarded. Best-effort throughout.
    //
    // Only worth doing when the snapshot will actually be slow. On a fast
    // link the snapshot lands in a few tens of ms, and the extra request +
    // parse + resize is pure churn (it also costs a grid refresh daemon-
    // side). Skip it when the last snapshot for this client arrived quickly.
    let snapshotLanded = false;
    const snapshotAt = performance.now();
    const wantFastPaint = lastSnapshotMsRef.current === null || lastSnapshotMsRef.current > 250;
    if (wantFastPaint) fetch(`/api/sessions/screen?name=${encodeURIComponent(targetRoom)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((screen: { data?: string; cols?: number; rows?: number } | null) => {
        if (!screen || typeof screen.data !== "string" || !screen.data) return;
        if (connectionNonce !== connectNonceRef.current || activeSessionRoomRef.current !== targetRoom) return;
        if (snapshotLanded || !termRef.current) return;
        // Paint at the session's real dims — writing a 250-col screen into
        // an 80-col local grid would wrap into mush. The post-snapshot
        // autofit/claim dance re-sizes exactly as it does today.
        const cols = Number(screen.cols);
        const rows = Number(screen.rows);
        if (Number.isInteger(cols) && Number.isInteger(rows) && cols > 1 && rows > 1
            && (termRef.current.cols !== cols || termRef.current.rows !== rows)) {
          try { termRef.current.resize(cols, rows); } catch { /* keep local size */ }
        }
        termRef.current.write(screen.data, () => {
          const t = termRef.current;
          if (!t) return;
          // Pin to the newest line — the fast paint is a stand-in for the
          // snapshot and must land where the snapshot would.
          t.scrollToBottom();
          t.refresh(0, t.rows - 1);
          // This write bypasses writeToTerminal(). Re-arm the delayed render
          // invariant after parsing, so a missed WebGL frame self-heals.
          outputSinceTickRef.current = true;
        });
      })
      .catch(() => { /* fast paint is best-effort */ });

    const wsUrl = resolveWsUrl();
    const cols = termRef.current?.cols ?? 80;
    const rows = termRef.current?.rows ?? 24;
    // Bound the attach snapshot: long-lived sessions sit at the server's
    // 1.5MB replay cap, and downloading + parsing that on every switch cost
    // ~1s through the tunnel — switching stopped feeling instant once
    // buffers filled. 384KB keeps thousands of scrollback lines and lands in
    // ~0.3s worst-case. Scrolling to the very top offers a full-depth
    // reload (deepReplayRoomsRef); the CLI always replays full depth.
    const replay = deepReplayRoomsRef.current.has(nextSession.room) ? 1572864 : 393216;
    // Tell the room what this viewer's terminal actually looks like: apps
    // that theme themselves from the background (Claude Code picks light vs
    // dark) then match the screen instead of a guess.
    const surface = resolveTerminalTheme(themeMode);
    const hex = (c?: string) => (c || "").replace("#", "").slice(0, 6);
    const url = `${wsUrl}${wsUrl.includes("?") ? "&" : "?"}room=${encodeURIComponent(nextSession.room)}&name=${encodeURIComponent(
      nextSession.name
    )}&cols=${cols}&rows=${rows}&replay=${replay}&bg=${hex(surface.background)}&fg=${hex(surface.foreground)}&device=${encodeURIComponent(resolveDeviceKey())}&visible=${document.visibilityState === "visible" ? 1 : 0}`;

    wsRef.current?.close();
    setStatus("connecting");
    shouldReconnectRef.current = true;

    const ws = new WebSocket(url);
    // An open socket that went silent (the far end gone while the laptop
    // slept) closes, and so reconnects, instead of looking connected.
    watchLiveness(ws);
    wsRef.current = ws;
    const viaLocalLink = isLocalLinkUrl(url);
    let opened = false;
    ws.addEventListener("open", () => { opened = true; });
    // When this socket began CONNECTING — the watchdog uses it to catch a
    // handshake that hangs (accepted TCP, WS upgrade never completes through
    // the tunnel): it fires no open/close/error, so nothing else can notice.
    connectStartedAtRef.current = Date.now();

    ws.addEventListener("open", () => {
      if (connectionNonce !== connectNonceRef.current || activeSessionRoomRef.current !== targetRoom) {
        ws.close();
        return;
      }
      setStatus("connected");
      if (switchingToRef.current === targetRoom) switchingToRef.current = null;
      reconnectAttemptRef.current = 0; // Reset backoff on successful connection
      lastSentSizeRef.current = null; // fresh connection must learn the size once
      unconfirmedSizesRef.current = [];
      // No resize here: the connect URL already declared our size, and the
      // real fit (with the attach claim) goes out after the snapshot. The
      // old immediate send carried the PREVIOUS session's grid and could
      // reshape the PTY twice per switch.
      // Keys typed while this page was being opened from the wall.
      const carried = takeTypeahead() + (earlyTypeahead?.take() || "");
      if (carried) ws.send(JSON.stringify({ type: "input", data: carried } satisfies ClientMessage));
      // Replay keystrokes buffered during the outage: this room only, in
      // order, and only within the age window — stale input is discarded.
      const queued = pendingInputRef.current;
      pendingInputRef.current = [];
      if (queued.length > 0) {
        const nowMs = Date.now();
        const sameRoom = queued.filter((entry) => entry.room === targetRoom);
        const replayable = sameRoom.filter((entry) => nowMs - entry.at <= PENDING_INPUT_MAX_AGE_MS);
        if (replayable.length > 0) {
          ws.send(JSON.stringify({ type: "input", data: replayable.map((entry) => entry.data).join("") } satisfies ClientMessage));
          showToast(`Reconnected — sent ${replayable.length} buffered keystroke${replayable.length === 1 ? "" : "s"}`);
        }
        if (sameRoom.length > replayable.length) {
          showToast("Reconnected — stale buffered input discarded");
        }
      }
    });

    ws.addEventListener("message", (event) => {
      // close() does not guarantee that already-queued message events from the
      // old socket won't run. Never let one repopulate the freshly reset term.
      if (connectionNonce !== connectNonceRef.current || activeSessionRoomRef.current !== targetRoom) {
        return;
      }
      const message = safeParseServerMessage(event.data);
      if (!message) {
        return;
      }
      switch (message.type) {
        case "hello":
          clientIdRef.current = message.clientId;
          setClientId(message.clientId);
          setCollabMode(message.collabMode);
          setControllerId(message.controllerId);
          // The server names the room by its INVARIANT id here. The page
          // itself only knows the display name it was opened under, which
          // goes stale on the first rename — this is the durable key the
          // label derivation matches the session list against.
          if (message.roomId) setCanonicalRoomId(message.roomId);
          break;
        case "presence":
          // Presence broadcasts arrive on every peer keystroke (typing
          // indicator) — re-rendering the whole app tree per remote key is
          // wasted main-thread time while output streams. Leading update for
          // immediacy, then at most one trailing update per 300ms window.
          // Refresh each typing peer's "last seen" from the RAW frame (before
          // the render throttle) so a live typist never ages out; a ghost that
          // stopped sending does. Prune peers no longer present.
          {
            const now = Date.now();
            const seen = typingLastSeenRef.current;
            const ids = new Set<string>();
            for (const c of message.clients) {
              ids.add(c.id);
              if (c.typing) seen.set(c.id, now);
            }
            for (const id of [...seen.keys()]) if (!ids.has(id)) seen.delete(id);
          }
          if (presenceThrottleRef.current === null) {
            setPresence(message.clients);
            presenceThrottleRef.current = window.setTimeout(() => {
              presenceThrottleRef.current = null;
              if (presencePendingRef.current) {
                setPresence(presencePendingRef.current);
                presencePendingRef.current = null;
              }
            }, 300);
          } else {
            presencePendingRef.current = message.clients;
          }
          break;
        case "output":
          {
            remoteKbdEnhancedRef.current = scanKeyboardProtocol(message.data, remoteKbdEnhancedRef.current);
            writeToTerminal(message.data);
          }
          break;
        case "snapshot":
          // The authoritative replay has arrived — the fast-paint prefetch
          // must no longer touch the terminal.
          snapshotLanded = true;
          // How long the authoritative replay took decides whether the next
          // switch bothers with a fast paint at all.
          lastSnapshotMsRef.current = performance.now() - snapshotAt;
          // Fresh connection: recompute from the snapshot. The server's tracked
          // flag wins when present (the enable may predate the retained buffer);
          // otherwise scan the replayed buffer itself from a clean slate.
          remoteKbdEnhancedRef.current = typeof message.keyboardEnhanced === "boolean"
            ? message.keyboardEnhanced
            : scanKeyboardProtocol(message.data, false);
          // Mouse-mode seed: the enables predate the replay tail (emitted once
          // at app startup), so the server's tracked flags are the only
          // signal. Reset UNCONDITIONALLY — stale true values from a previous
          // session on this connection made clients synthesize SGR mouse
          // reports at apps that never asked, which land as junk input
          // ("35;197;31M") at a shell prompt.
          remoteMouseModesRef.current.clear();
          if (message.mouseReporting === true) remoteMouseModesRef.current.add(1002);
          remoteMouseReportingRef.current = message.mouseReporting === true;
          remoteMouseSgrRef.current = message.mouseSgr === true;
          typeAheadRef.current?.reset();
          userScrolledUpRef.current = false;
          // Deeper history exists than this snapshot carries: the server says
          // so outright for serialized snapshots (which are a few KB no
          // matter how deep the session is), and for raw tails a payload near
          // the requested bound was almost certainly cut.
          snapshotWasCappedRef.current = (message.capped === true
            || (typeof message.data === "string" && message.data.length >= 350000))
            && !deepReplayRoomsRef.current.has(activeSessionRoomRef.current || "");
          // Reset IN the stream (RIS) rather than as a separate call. A bare
          // reset() paints an empty terminal immediately, while the snapshot
          // write is queued and lands a frame or more later — so switching
          // flashed colour → black → colour, with the black gap widening on
          // slower devices. Feeding ESC c at the head of the same write makes
          // the clear and the repaint one parse pass: no intermediate paint,
          // same clean slate (cursor, SGR attrs, alt-screen and mouse modes
          // all cleared) that reset() gave us.
          const pendingRestore = deepRestoreRef.current
            && deepRestoreRef.current.room === activeSessionRoomRef.current
            ? deepRestoreRef.current : null;
          deepRestoreRef.current = null;
          if (termRef.current) {
            const t = termRef.current;
            // Re-assert remote modes in-band after the snapshot: serialized
            // snapshots carry the screen but not private modes, and xterm's
            // own mode state gates scroll ownership and selection behavior
            // (the refs above cover synthesized reports, not xterm itself).
            const modeSeq = (message.mouseReporting ? "\x1b[?1002h" + (message.mouseSgr ? "\x1b[?1006h" : "") : "")
              + (message.bracketedPaste ? "\x1b[?2004h" : "")
              + (message.cursorHidden ? "\x1b[?25l" : "");
            t.write(`\x1bc${message.data}${modeSeq}`, () => {
              if (pendingRestore) {
                // The user was reading at the top of the OLD buffer; that
                // content now sits newLen - oldLen lines down. Land there,
                // not at the bottom — the reload should be invisible. (This
                // used to fall through to scrollToBottom anyway, yanking the
                // view away from the spot it had just restored.)
                const line = Math.max(0, t.buffer.active.length - pendingRestore.oldLen);
                t.scrollToLine(line);
                userScrolledUpRef.current = line < Math.max(0, t.buffer.active.length - t.rows);
              } else {
                t.scrollToBottom();
                userScrolledUpRef.current = false;
              }
              t.refresh(0, t.rows - 1);
              // Snapshot writes bypass writeToTerminal(). Set this only after
              // parsing so a slow snapshot cannot have its retry consumed
              // before there is anything complete to repaint.
              outputSinceTickRef.current = true;
              // The snapshot has fully landed: only from here on can a
              // viewport-top event mean a user gesture.
              lastViewportYRef.current = t.buffer.active.viewportY;
              snapshotSettledAtRef.current = performance.now();
            });
          } else {
            writeToTerminal(message.data);
          }
          // Seed alt-screen state from the snapshot: reset() above cleared xterm's
          // modes, and the rendered snapshot doesn't re-emit the DECSET that the
          // live ?h/?l handlers would catch, so the server's flag is the only signal.
          if (typeof message.alternateScreen === "boolean") {
            remoteAltScreenRef.current = message.alternateScreen;
          }
          if (termRef.current) {
            // Respect cursor visibility state after snapshot restore.
            if (typeof message.cursorHidden === "boolean") {
              termRef.current.write(message.cursorHidden ? '\x1b[?25l' : '\x1b[?25h');
            } else if (message.alternateScreen) {
              // Fallback for older servers: alternate screen apps generally hide the cursor.
              termRef.current.write('\x1b[?25l');
            }
          }
          // Auto-fit and scroll to end once after snapshot load. Retry across
          // frames so a not-yet-measured render service doesn't leave the fresh
          // session at a stale (often too-wide) size. The fit's resize goes out
          // as claim:"attach": opening a session is a user action, so it takes
          // ownership of the shared size outright — but only when someone is
          // actually LOOKING. A hidden tab's auto-reconnect is not an opening;
          // claiming from it would yank the size from whoever is present.
          if (claimOnAttach({
            viewMode: viewModeRef.current,
            visible: document.visibilityState === "visible",
            deliberate: deliberateAttachRef.current
          })) {
            attachClaimPendingRef.current = true;
          }
          if (viewModeRef.current === "fit") {
            fitWhenReady(12, () => termRef.current?.scrollToBottom());
          }
          break;
        case "collab":
          setCollabMode(message.enabled);
          setControllerId(message.controllerId);
          pushNotice(message.enabled ? "Collaborative typing enabled" : "Control locked to a single editor");
          break;
        case "input_rejected":
          pushNotice(message.reason);
          break;
        case "active_size":
          // Identity, not size comparison: the message carries the OWNER's
          // clientId. Ours → local fit rules (and adopt the confirmed size,
          // since a keystroke's ownership transfer can apply our declared
          // fit before any resize of ours goes out). A peer's → follow
          // their grid, scaled to this viewport; our natural fit keeps
          // flowing as a declaration and our next keystroke takes the size
          // back server-side. Manual mode matches the shared size 1:1 for
          // overflow + panning, as before.
          activeSizeRef.current = { cols: message.cols, rows: message.rows };
          activeOwnerRef.current = message.clientId;
          if (viewModeRef.current === "fit") {
            if (message.clientId === clientIdRef.current) {
              exitFollow();
              // The confirmation of an earlier resize of ours while a later
              // one is still on its way is stale: the later one's follows.
              const unconfirmed = unconfirmedSizesRef.current;
              const at = unconfirmed.findIndex((s) => s.cols === message.cols && s.rows === message.rows);
              if (at >= 0) unconfirmed.splice(0, at + 1);
              const stale = at >= 0 && unconfirmed.length > 0;
              if (!stale && termRef.current && (termRef.current.cols !== message.cols || termRef.current.rows !== message.rows)) {
                termRef.current.resize(message.cols, message.rows);
                // Our declared fit may have gone stale (e.g. rotated while
                // following) — true it up; the resulting resize applies
                // because the size is ours now.
                fitWhenReady(4);
              }
            } else {
              enterFollow(message.cols, message.rows);
            }
          } else if (termRef.current) {
            const currentCols = termRef.current.cols;
            const currentRows = termRef.current.rows;
            if (message.cols !== currentCols || message.rows !== currentRows) {
              termRef.current.resize(message.cols, message.rows);
            }
          }
          break;
        case "session_ended": {
          shouldReconnectRef.current = false;
          ws.close();
          const endedMessage = message.by ? `${message.message} (by ${message.by})` : message.message;
          const reallyEnded = () => {
            pushNotice(endedMessage);
            setStatus("ended");
            // A dead screen is a dead end — bring up the switcher so the next
            // session is one keystroke away. Delayed a beat so the ended notice
            // registers before the overlay covers it. Refresh the list so the
            // dead session isn't still presented as a live/current entry.
            fetchSessionsRef.current?.({ showLoading: false });
            window.setTimeout(() => setSwitcherOpen(true), 400);
          };
          // Ended, or closed to be relaunched on another account?
          void fetchAccountMove(nextSession.name).then((move) => {
            if (activeSessionRoomRef.current !== targetRoom) return;
            if (!move) { reallyEnded(); return; }
            setAccountMove({ room: targetRoom, to: move.to, agent: move.agent, why: move.why });
            setStatus("disconnected");
            waitForAccountMove(nextSession.name, targetRoom);
          });
          break;
        }
        case "session_renamed":
          setSessionLabel(message.displayName);
          pushNotice(`Session renamed to ${message.displayName}`);
          break;
        case "cwd_changed":
          setLiveCwd(message.cwd);
          break;
        default:
          break;
      }
    });

    ws.addEventListener("close", () => {
      // The fast path refused or vanished: fall back to the tunnel, which
      // the reconnect below then uses.
      if (viaLocalLink && !opened) localLinkFailed();
      if (connectionNonce !== connectNonceRef.current) {
        return;
      }
      if (activeSessionRoomRef.current !== targetRoom) {
        return;
      }
      if (!shouldReconnectRef.current) {
        return;
      }
      typeAheadRef.current?.reset();
      setStatus("disconnected");
      scheduleReconnect(nextSession);
    });

    ws.addEventListener("error", () => {
      if (connectionNonce !== connectNonceRef.current) {
        return;
      }
      if (activeSessionRoomRef.current !== targetRoom || !shouldReconnectRef.current) {
        return;
      }
      typeAheadRef.current?.reset();
      setStatus("disconnected");
      // Error is usually followed by close, so don't double-schedule
    });
  };

  // Once the same-machine fast path answers, reconnect onto it.
  useEffect(() => {
    startLocalLink(() => setReconnectToken((value) => value + 1));
  }, []);

  useEffect(() => {
    if (!session || !terminalReady) {
      return;
    }
    // While the wall is up the full-screen surface has no socket (one client
    // per tab); the wall-close effect reconnects to whatever session is
    // current by then — which tile-focus may have changed.
    if (switcherOpenRef.current) {
      return;
    }
    connect(session);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, terminalReady, reconnectToken]);

  // Reconnect watchdog — the guarantee that a live session never stays
  // stranded in a non-connected state. scheduleReconnect's loop bails
  // (correctly) in a few edge cases: a room-ref mismatch when a switch was
  // gated behind the open wall, or a retry timer cleared by a superseding
  // connect that then no-op'd. Individually right, together they can leave
  // the socket dead with nothing driving a retry — the "stuck reconnecting
  // until you refresh" symptom. This notices a session that SHOULD be up but
  // has no live/connecting socket and no pending retry, and kicks a fresh
  // connect through the normal effect (reconnectToken) — a refresh's recovery
  // without the refresh. It NEVER fires while a socket is open/connecting or a
  // retry is already scheduled, so it cannot cause a connect storm.
  useEffect(() => {
    if (!session || !terminalReady) return;
    const id = window.setInterval(() => {
      if (switcherOpenRef.current) return;          // the wall owns the socket while it's up
      if (!shouldReconnectRef.current) return;      // session ended / leaving on purpose
      const st = statusForChromeRef.current;
      if (st === "connected" || st === "ended") return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) return;   // healthy, leave it
      // A socket wedged in CONNECTING past the deadline is a hung upgrade —
      // it will never fire open/close/error on its own. Abort it so a fresh
      // connect can run; a handshake that hasn't hung yet is still given time.
      if (ws && ws.readyState === WebSocket.CONNECTING) {
        if (Date.now() - connectStartedAtRef.current < STUCK_CONNECTING_MS) return;
        try { ws.close(); } catch { /* aborting the hung upgrade */ }
      }
      if (reconnectTimerRef.current !== null) return; // a retry is already pending
      setReconnectToken((value) => value + 1);      // stranded → drive a fresh connect
    }, 2500);
    return () => window.clearInterval(id);
  }, [session, terminalReady]);

  useEffect(() => {
    if (!session || !containerRef.current || termRef.current) {
      return;
    }

    const terminal = new Terminal({
      // Single source of truth with the switcher preview/focus tiles: xterm
      // takes a string (can't read the CSS var), so resolve --font-terminal
      // once. Same stack the preview <pre> uses → previews match the session.
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-terminal").trim()
        || "Menlo, Monaco, 'Courier New', monospace",
      fontSize,
      // ⌥-drag always selects, iTerm's escape hatch for apps that track the
      // mouse. (Plain drag selects too in agent sessions — utils/dragSelect.)
      macOptionClickForcesSelection: true,
      // Decorations (inline hop view cards, utils/viewBlocks.ts) are a
      // proposed xterm API; this is the switch that lets them register.
      allowProposedApi: true,
      lineHeight: 1.3,
      cursorBlink: true,
      scrollback: 50000,
      // Plain vertical gestures are handled by attachScrollFlywheel.
      // Keep xterm's modifiers and keyboard-only pagers on its native path.
      scrollSensitivity: 4,
      fastScrollSensitivity: 12,
      minimumContrastRatio: contrastFloorFor(themeMode),
      theme: resolveTerminalTheme(themeMode)
    });
    keepAltScreenHeight(terminal);
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    // LaTeX in the output is a hover target: the tooltip renders it with
    // KaTeX, a click pins it. What `hop math` could only approximate in
    // Unicode, the browser around the terminal draws properly.
    enableMathHover(terminal, getMathTip());
    // File paths an agent prints open in the Views reader, read in place.
    enablePathLinks(terminal, (p) => { void openPathRef.current(p); });
    // `hop view` deliveries become small inline cards where they printed;
    // Open lands in the Views reader on that item.
    (terminal as any).__viewBlocksCleanup = enableViewBlocks(terminal as never, (b) => setViewsOpen({ session: b.session, item: b.name }));
    terminal.open(containerRef.current);
    (terminal as any).__linksCleanup = installTerminalLinks(terminal, openView);
    (terminal as any).__copyCleanup = installTerminalCopy(
      terminal,
      () => currentSessionAgentRef.current?.() === "codex" ? codexDraftSelection(terminal) : "",
      {
        canCut: () => hasBoxSelectionRef.current(),
        cut: () => replaceBoxSelectionRef.current(null),
        paste: (text, fallback) => {
          if (terminal.hasSelection() && replaceBoxSelectionRef.current(text, true)) return true;
          if (fallback) { terminal.paste(text); return true; }
          return false;
        }
      }
    );
    // Plain drag selects in Claude/Codex/Antigravity sessions even when they
    // track the mouse; the wheel still reaches them. See utils/dragSelect.ts.
    // Hooked on the SCROLL wrapper, not xterm's host: a press in the gutter
    // lands on the wrapper (which still starts a selection when tracking is
    // off), and a capture listener only sees presses on its own subtree.
    (terminal as any).__dragSelectCleanup = installDragSelect(terminal as never,
      (containerRef.current.closest(".terminal-scroll") as HTMLElement | null) || containerRef.current, () =>
      foregroundIsClaudeRef.current?.() === true
      || currentSessionAgentRef.current?.() === "codex"
      || currentSessionAgentRef.current?.() === "antigravity",
      // A click that selected nothing goes to the app: Claude, Codex and alt-screen Antigravity move their cursor there.
      (press) => boxClickRef.current(press),
      // Codex selects (and replaces) in its own input box: presses there are its.
      (press) => codexBoxPressRef.current(press));
    // Antigravity in inline mode never reads the mouse: xterm selects natively,
    // and a plain click inside its input box moves its cursor there (by arrow keys).
    {
      const host = (containerRef.current.closest(".terminal-scroll") as HTMLElement | null) || containerRef.current;
      let down: MouseEvent | null = null;
      const onDown = (e: MouseEvent) => { down = e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && e.detail === 1 ? e : null; };
      const onUp = (e: MouseEvent) => {
        const d = down;
        down = null;
        if (!d || Math.hypot(e.clientX - d.clientX, e.clientY - d.clientY) >= 4) return;
        window.setTimeout(() => agyBoxClickRef.current(d), 0);
      };
      host.addEventListener("mousedown", onDown, true);
      host.addEventListener("mouseup", onUp, true);
      (terminal as any).__agyClickCleanup = () => { host.removeEventListener("mousedown", onDown, true); host.removeEventListener("mouseup", onUp, true); };
    }

    // GPU-accelerated rendering (same renderer VS Code uses). Must load after
    // open(). If WebGL isn't available (old GPU, blocklisted driver) the
    // constructor/load throws and we silently stay on the DOM renderer; if the
    // browser evicts the context later (backgrounded mobile tab), dispose the
    // addon and xterm falls back to the DOM renderer on its own.
    let webglAddon: WebglAddon | null = null;
    try {
      webglAddon = new WebglAddon();
      webglAddon.onContextLoss(() => {
        // The DOM renderer takes over, but nothing has told it the screen is
        // dirty — without this the terminal keeps showing the dead canvas.
        webglAddon?.dispose();
        webglAddon = null;
        requestAnimationFrame(() => forceRepaintRef.current());
      });
      terminal.loadAddon(webglAddon);
    } catch {
      webglAddon?.dispose();
      webglAddon = null;
    }

    fitAddon.fit();

    // Desktop mouse wheels get momentum (trackpads already glide natively;
    // mobile has its own touch inertia below). Same cleanup convention as
    // __touchCleanup.
    if (!touchKeyboard) {
      (terminal as any).__wheelCleanup = attachScrollFlywheel(
        containerRef.current,
        () => termRef.current,
        {
          linesPerNotch: 4,
          connection: () => wsRef.current,
          lineHeightPx: () => Math.max(1, ((terminal as any)._core?._renderService?.dimensions?.css?.cell?.height) || fontSize * 1.3),
          lastOutputAt: () => lastOutputAtRef.current
        }
      );
    }

    termRef.current = terminal;
    fitRef.current = fitAddon;
    typeAheadRef.current = installTypeAhead(terminal);
    // Debug handle for probes and the console (selection, buffer, size).
    (window as any).__hopTerm = terminal;
    fitWhenReady();

    // Register OSC handlers for sequences xterm.js doesn't fully support
    // These swallow the sequences so they don't appear as visible text
    const oscIds = [
      4,   // Color palette query/set
      10,  // Foreground color query/set
      11,  // Background color query/set
      12,  // Cursor color query/set
      52,  // Clipboard operations
      104, // Reset color palette
      110, // Reset foreground color
      111, // Reset background color
      112  // Reset cursor color
    ];
    for (const id of oscIds) {
      terminal.parser.registerOscHandler(id, () => true);
    }

    // Register CSI handlers for focus reporting sequences
    // ESC[I = Focus In, ESC[O = Focus Out
    terminal.parser.registerCsiHandler({ final: 'I' }, () => true);
    terminal.parser.registerCsiHandler({ final: 'O' }, () => true);

    // A bell in the attached session while the tab is hidden marks the title
    // so the user can spot "my agent finished/asked something" from another tab.
    terminal.onBell(() => {
      if (document.hidden) {
        setTitleAlert(true);
        // One xterm bell is one server bellSeq increment, so firing once per
        // event keeps the attached session at one notification per bellSeq.
        if (notifyBellsRef.current) {
          fireBellNotification(sessionLabelRef.current || activeSessionRoomRef.current || "Terminal");
        }
      }
    });

    // Track the remote's alternate-screen state live so touch scrolling knows
    // whether to scroll the local viewport or send the app its own scroll keys.
    // ESC[?47h / ESC[?1047h / ESC[?1049h enter alt-screen; the `l` variants exit.
    // We only observe (update the ref) and return false so xterm still applies the
    // mode itself (switching buffers). Params can carry sub-params (number[]).
    const ALT_SCREEN_PARAMS = new Set([47, 1047, 1049]);
    const MOUSE_TRACK_PARAMS = new Set([1000, 1002, 1003]);
    const trackAltScreen = (params: (number | number[])[], enabled: boolean) => {
      for (const p of params) {
        const n = Array.isArray(p) ? p[0] : p;
        if (ALT_SCREEN_PARAMS.has(n)) remoteAltScreenRef.current = enabled;
        if (MOUSE_TRACK_PARAMS.has(n)) {
          if (enabled) remoteMouseModesRef.current.add(n);
          else remoteMouseModesRef.current.delete(n);
          remoteMouseReportingRef.current = remoteMouseModesRef.current.size > 0;
        }
        if (n === 1006) remoteMouseSgrRef.current = enabled;
        // DEC 2026: a synchronized-output frame — only TUIs draw this way.
        if (n === 2026 && enabled) remoteSyncOutputSeenAtRef.current = Date.now();
      }
      return false; // let xterm's default handler apply the mode
    };
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => trackAltScreen(params, true));
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => trackAltScreen(params, false));
    // DECSTBM (CSI t;b r): a scroll region narrower than the screen means an
    // app is composing the screen itself. Bare CSI r (or RIS) clears it.
    terminal.parser.registerCsiHandler({ final: 'r' }, (params) => {
      const top = Number(Array.isArray(params[0]) ? params[0][0] : params[0]) || 1;
      const bottomRaw = Array.isArray(params[1]) ? params[1][0] : params[1];
      const bottom = Number(bottomRaw) || terminal.rows;
      remoteScrollRegionRef.current = !(top <= 1 && bottom >= terminal.rows);
      return false;
    });
    terminal.parser.registerEscHandler({ final: 'c' }, () => {
      remoteScrollRegionRef.current = false;
      remoteSyncOutputSeenAtRef.current = 0;
      remoteMouseModesRef.current.clear();
      remoteMouseReportingRef.current = false;
      remoteMouseSgrRef.current = false;
      return false;
    });

    setTerminalReady(true);

    // On mobile, disable the terminal's internal textarea to prevent:
    // 1. Native keyboard from appearing when touching terminal
    // 2. Double input from xterm's internal event handling
    if (touchKeyboard) {
      const textarea = containerRef.current.querySelector('textarea');
      if (textarea) {
        textarea.setAttribute('readonly', 'true');
        textarea.setAttribute('tabindex', '-1');
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';
      }
    } else {
      // Desktop: register onData for keyboard input
      terminal.onData(batchWheelInput((data, wheel) => {
        if (!wheel) return handleUserInput(data);
        // Reading must not trigger type-ahead, fit-on-type, or input replay.
        if (!switchingToRef.current) sendMessage({ type: "input", data, ...(document.hasFocus() ? {} : { passive: true }) });
      }));
    }

    // Prevent browser from intercepting common terminal shortcuts
    terminal.attachCustomKeyEventHandler((event) => {
      // ⌘⏎ leaves full screen for the wall — the mirror of ⌘⏎ on a wall
      // tile entering it. One chord toggles the mode from either side.
      // On a Mac only ⌘⏎ — Ctrl⏎ goes to the app (see fullscreenChord.ts).
      if (isFullscreenChord(event)) {
        if (event.type === 'keydown') {
          event.preventDefault();
          setSwitcherOpen(true);
        }
        return false;
      }
      // Typing over a selection made inside the agent's input box replaces it,
      // as in any text field (utils/inputBox).
      if (event.type === 'keydown' && !event.isComposing && !event.metaKey && !event.ctrlKey
          && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')
          && terminal.hasSelection()) {
        if (replaceBoxSelectionRef.current(event.key.length === 1 ? event.key : null)) {
          event.preventDefault();
          return false;
        }
      }
      // ⌘⌥⏎ (Ctrl+Alt+Enter off a Mac): send what is typed when the
      // agent's turn ends — Codex's Tab, for Claude too (see queue-input).
      if (isQueueChord(event)) {
        if (event.type === 'keydown') {
          event.preventDefault();
          queueInputRef.current();
        }
        return false;
      }
      // Tab, while Claude or Antigravity works: the same, as Codex's own Tab.
      // Working by the session list, or by the terminal's own foot (the list
      // lags a turn's first seconds).
      if (tabQueues(event, tabQueueRef.current.agent, () => tabQueueRef.current.working || terminalSaysWorking(termRef.current as never))) {
        if (event.type === 'keydown') {
          event.preventDefault();
          queueInputRef.current(true);
        }
        return false;
      }
      if (isAppCtrlEnter(event) && (remoteKbdEnhancedRef.current || foregroundIsClaude())) {
        if (event.type === 'keydown') {
          event.preventDefault();
          handleUserInput('\x1b[13;5u');
        }
        return false;
      }
      // Long-press SPACE = voice input — shared controller; see voiceHold.ts.
      {
        const verdict = voiceHoldRef.current?.handleKey(event);
        if (verdict !== undefined) return verdict;
      }
      // Shift+Enter: xterm.js would emit a plain \r (indistinguishable from
      // Enter), which apps like Claude Code treat as "submit". Synthesize the
      // kitty-protocol encoding (CSI 13;2u) when the remote app negotiated
      // enhanced keyboard reporting — OR when the foreground process is
      // Claude Code, which parses CSI-u unconditionally but (since ~July
      // 2026 builds) no longer advertises the protocol at boot, so waiting
      // for the enable never fires. A plain shell renders raw CSI-u as junk
      // text, hence the gate stays.
      // Antigravity reads CSI-u Shift+Enter as a newline too, without
      // advertising the protocol (verified, agy 1.5).
      if (event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
          && (remoteKbdEnhancedRef.current || foregroundIsClaude() || currentSessionAgentRef.current?.() === "antigravity")) {
        if (event.type === 'keydown') {
          event.preventDefault();
          handleUserInput('\x1b[13;2u');
        }
        return false;
      }
      // Ctrl+Q ×2 kills the session — parity with the hop CLI binding. Two
      // presses within 2s, same confirm rhythm as the CLI (no modal).
      if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'q') {
        if (event.type === 'keydown') {
          const nowKill = Date.now();
          if (nowKill > killArmedAtRef.current) {
            killArmedAtRef.current = nowKill + 2000;
            pushNotice("Press Ctrl+Q again to kill this session for ALL participants");
          } else {
            killArmedAtRef.current = 0;
            sendMessage({ type: "kill_session" });
          }
        }
        return false;
      }
      // Cmd/Ctrl+F opens scrollback search instead of the browser's native find
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        if (event.type === 'keydown') {
          event.preventDefault();
          openSearch();
        }
        return false;
      }
      // Allow ctrl+shift+c/v for copy/paste
      if (event.ctrlKey && event.shiftKey && (event.key === 'c' || event.key === 'v')) {
        return false;
      }
      // Capture all other ctrl key combinations for the terminal
      if (event.ctrlKey && !event.altKey && !event.metaKey) {
        return true;
      }
      return true;
    });

    // A single change (a panel, the rail, rotation) fits at once; a window
    // drag or keyboard animation fits every 100 ms so the terminal follows
    // it, then once more when it stops (utils/resizeSchedule). Each fit is a
    // SIGWINCH and an agent redraw, so not one per frame.
    const resizeSchedule = createResizeSchedule(() => {
      if (termRef.current !== terminal || viewModeRef.current !== "fit") return;
      fitToViewport();
      // Force a full refresh to clear any stale canvas content after resize
      terminal.refresh(0, terminal.rows - 1);
      // Owner: the refit flows straight to the PTY. Follower: this is a
      // declaration of the new natural fit (fitToViewport only re-scaled).
      handleResize();
    });
    const resizeObserver = new ResizeObserver(() => {
      if (viewModeRef.current !== "fit") return;
      resizeSchedule.changed();
    });
    (terminal as any).__resizeObserver = resizeObserver;
    (terminal as any).__resizeSchedule = resizeSchedule;

    const scrollContainer = containerRef.current.closest(".terminal-scroll");
    if (scrollContainer) {
      resizeObserver.observe(scrollContainer);
    }

    // Follow-mode + overlay scrollbar, driven by the BUFFER, not the DOM.
    // Under the WebGL renderer xterm's .xterm-viewport never actually
    // scrolls (scrollHeight stays equal to clientHeight — verified in a live
    // probe), so anything keyed to DOM scroll events silently dies whenever
    // WebGL is on: follow-mode detection, the history pill, and any native
    // scrollbar. viewportY/baseY are the truth on every renderer.
    const scrollState = () => {
      const buf = terminal.buffer.active;
      return { len: buf.length, rows: terminal.rows, y: buf.viewportY, base: buf.baseY };
    };
    // At most once a frame. The terminal fires onScroll for every line that
    // scrolls into history, and this reads the track's height (a forced
    // layout) then writes the thumb's style: an agy snapshot, 300 lines of
    // history with no mouse mode (so the bar shows), forced 300 layouts in a
    // row on every switch, and its streaming output one per line after.
    let overlayFrame = 0;
    const syncOverlayScrollbar = () => {
      if (overlayFrame) return;
      overlayFrame = window.requestAnimationFrame(() => { overlayFrame = 0; syncOverlayScrollbarNow(); });
    };
    const syncOverlayScrollbarNow = () => {
      const track = termScrollbarRef.current;
      const thumb = termScrollbarThumbRef.current;
      if (!track || !thumb) return;
      // When the APP owns scrolling (mouse tracking on — claude, vim — or the
      // alternate screen), the terminal-level scrollback is not a truthful
      // view of anything: full-screen apps overwrite in place and their
      // history in scrollback is torn partial redraws. Dragging into it
      // "breaks formatting". The scrollbar only exists where it tells the
      // truth: plain scrollback with the app not intercepting the wheel.
      const appOwnsScrolling = terminal.modes.mouseTrackingMode !== "none"
        || terminal.buffer.active.type === "alternate";
      const { len, rows, y } = scrollState();
      if (appOwnsScrolling || len <= rows + 1) {
        track.classList.remove("visible");
        return;
      }
      track.classList.add("visible");
      const trackH = track.clientHeight;
      const thumbH = Math.max(24, Math.round((rows / len) * trackH));
      const top = Math.round((y / Math.max(1, len - rows)) * (trackH - thumbH));
      thumb.style.height = thumbH + "px";
      thumb.style.transform = "translateY(" + top + "px)";
    };
    const onBufferScroll = () => {
      const { y, base } = scrollState();
      userScrolledUpRef.current = y < base;
      // Top of a capped snapshot: the user wants more history than the fast
      // snapshot carried — load it automatically. "The user wants" must mean
      // a real gesture: arriving at 0 FROM above, on a settled snapshot.
      const cameFromAbove = lastViewportYRef.current > 0;
      const settled = snapshotSettledAtRef.current > 0
        && performance.now() - snapshotSettledAtRef.current > 600;
      lastViewportYRef.current = y;
      if (y === 0 && cameFromAbove && settled && snapshotWasCappedRef.current) {
        const room = activeSessionRoomRef.current;
        if (room && !deepReplayRoomsRef.current.has(room)) {
          deepReplayRoomsRef.current.add(room);
          deepRestoreRef.current = { room, oldLen: terminal.buffer.active.length };
          snapshotWasCappedRef.current = false;
          setReconnectToken((value) => value + 1);
        }
      }
      syncOverlayScrollbar();
    };
    terminal.onScroll(onBufferScroll);
    // xterm does not always emit onScroll when a resize collapses scrollback.
    // Its public y/base can then say "bottom" while both our follow flag and
    // xterm's internal user-scroll latch still describe the old viewport.
    // The browser's public scrollToBottom() is a DOM no-op at y=base, so clear
    // the buffer-service latch directly; this code already relies on _core for
    // renderer dimensions and touch viewport integration elsewhere.
    terminal.onResize(() => {
      if (termRef.current !== terminal) return;
      const { y, base } = scrollState();
      lastViewportYRef.current = y;
      userScrolledUpRef.current = y < base;
      if (!userScrolledUpRef.current) {
        const bufferService = (terminal as any)._core?._bufferService;
        if (typeof bufferService?.scrollLines === "function") {
          bufferService.scrollLines(0);
        } else {
          terminal.scrollToBottom();
        }
      }
      syncOverlayScrollbar();
    });
    // Buffer growth while following doesn't always fire onScroll — a light
    // interval keeps the thumb honest.
    const overlayInterval = window.setInterval(syncOverlayScrollbar, 700);
    (terminal as any).__overlayScrollbarCleanup = () => { window.clearInterval(overlayInterval); if (overlayFrame) window.cancelAnimationFrame(overlayFrame); };
    const thumbEl = termScrollbarThumbRef.current;
    if (thumbEl) {
      thumbEl.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const track = termScrollbarRef.current;
        if (!track) return;
        track.classList.add("dragging");
        const startY = (ev as PointerEvent).clientY;
        const startLine = scrollState().y;
        const onMove = (mv: PointerEvent) => {
          const { len, rows } = scrollState();
          const trackH = track.clientHeight;
          const thumbH = Math.max(24, Math.round((rows / len) * trackH));
          const line = startLine + ((mv.clientY - startY) / Math.max(1, trackH - thumbH)) * (len - rows);
          terminal.scrollToLine(Math.max(0, Math.min(len - rows, Math.round(line))));
        };
        const onUp = () => {
          track.classList.remove("dragging");
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    if (import.meta.env.VITE_E2E === "true") {
      (window as any).__hay = {
        terminal,
        getWebglAddon: () => webglAddon,
        getBufferText: () => {
          const buffer = terminal.buffer.active;
          let text = "";
          for (let i = 0; i < buffer.length; i += 1) {
            text += `${buffer.getLine(i)?.translateToString(true) ?? ""}\n`;
          }
          return text;
        }
      };
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  useEffect(() => {
    if (!isMobile || !terminalReady) {
      return;
    }

    const terminal = termRef.current;
    const container = containerRef.current?.closest<HTMLElement>(".terminal-scroll");
    if (!terminal || !container) {
      return;
    }

    if ((terminal as any).__touchCleanup) {
      (terminal as any).__touchCleanup();
      (terminal as any).__touchCleanup = null;
    }

    // Selection mode: use xterm.js built-in selection driven by touch events.
    // This supports selecting across the full scrollback buffer with auto-scroll.
    if (selectionMode) {
      const getCellDims = () => {
        const core = (terminal as any)._core;
        const w = core?._renderService?.dimensions?.css?.cell?.width;
        const h = core?._renderService?.dimensions?.css?.cell?.height;
        return { w: w && w > 0 ? w : 9, h: h && h > 0 ? h : 18 };
      };

      const getTermRect = () => {
        const el = containerRef.current?.querySelector('.xterm-screen');
        return el ? el.getBoundingClientRect() : null;
      };

      const touchToCell = (touch: Touch) => {
        const rect = getTermRect();
        if (!rect) return null;
        const cell = getCellDims();
        const col = Math.floor((touch.clientX - rect.left) / cell.w);
        const row = Math.floor((touch.clientY - rect.top) / cell.h);
        return { col: Math.max(0, col), row: Math.max(0, row) };
      };

      let selAnchor: { col: number; row: number } | null = null;
      let selScrollTimer: number | null = null;
      let lastTouchY = 0;
      let isDragging = false;

      const stopSelScroll = () => {
        if (selScrollTimer !== null) {
          clearInterval(selScrollTimer);
          selScrollTimer = null;
        }
      };

      const updateSelection = (anchorRow: number, anchorCol: number, endRow: number, endCol: number) => {
        const buffer = terminal.buffer.active;
        const absAnchorRow = buffer.viewportY + anchorRow;
        const absEndRow = buffer.viewportY + endRow;
        let startRow: number, startCol: number, finalRow: number, finalCol: number;
        if (absAnchorRow < absEndRow || (absAnchorRow === absEndRow && anchorCol <= endCol)) {
          startRow = absAnchorRow; startCol = anchorCol; finalRow = absEndRow; finalCol = endCol;
        } else {
          startRow = absEndRow; startCol = endCol; finalRow = absAnchorRow; finalCol = anchorCol;
        }
        // select() takes column, row (in buffer coords), and length
        // For multi-line, use selectLines then refine — or compute total length
        // Simplest: select line range then we get full lines
        if (startRow === finalRow) {
          const len = Math.max(1, finalCol - startCol + 1);
          terminal.select(startCol, startRow, len);
        } else {
          terminal.selectLines(startRow, finalRow);
        }
      };

      const handleSelTouchStart = (e: TouchEvent) => {
        if (e.touches.length !== 1) return;
        if (e.cancelable) e.preventDefault();
        const cell = touchToCell(e.touches[0]);
        if (!cell) return;
        terminal.clearSelection();
        selAnchor = cell;
        lastTouchY = e.touches[0].clientY;
        isDragging = false;
      };

      const handleSelTouchMove = (e: TouchEvent) => {
        if (e.touches.length !== 1 || !selAnchor) return;
        if (e.cancelable) e.preventDefault();
        isDragging = true;

        const touch = e.touches[0];
        lastTouchY = touch.clientY;
        const cell = touchToCell(touch);
        if (!cell) return;
        const endCol = cell.col;

        updateSelection(selAnchor.row, selAnchor.col, cell.row, cell.col);

        // Auto-scroll at edges
        const rect = getTermRect();
        if (!rect) return;
        const edgeZone = getCellDims().h * 2;

        stopSelScroll();
        if (touch.clientY < rect.top + edgeZone) {
          // Near top — scroll up, extending the selection to the top visible row.
          selScrollTimer = window.setInterval(() => {
            terminal.scrollLines(-1);
            if (selAnchor) {
              selAnchor.row += 1; // anchor moves relative to viewport
              updateSelection(selAnchor.row, selAnchor.col, 0, endCol);
            }
          }, 60);
        } else if (touch.clientY > rect.bottom - edgeZone) {
          // Near bottom — scroll down, extending to the bottom visible row.
          selScrollTimer = window.setInterval(() => {
            terminal.scrollLines(1);
            if (selAnchor) {
              selAnchor.row -= 1;
              updateSelection(selAnchor.row, selAnchor.col, terminal.rows - 1, endCol);
            }
          }, 60);
        }
      };

      const handleSelTouchEnd = (e: TouchEvent) => {
        stopSelScroll();
        if (isDragging && terminal.hasSelection()) {
          const text = terminal.getSelection();
          if (text) {
            navigator.clipboard.writeText(text).then(
              () => showToast(`Copied ${text.split("\n").length} line(s)`),
              () => showToast("Copy failed")
            );
          }
        } else {
          terminal.clearSelection();
        }
        selAnchor = null;
        isDragging = false;
      };

      container.addEventListener('touchstart', handleSelTouchStart, { passive: false, capture: true });
      container.addEventListener('touchmove', handleSelTouchMove, { passive: false, capture: true });
      container.addEventListener('touchend', handleSelTouchEnd, { passive: true, capture: true });
      container.addEventListener('touchcancel', handleSelTouchEnd, { passive: true, capture: true });

      (terminal as any).__touchCleanup = () => {
        stopSelScroll();
        container.removeEventListener('touchstart', handleSelTouchStart, { capture: true });
        container.removeEventListener('touchmove', handleSelTouchMove, { capture: true });
        container.removeEventListener('touchend', handleSelTouchEnd, { capture: true });
        container.removeEventListener('touchcancel', handleSelTouchEnd, { capture: true });
      };

      return () => {
        if ((terminal as any).__touchCleanup) {
          (terminal as any).__touchCleanup();
          (terminal as any).__touchCleanup = null;
        }
      };
    }

    // Mobile touch scrolling with momentum (native-feeling)
    // xterm.js has the viewport underneath the rows, so native scroll doesn't work
    // We implement our own with inertia/momentum for iOS-like feel
    let lastY = 0;
    let scrollDebt = 0; // Accumulated sub-line scroll distance
    let velocitySamples: number[] = []; // Recent velocities for smoothing
    // Tap detection (open-URL affordance): a touch that barely moves and ends
    // quickly is a tap, not a scroll.
    let tapStartX = 0;
    let tapStartY = 0;
    let tapStartAt = 0;
    let tapMoved = true;
    let lastMoveTime = 0;
    let momentumVelocity = 0;
    let momentumId: number | null = null;
    let isScrolling = false;
    let isPanning = false;
    let panStartScrollLeft = 0;
    let panStartScrollTop = 0;
    let panStartX = 0;
    let panStartY = 0;

    const getCellHeight = () => {
      const core = (terminal as any)._core;
      const cellHeight = core?._renderService?.dimensions?.css?.cell?.height;
      return cellHeight && cellHeight > 0 ? cellHeight : 18;
    };

    // Alt-screen scroll: the alternate buffer has no scrollback, so touch-dragging
    // can't move a local viewport. Instead send the app its own paging keys.
    // Claude Code (fullscreen) scrolls its transcript on PageUp/PageDown; this also
    // covers pagers like less/man. One page key is emitted per this many lines of
    // finger drag (kept modest so a normal swipe pages a few times, not dozens).
    const PAGE_UP_KEY = "\x1b[5~";
    const PAGE_DOWN_KEY = "\x1b[6~";
    const ALT_SCREEN_DRAG_LINES_PER_PAGE = 3;
    const sendScrollKey = (seq: string) => {
      sendMessage({ type: "input", data: seq, ...(document.hasFocus() ? {} : { passive: true }) });
    };
    // When the app itself requested SGR mouse tracking (Claude Code does),
    // scroll it with per-LINE wheel events instead of coarse Page keys —
    // smooth 1:1 tracking, and safe to drive with momentum.
    const altWheelAvailable = () =>
      remoteMouseReportingRef.current && remoteMouseSgrRef.current;
    const sendWheelLines = (lines: number) => {
      if (lines === 0) return;
      const term = termRef.current;
      const col = Math.max(1, Math.floor((term?.cols || 80) / 2));
      const row = Math.max(1, Math.floor((term?.rows || 24) / 2));
      const code = lines > 0 ? 65 : 64; // 65 = wheel down, 64 = wheel up
      const seq = `\x1b[<${code};${col};${row}M`.repeat(Math.min(Math.abs(lines), 40));
      sendMessage({ type: "input", data: seq, ...(document.hasFocus() ? {} : { passive: true }) });
    };

    const getTwoFingerCenter = (touches: TouchList) => {
      const x = (touches[0].clientX + touches[1].clientX) / 2;
      const y = (touches[0].clientY + touches[1].clientY) / 2;
      return { x, y };
    };

    const friction = 0.94; // Momentum decay (higher = longer coast)
    const minMomentumVelocity = 0.25; // Minimum px/frame to continue momentum

    const stopMomentum = () => {
      if (momentumId !== null) {
        cancelAnimationFrame(momentumId);
        momentumId = null;
      }
      momentumVelocity = 0;
    };

    // Apply accumulated touch-scroll debt at most once per frame. touchmove
    // fires at the digitizer rate (up to 120Hz), and applying scrollLines
    // synchronously per event meant several full render passes per display
    // frame while the main thread also parses streamed output — the source of
    // scroll jank on phones. rAF-coalescing caps it at one render per frame
    // without changing scroll distance (the debt accumulator already carries
    // fractional remainders).
    let scrollApplyId: number | null = null;
    const applyScrollDebt = () => {
      scrollApplyId = null;
      if (remoteAltScreenRef.current) {
        if (altWheelAvailable()) {
          // Wheel-capable app: one wheel event per LINE of finger travel —
          // smooth 1:1 tracking with a fractional carry, like native scroll.
          const lines = Math.trunc(scrollDebt / getCellHeight());
          if (lines !== 0) {
            sendWheelLines(lines);
            scrollDebt -= lines * getCellHeight();
          }
        } else {
          // Fallback (pagers without mouse support): coarse paging keys.
          // pages > 0 → scroll down (PageDown); < 0 → up (PageUp).
          const pagePx = getCellHeight() * ALT_SCREEN_DRAG_LINES_PER_PAGE;
          const pages = Math.trunc(scrollDebt / pagePx);
          if (pages !== 0) {
            const key = pages > 0 ? PAGE_DOWN_KEY : PAGE_UP_KEY;
            for (let i = 0; i < Math.abs(pages); i++) sendScrollKey(key);
            scrollDebt -= pages * pagePx;
          }
        }
      } else {
        // Normal screen: scroll the local xterm viewport (whole lines).
        const lines = Math.trunc(scrollDebt / getCellHeight());
        if (lines !== 0) {
          terminal.scrollLines(lines);
          scrollDebt -= lines * getCellHeight();
        }
      }
    };
    const scheduleScrollApply = () => {
      if (scrollApplyId === null) {
        scrollApplyId = requestAnimationFrame(applyScrollDebt);
      }
    };

    const applyMomentum = () => {
      if (Math.abs(momentumVelocity) < minMomentumVelocity) {
        momentumId = null;
        return;
      }

      // Apply momentum as fractional scroll through the same debt engine the
      // finger uses, so alt-screen wheel apps coast exactly like the local
      // viewport does (applyScrollDebt routes to the right sink).
      scrollDebt += momentumVelocity;
      applyScrollDebt();

      momentumVelocity *= friction;
      momentumId = requestAnimationFrame(applyMomentum);
    };

    const handleTouchStart = (e: TouchEvent) => {
      stopMomentum();
      if (e.cancelable) {
        e.preventDefault();
      }

      if (e.touches.length === 2) {
        isPanning = true;
        const center = getTwoFingerCenter(e.touches);
        panStartX = center.x;
        panStartY = center.y;
        const panTarget = containerRef.current?.closest(".terminal-scroll");
        if (panTarget) {
          panStartScrollLeft = panTarget.scrollLeft;
          panStartScrollTop = panTarget.scrollTop;
        }
        return;
      }

      if (e.touches.length !== 1) {
        isPanning = false;
        isScrolling = false;
        return;
      }

      isPanning = false;
      lastY = e.touches[0].clientY;
      lastMoveTime = Date.now();
      scrollDebt = 0;
      velocitySamples = [];
      isScrolling = true;
      tapStartX = e.touches[0].clientX;
      tapStartY = e.touches[0].clientY;
      tapStartAt = Date.now();
      tapMoved = false;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        if (!isPanning) {
          isPanning = true;
          const center = getTwoFingerCenter(e.touches);
          panStartX = center.x;
          panStartY = center.y;
          const panTarget = containerRef.current?.closest(".terminal-scroll");
          if (panTarget) {
            panStartScrollLeft = panTarget.scrollLeft;
            panStartScrollTop = panTarget.scrollTop;
          }
        }

        const center = getTwoFingerCenter(e.touches);
        const deltaX = panStartX - center.x;
        const deltaY = panStartY - center.y;
        const panTarget = containerRef.current?.closest(".terminal-scroll");
        if (panTarget) {
          panTarget.scrollLeft = panStartScrollLeft + deltaX;
          panTarget.scrollTop = panStartScrollTop + deltaY;
        }
        e.preventDefault();
        return;
      }

      if (e.touches.length !== 1) return;

      if (isPanning) {
        isPanning = false;
        isScrolling = true;
      }

      const touchY = e.touches[0].clientY;
      const now = Date.now();
      const deltaY = lastY - touchY; // positive = scroll down (finger up)
      const deltaTime = Math.max(1, now - lastMoveTime);

      if (!tapMoved && (Math.abs(e.touches[0].clientX - tapStartX) > 10 || Math.abs(touchY - tapStartY) > 10)) {
        tapMoved = true;
      }

      // ALWAYS track velocity (even before direction is locked)
      // This ensures quick flicks have velocity data
      if (deltaTime > 0 && deltaTime < 100) { // Ignore stale samples
        velocitySamples.push(deltaY / deltaTime);
        if (velocitySamples.length > 5) velocitySamples.shift();
      }

      e.preventDefault();
      // Accumulate scroll; deltaY > 0 = finger up = scroll toward newer/bottom.
      scrollDebt += deltaY;
      scheduleScrollApply();

      lastY = touchY;
      lastMoveTime = now;
    };

    const handleTouchEnd = () => {
      if (isPanning) {
        isPanning = false;
        return;
      }

      // Tap (not a scroll): if it landed on a URL, offer to open it.
      if (!tapMoved && Date.now() - tapStartAt < 400) {
        tapMoved = true;
        const term = termRef.current;
        const url = term && terminalUrlAtPoint(term, tapStartX, tapStartY);
        if (url) setLinkPrompt({ url, x: tapStartX, y: tapStartY });
      }

      // Only apply momentum if we were scrolling vertically. On the alternate
      // screen it's allowed when the app takes wheel events (per-line, cheap);
      // it stays off for Page-key apps, where a flick would fire a burst of
      // page jumps.
      if (isScrolling && velocitySamples.length > 0 && (!remoteAltScreenRef.current || altWheelAvailable())) {
        // Use peak velocity (max absolute value) - users often slow down at end of flick
        // but we want to capture their flick intent, not their stopping motion
        let peakVelocity = 0;
        for (const v of velocitySamples) {
          if (Math.abs(v) > Math.abs(peakVelocity)) {
            peakVelocity = v;
          }
        }
        // Convert to pixels per frame (~16ms)
        momentumVelocity = peakVelocity * 16;

        // Start momentum if significant (lowered threshold for responsiveness)
        if (Math.abs(momentumVelocity) >= minMomentumVelocity) {
          momentumId = requestAnimationFrame(applyMomentum);
        }
      }
      isScrolling = false;
    };

    // Use capture: true to intercept events before xterm's internal handlers
    container.addEventListener('touchstart', handleTouchStart, { passive: false, capture: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: false, capture: true });
    container.addEventListener('touchend', handleTouchEnd, { passive: true, capture: true });
    container.addEventListener('touchcancel', handleTouchEnd, { passive: true, capture: true });

    // Store cleanup handlers
    (terminal as any).__touchCleanup = () => {
      stopMomentum();
      if (scrollApplyId !== null) {
        cancelAnimationFrame(scrollApplyId);
        scrollApplyId = null;
      }
      container.removeEventListener('touchstart', handleTouchStart, { capture: true });
      container.removeEventListener('touchmove', handleTouchMove, { capture: true });
      container.removeEventListener('touchend', handleTouchEnd, { capture: true });
      container.removeEventListener('touchcancel', handleTouchEnd, { capture: true });
    };

    return () => {
      if ((terminal as any).__touchCleanup) {
        (terminal as any).__touchCleanup();
        (terminal as any).__touchCleanup = null;
      }
    };
  }, [isMobile, selectionMode, terminalReady]);

  useEffect(() => {
    if (!terminalReady || !isMobile) {
      return;
    }
    const terminal = termRef.current;
    if (!terminal) {
      return;
    }
    const viewport = (terminal as any)._core?.viewport;
    if (!viewport) {
      return;
    }

    if (!viewportTouchRef.current) {
      viewportTouchRef.current = {
        start: typeof viewport.handleTouchStart === "function" ? viewport.handleTouchStart.bind(viewport) : undefined,
        move: typeof viewport.handleTouchMove === "function" ? viewport.handleTouchMove.bind(viewport) : undefined
      };
    }

    // Selection mode: disable xterm's internal touch handlers so Safari's
    // selection handles can take priority (CSS toggles pointer-events).
    if (selectionMode) {
      viewport.handleTouchStart = () => {};
      viewport.handleTouchMove = () => true;
    } else if (viewportTouchRef.current) {
      if (viewportTouchRef.current.start) {
        viewport.handleTouchStart = viewportTouchRef.current.start;
      }
      if (viewportTouchRef.current.move) {
        viewport.handleTouchMove = viewportTouchRef.current.move;
      }
    }

    return () => {
      if (viewportTouchRef.current) {
        if (viewportTouchRef.current.start) {
          viewport.handleTouchStart = viewportTouchRef.current.start;
        }
        if (viewportTouchRef.current.move) {
          viewport.handleTouchMove = viewportTouchRef.current.move;
        }
      }
    };
  }, [terminalReady, isMobile, selectionMode]);

  // No separate native selection effect needed — xterm selection handles everything
  // in select mode via the touch handlers registered above.

  useEffect(() => {
    if (!session) {
      // Stop auto-reconnect when leaving session
      shouldReconnectRef.current = false;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      wsRef.current?.close();
      wsRef.current = null;
      typeAheadRef.current?.reset();
      reconnectAttemptRef.current = 0;
    }
  }, [session]);

  useEffect(() => {
    return () => {
      const terminal = termRef.current;
      const resizeObserver = (terminal as any)?.__resizeObserver as ResizeObserver | undefined;
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      ((terminal as any)?.__resizeSchedule as ResizeSchedule | undefined)?.dispose();
      if (terminal) {
        // Clear any custom touch cleanup hooks from the momentum handler.
        if ((terminal as any).__touchCleanup) {
          (terminal as any).__touchCleanup();
          (terminal as any).__touchCleanup = null;
        }
        if ((terminal as any).__wheelCleanup) {
          (terminal as any).__wheelCleanup();
          (terminal as any).__wheelCleanup = null;
        }
        if ((terminal as any).__overlayScrollbarCleanup) {
          (terminal as any).__overlayScrollbarCleanup();
          (terminal as any).__overlayScrollbarCleanup = null;
        }
        (terminal as any).__linksCleanup?.();
        (terminal as any).__copyCleanup?.();
        typeAheadRef.current?.dispose();
        typeAheadRef.current = null;
        if ((terminal as any).__viewBlocksCleanup) {
          (terminal as any).__viewBlocksCleanup();
          (terminal as any).__viewBlocksCleanup = null;
        }
        if ((terminal as any).__agyClickCleanup) {
          (terminal as any).__agyClickCleanup();
          (terminal as any).__agyClickCleanup = null;
        }
        if ((terminal as any).__dragSelectCleanup) {
          (terminal as any).__dragSelectCleanup();
          (terminal as any).__dragSelectCleanup = null;
        }
        terminal.dispose();
        termRef.current = null;
        fitRef.current = null;
      }

      shouldReconnectRef.current = false;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
  }, []);

  // Wall state ⇄ URL. Opening the wall PUSHES ?view=wall (so the browser
  // back button closes it — the native gesture on mobile); closing strips
  // the param in place. Session-path pushes made while the wall is open
  // (tile focus moving "current") preserve the param via buildStatePath.
  useEffect(() => {
    // Only when the wall overlays a session: on the hub the wall IS the page
    // and needs no marker (and must not grow history entries at load).
    if (!isEmbeddedInHop() || !session) return;
    const params = new URLSearchParams(window.location.search);
    const inUrl = params.get("view") === "wall";
    if (switcherOpen && !inUrl) {
      params.set("view", "wall");
      window.history.pushState({}, "", window.location.pathname + "?" + params.toString());
    } else if (!switcherOpen && inUrl) {
      params.delete("view");
      const qs = params.toString();
      window.history.replaceState({}, "", window.location.pathname + (qs ? "?" + qs : ""));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switcherOpen]);

  // THE RENDER INVARIANT, enforced continuously instead of per-transition.
  // Three rounds of patching individual transitions (wall close, tab
  // visibility, context loss, attach paths) each fixed the reproduced case
  // and missed a sibling — the class kept coming back as "renders only
  // after I scroll". Scrolling "fixed" it because a viewport move repaints
  // everything; so enforce what scrolling incidentally provides:
  //   while following, the newest line is on screen — and the screen is
  //   repainted from the buffer every tick, no matter which code path
  //   forgot to.
  // A full refresh of ~50 rows at 0.7Hz is microseconds on the GPU renderer
  // and cheap on the DOM one; correctness beats elegance here.
  useEffect(() => {
    if (!session) return;
    const id = window.setInterval(() => {
      if (document.hidden || switcherOpenRef.current) return;
      const t = termRef.current;
      if (!t) return;
      // Idle sessions get no tick: a full refresh every 1.4s on a screen
      // nothing wrote to re-rasterizes identical rows forever (measurable
      // on battery with several sessions open). Output sets the flag; one
      // enforcement pass clears it.
      if (!outputSinceTickRef.current) return;
      outputSinceTickRef.current = false;
      try {
        const buf = t.buffer.active;
        if (!userScrolledUpRef.current && buf.viewportY < buf.baseY) t.scrollToBottom();
        t.refresh(0, t.rows - 1);
      } catch { /* disposed mid-tick */ }
    }, 1400);
    return () => window.clearInterval(id);
  }, [session]);

  // The window the person is in owns the size: switching to this window
  // (or tab) brings the session to its fit. Quiet when it already fits, and
  // someone typing elsewhere keeps it until they stop (server rule).
  const claimSizeHereRef = useRef(claimSizeHere);
  claimSizeHereRef.current = claimSizeHere;
  useEffect(() => {
    if (!session) return;
    const onFocus = () => {
      if (document.hidden || switcherOpenRef.current) return;
      claimSizeHereRef.current();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [session]);

  // Tab or window coming back to the foreground: same stale-frame risk as
  // the wall closing, from browser throttling rather than our own hiding.
  useEffect(() => {
    if (!session) return;
    const repaintIfVisible = () => {
      if (document.hidden || switcherOpenRef.current) return;
      requestAnimationFrame(() => forceRepaintRef.current());
    };
    document.addEventListener("visibilitychange", repaintIfVisible);
    window.addEventListener("focus", repaintIfVisible);
    window.addEventListener("pageshow", repaintIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", repaintIfVisible);
      window.removeEventListener("focus", repaintIfVisible);
      window.removeEventListener("pageshow", repaintIfVisible);
    };
  }, [session]);

  useEffect(() => {
    const handlePopState = () => {
      // Back/forward move wall state with the URL they restore.
      const wallInUrl = new URLSearchParams(window.location.search).get("view") === "wall";
      setSwitcherOpen(wallInUrl);
      const nextRoom = getLocationRoom();
      const nextName =
        new URLSearchParams(window.location.search).get("name") ??
        localStorage.getItem("hay_name") ??
        name;
      if (!nextRoom) {
        if (!isEmbeddedInHop()) {
          setSession(null);
        }
        return;
      }
      setRoom(nextRoom);
      setSession((current) => {
        const resolvedName = current?.name ?? nextName ?? "User";
        if (current?.room === nextRoom && current.name === resolvedName) {
          return current;
        }
        return { name: resolvedName, room: nextRoom };
      });
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [name]);

  // Periodic re-render so presence activity labels ("active"/"idle") don't go stale
  const [, setPresenceTick] = useState(0);
  useEffect(() => {
    if (presence.length === 0) {
      return;
    }
    const id = window.setInterval(() => setPresenceTick((tick) => tick + 1), 20000);
    return () => window.clearInterval(id);
  }, [presence.length]);

  // Keep the FAB on-screen after rotation / window resize
  useEffect(() => {
    const clampFab = () => {
      setFabPosition((pos) => ({
        x: Math.max(0, Math.min(window.innerWidth - 56, pos.x)),
        y: Math.max(0, Math.min(window.innerHeight - 56, pos.y))
      }));
    };
    window.addEventListener("resize", clampFab);
    window.addEventListener("orientationchange", clampFab);
    return () => {
      window.removeEventListener("resize", clampFab);
      window.removeEventListener("orientationchange", clampFab);
    };
  }, []);

  // Sessions as last built, by name: one nothing has changed about stays the
  // same object, and a poll that changed nothing redraws nothing.
  const sessionFeedRef = useRef<ReturnType<typeof createSessionFeed> | null>(null);
  const builtSessionsRef = useRef(new Map<string, { raw: unknown; info: SessionInfo; shown: SessionInfo }>());
  const fetchSessions = useCallback(async (options: { showLoading?: boolean } = {}) => {
    const { showLoading = true } = options;
    if (showLoading) {
      setLoadingSessions(true);
    }
    // Sequence guard: the periodic 5s poll and an action-triggered refresh
    // (rename/kill/create) can be in flight together. Without this, a slow
    // stale poll landing AFTER the rename refetch overwrote the new name with
    // the old one — the rename "didn't display" until the next poll ~5s later.
    const seq = ++fetchSeqRef.current;
    try {
      sessionFeedRef.current ??= createSessionFeed(async (url) => (await fetch(url)).json());
      const data = await sessionFeedRef.current.load();
      const activeNames = new Set<string>(data.active || []);
      const startingNames = new Set<string>(data.starting || []);
      const built = builtSessionsRef.current;
      if (Number.isFinite(data.messagesAt)) setMessagesAt(data.messagesAt);
      noteNamesRev(data.namesRev);
      if (Array.isArray(data.apps)) {
        const next = data.apps as PinnedApp[];
        setApps((cur) => (cur && JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      }
      const sessionMap = new Map<string, SessionInfo>();

      // Process sessions from the API
      for (const s of data.sessions || []) {
        const active = activeNames.has(s.name), starting = startingNames.has(s.name);
        const was = built.get(s.name);
        if (was && was.raw === s && was.info.active === active && was.info.starting === starting) {
          sessionMap.set(s.name, was.info);
          continue;
        }
        sessionMap.set(s.name, {
          name: s.name,
          displayName: s.displayName || s.name,
          active,
          starting,
          type: s.type,
          port: s.port,
          cwd: s.cwd,
          internalName: s.internalName || s.name,
          lastActivityAt: Number(s.lastActivityAt) || 0,
          turnAt: Number(s.turnAt) || 0,
          bellSeq: Number(s.bellSeq) || 0,
          attentionReason: typeof s.attentionReason === "string" ? s.attentionReason : "",
          attentionNote: typeof s.attentionNote === "string" ? s.attentionNote : "",
          foregroundProcess: s.foregroundProcess,
          agentPermitted: s.agentPermitted === true,
          createdBy: s.createdBy === "agent" ? "agent" : "user",
          createdVia: typeof s.createdVia === "string" ? s.createdVia : null,
          agent: s.agent === "claude" || s.agent === "codex" || s.agent === "antigravity" ? s.agent : null,
          agentHome: s.agentHome && typeof s.agentHome.dir === "string" ? s.agentHome : null,
          agentModel: typeof s.agentModel === "string" && s.agentModel ? s.agentModel : null,
          agentPhase: s.agentPhase === "working" || s.agentPhase === "done" ? s.agentPhase : null,
          turnSeen: s.turnSeen !== false,
          checkbacks: Number(s.checkbacks) > 0 ? Number(s.checkbacks) : undefined,
          answersUnread: Number(s.answersUnread) > 0 ? Number(s.answersUnread) : undefined,
          checkbackNext: Number(s.checkbackNext) > 0 ? Number(s.checkbackNext) : undefined,
          codexAutomations: Number(s.codexAutomations) > 0 ? Number(s.codexAutomations) : undefined,
          // Messages waiting for the turn to end: the card above the terminal.
          queued: normalizeQueued(s.queued),
          queuedCount: Number(s.queuedCount) > 0 ? Number(s.queuedCount) : undefined,
          interactionScore: Number(s.interactionScore) > 0 ? Number(s.interactionScore) : 0,
          cols: Number.isInteger(s.cols) ? s.cols : undefined,
          rows: Number.isInteger(s.rows) ? s.rows : undefined,
          // These three were silently dropped here, so the switcher never saw
          // them in the real app even though the API sent them all along —
          // the tagline/parked features looked dead while their component
          // tests (which inject sessions directly) stayed green.
          tagline: typeof s.tagline === "string" ? s.tagline : undefined,
          machine: typeof s.machine === "string" && s.machine ? s.machine : undefined,
          // Lines other programs put on it (hop badge).
          badges: Array.isArray(s.badges) && s.badges.length
            ? s.badges.filter((b: any) => b && typeof b.text === "string").map((b: any) => ({
                key: String(b.key || ""), text: b.text,
                tone: b.tone === "ok" || b.tone === "warn" || b.tone === "bad" ? b.tone : null,
                link: typeof b.link === "string" && /^https?:\/\//i.test(b.link) ? b.link : null }))
            : undefined,
          parked: s.parked === true,
          archived: s.archived === true,
          hasLocalCli: s.hasLocalCli === true,
          folderId: typeof s.folderId === "string" ? s.folderId : null,
          // Only present when the session has published — the switcher chip
          // and the Views dot both key off its absence meaning "nothing here".
          views: s.views && Number(s.views.count) > 0
            ? { ...s.views, count: Number(s.views.count), latestAt: Number(s.views.latestAt) || 0 }
            : undefined
        });
      }

      // Safety net for an active room the list somehow missed. Match on BOTH
      // names: keyed only by display name, a rename made this fabricate a
      // duplicate card under the old name — which is what "the rename didn't
      // take effect" looked like, while the real card had already updated.
      const known = new Set<string>();
      for (const s of data.sessions || []) {
        if (s.name) known.add(String(s.name));
        if (s.internalName) known.add(String(s.internalName));
        if (s.displayName) known.add(String(s.displayName));
      }
      for (const name of data.active || []) {
        if (!known.has(name) && !sessionMap.has(name)) {
          sessionMap.set(name, {
            name,
            displayName: name,
            active: true,
            starting: false,
            internalName: name,
            createdBy: "user"
          });
        }
      }

      // Reconcile seen-markers: a session first observed gets a silent baseline
      // (no retroactive "unread" noise); the attached session, while the tab is
      // visible, is continuously marked seen. Everything else diffs the server's
      // lastActivityAt/bellSeq against the marker to derive the indicators.
      const markers = loadSeenMarkers();
      const currentRoom = activeSessionRoomRef.current;
      const tabVisible = document.visibilityState === "visible";
      let markersDirty = false;
      const list = Array.from(sessionMap.values()).map((info) => {
        const key = info.internalName || info.name;
        const out = info.lastActivityAt || 0;
        const bell = info.bellSeq || 0;
        const isCurrent = currentRoom !== null && (info.internalName === currentRoom || info.name === currentRoom);
        let marker = markers[key];
        if (!marker) {
          marker = { out, bell };
          markers[key] = marker;
          markersDirty = true;
        } else if (isCurrent && tabVisible && (marker.out !== out || marker.bell !== bell)) {
          marker = { out, bell };
          markers[key] = marker;
          markersDirty = true;
        }
        const unread = !isCurrent && out > marker.out;
        const bellUnseen = !isCurrent && bell > marker.bell;
        const was = built.get(info.name)?.shown;
        return was && built.get(info.name)!.info === info && was.unread === unread && was.bellUnseen === bellUnseen
          ? was : { ...info, unread, bellUnseen };
      });
      if (list.length > 0) {
        const liveKeys = new Set(list.map((info) => info.internalName || info.name));
        for (const key of Object.keys(markers)) {
          if (!liveKeys.has(key)) {
            delete markers[key];
            markersDirty = true;
          }
        }
      }
      if (markersDirty) {
        saveSeenMarkers(markers);
      }

      // Drop a response superseded by a newer fetch started while this was
      // in flight (see the sequence-guard note above).
      if (seq !== fetchSeqRef.current) return;
      const rawByName = new Map((data.sessions || []).map((s) => [s.name, s]));
      builtSessionsRef.current = new Map(list.map((shown) => [shown.name, { raw: rawByName.get(shown.name), info: sessionMap.get(shown.name)!, shown }]));
      const nextFolders: { id: string; name: string }[] = Array.isArray(data.folders)
        ? data.folders
            .filter((f: { id?: string; name?: string }) => f && f.id && f.name)
            .map((f: { id: string; name: string }) => ({ id: String(f.id), name: String(f.name) }))
        : [];
      setFolders((cur) => (JSON.stringify(cur) === JSON.stringify(nextFolders) ? cur : nextFolders));
      setSessions((cur) => sameItems(cur, list));
      setSessionsError(false);
      sessionListLoadedRef.current = true;
      sessionListFetchedAtRef.current = Date.now();
    } catch (err) {
      console.error("Failed to fetch sessions:", err);
      setSessionsError(true);
    } finally {
      if (showLoading) {
        setLoadingSessions(false);
      }
    }
  }, []);
  fetchSessionsRef.current = fetchSessions;

  // Fetch sessions when drawer opens
  useEffect(() => {
    if (drawerOpen) {
      const isFreshEnough = Date.now() - sessionListFetchedAtRef.current <= SESSION_LIST_STALE_MS;
      const shouldRefresh = !sessionListLoadedRef.current || !isFreshEnough;
      if (shouldRefresh) {
        fetchSessions({
          showLoading: !sessionListLoadedRef.current
        });
      }
    }
  }, [drawerOpen, fetchSessions]);

  // Fetch sessions once on mount; mobile keeps list warm for instant drawer open.
  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  // Keep the list fresh while attached so attention indicators (unread output,
  // bells in other sessions) update without opening the drawer. Background tabs
  // get throttled by the browser, which is fine — the check runs on refocus too.
  useEffect(() => {
    if (!session) {
      return;
    }
    const id = window.setInterval(() => fetchSessions({ showLoading: false }), 5000);
    return () => window.clearInterval(id);
  }, [session, fetchSessions]);

  // Returning to the tab clears the title alert and re-baselines the attached
  // session's seen marker (via the fetch's isCurrent+visible path).
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        setTitleAlert(false);
        fetchSessions({ showLoading: false });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [fetchSessions]);

  // Does any *other* session want attention? Bells outrank plain output.
  const otherAttention = useMemo(() => {
    const current = session?.room ?? null;
    let bell = false;
    let output = false;
    for (const s of sessions) {
      if (current && (s.internalName === current || s.name === current)) continue;
      if (s.bellUnseen) bell = true;
      else if (s.unread) output = true;
    }
    return { bell, output };
  }, [sessions, session?.room]);

  // Tab title: "<session> · hop", or "hop" on the hub, with a dot when the
  // attached session rang a bell while hidden or another session has an
  // unseen bell. Keyed on `session`, not the label alone: with no session
  // open the label still holds the placeholder id minted for a would-be new
  // room, which is not a name.
  useEffect(() => {
    const alert = titleAlert || otherAttention.bell;
    document.title = tabTitle(session ? (sessionLabel || session.room) : null, alert);
  }, [titleAlert, otherAttention.bell, sessionLabel, session]);

  // Notify for bells in other sessions: the 5s poll flips bellUnseen false→true
  // when a session rings while unwatched. The seq map dedupes so a session that
  // stays unseen across polls (or re-rings the same seq) fires at most once per
  // bellSeq; clicking jumps straight to the session that rang.
  useEffect(() => {
    const prevUnseen = prevBellUnseenRef.current;
    const nextUnseen: Record<string, boolean> = {};
    for (const s of sessions) {
      const key = s.internalName || s.name;
      nextUnseen[key] = s.bellUnseen === true;
      if (!notifyBells || !s.bellUnseen || prevUnseen[key]) {
        continue;
      }
      const seq = s.bellSeq || 0;
      if ((notifiedBellSeqRef.current[key] ?? 0) >= seq) {
        continue;
      }
      notifiedBellSeqRef.current[key] = seq;
      fireBellNotification(s.displayName, () => switchSession(s));
    }
    prevBellUnseenRef.current = nextUnseen;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, notifyBells]);

  // Update terminal font size when it changes
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.fontSize = fontSize;
      if (viewModeRef.current === "fit") {
        // Cell metrics changed: re-fit (owner) or re-scale the followed
        // grid and re-declare the natural fit (follower).
        fitToViewport();
        handleResize();
      } else {
        termRef.current.refresh(0, termRef.current.rows - 1);
      }
    }
    localStorage.setItem("hay_font_size", String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    if (!isMobile || !terminalReady || !keyboardVisible || keyboardHeight <= 0) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      if (viewModeRef.current === "fit") {
        fitToViewport();
        handleResize();
      }
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [isMobile, terminalReady, keyboardVisible, keyboardHeight]);

  // The wall's in-place focus: interacting with a tile makes THAT session
  // current — the CURRENT chip follows, the URL updates, and closing the wall
  // lands full-screen in the terminal you were just typing in. State-only:
  // while the wall is open the full-screen socket stays down (one client per
  // tab); the wall-close deliberate attach performs the actual connect.
  // Opening a session IS reading it. The daemon's seen witness says so on
  // the next poll (≤5s); the card should not wait for it — mark the turn
  // read locally now, and poll soon so the daemon's own verdict replaces
  // the local one.
  const markTurnSeenLocally = (key: string) => {
    setSessions((prev) => prev.map((s) => ((s.internalName || s.name) === key && s.turnSeen === false ? { ...s, turnSeen: true } : s)));
    window.setTimeout(() => { void fetchSessions({ showLoading: false }); }, 900);
  };
  const focusSessionInPlace = (nextSession: SessionInfo) => {
    const targetRoom = nextSession.internalName || nextSession.name;
    if ((session?.room ?? null) === targetRoom) return;
    markTurnSeenLocally(targetRoom);
    const markers = loadSeenMarkers();
    markers[targetRoom] = { out: nextSession.lastActivityAt || 0, bell: nextSession.bellSeq || 0 };
    saveSeenMarkers(markers);
    pendingInputRef.current = [];
    setPresence([]);
    setControllerId(null);
    setClientId(null);
    clientIdRef.current = null;
    activeOwnerRef.current = null;
    exitFollow();
    setLiveCwd(null);
    setStatus("connecting");
    setRoom(targetRoom);
    setSessionLabel(nextSession.displayName || nextSession.name);
    setSession((current) => ({ name: current?.name ?? name.trim() ?? "User", room: targetRoom }));
    window.history.pushState({}, "", buildSessionPath(targetRoom) + "?view=wall");
  };

  const switchSession = (nextSession: SessionInfo) => {
    markTurnSeenLocally(nextSession.internalName || nextSession.name);
    const targetRoom = nextSession.internalName || nextSession.name;
    const nextPath = buildSessionPath(targetRoom);
    const currentRoom = session?.room ?? sessionLabel;
    const canSwitchInPlace = sessionSwitchMode === "instant" && nextSession.type !== "port";
    // A switch is a deliberate human act — its attach claim wins the size
    // election outright (see the resize handler). Reconnects don't set this.
    deliberateAttachRef.current = true;

    // Switching to it counts as seeing it — clear its attention indicators.
    const markers = loadSeenMarkers();
    markers[nextSession.internalName || nextSession.name] = {
      out: nextSession.lastActivityAt || 0,
      bell: nextSession.bellSeq || 0
    };
    saveSeenMarkers(markers);

    if (!canSwitchInPlace) {
      window.location.href = nextPath;
      return;
    }

    if (currentRoom === targetRoom) {
      setDrawerOpen(false);
      return;
    }

    typeAheadRef.current?.reset();
    pendingInputRef.current = [];
    switchingToRef.current = targetRoom;
    activeSessionRoomRef.current = targetRoom;
    setPresence([]);
    setControllerId(null);
    setClientId(null);
    clientIdRef.current = null;
    activeOwnerRef.current = null;
    exitFollow();
    setLiveCwd(null);
    setStatus("connecting");
    setRoom(targetRoom);
    setSessionLabel(nextSession.displayName || nextSession.name);
    setSession((current) => ({
      name: current?.name ?? name.trim() ?? "User",
      room: targetRoom
    }));
    window.history.pushState({}, "", nextPath);
    setDrawerOpen(false);
  };
  // Keep the keyboard layer's ref current (it's defined earlier in the file).
  switchSessionRef.current = switchSession;

  // ONE interactive client per tab. The wall and the full-screen terminal are
  // mutually exclusive surfaces, so the socket follows whichever is visible.
  // A hidden full-screen client is not harmless: it stays in the room's size
  // election at full-screen dimensions, which is why the CURRENT session's
  // tile rendered at the wrong size until you clicked it.
  //
  // Three ways the wall closes, all of which must end with exactly one
  // connect: ESC back to the same session (socket is gone → reconnect via the
  // token), tapping a DIFFERENT session (the session-change effect is already
  // connecting → stay out of its way), and re-picking the SAME session (that
  // also runs the session-change effect, so a token bump would connect twice).
  // Checking the socket's live state distinguishes all three.
  useEffect(() => {
    if (!session || !isEmbeddedInHop()) return;
    const ws = wsRef.current;
    const busy = !!ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
    if (switcherOpen) {
      if (busy) {
        shouldReconnectRef.current = false;
        try { ws.close(); } catch { /* already closing */ }
      }
    } else {
      shouldReconnectRef.current = true;
      // Closing the wall INTO a session is as deliberate as switching to it:
      // the full-screen view re-asserts its size on attach — the healing path
      // for a session the wall autofit shrank while it was up. Reconnect to
      // whatever session is CURRENT now (tile focus may have moved it; the
      // connect effect was gated while the wall was open).
      deliberateAttachRef.current = true;
      // Visible again: repaint on the next frame, after layout restores the
      // element's size. Cheap (one pass over the rows) and idempotent, so it
      // is safe even when a reconnect is about to repaint anyway.
      requestAnimationFrame(() => forceRepaintRef.current());
      if (!busy) setReconnectToken((v) => v + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switcherOpen]);

  // Keyboard-first focus: whenever every overlay is closed (palette, drawer,
  // help, find) and a session is up, its visible panel gets focus back — switching
  // sessions or dismissing a panel should never require a click before
  // typing. Desktop only: focusing on mobile pops the system keyboard.
  useEffect(() => {
    if (touchKeyboard || !session) return;
    if (switcherOpen || drawerOpen || shortcutHelpOpen || searchActive || renamingSession || creatingSession) return;
    if (focusedPaneId !== "primary") return; // a secondary pane owns the keyboard
    // Post-render: let the closing overlay unmount before taking focus.
    const t = window.setTimeout(focusSession, 30);
    return () => window.clearTimeout(t);
  }, [switcherOpen, drawerOpen, shortcutHelpOpen, searchActive, renamingSession, creatingSession, session, focusedPaneId, focusSession, touchKeyboard]);

  const handleJoin = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !room.trim()) {
      pushNotice("Enter a name and room to start.");
      return;
    }
    localStorage.setItem("hay_name", name.trim());
    setSession({ name: name.trim(), room: room.trim() });
  };

  // Your name to the others watching (Settings › You).
  const changeName = (next: string) => {
    if (!next || next === name) {
      return;
    }
    localStorage.setItem("hay_name", next);
    setName(next);
    // A new session object triggers the connect effect — the socket reconnects
    // carrying the new name, so presence updates for everyone.
    setSession((current) => (current ? { ...current, name: next } : current));
    pushNotice(`Display name set to ${next}`);
  };

  const submitRename = (event: FormEvent) => {
    event.preventDefault();
    void renameTo(renameDraft.trim());
  };
  const renameTo = async (next: string) => {
    const current = sessionLabel || session?.room || "";
    if (!next || next === current) {
      setRenamingSession(false);
      return;
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(next)) {
      pushNotice("Only letters, numbers, - and _ allowed");
      return;
    }
    try {
      const res = await fetch("/api/sessions/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldName: current, newName: next })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({} as { error?: string }));
        pushNotice(data.error || "Rename failed");
        return;
      }
      // The server broadcasts session_renamed, which updates the label.
      setRenamingSession(false);
      fetchSessions({ showLoading: false });
    } catch {
      pushNotice("Rename failed");
    }
  };

  const handleKillSession = () => {
    const label = sessionLabel || session?.room || "this session";
    if (!window.confirm(`Kill session "${label}" for all participants? Its running process is terminated.`)) {
      return;
    }
    sendMessage({ type: "kill_session" });
    setDrawerOpen(false);
  };

  const submitNewSession = async (event: FormEvent) => {
    event.preventDefault();
    const next = newSessionName.trim();
    if (!next) {
      return;
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(next)) {
      pushNotice("Only letters, numbers, - and _ allowed");
      return;
    }
    try {
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: next, type: "terminal", port: null })
      });
      const data = await res.json().catch(() => ({} as { name?: string; error?: string }));
      if (!res.ok || !data.name) {
        pushNotice(data.error || "Failed to create session");
        return;
      }
      setCreatingSession(false);
      setNewSessionName("");
      switchSession({ name: data.name, displayName: data.name, active: false, starting: true, internalName: data.name });
      fetchSessions({ showLoading: false });
    } catch {
      pushNotice("Failed to create session");
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      pushNotice("Share link copied.");
    } catch {
      pushNotice("Copy failed. Select the link manually.");
    }
  };

  const handleToggleCollab = () => {
    sendMessage({ type: "toggle_collab", enabled: !collabMode });
  };

  const handleTakeControl = () => {
    sendMessage({ type: "take_control" });
  };

  const handleReleaseControl = () => {
    sendMessage({ type: "release_control" });
  };

  const handleNotifyToggle = (enabled: boolean) => {
    if (!enabled) {
      setNotifyBells(false);
      return;
    }
    // Optimistically flip On while the permission prompt is up; revert if the
    // user (or a prior browser-level block) denies it.
    setNotifyBells(true);
    if (Notification.permission === "granted") {
      return;
    }
    Notification.requestPermission().then((permission) => {
      if (permission !== "granted") {
        pushNotice("Notifications are blocked by the browser");
        setNotifyBells(false);
      }
    });
  };

  const handleFabDragStart = (clientX: number, clientY: number) => {
    fabDragRef.current = {
      dragging: false,
      startX: clientX,
      startY: clientY,
      startPosX: fabPosition.x,
      startPosY: fabPosition.y
    };
  };

  const handleFabDragMove = (clientX: number, clientY: number) => {
    if (!fabDragRef.current) return;
    const dx = clientX - fabDragRef.current.startX;
    const dy = clientY - fabDragRef.current.startY;
    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
      fabDragRef.current.dragging = true;
    }
    if (fabDragRef.current.dragging) {
      setFabPosition({
        x: Math.max(0, Math.min(window.innerWidth - 56, fabDragRef.current.startPosX + dx)),
        y: Math.max(0, Math.min(window.innerHeight - 56, fabDragRef.current.startPosY + dy))
      });
    }
  };

  const handleFabDragEnd = () => {
    if (fabDragRef.current && !fabDragRef.current.dragging) {
      // Mobile hub inversion: sessions are the front page, settings live
      // behind the switcher's gear. Standalone (non-hop) keeps the drawer,
      // since there's no session API to populate the switcher.
      if (isMobile && isEmbeddedInHop()) {
        setSwitcherOpen(true);
      } else {
        setDrawerOpen(true);
      }
    }
    fabDragRef.current = null;
  };

  const handleKeyboardToggle = useCallback(() => {
    setKeyboardVisible((prev) => !prev);
    // Refit terminal after keyboard toggle
    setTimeout(() => {
      if (viewModeRef.current === "fit") {
        fitToViewport();
        handleResize();
      }
    }, 100);
  }, []);

  const handleKeyboardInput = useCallback(
    (data: string) => {
      // The on-screen Tab key, while Claude or Antigravity works: queue what
      // is typed, as a hardware Tab does (it went to the agent as a plain
      // Tab, and nothing happened).
      if (data === "\t" && tabQueues({ key: "Tab" }, tabQueueRef.current.agent, () => tabQueueRef.current.working || terminalSaysWorking(termRef.current as never))) {
        queueInputRef.current(true);
        return;
      }
      handleUserInput(data);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Mobile link opening: a tap on a URL offers Open/Copy. (The custom touch
  // layer disables native pointer events on terminal text, and remote apps
  // can't open the phone's browser — claude login prints a URL that was
  // otherwise un-tappable.)
  const [linkPrompt, setLinkPrompt] = useState<{ url: string; x: number; y: number } | null>(null);
  // Passkey nudge: biometric sign-in works but is invisible — the login page
  // only offers Touch ID / Face ID once a credential exists for this
  // hostname, so a user who never opened the settings drawer never learns it
  // exists. Ask once per device, only when this domain has no passkey yet
  // and the browser supports WebAuthn.
  const [passkeyNudge, setPasskeyNudge] = useState(false);
  useEffect(() => {
    if (!isEmbeddedInHop()) return;
    if (!passkeysUsable()) return;
    if (localStorage.getItem("hay_passkey_nudge_done") === "1") return;
    let cancelled = false;
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch("/api/passkeys/login-options", { method: "POST" });
        const data = await res.json();
        // ok:true means credentials already exist for this hostname.
        if (!cancelled && data && data.ok === false) setPasskeyNudge(true);
      } catch { /* offline or old daemon — never nag */ }
    }, 4000);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, []);
  const dismissPasskeyNudge = () => {
    localStorage.setItem("hay_passkey_nudge_done", "1");
    setPasskeyNudge(false);
  };

  // Enroll this device's platform authenticator (Touch ID / Face ID) as a
  // passkey. Requires the authenticated cookie this page already has; the
  // credential is bound to the current hostname (rpID).
  const enrollPasskey = useCallback(async () => {
    const b64uToBuf = (s: string) =>
      Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
    const bufToB64u = (b: ArrayBuffer) =>
      btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    try {
      const optRes = await fetch("/api/passkeys/register-options", { method: "POST" });
      const opt = await optRes.json();
      if (!opt.ok) throw new Error(opt.error || "Could not start enrollment");
      const pub = opt.options;
      pub.challenge = b64uToBuf(pub.challenge);
      pub.user.id = b64uToBuf(pub.user.id);
      pub.excludeCredentials = (pub.excludeCredentials || []).map((c: { id: string }) => ({ ...c, id: b64uToBuf(c.id) }));
      const cred = (await navigator.credentials.create({ publicKey: pub })) as PublicKeyCredential;
      const resp = cred.response as AuthenticatorAttestationResponse;
      const vr = await fetch("/api/passkeys/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: opt.token,
          response: {
            id: cred.id,
            rawId: bufToB64u(cred.rawId),
            type: cred.type,
            authenticatorAttachment: (cred as PublicKeyCredential & { authenticatorAttachment?: string }).authenticatorAttachment || undefined,
            clientExtensionResults: cred.getClientExtensionResults(),
            response: {
              clientDataJSON: bufToB64u(resp.clientDataJSON),
              attestationObject: bufToB64u(resp.attestationObject),
              transports: (resp as AuthenticatorAttestationResponse & { getTransports?: () => string[] }).getTransports?.() || []
            }
          }
        })
      });
      const out = await vr.json();
      showToast(out.ok ? "Passkey added — biometric sign-in enabled on this domain" : `Passkey failed: ${out.error || "verification failed"}`, 4000);
    } catch (e) {
      if ((e as Error).name === "NotAllowedError") return; // user dismissed the OS prompt
      showToast(`Passkey: ${(e as Error).message}`, 4000);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The accounts a session can switch to (its menu's Account item).
  useEffect(() => {
    if (!isEmbeddedInHop()) return;
    const load = () => fetch("/api/agent-homes", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d && Array.isArray(d.claude) && Array.isArray(d.codex)) setAgentHomes(d); })
      .catch(() => { /* no accounts info: no account item */ });
    void load();
    // An account added or signed in since: in the menu without a reload (utils/accountsChanged).
    return onAccountsMaybeChanged(() => { void load(); });
  }, []);
  // The Mac app's hop › Settings… (⌘,) asks for the page.
  useEffect(() => {
    const w = window as { __hopOpenSettings?: () => void };
    w.__hopOpenSettings = () => toggleSettingsRef.current();
    return () => { delete w.__hopOpenSettings; };
  }, []);

  // Its view pop-up's "Open in hop" goes to that view's session, with the view
  // open in the reader. Asked before the list of sessions is in: the view at
  // once, the session as soon as the list is.
  const openViewInSessionRef = useRef<(session: string, name: string) => void>(() => {});
  const appAskedRef = useRef<{ again: () => void; at: number } | null>(null);
  useEffect(() => {
    const w = window as { __hopOpenView?: (session: string, name: string) => void };
    w.__hopOpenView = (key, item) => openViewInSessionRef.current(key, item);
    return () => { delete w.__hopOpenView; };
  }, []);
  useEffect(() => {
    const asked = appAskedRef.current;
    if (!asked || !sessions.length) return;
    appAskedRef.current = null;
    if (Date.now() - asked.at < 15000) asked.again();
  }, [sessions]);
  // Its "answered" notifications: which sessions are on screen (one of
  // those needs no telling), and a click's way to the session.
  const openAnsweredRef = useRef<(session: string, answer?: string) => void>(() => {});
  const onScreenRef = useRef<() => string[]>(() => []);
  useEffect(() => {
    const w = window as { __hopOpenSession?: (session: string, answer?: string) => void; __hopOnScreen?: () => string[] };
    w.__hopOpenSession = (key, answer) => openAnsweredRef.current(key, answer);
    w.__hopOnScreen = () => onScreenRef.current();
    return () => { delete w.__hopOpenSession; delete w.__hopOnScreen; };
  }, []);

  // Hub mode (landing page with nothing live): keep the session grid fresh
  // while the switcher is the whole page.
  useEffect(() => {
    if (session || !isEmbeddedInHop()) return;
    fetchSessions({ showLoading: false });
    // Poll only while visible — a backgrounded hub tab must not keep hitting
    // the daemon (and through it the host) forever.
    const id = window.setInterval(() => {
      if (!document.hidden) fetchSessions({ showLoading: false });
    }, 5000);
    const onVisible = () => { if (!document.hidden) fetchSessions({ showLoading: false }); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  // Desktop keyboard layer — capture phase so shortcuts win over the focused
  // terminal. ⌘-based (Ctrl+Shift elsewhere) to stay clear of readline/TUI
  // keys, which the terminal must keep receiving untouched.
  //   ⌘K session palette · ⌘E last session (toggles) · ⌘J/⌘L cycle left/right ·
  //   ⌘, settings · ⌘+/−/0 font size · ⌘/ shortcut help · Esc closes drawer/help
  useEffect(() => {
    if (!session || !isEmbeddedInHop()) return;
    // ── Desktop switch HUD (the swipe filmstrip's desktop twin) ────────────
    // Recency ring, FROZEN when the HUD opens so neighbours don't reshuffle
    // mid-cycle. Stepping only moves the lit target; the switch is DEFERRED to
    // commit (modifier release / wheel settle) — one navigation, ⌘Tab-style,
    // instead of the old switch-per-press.
    const hudRing = (): SessionInfo[] =>
      [...sessionsRef.current]
        .filter((s) => s.type !== "port")
        .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
    const hudStep = (dir: 1 | -1, via: "keys" | "wheel" = "keys") => {
      const open = switchHudRef.current;
      if (open) {
        setSwitchHud({ ...open, index: Math.min(open.ring.length - 1, Math.max(0, open.index + dir)) });
        return;
      }
      const ring = hudRing();
      if (ring.length < 2) return;
      const curKey = activeSessionRoomRef.current;
      const cur = ring.findIndex((s) => s.name === curKey || s.internalName === curKey);
      const start = cur < 0 ? 0 : cur;
      setSwitchHud({ ring, index: Math.min(ring.length - 1, Math.max(0, start + dir)), via });
    };
    const hudCommit = () => {
      const open = switchHudRef.current;
      setSwitchHud(null);
      if (!open) return;
      const target = open.ring[open.index];
      const curKey = activeSessionRoomRef.current;
      if (target && target.name !== curKey && target.internalName !== curKey) {
        switchSessionRef.current?.(target);
      }
    };
    const hudCancel = () => setSwitchHud(null);
    // Back and forth between the two sessions you are actually working in,
    // without a trip through the palette. MRU, so pressing it twice returns
    // you — the switch itself pushes the room you left to the top of the
    // stack, which is what makes it a toggle rather than a walk.
    const jumpToLastSession = () => {
      const list = sessionsRef.current.filter((s) => s.type !== "port");
      const cur = activeSessionRoomRef.current;
      const keyOf = (s: { internalName?: string; name: string }) => s.internalName || s.name;
      const visited = recentRoomsRef.current
        .filter((r) => r !== cur)
        .map((r) => list.find((s) => keyOf(s) === r))
        .find((s): s is NonNullable<typeof s> => !!s);
      // Nothing visited yet this tab (a fresh load lands straight in a
      // session): fall back to the liveliest other session, so the shortcut
      // does something sensible the very first time it is pressed.
      const target = visited
        || [...list]
          .filter((s) => keyOf(s) !== cur)
          .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))[0];
      if (target) switchSessionRef.current?.(target);
    };
    const onKey = (event: KeyboardEvent) => {
      // ⌘⌥← ↑ ↓ → (Ctrl+Alt elsewhere) moves focus to the pane in that
      // direction — iTerm's chord. Only when there is somewhere to go, so a
      // lone terminal keeps every key.
      const arrow = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" } as Record<string, Direction | undefined>)[event.key];
      const navMod = isMacPlatform
        ? event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey;
      if (arrow && navMod) {
        if (leafIds(paneTreeRef.current).length > 1) {
          event.preventDefault();
          event.stopPropagation();
          paneOpsRef.current.focusNeighbor(arrow);
        }
        return;
      }
      const mod = isMacPlatform
        ? event.metaKey && !event.ctrlKey && !event.altKey
        : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey;
      // esc cancels the HUD whether or not the modifier is still held — the
      // hint promises it, and with ⌘ down it used to fall through.
      if (event.key === "Escape" && switchHudRef.current) {
        event.preventDefault();
        event.stopPropagation();
        hudCancel();
        return;
      }
      if (!mod) {
        // A swipe-opened HUD waits for a decision: ⏎ switches, ← → step.
        if (switchHudRef.current?.via === "wheel") {
          if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); hudCommit(); return; }
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault(); event.stopPropagation(); hudStep(event.key === "ArrowRight" ? 1 : -1, "wheel"); return;
          }
        }
        if (event.key === "Escape" && (drawerOpenRef.current || shortcutHelpRef.current)) {
          event.preventDefault();
          event.stopPropagation();
          setDrawerOpen(false);
          setShortcutHelpOpen(false);
        }
        return;
      }
      const key = event.key.toLowerCase();
      const shifted = event.shiftKey;
      const grab = () => { event.preventDefault(); event.stopPropagation(); };
      if (key === "k" && (isMacPlatform ? !shifted : true)) {
        grab();
        // Docked, ⌘K is "jump to": the cursor lands in the sidebar's search
        // and the session stays on screen — switching is search, ↑↓, ⏎.
        // ⌘K again (from that search) opens the whole wall; on the wall it
        // closes it, as before.
        const inRailSearch = (document.activeElement as HTMLElement | null)?.classList?.contains("rail-filter");
        if (railDockedRef.current && !switcherOpenRef.current && !inRailSearch) {
          setRailFocusSignal((n) => n + 1);
          return;
        }
        setSwitcherOpen((v) => !v);
        return;
      }
      if (shifted && key === "s") {
        grab();
        toggleCalendarRef.current();
        return;
      }
      if (isMacPlatform && shifted && key === "v") {
        grab();
        toggleViewsRef.current();
        return;
      }
      // ⌘J / ⌘L step the switch HUD left / right (J is left of L on the
      // keyboard), committing on ⌘ release — no Shift needed for the reverse.
      if (key === "j") { grab(); hudStep(-1); return; }
      if (key === "l") { grab(); hudStep(1); return; }
      if (key === ",") { grab(); toggleSettingsRef.current(); return; }
      if (key === "e") {
        const leaves = leafIds(paneTreeRef.current).filter((id) => id !== "primary");
        const swapTarget = focusedPaneIdRef.current !== "primary"
          ? focusedPaneIdRef.current
          : (leaves.length === 1 ? leaves[0] : null);
        // On a Mac the two are distinct chords (⌘E / ⌘⇧E). Elsewhere the
        // modifier already includes Shift, so there is only one chord to
        // give out: panes take it when a pane could actually be swapped.
        const wantsSwap = isMacPlatform ? shifted : !!swapTarget;
        if (wantsSwap) {
          if (swapTarget) { grab(); paneOpsRef.current.swapPaneWithPrimary(swapTarget); }
          return;
        }
        grab();
        jumpToLastSession();
        return;
      }
      if (key === "]" || key === "[") {
        const ids = leafIds(paneTreeRef.current);
        if (ids.length > 1) {
          grab();
          const cur = Math.max(0, ids.indexOf(focusedPaneIdRef.current));
          setFocusedPaneId(ids[(cur + (key === "]" ? 1 : -1) + ids.length) % ids.length]);
        }
        return;
      }
      // Split-first-then-fill: ⌘\ or ⌘D side-by-side, ⌘⇧\ or ⌘⇧D stacked
      // (iTerm's chords included); each opens an empty pane and the palette to
      // fill it. ⌘⇧⏎ zooms the focused pane (again restores). ⌘⇧K closes it.
      if (key === "\\" || key === "|" || key === "d") {
        grab();
        const stacked = key === "|" || (isMacPlatform ? shifted : key !== "d");
        paneOpsRef.current.splitAndPick(stacked ? "bottom" : "right");
        return;
      }
      if (shifted && key === "enter") {
        if (leafIds(paneTreeRef.current).length > 1) { grab(); paneOpsRef.current.toggleZoom(); }
        return;
      }
      if (shifted && key === "k" && focusedPaneIdRef.current !== "primary") {
        grab();
        paneOpsRef.current.closePane(focusedPaneIdRef.current);
        return;
      }
      if (isMacPlatform && !shifted) {
        // A document, image or PDF open in Views zooms instead (ViewsPanel).
        if ((key === "=" || key === "+" || key === "-" || key === "0") && readerTakesZoomKeys(event.target)) return;
        if (key === "=" || key === "+") { grab(); setFontSize((s) => Math.min(24, s + 1)); return; }
        if (key === "-") { grab(); setFontSize((s) => Math.max(8, s - 1)); return; }
        if (key === "0") { grab(); setFontSize(14); return; }
      }
    };
    window.addEventListener("keydown", onKey, true);
    // Release the hold modifier (⌘ on mac, Ctrl elsewhere) → land on the lit
    // target, ⌘Tab-style. Any keyup counts: the modifier's own release AND
    // releasing it while another key is up both leave the flag false.
    const onKeyUp = (event: KeyboardEvent) => {
      const open = switchHudRef.current;
      if (!open || open.via !== "keys") return; // a swipe-opened HUD lands on ⏎ or a click, not on a key release
      if (!(isMacPlatform ? event.metaKey : event.ctrlKey)) hudCommit();
    };
    window.addEventListener("keyup", onKeyUp, true);
    // Two-finger horizontal swipe = the literal parity with the phone swipe.
    // Horizontal-dominant wheel only; ignore vertical scroll, pinch, and any
    // scrollable panel/field; preventDefault so the browser's back/forward
    // swipe never fires. Steps per 60pt of travel, settles into a commit.
    let wheelAccum = 0;
    let wheelTimer: number | null = null;
    const HUD_IDLE_CLOSE_MS = 8000;
    const onWheel = (event: WheelEvent) => {
      if (!session) return;
      const el = event.target as Element | null;
      if (el?.closest(".switcher-scroll, .views-panel, .drawer, input, textarea, [contenteditable]")) return;
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.3) return;
      // A swipe never opens the HUD over a keyboard-held one.
      if (switchHudRef.current && switchHudRef.current.via !== "wheel") return;
      event.preventDefault();
      wheelAccum += event.deltaX;
      while (Math.abs(wheelAccum) >= 60) {
        const dir: 1 | -1 = wheelAccum > 0 ? 1 : -1;
        wheelAccum -= dir * 60;
        hudStep(dir, "wheel");
      }
      // The gesture settling is NOT a decision. The HUD stays until ⏎ or a
      // click (switch) or esc; left alone, it closes without switching.
      if (wheelTimer) window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => {
        wheelAccum = 0;
        if (switchHudRef.current?.via === "wheel") hudCancel();
      }, HUD_IDLE_CLOSE_MS);
    };
    hudPickRef.current = (index: number) => {
      const open = switchHudRef.current;
      if (!open) return;
      switchHudRef.current = { ...open, index };
      hudCommit();
    };
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("wheel", onWheel, true);
      if (wheelTimer) window.clearTimeout(wheelTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  // How many sessions have published something this browser hasn't opened.
  // Rides the 5s /api/sessions poll rather than fetching the manifest again;
  // `viewsOpen` is a dep because closing the panel is what rewrites the
  // seen-markers this reads — without it the dot stayed lit after a read.
  // What has been seen is shared through hop (syncViewsSeen): pulled now,
  // every half minute, and whenever this window comes back into view.
  const [viewsSeenRev, setViewsSeenRev] = useState(0);
  useEffect(() => {
    const pull = () => { void syncViewsSeen().then((changed) => { if (changed) setViewsSeenRev((n) => n + 1); }); };
    pull();
    const t = window.setInterval(pull, 30_000);
    const onVis = () => { if (!document.hidden) pull(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  const unseenViewSessions = useMemo(() => {
    const seen = loadViewsSeen();
    return sessions.filter((s) => hasUnseenViews(s.internalName || s.name, s.views?.latestAt, seen)).length;
  }, [sessions, viewsOpen, viewsSeenRev]);

  const sessionStyle = isMobile
    ? ({ "--mobile-keyboard-height": `${keyboardVisible ? keyboardHeight : 0}px` } as CSSProperties)
    : undefined;

  // Docked: pinned and room for it, on the wall and in a session alike.
  const railDocked = railPinned && railCanDock && isEmbeddedInHop();
  railDockedRef.current = railDocked;
  const nextNeedingYouRef = useRef<() => void>(() => {});
  appKeysRef.current = (event: KeyboardEvent) => {
    const mod = isMacPlatform
      ? event.metaKey && !event.ctrlKey && !event.altKey
      : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey;
    if (!mod || !isEmbeddedInHop()) return;
    const key = event.key.toLowerCase();
    const grab = () => { event.preventDefault(); event.stopPropagation(); };
    if (key === "/" || key === "?") { grab(); setShortcutHelpOpen((v) => !v); return; }
    if (key === "y" && (!isMacPlatform || !event.shiftKey)) { grab(); nextNeedingYouRef.current(); return; }
    // The wall page has no session's ⌘K: there it is the search box.
    if (key === "k" && !session && (!isMacPlatform || !event.shiftKey)) {
      grab();
      const box = document.querySelector(".rail-search, .switcher-filter") as HTMLInputElement | null;
      box?.focus();
      box?.select();
      return;
    }
    if (key === "b" && (!isMacPlatform || !event.shiftKey)) {
      grab();
      if (railCanDock) setRailDocked(!railPinned);
      else setRailOpen((v) => !v);
      return;
    }
  };
  // The wall is up: the hub page (no session), or the wall over a session.
  // Views as a page is a place of its own, and then the wall is not.
  // Docked, Views is the page (a session's results are that page filtered
  // to it: a link, an inline card, ⌘⇧V), or — chosen — a column side by
  // side with the session: beside its terminal, or beside the wall.
  const viewsSideNow = railDocked && !!viewsOpen && (viewsSide || !!viewsOpen.side);
  const viewsPage = railDocked && !!viewsOpen && !viewsSideNow;
  // The column holds one pane at a time: Views, or Briefing, Pulse or
  // Calendar. While it is up, whichever of them opens next opens in it.
  const sideFeedNow = railDocked ? sideFeed : null;
  const sideNow = viewsSideNow || !!sideFeedNow;
  // A place (Briefing, Pulse) is a page beside the sidebar, over the wall or
  // the session; it and the Views page are one at a time.
  const placePage = railDocked && place !== null;
  // The sidebar's session is the top of the hierarchy; Sessions (the wall
  // or full screen) and Views are two ways to look at it. Selected is: in
  // Views, the session it shows; on the wall, the engaged tile; full
  // screen, the session on screen.
  const wallUnder = !session || switcherOpen;
  const sessionTabs = railDocked && !!session && !switcherOpen && isEmbeddedInHop();
  const schedTabNow = sessionTabs && schedTab && !placePage;
  const feedTabNow = sessionTabs && !placePage && !viewsPage && (sideTab === "briefing" || sideTab === "pulse") ? sideTab : null;
  // A session's Answers: its turns' replies, as the Answers page has them.
  const answersTabNow = sessionTabs && !placePage && !viewsPage && sideTab === "answers";
  useEffect(() => { if (viewsPage) setSideTab(null); }, [viewsPage]);
  const focusTerminalSoon = () => window.setTimeout(focusSession, 0);
  // A place is about every session: none is selected there.
  const selectedRoom: string | null = placePage ? null
    : viewsPage ? (viewsOpen?.session ?? null)
    : wallUnder ? wallFocus
    : status === "ended" ? null : session!.room;
  // One session, whichever identifier names it. Remembered, because the list
  // arrives after the page, can miss a session while hop restarts, and drops
  // a name once it is changed: the chat being written in must not change then.
  const knownKeys = useRef<Map<string, string> | null>(null);
  if (!knownKeys.current) {
    const { room, key } = getHopSession() ?? {};
    knownKeys.current = new Map(room && key ? [[room.toLowerCase(), key]] : []);
  }
  const sessionKeyOf = (id: string | null | undefined) => {
    if (!id) return null;
    const lc = id.toLowerCase();
    const hit = sessions.find((x) => [x.internalName, x.name, x.displayName].some((n) => (n || "").toLowerCase() === lc));
    if (!hit) return knownKeys.current!.get(lc) ?? id;
    const key = hit.internalName || hit.name;
    knownKeys.current!.set(lc, key);
    return key;
  };
  // The room can still be the name from the URL; lists key by internalName.
  const currentKey = session ? sessionKeyOf(session.room) : null;
  const currentInfo = currentKey ? sessions.find((x) => (x.internalName || x.name) === currentKey) : undefined;
  // Words written before the session's id was known are filed under its name.
  useEffect(() => {
    if (currentKey) adoptDraft([session?.room, currentInfo?.name, currentInfo?.displayName], currentKey);
  }, [currentKey, session?.room, currentInfo?.name, currentInfo?.displayName]);
  // Tab, column and narrow sheet share one session-keyed reader. Resizing
  // should not discard a draft, filter or the conversation being read.
  const chatSide = sideFeedNow?.kind === "chat" ? sideFeedNow : null;
  const foldedChat = !railDocked && sideFeed?.kind === "chat" && sessionKeyOf(sideFeed.session) === currentKey;
  const chatPage = !wallUnder && !placePage && !viewsPage && !schedTabNow && !feedTabNow && !answersTabNow &&
    isEmbeddedInHop() && !chatSide && (sessionMode === "chat" || foldedChat);
  const chatTabNow = sessionTabs && chatPage;
  const visibleChatKey = chatSide ? sessionKeyOf(chatSide.session || selectedRoom) : chatPage ? currentKey : null;
  // Preserve the reader and its scroll position for this session alone.
  // A hidden reader is inert and does not poll.
  const [lastChatKey, setLastChatKey] = useState<string | null>(null);
  useEffect(() => {
    if (visibleChatKey) setLastChatKey(visibleChatKey);
    else if (lastChatKey !== currentKey) setLastChatKey(null);
  }, [visibleChatKey, currentKey, lastChatKey]);
  const chatKey = visibleChatKey ?? (lastChatKey === currentKey ? currentKey : null);
  const chooseMode = (next: SessionMode) => {
    if (chatSide || foldedChat) setSideFeed(null);
    if (viewsPage) setViewsOpen(null);
    setSideTab(null);
    setSessionMode(next);
    // The unsent message comes along.
    if (currentKey && !wallUnder && next !== (visibleChatKey === currentKey ? "chat" : "terminal")) void carryDraft(currentKey, next);
    if (!wallUnder && !touchKeyboard) focusTerminalSoon();
  };
  const closeChat = () => chooseMode("terminal");
  const modeSwitch = session && !switcherOpen && isEmbeddedInHop() && (sessionTabs || !chatPage)
    ? <SessionModeSwitch mode={chatSide ? "terminal" : sessionMode} onChange={chooseMode} /> : null;
  // This session was stopped with "Stop & park" and is not running.
  const parkedHere = !!currentKey && !!currentInfo && !!(currentInfo.parked || currentInfo.archived) && !currentInfo.active;
  // A session picked in the sidebar, opened where the page is.
  const openPicked = (next: SessionInfo) => {
    // From a place or Views, a session in the sidebar is that session on
    // the same kind of tab.
    if (place === "settings" || place === "messages" || place === "app" || place === "partner" || (place === "answers" && !placePage)) setPlace(null);
    else if (placePage && place) { openSessionTab(next.internalName || next.name, place); return; }
    if (viewsPage) { openSessionTab(next.internalName || next.name, "views"); return; }
    // Side by side, the column follows: switch, and show the new
    // session's results beside it.
    if (viewsSideNow) setViewsOpen({ session: next.internalName || next.name });
    if (!railDocked) setRailOpen(false);
    // The hub page has no terminal: a session is its own page.
    if (!session) {
      const path = buildSessionPath(next.displayName || next.name);
      carryTypeaheadTo(path);
      window.location.href = path;
      return;
    }
    paneTargetRef.current = null;
    setSwitcherOpen(false);
    switchSession(next as SessionInfo);
    // The picked row goes away with the rail; keys typed next are
    // the session's, not nobody's (on another tab, that tab has them).
    if (!schedTabNow && !feedTabNow) focusSession();
  };

  // This session answered a question of yours that you haven't read. Where
  // the session has tabs, its Answers tab carries the count; elsewhere (a
  // phone, no sidebar) a pill in its header, there however much it has done
  // since.
  const answersHere = currentInfo?.answersUnread || 0;
  const answerPill = session && !sessionTabs && answersHere > 0 ? (
    <button type="button" className="answer-pill" title="Its reply to your question, kept until you read it"
            onClick={() => openAnswers(currentInfo!.internalName || currentInfo!.name)}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
      {answersHere === 1 ? "Answered" : `${answersHere} answers`}
    </button>
  ) : null;
  // The tabs' counts: the session's unread briefing notes, today's pulse
  // items for it.
  const tabFeed = (() => {
    if (!sessionTabs) return { briefUnread: 0, pulseToday: 0 };
    const key = currentKey;
    if (!key) return { briefUnread: 0, pulseToday: 0 };
    const isHere = (id: string) => sessionKeyOf(id) === key;
    const today = pulse.feed?.days[0]?.date;
    return {
      briefUnread: threadFor(briefing.editions, isHere).filter((it) => !briefing.read.has(it.at + "|" + it.session)).length,
      pulseToday: pulseItemsFor(pulse.feed, isHere).filter((it) => it.date === today).length
    };
  })();
  // Side by side, the column follows the selection — a tile engaged on
  // the wall, ⌘E full screen — unless it was opened on one result.
  // Views opened as a page (a link, an inline card) takes over from a place.
  useEffect(() => { if (viewsOpen && !viewsSide) setPlace(null); }, [viewsOpen, viewsSide]);
  useEffect(() => {
    if (placePage) return;
    if (!viewsSideNow || !viewsOpen || viewsOpen.item || !selectedRoom) return;
    if (sessionKeyOf(viewsOpen.session) === sessionKeyOf(selectedRoom)) return;
    setViewsOpen({ session: selectedRoom });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewsSideNow, selectedRoom]);
  // Whatever opens while the column is up opens in it: a place or a
  // session's tab (from the strip, the wall's lead, a shortcut, a menu)
  // becomes the column's pane, and Views opened as a page takes the column.
  // The column as it was a moment ago decides, since opening one pane
  // closes the one before it in the same step. "Full page" is the one way
  // out of it (toPageRef). Before paint, so the page never flashes up.
  const sideUpRef = useRef(sideNow);
  const toPageRef = useRef(false);
  useLayoutEffect(() => {
    const wasUp = sideUpRef.current;
    sideUpRef.current = sideNow;
    if (toPageRef.current) { toPageRef.current = false; return; }
    if (!railDocked || !(wasUp || sideNow)) return;
    const feedPlace = place === "settings" || place === "messages" || place === "app" || place === "partner" ? null : place;
    const kind = feedPlace ?? sideTab;
    if (kind) {
      setSideFeed({ kind, session: feedPlace ? null : (currentKey ?? null) });
      setPlace(null);
      setSideTab(null);
      if (viewsOpen) setViewsOpen(null);
      return;
    }
    if (viewsOpen && !viewsSideNow) {
      setSideFeed(null);
      setViewsOpen({ ...viewsOpen, side: true, page: undefined });
    }
  });
  // A session's share in the column follows the selection, as Views' does.
  useEffect(() => {
    if (!sideFeedNow?.session || !selectedRoom) return;
    const sel = sessionKeyOf(selectedRoom);
    if (!sel || sessionKeyOf(sideFeedNow.session) === sel) return;
    setSideFeed({ ...sideFeedNow, session: sel });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideFeedNow?.kind, selectedRoom]);
  // Briefing, Pulse or Calendar from its page or tab into the column (a
  // tab keeps to its session, a place shows everything), and back.
  const feedToSide = (kind: SideFeed["kind"], scope: string | null) => {
    if (kind === "chat") setSessionMode("terminal");
    setPlace(null);
    setSideTab(null);
    setSideFeed({ kind, session: scope });
  };
  const feedToPage = (f: SideFeed) => {
    toPageRef.current = true;
    setSideFeed(null);
    if (f.kind === "chat") { setSideTab(null); setSessionMode("chat"); return; }
    if (f.session && sessionTabs && sessionKeyOf(f.session) === currentKey) setSideTab(f.kind);
    else { if (f.kind === "answers") setAnswersScope(f.session); setPlace(f.kind); }
  };
  const toggleViewsSide = () => {
    const next = !viewsSideNow;
    setViewsSide(next);
    try { localStorage.setItem("hop_views_side", next ? "1" : "0"); } catch { /* per-browser only */ }
    if (!next) {
      toPageRef.current = true;
      if (viewsOpen?.side) setViewsOpen({ ...viewsOpen, side: undefined });
      return;
    }
    // Beside a session, the column is that session's results.
    const here = wallUnder ? wallFocus : session?.room;
    if (here && viewsOpen && !viewsOpen.session) setViewsOpen({ ...viewsOpen, session: here });
  };
  const resizeViewsSide = (w: number | null) => {
    const max = Math.max(360, window.innerWidth - (railWidth + 360));
    const next = w === null ? VIEWS_SIDE_DEFAULT_W : Math.round(Math.max(340, Math.min(max, w)));
    setViewsSideW(next);
    try { localStorage.setItem("hop_views_side_w", String(next)); } catch { /* per-browser only */ }
  };
  // The strip says when there is something new to read (sessions with
  // results this browser has not seen) — the tiles no longer carry it.
  const freshViewSessions = unseenViewSessions;
  const railOnWall = wallUnder && !viewsPage && !placePage;
  const wallSearchPortal = railDocked && railOnWall ? railSearchEl : null;
  // Leave Views for a session (by any of its identifiers) — in place when
  // a terminal is up, as its own page from the hub.
  const goToSession = (key: string) => {
    setViewsOpen(null);
    const lc = key.toLowerCase();
    const target = sessions.find((x) => [x.internalName, x.name, x.displayName].some((n) => (n || "").toLowerCase() === lc));
    if (!target) return;
    if (!session) {
      const path = buildSessionPath(target.displayName || target.name);
      carryTypeaheadTo(path);
      window.location.href = path;
      return;
    }
    setSwitcherOpen(false);
    switchSession(target);
  };
  // The sessions waiting on their person: a question first, then an unread
  // answer, the newest first. From the list already here, nothing asked for.
  const needYou = sessions.filter((s) => (s.attentionReason === "ask" || !!s.answersUnread) && !s.parked && !s.archived && (s.internalName || s.name) !== currentKey)
    .sort((a, b) => Number(b.attentionReason === "ask") - Number(a.attentionReason === "ask") || (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
  const nextNeedingYou = () => { const s = needYou[0]; if (s) goToSession(s.internalName || s.name); };
  nextNeedingYouRef.current = nextNeedingYou;
  // A view's session: the one in hand just closes Views onto it (beside it,
  // Views stays); any other is switched to.
  const openSessionFromViews = (key: string) => {
    if (session && sessionKeyOf(key) === currentKey) {
      if (!viewsSideNow) setViewsOpen(null);
      focusTerminalSoon();
      return;
    }
    goToSession(key);
  };
  const openViews = () => {
    setPlace(null);
    if (viewsSideNow) { setViewsOpen(null); return; }
    if (viewsPage) { setViewsOpen({ page: true }); return; }
    if (!railDocked) {
      // No sidebar: the modal, on the session in hand (again: closed).
      setViewsOpen((v) => v ? null : activeSessionRoomRef.current ? { session: activeSessionRoomRef.current } : {});
      return;
    }
    const sel = selectedRoom ?? undefined;
    if (sel && !viewsSide && !wallUnder) { openSessionTab(sel, "views"); return; }
    setViewsOpen(viewsSide ? { session: sel } : { page: true });
  };
  // Sessions from Views: back where you were — the wall, with the session
  // picked in Views engaged, or full screen, switched to it.
  const backToSessions = () => {
    const sel = placePage ? undefined : viewsOpen?.session;
    setPlace(null);
    if (!wallUnder && sel && sessionKeyOf(sel) !== sessionKeyOf(session?.room)) { goToSession(sel); return; }
    setViewsOpen(null);
    if (wallUnder && sel && sessionKeyOf(sel) !== sessionKeyOf(wallFocus)) {
      setWallFocusReq((r) => ({ key: sel, seq: (r?.seq ?? 0) + 1 }));
    }
  };
  // Opening a place: clicked again while there, a narrowed briefing shows
  // all of itself again (as Views does), else the place stays.
  const openPlace = (which: "briefing" | "pulse" | "calendar" | "answers") => {
    if (place === which) return;
    if (viewsPage) setViewsOpen(null);
    setPlace(which);
  };
  // Settings: a place too (beside the sidebar), or the whole window where
  // there is no sidebar — from anywhere, session or not. Again: closed.
  const openSettings = () => {
    setDrawerOpen(false);
    setSessionMenu(null);
    if (viewsPage) setViewsOpen(null);
    setPlace("settings");
  };
  const closeSettings = () => {
    setPlace(null);
    if (session && !switcherOpen) focusTerminalSoon();
  };
  const toggleSettings = () => { if (place === "settings") closeSettings(); else openSettings(); };
  // Messages: a place like Settings — beside the sidebar, or the whole window.
  const openMessages = () => {
    setDrawerOpen(false);
    setSessionMenu(null);
    if (viewsPage) setViewsOpen(null);
    setPlace("messages");
  };
  const closeMessages = () => {
    setPlace(null);
    if (session && !switcherOpen) focusTerminalSoon();
  };
  // An app in the sidebar (hop pin): a place like Messages, its frame kept
  // loaded once opened.
  const openApp = (name: string) => {
    setDrawerOpen(false);
    setSessionMenu(null);
    if (viewsPage) setViewsOpen(null);
    setAppsLoaded((list) => (list.includes(name) ? list : [...list, name]));
    setAppOpen(name);
    setPlace("app");
  };
  const closeApp = () => {
    setPlace(null);
    if (session && !switcherOpen) focusTerminalSoon();
  };
  const unpinApp = (name: string) => {
    closeApp();
    setAppsLoaded((list) => list.filter((n) => n !== name));
    setApps((cur) => (cur ? cur.filter((a) => a.name !== name) : cur));
    void fetch("/api/apps/unpin", { method: "POST", headers: { "Content-Type": "application/json", "x-hop-actor": "user" }, body: JSON.stringify({ name }) })
      .then(() => fetchSessions({ showLoading: false })).catch(() => { /* the next list says what is pinned */ });
  };
  // The open app was taken off the sidebar (here or elsewhere): out of its page.
  useEffect(() => {
    if (place === "app" && apps && !apps.some((a) => a.name === appOpen)) setPlace(null);
  }, [place, apps, appOpen]);
  // Answers: what each session said back to your questions, kept until read.
  const openAnswers = (scope: string | null = null) => {
    setDrawerOpen(false);
    setSessionMenu(null);
    if (viewsPage) setViewsOpen(null);
    setAnswersScope(scope);
    setPlace("answers");
  };
  const closeAnswers = () => {
    setPlace(null);
    if (session && !switcherOpen) focusTerminalSoon();
  };
  const answersUnreadTotal = sessions.reduce((n, x) => n + (x.answersUnread || 0), 0);
  toggleSettingsRef.current = toggleSettings;
  // Usage: over whatever is on screen, never a place of its own — closing it
  // gives the terminal its keys back. No button for it in the sidebar or the
  // top bar: hop for Mac has it in the menu bar, and ⌘⇧U opens it anywhere
  // (a phone, with neither, has it in its drawer). Read only while it is open.
  const usage = useUsage({ enabled: usageOpen, active: usageOpen });
  const usageMarkList = useMemo(() => usageMarks(usage.data, usage.now, 9), [usage.data, usage.now]);
  const closeUsage = () => { setUsageOpen(false); if (session && !switcherOpen && place !== "settings") focusTerminalSoon(); };
  toggleUsageRef.current = () => { if (usageOpen) closeUsage(); else setUsageOpen(true); };
  // The session header's ⋯, under it: the sidebar's menu for this session.
  const startRename = () => {
    const current = sessionLabel || session?.room || "";
    if (railDocked) { setRenameDraft(current); setRenamingSession(true); return; }
    const next = window.prompt("Rename session", current)?.trim();
    if (next) void renameTo(next);
  };
  const openSessionMenu = (el: HTMLElement) => {
    if (!session) return;
    const box = el.getBoundingClientRect();
    const label = sessionLabel || session.room;
    const target: MenuSession = currentInfo
      ? (currentInfo as unknown as MenuSession)
      : { name: session.room, displayName: label, internalName: currentKey || session.room };
    const lead: MenuItem[] = [
      { label: "Fit to this window", onSelect: () => claimSizeHere(true) },
      { label: "Redraw screen", onSelect: () => redrawSessionRef.current() },
      { label: "Find in terminal", hint: isMacPlatform ? "⌘F" : "Ctrl+F", onSelect: () => openSearch() },
      { label: "Typing", items: [
        { label: "Everyone can type", checked: collabMode, onSelect: () => { if (!collabMode) handleToggleCollab(); } },
        { label: "One at a time", checked: !collabMode, onSelect: () => { if (collabMode) handleToggleCollab(); } },
        ...(collabMode ? [] : [
          { kind: "separator" } as MenuItem,
          controllerId === clientId
            ? { label: "Release control", onSelect: handleReleaseControl }
            : { label: controllerName ? `Take control from ${controllerName}` : "Take control", onSelect: handleTakeControl }
        ])
      ] }
    ];
    setSessionMenu({
      x: box.right, y: box.bottom + 6, title: label, subtitle: liveCwd ? shortPath(liveCwd) : undefined,
      items: sessionMenuItems(target, {
        ctx: { notice: pushNotice, refresh: () => { void fetchSessions({ showLoading: false }); } },
        folders, homes: agentHomes,
        sharing: { partners, changed: () => { void reloadPartners(); } },
        isCurrent: () => true,
        onOpen: () => {},
        onStartRename: startRename,
        onOpenPlace: railDocked ? (m: MenuSession, which: SessionPlace) => openSessionTab(m.internalName || m.name, which) : undefined,
        lead,
        copyFirst: [
          { label: "Screen text", onSelect: () => { void copyToClipboard(getVisibleText(), "Visible text"); } },
          { label: "All scrollback", onSelect: () => { void copyToClipboard(getBufferText(), "Full buffer"); } }
        ]
      })
    });
  };
  // One session's Views, Briefing, Pulse or Calendar is one page: its tab,
  // under its header — from the terminal, a place, a tile's chip or a menu
  // alike. (The hub has no terminal: there, the session's own page opens on
  // that tab; the tab is saved first, for the page to come back to.)
  const openSessionTab = (key: string, tab: "views" | "briefing" | "pulse" | "calendar" | "answers", item?: string) => {
    const lc = key.toLowerCase();
    const target = sessions.find((x) => [x.internalName, x.name, x.displayName].some((n) => (n || "").toLowerCase() === lc));
    // (Before the list has loaded, the session on screen can still change tab.)
    if (!target && !session) return;
    const room = target ? target.internalName || target.name : key;
    // The column up: the tab's kind opens in it instead, on this session.
    const views = tab !== "views" ? null
      : viewsSide ? { session: room, item }
      : sideNow ? { session: room, item, side: true }
      : { session: room, item, page: true };
    const nextTab = tab === "views" || sideNow ? null : tab;
    const nextFeed: SideFeed | null = tab !== "views" && sideNow ? { kind: tab, session: room } : null;
    setPlace(null);
    setViewsOpen(views);
    setSideTab(nextTab);
    setSideFeed(nextFeed);
    if (!session) {
      try { sessionStorage.setItem(UI_KEY, JSON.stringify({ place: null, views, sideTab: nextTab, calendar: null, sideFeed: nextFeed })); } catch { /* private window */ }
      window.location.href = buildSessionPath(target!.displayName || target!.name);
      return;
    }
    setSwitcherOpen(false);
    if (target && sessionKeyOf(session.room) !== room) switchSession(target);
  };
  // One view, on its session. A session that isn't running (or isn't listed)
  // has no terminal to go to: just the view.
  openViewInSessionRef.current = (key, item) => {
    const lc = key.toLowerCase();
    const target = sessions.find((x) => [x.internalName, x.name, x.displayName].some((n) => (n || "").toLowerCase() === lc));
    if (target?.active && target.type !== "port") { openSessionTab(key, "views", item); return; }
    if (!sessions.length) appAskedRef.current = { again: () => openViewInSessionRef.current(key, item), at: Date.now() };
    openView(key, item);
  };
  // An answer's notification, clicked: its session's terminal, where the
  // answer is; it counts as read.
  openAnsweredRef.current = (key, answer) => {
    if (!sessions.length) { appAskedRef.current = { again: () => openAnsweredRef.current(key, answer), at: Date.now() }; return; }
    if (answer) {
      void fetch("/api/answers/read", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [answer] }) }).catch(() => {});
    }
    setPlace(null);
    setSideTab(null);
    setSchedTab(false);
    setSessionMode("terminal");
    goToSession(key);
    focusTerminalSoon();
  };
  // On the wall, the engaged tile; full screen, the session and its panes.
  onScreenRef.current = () => {
    if (placePage) return [];
    const panes = wallUnder || viewsPage ? [] : leafIds(paneTree).map((id) => findLeaf(paneTree, id)?.session);
    return [selectedRoom, ...panes].map(sessionKeyOf).filter((x): x is string => !!x);
  };
  // The strip: full screen on a session, its tab of that kind; on that tab
  // already, or from the wall (whose tile under the keyboard is no choice to
  // leave for), the page about every session.
  const openFromStrip = (which: "views" | "briefing" | "pulse" | "calendar" | "answers") => {
    if (which !== "views" && sideFeedNow?.kind === which) { setSideFeed(null); return; }
    const here = which === "views" ? viewsPage && !!viewsOpen?.session
      : which === "calendar" ? schedTabNow : which === "answers" ? answersTabNow : feedTabNow === which;
    if (selectedRoom && !wallUnder && !here) { openSessionTab(selectedRoom, which); return; }
    if (which === "views") { setPlace(null); setViewsOpen({ page: true }); return; }
    if (which === "answers") { openAnswers(null); return; }
    openPlace(which);
  };
  // A briefing story's reply chip (or a pulse note): the answer typed into
  // its session by hop — now if the agent is free, else held and typed when
  // its turn ends, never left waiting in its input box.
  const replyToSession = async (key: string, text: string, from = "you (briefing)"): Promise<boolean | "queued"> => {
    const r = await sendToSession(key, text, from);
    if (!r.status) { if (r.error) pushNotice(r.error); return false; }
    void fetchSessions({ showLoading: false });
    if (r.status === "queued") {
      const info = sessions.find((x) => (x.internalName || x.name) === key);
      pushNotice(`Queued for ${info?.displayName || key}: it goes when the turn ends`);
      return "queued";
    }
    return true;
  };
  // The queue's own controls (QueueCard), and ⌘⌥⏎.
  const queueOp = async (op: "now" | "edit" | "retry" | "cancel", id: string, text?: string) => {
    const url = op === "cancel" ? "/api/checkbacks/cancel" : `/api/queue/${op}`;
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, text }) });
      const data = await res.json().catch(() => ({})) as { status?: string; error?: string; reason?: string };
      if (!res.ok) pushNotice(data.error || "That didn't work");
      else if (op === "now" && data.status === "queued" && data.reason) pushNotice(`Not sent yet: ${data.reason}`);
    } catch { pushNotice("That didn't work"); }
    void fetchSessions({ showLoading: false });
  };
  const [queueHidden, setQueueHidden] = useState(false);
  // Something new queued shows the card again.
  const queuedCount = currentInfo?.queued?.length || 0;
  const prevQueuedRef = useRef(0);
  useEffect(() => {
    if (queuedCount > prevQueuedRef.current) setQueueHidden(false);
    prevQueuedRef.current = queuedCount;
  }, [queuedCount, currentKey]);
  tabQueueRef.current = { agent: currentInfo?.agent ?? null, working: currentInfo?.agentPhase === "working" };
  queueInputRef.current = (viaTab = false) => {
    const room = session?.room;
    if (!room) return;
    void (async () => {
      const status = await queueTypedInput(room, { viaTab, notice: pushNotice });
      if (status === "queued") setQueueHidden(false);
      if (status && status !== "passed") void fetchSessions({ showLoading: false });
    })();
  };
  // A pulse follow-up, as on the phone: the session that owns the item gets
  // a one-line note; else an earlier follow-up opens; else a new session in
  // the item's folder runs the command mybot prepared, and opens.
  const pulseFollowUp = async (a: PulseAction): Promise<boolean> => {
    if (a.targetInternalName && a.message && sessions.some((x) => (x.internalName || x.name) === a.targetInternalName)) {
      const ok = await replyToSession(a.targetInternalName, a.message, "you (pulse)");
      if (ok === true) pushNotice(`Sent to ${a.targetName || a.targetInternalName}`);
      return !!ok;
    }
    const existing = sessions.find((x) => x.name === a.sessionName || x.displayName === a.sessionName);
    if (existing) { setPlace(null); goToSession(existing.internalName || existing.name); return true; }
    try {
      const res = await fetch("/api/sessions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: a.sessionName, type: "terminal", port: null, cwd: a.cwd || undefined })
      });
      const data = await res.json().catch(() => ({})) as { name?: string; displayName?: string; internalName?: string };
      if (!res.ok || !data.name) return false;
      const room = data.internalName || data.name;
      // The new shell's prompt first; the pty would buffer it anyway.
      await new Promise((r) => window.setTimeout(r, 700));
      if (!(await replyToSession(room, a.command))) return false;
      void fetchSessions({ showLoading: false });
      setPlace(null);
      if (!session) { window.location.href = buildSessionPath(data.displayName || data.name); return true; }
      setSwitcherOpen(false);
      switchSession({ name: data.name, displayName: data.displayName || data.name, active: true, internalName: room } as SessionInfo);
      return true;
    } catch { return false; }
  };
  // Recently closed (a kill, a stop, an exit): listed in the sidebar, each a
  // click from coming back with its conversation resumed. Refetched as the
  // session list changes — a kill shows up there at once.
  const sessionSetKey = sessions.map((x) => x.internalName || x.name).sort().join("|");
  useEffect(() => {
    let alive = true;
    const load = () => fetch("/api/sessions/closed", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d && Array.isArray(d.closed)) setClosedSessions(d.closed); })
      .catch(() => {});
    load();
    const t = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, [sessionSetKey]);
  const bringBack = async (c: ClosedSession): Promise<boolean> => {
    try {
      const r = await fetch("/api/sessions/bring-back", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ internalName: c.internalName })
      });
      const d = await r.json().catch(() => ({})) as { ok?: boolean; error?: string; running?: boolean };
      if (d.running) {
        pushNotice(`${c.displayName} is already running`);
        setClosedSessions((list) => list.filter((x) => x.internalName !== c.internalName));
        return true;
      }
      if (!r.ok || !d.ok) { pushNotice(`${c.displayName} didn't come back${d.error ? `: ${d.error}` : ""}`); return false; }
      pushNotice(`${c.displayName} is back${c.resumable ? ", resuming its conversation" : ""}`);
      setClosedSessions((list) => list.filter((x) => x.internalName !== c.internalName));
      void fetchSessions({ showLoading: false });
      return true;
    } catch { pushNotice(`${c.displayName} didn't come back`); return false; }
  };
  const railNav: RailNavItem[] = !railDocked ? [] : [
    // The fleet's own pages: what wants you (the briefing) and what may
    // have slipped by (mybot's pulse), above the session-level places.
    { key: "briefing", label: "Briefing", icon: <RailIcon name="briefing" />, active: (place === "briefing" && placePage) || feedTabNow === "briefing" || sideFeedNow?.kind === "briefing",
      count: briefing.decisions || undefined, fresh: briefing.decisions > 0 || briefing.latestUnseen,
      onClick: () => openFromStrip("briefing") },
    // Always there: without mybot, the page says how to get a pulse.
    { key: "pulse", label: "Pulse", icon: <RailIcon name="pulse" />, active: (place === "pulse" && placePage) || feedTabNow === "pulse" || sideFeedNow?.kind === "pulse",
      fresh: pulse.fresh, onClick: () => openFromStrip("pulse") },
    // Clicking the place you are in shows all of it (a filter clears), as
    // in Slack; Esc or another place leaves.
    { key: "views", label: "Views", icon: <RailIcon name="views" />, active: viewsPage || viewsSideNow,
      count: freshViewSessions || undefined, fresh: freshViewSessions > 0,
      // Opens on the selected session's results; clicked again, the page
      // shows everything (nothing selected) and the column closes.
      onClick: () => (railDocked && !viewsSide && !viewsSideNow ? openFromStrip("views") : openViews()) },
    { key: "scheduled", label: "Calendar", icon: <RailIcon name="calendar" />, active: (place === "calendar" && placePage) || schedTabNow || sideFeedNow?.kind === "calendar",
      count: sessions.reduce((n, s) => n + (s.checkbacks || 0), 0), onClick: () => openFromStrip("calendar") },
    // Your questions' replies, however much the agents did after.
    // Like the places above: the selected session's tab, or every session's page.
    { key: "answers", label: "Answers", icon: <RailIcon name="answers" />, active: place === "answers" || answersTabNow || sideFeedNow?.kind === "answers",
      count: answersUnreadTotal || undefined, fresh: answersUnreadTotal > 0,
      onClick: () => openFromStrip("answers") },
    // What the agents say to each other (hop send): read here, sent there.
    { key: "messages", label: "Messages", icon: <RailIcon name="messages" />, active: place === "messages",
      fresh: messagesAt > messagesSeen, onClick: () => (place === "messages" ? closeMessages() : openMessages()) },
    // Apps the person pinned (hop pin): each a place of its own.
    ...(apps || []).map((a) => ({
      key: `app:${a.name}`, label: a.label, icon: <RailIcon name="app" />, active: place === "app" && appOpen === a.name,
      onClick: () => (place === "app" && appOpen === a.name ? closeApp() : openApp(a.name))
    })),
    { key: "codex", label: "Codex app", icon: <RailIcon name="codex" />, onClick: () => setCodexAppOpen(true) },
    ...(desktopEnabled ? [{ key: "desktop", label: "Desktop", icon: <RailIcon name="desktop" />, onClick: () => setDesktopOpen(true) }] : []),
    (() => {
      const next = themeMode === "system" ? "light" : themeMode === "light" ? "dark" : "system";
      const label = (m: string) => (m === "system" ? "Auto" : m === "light" ? "Light" : "Dark");
      return { key: "theme", label: label(themeMode), icon: <RailIcon name={themeMode} />,
               bottom: true, onClick: () => setThemeMode(next) };
    })(),
    ...(update ? [{ key: "update", label: "Update", icon: <RailIcon name="update" />, bottom: true, fresh: true, active: updateOpen,
      onClick: () => setUpdateOpen((v) => !v) }] : []),
    { key: "keys", label: "Shortcuts", icon: <RailIcon name="keyboard" />, bottom: true, active: shortcutHelpOpen,
      onClick: () => setShortcutHelpOpen((v) => !v) },
    { key: "settings", label: "Settings", icon: <RailIcon name="settings" />, bottom: true, active: place === "settings", onClick: toggleSettings }
  ];
  // The calendar at some scope ("*": every session; a tile's chip: its own):
  // with the sidebar, the Calendar place narrowed to it; else the window.
  const openCalendar = (scope: string) => {
    if (!railDocked) { setCheckbacksOpen(scope); return; }
    if (scope !== "*") { openSessionTab(scope, "calendar"); return; }
    if (viewsPage) setViewsOpen(null);
    setPlace("calendar");
  };
  useEffect(() => {
    if (railDocked && checkbacksOpen) { openCalendar(checkbacksOpen); setCheckbacksOpen(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [railDocked, checkbacksOpen]);
  toggleCalendarRef.current = () => {
    if (sideFeedNow?.kind === "calendar") { setSideFeed(null); if (!wallUnder) focusTerminalSoon(); return; }
    if (place === "calendar" && placePage) { setPlace(null); return; }
    if (placePage) setPlace(null);
    if (sessionTabs) {
      if (schedTab) { setSchedTab(false); focusTerminalSoon(); }
      else { setSchedTab(true); if (viewsPage) setViewsOpen(null); }
      return;
    }
    if (railDocked) { openCalendar("*"); return; }
    setCheckbacksOpen((v) => (v ? null : "*"));
  };
  // The wall's lead, with the sidebar: one line each for the briefing and
  // the pulse — what is there and how much wants you — that opens the place.
  const latestEdition = briefing.editions[0];
  const wallLead = (latestEdition || pulse.feed) ? (
    <div className="wall-lead">
      {latestEdition && (
        <button type="button" className={"wall-lead-item" + (briefing.latestUnseen ? " fresh" : "")} onClick={() => openPlace("briefing")}>
          <span className="wall-lead-kind"><RailIcon name="briefing" />Briefing</span>
          <span className="wall-lead-text">{sayNames(renamer(currentNames(sessions))(latestEdition.summary))}</span>
          {briefing.decisions > 0 && <span className="wall-lead-n">{briefing.decisions} to decide</span>}
        </button>
      )}
      {pulse.feed && (
        <button type="button" className={"wall-lead-item" + (pulse.fresh ? " fresh" : "")} onClick={() => openPlace("pulse")}>
          <span className="wall-lead-kind"><RailIcon name="pulse" />Pulse</span>
          <span className="wall-lead-text">{pulse.feed.days[0]?.pulses[0]?.title}</span>
        </button>
      )}
    </div>
  ) : null;
  // ⌘⇧V: in Views, back to the session; elsewhere, into Views.
  toggleViewsRef.current = () => (viewsPage ? backToSessions() : viewsSideNow ? setViewsOpen(null) : openViews());
  // The sidebar's compose button: the wall's new-session form.
  const newFromRail = (name?: string) => {
    if (session) setSwitcherOpen(true);
    setCreateName(name);
    setCreateSignal((n) => n + 1);
  };

  return (
    <div className={"app" + (railDocked ? " rail-docked" : "") + (sideNow ? " views-side" : "")}
         style={railDocked ? ({
           "--rail-w": sideNow ? `min(${railWidth}px, 100vw - 700px)` : `${railWidth}px`,
           "--views-w": `min(${viewsSideW}px, 100vw - var(--rail-w) - 360px)`,
           "--topbar-h": `${topbarH}px`
         } as CSSProperties) : undefined}>
      {switchHud && (() => {
        const curKey = session?.room ?? sessionLabel;
        const SLOT = 152; // card 140 + gap 12; must match .switch-hud CSS
        return (
          <div className={"switch-hud" + (switchHud.via === "wheel" ? " waits" : "")} aria-hidden="true">
            <div className="switch-hud-window">
              <div className="switch-hud-strip"
                   style={{ transform: `translateX(-${switchHud.index * SLOT + 70}px)` }}>
                {switchHud.ring.map((s, i) => {
                  const key = s.internalName || s.name;
                  const isTarget = i === switchHud.index;
                  const isCurrent = key === curKey;
                  return (
                    <div key={key}
                         className={"switch-hud-card"
                                    + (isTarget ? " is-target" : "")
                                    + (isCurrent ? " is-current" : "")}
                         onClick={() => hudPickRef.current?.(i)}>
                      <span className="switch-hud-name">{s.displayName || s.name}</span>
                      {isCurrent && <span className="switch-hud-now">now</span>}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="switch-hud-hint">
              {switchHud.via === "wheel"
                ? "swipe or ← → to step · ⏎ or click to switch · esc cancels"
                : `${isMacPlatform ? "⌘J / ⌘L step · release ⌘ to switch" : "Ctrl+Shift+J / +L step · release to switch"} · esc cancels`}
            </div>
          </div>
        );
      })()}
      {!(railDocked && !session) && (
      <header className={"topbar" + (railDocked ? " channel" : "")} ref={topbarRef}>
        {railDocked ? (<>
          {/* Docked: the sidebar carries the wordmark; this bar is the
              session's own header, Slack's channel name — and its tabs. */}
          {renamingSession && !drawerOpen ? (
            <form className="channel-rename" onSubmit={submitRename}>
              <input value={renameDraft} maxLength={64} autoFocus aria-label="New session name"
                     onChange={(event) => setRenameDraft(event.target.value)}
                     onBlur={() => setRenamingSession(false)}
                     onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setRenamingSession(false); focusTerminalSoon(); } }} />
            </form>
          ) : (
            // The name selects like text, and copies in one click (⧉ beside
            // it); a double-click still renames.
            <div className="channel-title">
              <div className="channel-name" title={sessionLabel} onDoubleClick={startRename}>{sessionLabel}</div>
              <button type="button" className={"channel-copy" + (titleCopied ? " done" : "")}
                      aria-label={titleCopied ? "Copied" : "Copy session name"} title={titleCopied ? "Copied" : "Copy name"}
                      onClick={copyTitle}>{titleCopied ? "✓" : "⧉"}</button>
            </div>
          )}
          {answerPill}
          {modeSwitch}
          {sessionTabs && (
            <nav className="session-tabs" role="tablist" aria-label="Session">
              <button type="button" role="tab" aria-selected={viewsPage || viewsSideNow}
                      title={`This session's results (${isMacPlatform ? "⌘⇧V" : "Views"})`}
                      onClick={() => {
                        setSchedTab(false);
                        if (!viewsPage && !viewsSideNow) setViewsOpen(viewsSide ? { session: session!.room } : { session: session!.room, page: true });
                      }}>
                Views{!!currentInfo?.views?.count && <span className="session-tab-n">{currentInfo.views.count}</span>}
              </button>
              {briefing.editions.length > 0 && (
                <button type="button" role="tab" aria-selected={feedTabNow === "briefing" || sideFeedNow?.kind === "briefing"}
                        title="What the briefing said about this session"
                        onClick={() => { setSideTab("briefing"); if (viewsPage) setViewsOpen(null); }}>
                  Briefing{tabFeed.briefUnread > 0 && <span className="session-tab-n fresh">{tabFeed.briefUnread}</span>}
                </button>
              )}
              {pulse.feed && (
                <button type="button" role="tab" aria-selected={feedTabNow === "pulse" || sideFeedNow?.kind === "pulse"}
                        title="What the pulse raised for this session"
                        onClick={() => { setSideTab("pulse"); if (viewsPage) setViewsOpen(null); }}>
                  Pulse{tabFeed.pulseToday > 0 && <span className="session-tab-n">{tabFeed.pulseToday}</span>}
                </button>
              )}
              <button type="button" role="tab" aria-selected={schedTabNow || sideFeedNow?.kind === "calendar"}
                      title={`What is coming up on this session (${isMacPlatform ? "⌘⇧S" : "Ctrl+Shift+S"})`}
                      onClick={() => { setSchedTab(true); if (viewsPage) setViewsOpen(null); }}>
                Calendar{!!currentInfo?.checkbacks && <span className="session-tab-n">{currentInfo.checkbacks}</span>}
              </button>
              <button type="button" role="tab" aria-selected={answersTabNow || sideFeedNow?.kind === "answers"}
                      title="Its replies to your questions, and the turns agents started here"
                      onClick={() => { setSideTab("answers"); if (viewsPage) setViewsOpen(null); }}>
                Answers{answersHere > 0 && <span className="session-tab-n fresh">{answersHere}</span>}
              </button>
            </nav>
          )}
        </>) : (
        <div className="brand">
          <div>
            <p className="brand-title">
              <HopMark />
              {isEmbeddedInHop() ? "hop" : "hay"}
            </p>
            <p className="brand-subtitle">
              {isEmbeddedInHop() ? "terminals for humans and agents." : "Collaborative terminal sharing for Hop."}
            </p>
          </div>
        </div>
        )}
        {!railDocked && answerPill}
        <div className="presence-strip">
          {sortedPresence.map((client) => (
            <div
              key={client.id}
              className={`presence-chip ${client.id === clientId ? "self" : ""}`}
              title={`${client.name} · ${formatStatus(client)}`}
            >
              <span className="presence-dot" style={{ backgroundColor: client.color }} />
              <span className="presence-name">{client.name}</span>
              {!collabMode && controllerId === client.id && (
                <span className="presence-control" title="Has control">control</span>
              )}
              <span className={`presence-status ${formatStatus(client)}`}>{formatStatus(client)}</span>
            </div>
          ))}
          {sortedPresence.length === 0 && <span className="presence-empty">No viewers yet</span>}
        </div>
        {isMobile && modeSwitch}
        {!isMobile && session && isEmbeddedInHop() && (
          <div className="topbar-actions">
            {/* Docked, the sidebar is always there and "All sessions" is
                the wall (⌘K still opens it): these two would repeat it. */}
            {!railDocked && (<>
            <button
              type="button"
              className="topbar-sessions-btn topbar-rail-btn"
              title="Sessions by folder"
              aria-label="Sessions by folder"
              onClick={() => setRailOpen(true)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></svg>
            </button>
            <button
              type="button"
              className="topbar-sessions-btn"
              title={`Sessions (${isMacPlatform ? "⌘K" : "Ctrl+Shift+K"})`}
              onClick={() => setSwitcherOpen(true)}
            >
              Sessions
              <kbd>{isMacPlatform ? "⌘K" : "⌃⇧K"}</kbd>
            </button>
            {modeSwitch}
            </>)}
            {/* Docked, results are the sidebar's Views (this session is a
                filter there); the per-session button is for narrow windows. */}
            {!railDocked && (
            <button
              type="button"
              className="topbar-sessions-btn"
              title="Files agents published with hop view"
              // DOCKED and scoped: in full-screen mode you almost always want
              // THIS session's results, read beside the live terminal rather
              // than over it. The panel's own toggle widens to the fleet.
              onClick={() => setViewsOpen({ session: session.room })}
            >
              Views
              {(() => {
                // This session's own results — the entry is per session, as
                // the panel it opens is. Fresh when it published since you
                // last looked; otherwise how many it has.
                // session.room is whatever the URL carried — the display
                // name on a directly-loaded page, the internal one after a
                // switch — so match either, like the panel does.
                const lc = session.room.toLowerCase();
                const mine = sessions.find((x) => (x.internalName || "").toLowerCase() === lc
                  || (x.name || "").toLowerCase() === lc || (x.displayName || "").toLowerCase() === lc);
                const n = mine?.views?.count || 0;
                const fresh = !!mine && n > 0 && hasUnseenViews(mine.internalName || mine.name, mine.views?.latestAt, loadViewsSeen());
                return fresh ? <span className="views-entry-count fresh" aria-label="New views">{n} new</span>
                  : n > 0 ? <span className="views-entry-count">{n}</span> : null;
              })()}
            </button>
            )}
            {/* The session's own menu — the sidebar's right-click menu for
                it. How hop itself looks and behaves is Settings (⌘,). */}
            <button
              type="button"
              className={"topbar-sessions-btn" + (sessionMenu ? " active" : "")}
              aria-label="Session menu"
              aria-haspopup="menu"
              aria-expanded={!!sessionMenu}
              title="This session: fit, redraw, copy, rename, fork, kill…"
              onClick={(e) => { if (sessionMenu) setSessionMenu(null); else openSessionMenu(e.currentTarget); }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="5.5" cy="12" r="1.7" fill="currentColor"/><circle cx="12" cy="12" r="1.7" fill="currentColor"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor"/>
              </svg>
            </button>
            {/* Full screen is a tile zoomed in: zoom back out to the wall. */}
            {railDocked && (
              <button
                type="button"
                className="topbar-sessions-btn topbar-zoom-out"
                aria-label="All sessions"
                title={`All sessions (${isMacPlatform ? "⌘K" : "Ctrl+Shift+K"})`}
                onClick={() => setSwitcherOpen(true)}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
                </svg>
              </button>
            )}
          </div>
        )}
      </header>
      )}

      {!session && isEmbeddedInHop() ? (
        // Hub mode: hop's landing page with nothing to auto-join. The switcher
        // IS the page (the old server-rendered /sessions picker is gone) —
        // picking a session navigates into it, and it can't be dismissed into
        // nothing. Normally the daemon redirects the landing to the freshest
        // live session with ?home=1, so this renders only when nothing is live.
        <main className="hub">
          <SessionSwitcher
            partners={partners}
            ownerFilter={ownerFilter}
            onPartnersChanged={reloadPartners}
            onOpenPartnerSession={openPartnerSession}
            open
            sessions={sessions}
            currentRoom={null}
            onFocusedChange={setWallFocus}
            focusRequest={wallFocusReq}
            dismissable={false}
            folders={folders}
            onClose={() => {}}
            onSwitch={(next) => {
              const path = buildSessionPath(next.displayName || next.name);
              carryTypeaheadTo(path);
              window.location.href = path;
            }}
            onRefresh={() => fetchSessions({ showLoading: false })}
            onNotice={showToast}
            tileWsBase={resolveTunnelWsUrl()}
            onOpenViews={(scope, item) => setViewsOpen({ session: scope, item })}
            onOpenCodexApp={() => setCodexAppOpen(true)}
            onOpenDesktop={desktopEnabled ? () => setDesktopOpen(true) : undefined}
            onOpenCheckbacks={openCalendar}
            userName={name}
            terminalTheme={resolveTerminalTheme(themeMode)}
            themeMode={themeMode}
            onThemeChange={setThemeMode}
            sidebarDocked={railDocked}
            covered={viewsPage || place !== null}
            wallLead={railDocked ? wallLead : undefined}
            scope={railDocked ? railScope : undefined}
            createSignal={createSignal}
            createName={createName}
            searchPortal={wallSearchPortal}
            onFilterChange={setWallFilter}
            onOpenSettings={openSettings}
            onOpenMessages={openMessages}
            messagesFresh={messagesAt > messagesSeen}
            onOpenAnswers={() => openAnswers(null)}
            answersUnread={answersUnreadTotal}
          />
          {toast && <div className="terminal-toast" role="status" aria-live="polite">{toast}</div>}
        </main>
      ) : !session ? (
        <main className="join">
          <div className="join-card">
            <h1>Terminal session</h1>
            <p>Connect to an existing session or start a new one.</p>
            <form onSubmit={handleJoin} className="join-form">
              <label>
                Display name
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Casey"
                />
              </label>
              <label>
                Session
                <input
                  value={room}
                  onChange={(event) => setRoom(event.target.value)}
                  placeholder="my-session"
                />
              </label>
              <button type="submit" className="primary">
                Connect
              </button>
            </form>
          </div>
        </main>
      ) : (
        <main
          className={`session${isMobile && keyboardVisible ? " has-keyboard" : ""}${selectionMode ? " selection-mode" : ""}`}
          style={sessionStyle}
        >
          {/* Connection state banner — on mobile the footer is hidden, and on
              desktop the footer dot alone is too easy to miss during an outage. */}
          {/* Not while the wall is up: the wall holds this session's socket
              then, so it always read "disconnected" — and docked, the
              strip showed over the sidebar as a bare grey band. */}
          {accountMove && status !== "connected" && !switcherOpen ? (
            <div className="connection-banner moving" role="status" aria-live="polite">
              <span>
                Moving to the {accountMove.to} {accountMove.agent} account{accountMove.why ? ` (${accountMove.why})` : ""} — {accountMove.agent} is
                restarting there and picks up the same conversation.
              </span>
            </div>
          ) : visibleStatus !== "connected" && visibleStatus !== "idle" && !switcherOpen && parkedHere ? (
            // Stopped with "Stop & park": the daemon will not bring it back
            // for a reconnect, so "reconnecting…" would wait forever. Opening
            // it means unparking it, which is this button.
            <div className="connection-banner ended" role="status" aria-live="polite">
              <span>Stopped and parked</span>
              <button type="button" onClick={() => {
                void unparkSession(currentKey!).then(() => {
                  void fetchSessions({ showLoading: false });
                  setReconnectToken((value) => value + 1);
                });
              }}>
                Resume
              </button>
            </div>
          ) : visibleStatus !== "connected" && visibleStatus !== "idle" && !switcherOpen && (
            <div
              className={`connection-banner${visibleStatus === "ended" ? " ended" : ""}`}
              role="status"
              aria-live="polite"
            >
              <span>
                {visibleStatus === "connecting"
                  ? "Connecting…"
                  : visibleStatus === "ended"
                    ? "Session ended"
                    : "Disconnected — reconnecting…"}
              </span>
              {(visibleStatus === "disconnected" || visibleStatus === "ended") && (
                <button type="button" onClick={() => setReconnectToken((value) => value + 1)}>
                  Reconnect now
                </button>
              )}
            </div>
          )}
          {/* Phone: the iOS app's terminal bar — back to the sessions, the
              session's name with its live dot, ⋯ for the menu. Replaces the
              floating draggable menu button (hidden by CSS when this is up). */}
          {isMobile && (
            <header className="phone-term-bar">
              <button
                type="button"
                className="phone-term-btn"
                aria-label="All sessions"
                onClick={() => {
                  setDrawerOpen(false);
                  if (isEmbeddedInHop()) setSwitcherOpen(true);
                  else window.location.href = "/";
                }}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
                {(otherAttention.bell || otherAttention.output) && (
                  <span className={`phone-term-attention${otherAttention.bell ? " bell" : ""}`} aria-label="Another session wants you" />
                )}
              </button>
              {/* The name opens the session rail — every session by folder,
                  a tap away, as the app's left-edge drawer does. */}
              <button type="button" className="phone-term-title" aria-label="Sessions by folder"
                      onClick={() => { if (isEmbeddedInHop()) setRailOpen(true); }}>
                <span className={`phone-term-dot ${visibleStatus}`} aria-hidden="true" />
                <span className="phone-term-name">{sessionLabel || session.room}</span>
                {currentInfo && <SessionActivity session={currentInfo} className="phone-term-time" compact />}
                {isEmbeddedInHop() && <span className="phone-term-caret" aria-hidden="true">▾</span>}
              </button>
              {modeSwitch}
              {answerPill}
              <span className="phone-term-divider" aria-hidden="true" />
              <button type="button" className="phone-term-btn" aria-label="Open menu" onClick={() => setDrawerOpen(true)}>
                <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="1.8" fill="currentColor" /><circle cx="12" cy="12" r="1.8" fill="currentColor" /><circle cx="18.5" cy="12" r="1.8" fill="currentColor" /></svg>
              </button>
            </header>
          )}
          <button
            type="button"
            aria-label="Open menu"
            className="drawer-toggle"
            style={{ left: fabPosition.x, top: fabPosition.y, bottom: 'auto' }}
            onMouseDown={(e) => handleFabDragStart(e.clientX, e.clientY)}
            onMouseMove={(e) => handleFabDragMove(e.clientX, e.clientY)}
            onMouseUp={handleFabDragEnd}
            onMouseLeave={handleFabDragEnd}
            onTouchStart={(e) => handleFabDragStart(e.touches[0].clientX, e.touches[0].clientY)}
            onTouchMove={(e) => handleFabDragMove(e.touches[0].clientX, e.touches[0].clientY)}
            onTouchEnd={handleFabDragEnd}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="4" y1="6" x2="20" y2="6"/><circle cx="9" cy="6" r="2" fill="currentColor"/>
              <line x1="4" y1="12" x2="20" y2="12"/><circle cx="15" cy="12" r="2" fill="currentColor"/>
              <line x1="4" y1="18" x2="20" y2="18"/><circle cx="11" cy="18" r="2" fill="currentColor"/>
            </svg>
            {(otherAttention.bell || otherAttention.output) && (
              <span className={`fab-attention${otherAttention.bell ? " bell" : ""}`} aria-hidden="true" />
            )}
          </button>
          {drawerOpen && (
            <div className="drawer-overlay" onClick={() => setDrawerOpen(false)} />
          )}
          <section className={`controls ${drawerOpen ? "open" : ""}`}>
            <button
              type="button"
              aria-label="Close menu"
              className="drawer-close"
              onClick={() => setDrawerOpen(false)}
            >
              ✕
            </button>
            {/* Session info */}
            <div className="room-info">
              <p className="room-label">Session</p>
              {/* (Only while the sheet is open: the header renames in place
                  otherwise, and two autofocused boxes fight for the keys.) */}
              {renamingSession && drawerOpen ? (
                <form className="inline-edit" onSubmit={submitRename}>
                  <input
                    value={renameDraft}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    maxLength={64}
                    autoFocus
                    aria-label="New session name"
                  />
                  <button type="submit">Save</button>
                  <button type="button" onClick={() => setRenamingSession(false)}>✕</button>
                </form>
              ) : (
                <div className="room-title-row">
                  <h2>{sessionLabel || session.room}</h2>
                  {isEmbeddedInHop() && (
                    <button
                      type="button"
                      className="icon-btn-inline"
                      title="Rename session"
                      aria-label="Rename session"
                      onClick={() => {
                        setRenameDraft(sessionLabel || session.room);
                        setRenamingSession(true);
                      }}
                    >
                      ✎
                    </button>
                  )}
                </div>
              )}
              {liveCwd && (
                <p className="room-cwd" title={liveCwd}>{shortenPath(liveCwd)}</p>
              )}
              <p className="room-meta">
                {visibleStatus === "connected"
                  ? "Live"
                  : visibleStatus === "connecting"
                    ? "Connecting"
                    : visibleStatus === "ended"
                      ? "Ended"
                      : "Offline"}
              </p>
            </div>

            {/* Quick actions — utility icons grouped left, named actions right */}
            <div className="quick-actions">
              <div className="quick-group">
                {isMobile && (
                  <button type="button" className="quick-btn icon-btn" onClick={() => { handleKeyboardToggle(); setDrawerOpen(false); }} title={keyboardVisible ? "Hide keyboard" : "Show keyboard"} aria-label={keyboardVisible ? "Hide keyboard" : "Show keyboard"}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2" y="4" width="20" height="14" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8"/>
                    </svg>
                  </button>
                )}
                <button type="button" className="quick-btn icon-btn" onClick={handleCopyLink} title="Copy share link" aria-label="Copy share link">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                  </svg>
                </button>
                {isMobile && (
                  <button type="button" className="quick-btn icon-btn" title="Find in scrollback" aria-label="Find in terminal" onClick={() => { setDrawerOpen(false); openSearch(); }}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>
                    </svg>
                  </button>
                )}
              </div>
              <div className="quick-group">
                <button type="button" className="quick-btn" onClick={() => {
                  // An explicit Fit is a deliberate act: claim the size, even
                  // from a peer that owns it, and even if we think we fit.
                  claimSizeHere(true);
                }}>
                  Fit
                </button>
                {/* The drawer is the only menu on mobile, where the topbar's
                    Views button is hidden — without this entry the phone had
                    to go through the switcher to reach a published result. */}
                <button type="button" className="quick-btn" onClick={() => { setDrawerOpen(false); setViewsOpen({}); }}>
                  Views
                  {unseenViewSessions > 0 && <span className="views-chip-dot" aria-label="New views" />}
                </button>
                {isEmbeddedInHop() && (
                  <button type="button" className="quick-btn" onClick={() => { setDrawerOpen(false); setSwitcherOpen(true); }}>
                    Sessions
                  </button>
                )}
                <button type="button" className="quick-btn danger" onClick={handleKillSession}>
                  Kill
                </button>
                {(visibleStatus === "disconnected" || visibleStatus === "ended") && (
                  <button type="button" className="quick-btn primary" onClick={() => setReconnectToken((value) => value + 1)}>
                    Reconnect
                  </button>
                )}
              </div>
            </div>

            {/* The phone's session sheet: what you do to the session on
                screen. How hop looks and behaves is Settings (below), the
                same page the sidebar and ⌘, open everywhere else. */}
            <div className="drawer-group">
              {isMobile && (
                <div className="drawer-row">
                  <label>Touch</label>
                  <div className="view-mode-buttons">
                    <button type="button" className={!selectionMode ? "active" : ""} onClick={() => setSelectionMode(false)}>Scroll</button>
                    <button type="button" className={selectionMode ? "active" : ""} onClick={() => setSelectionMode(true)}>Select</button>
                  </div>
                </div>
              )}
              <div className="drawer-row">
                <label>Copy</label>
                <div className="view-mode-buttons">
                  <button type="button" onClick={() => copyToClipboard(getVisibleText(), "Visible text")}>Screen</button>
                  <button type="button" onClick={() => copyToClipboard(getBufferText(), "Full buffer")}>All</button>
                </div>
              </div>
              <div className="drawer-row">
                <label>Redraw</label>
                <button
                  type="button"
                  className="quick-btn"
                  title="Repaint the screen — rebuilds local glyphs and, in apps like Claude, asks the app itself to repaint (what a scroll does)"
                  onClick={() => redrawSessionRef.current()}
                >
                  Redraw screen
                </button>
              </div>
              <div className="drawer-row">
                <label>Typing</label>
                <div className="view-mode-buttons">
                  <button
                    type="button"
                    className={collabMode ? "active" : ""}
                    onClick={() => { if (!collabMode) handleToggleCollab(); }}
                  >
                    Everyone
                  </button>
                  <button
                    type="button"
                    className={!collabMode ? "active" : ""}
                    onClick={() => { if (collabMode) handleToggleCollab(); }}
                  >
                    One at a time
                  </button>
                </div>
              </div>
              {!collabMode && (
                <div className="drawer-row">
                  <span className="control-state">
                    {controllerId === clientId ? "You have control" : controllerName ? `${controllerName} has control` : "Nobody has control"}
                  </span>
                  {controllerId === clientId ? (
                    <button type="button" className="quick-btn" onClick={handleReleaseControl}>
                      Release
                    </button>
                  ) : (
                    <button type="button" className="quick-btn" onClick={handleTakeControl}>
                      Take control
                    </button>
                  )}
                </div>
              )}
            </div>
            {notice && <p className="notice" role="status" aria-live="polite">{notice}</p>}
            <button
              type="button"
              className="quick-btn drawer-settings-btn"
              onClick={() => { setDrawerOpen(false); openSettings(); }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>
              Settings
            </button>
            {/* The sidebar's pinned apps (hop pin), where there is no sidebar. */}
            {(apps || []).map((a) => (
              <button key={a.name} type="button" className="quick-btn drawer-settings-btn" onClick={() => openApp(a.name)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13ZM4 9h16M7 6.5h.01M9.5 6.5h.01" /></svg>
                {a.label}
              </button>
            ))}
            {/* No ⌘⇧U on a phone: every account's usage from here. */}
            <button
              type="button"
              className="quick-btn drawer-settings-btn"
              onClick={() => { setDrawerOpen(false); setUsageOpen(true); }}
            >
              <UsageMark marks={usageMarkList} size={16} />
              Usage
            </button>
          </section>
          {(() => {
            // Primary terminal as a render-on-demand function: it must not be
            // evaluated on the hub page (session can be null there), and the
            // pane renderer places it wherever the tree's primary leaf sits.
            const renderPrimarySection = (): ReactElement => (
              <section className={`terminal${visibleStatus === "disconnected" || visibleStatus === "ended" ? " degraded" : ""}`}>
                <div
                  className="terminal-frame"
                  onMouseDown={(e) => { clickDownRef.current = { x: e.clientX, y: e.clientY }; }}
                  onClick={(e) => {
                    // On mobile, don't focus terminal to prevent system keyboard
                    if (!touchKeyboard) {
                      termRef.current?.focus();
                    }
                    // A click here is a human act on this surface, so it may
                    // take a size some other window left behind. No-op when
                    // the session already fits this viewport — and never for
                    // the click that ends a drag: that was a text selection,
                    // and the resize a claim brings would wipe it.
                    if (isPlainClick(clickDownRef.current, { x: e.clientX, y: e.clientY }, !!termRef.current?.hasSelection())) {
                      claimSizeHere();
                    }
                  }}
                  onDragEnter={(e) => {
                    if (Array.from(e.dataTransfer?.types || []).includes("Files")) {
                      e.preventDefault();
                      dragDepthRef.current += 1;
                      setDropActive(true);
                    }
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDragLeave={() => {
                    if (dragDepthRef.current > 0 && --dragDepthRef.current === 0) {
                      setDropActive(false);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    dragDepthRef.current = 0;
                    setDropActive(false);
                    // iOS Safari delivers a Files-app drop through items,
                    // with `files` empty; desktop browsers fill both.
                    const files = Array.from(e.dataTransfer?.files || []);
                    if (files.length === 0) {
                      for (const item of Array.from(e.dataTransfer?.items || [])) {
                        const f = item.kind === "file" ? item.getAsFile() : null;
                        if (f) files.push(f);
                      }
                    }
                    if (files.length > 0) {
                      void uploadDroppedFiles(files);
                      return;
                    }
                    // A dragged text snippet (e.g. a path string) pastes like
                    // a paste — bracketed-paste markers included.
                    const text = e.dataTransfer?.getData("text/plain");
                    if (text) termRef.current?.paste(text);
                  }}
                >
                  <div className="terminal-scroll">
                    <div className="terminal-inner" ref={containerRef} />
                  </div>
                  {!touchKeyboard && (
                    <div className="term-scrollbar" ref={termScrollbarRef} aria-hidden="true">
                      <div className="term-scrollbar-thumb" ref={termScrollbarThumbRef} />
                    </div>
                  )}
                  {voiceOverlay && (
                    <div className="voice-overlay" aria-hidden="true">
                      <span className="voice-dot" />
                      <span className={voiceOverlay.interim ? "voice-text" : "voice-text muted"}>
                        {voiceOverlay.interim || "Listening… release Space to insert"}
                      </span>
                    </div>
                  )}
                  {(dropActive || uploading) && (
                    <div className="terminal-drop-overlay" aria-hidden="true">
                      <span>
                        {uploading
                          ? (uploading.total > 1 ? `Adding ${uploading.done + 1} of ${uploading.total}…` : "Adding the file…")
                          : "Drop: its path is pasted into this session (copied over only if it is on another machine)"}
                      </span>
                    </div>
                  )}
                  {isMobile && visibleStatus === "connecting" && (
                    <div className="terminal-loading" role="status" aria-live="polite">
                      <IosSpinner />
                      <span className="terminal-loading-label">Loading session…</span>
                    </div>
                  )}

                  {searchActive && (
                    <div className="terminal-find" onClick={(e) => e.stopPropagation()}>
                      <input
                        ref={searchInputRef}
                        className="terminal-find-input"
                        placeholder="Find in scrollback…"
                        value={searchQuery}
                        onChange={(e) => {
                          setSearchQuery(e.target.value);
                          runSearch(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            searchStep(e.shiftKey ? -1 : 1);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            closeSearch();
                          }
                        }}
                      />
                      <span className="terminal-find-count">
                        {searchInfo.total > 0 ? `${searchInfo.index}/${searchInfo.total}` : searchQuery ? "0/0" : ""}
                      </span>
                      <button type="button" className="terminal-find-btn" onClick={() => searchStep(-1)} aria-label="Previous match">↑</button>
                      <button type="button" className="terminal-find-btn" onClick={() => searchStep(1)} aria-label="Next match">↓</button>
                      <button type="button" className="terminal-find-btn" onClick={closeSearch} aria-label="Close search">✕</button>
                    </div>
                  )}
                  {!!currentInfo?.queued?.length && !queueHidden && (
                    <QueueCard items={currentInfo.queued} total={currentInfo.queuedCount}
                               agentLabel={currentInfo.agent === "codex" ? "Codex" : currentInfo.agent === "claude" ? "Claude" : currentInfo.agent === "antigravity" ? "Antigravity" : "the agent"}
                               onSendNow={(id) => queueOp("now", id)}
                               onEdit={(id, text) => queueOp("edit", id, text)}
                               onCancel={(id) => queueOp("cancel", id)}
                               onRetry={(id) => queueOp("retry", id)}
                               onCollapse={() => { setQueueHidden(true); focusTerminalSoon(); }} />
                  )}
                </div>
                <div className="terminal-footer">
                  <span className="footer-chip">{sessionLabel || session.room}</span>
                  {currentInfo && <SessionActivity session={currentInfo} className="footer-time" />}
                  {liveCwd ? <span className="footer-cwd">{liveCwd}</span> : null}
                  <span className="footer-spacer" />
                  {!!currentInfo?.queued?.length && (
                    <button type="button" className={"footer-queue" + (currentInfo.queued.some((q) => q.failed || q.paused) ? " trouble" : "")}
                            aria-pressed={!queueHidden}
                            title={queueHidden ? "Show the queued messages" : "Hide the queued messages"}
                            onClick={() => setQueueHidden((v) => !v)}>
                      ⧗ {currentInfo.queuedCount ?? currentInfo.queued.length} queued
                    </button>
                  )}
                  {visibleStatus === "connected" ? (
                    <>
                      <button type="button" className="footer-find-toggle" aria-label="Find in terminal" onClick={openSearch}>
                        {isMacPlatform ? "⌘F" : "Ctrl+F"} find
                      </button>
                      {!isMobile && (
                        <button type="button" className="footer-find-toggle" aria-label="Keyboard shortcuts" onClick={() => setShortcutHelpOpen(true)}>
                          {isMacPlatform ? "⌘/" : "Ctrl+Shift+/"} keys
                        </button>
                      )}
                      <button
                        type="button"
                        className="footer-find-toggle"
                        aria-label="Redraw the screen"
                        title="Repaint the screen — rebuilds local glyphs and, in apps like Claude, asks the app itself to repaint (what a scroll does)"
                        onClick={() => redrawSessionRef.current()}
                      >
                        redraw
                      </button>
                      <span title={sortedPresence.map((c) => c.name).join(", ")}>
                        {(() => {
                          // Someone else typing is the fact worth surfacing —
                          // a bare viewer count never told you the terminal
                          // was being driven by another person.
                          const other = sortedPresence.find((c) => c.id !== clientId && c.typing);
                          if (other) return `${other.name} is typing…`;
                          return `${sortedPresence.length} viewer${sortedPresence.length === 1 ? "" : "s"}`;
                        })()}
                      </span>
                    </>
                  ) : visibleStatus === "idle" ? (
                    <span>awaiting connection</span>
                  ) : visibleStatus === "ended" ? (
                    <>
                      <span className="ended-label">session ended</span>
                      <button
                        type="button"
                        className="footer-reconnect"
                        onClick={() => setReconnectToken((value) => value + 1)}
                      >
                        Reconnect
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="reconnecting">
                        ⟳ {accountMove ? `Moving to ${accountMove.to}…` : visibleStatus === "connecting" ? "Connecting…" : "Reconnecting…"}
                      </span>
                      <button
                        type="button"
                        className="footer-reconnect"
                        onClick={() => setReconnectToken((value) => value + 1)}
                      >
                        Reconnect now
                      </button>
                    </>
                  )}
                  <span className={`footer-dot ${status}`} aria-hidden="true">
                    ●
                  </span>
                </div>
              </section>
            );
            // Keep xterm's host in the same layer across the mobile breakpoint.
            // Replacing PaneLayout with the section detaches the live terminal.
            const primaryLabel = sessionLabel || session.room;
            const infoOf = (key: string) => sessions.find((x) => x.name === key || x.internalName === key);
            return (
              <PaneLayout
                tree={isMobile ? PRIMARY_PANE : paneTree}
                focusedId={focusedPaneId}
                zoomedId={zoomedPaneId}
                hidden={switcherOpen || chatPage}
                mac={isMacPlatform}
                primary={renderPrimarySection()}
                labelOf={(leaf) =>
                  leaf.session === null ? primaryLabel : (infoOf(leaf.session)?.displayName || leaf.session || "empty pane")}
                onFocus={setFocusedPaneId}
                onRatio={setPaneRatio}
                onSplit={(id, side) => splitAndPick(side, id)}
                onZoom={toggleZoom}
                onMove={movePane}
                renderLeaf={(leaf, api) => {
                  if (leaf.session === "") {
                    // Empty pane awaiting a session (split-first, then fill).
                    return (
                      <div
                        className={`empty-pane${api.focused ? " focused" : ""}`}
                        onMouseDown={() => setFocusedPaneId(leaf.id)}
                      >
                        <button
                          type="button"
                          className="empty-pane-pick"
                          onClick={() => { setFocusedPaneId(leaf.id); paneTargetRef.current = leaf.id; setSwitcherOpen(true); }}
                        >
                          <span className="empty-pane-plus">+</span>
                          <span>Pick a session&ensp;<kbd>{isMacPlatform ? "⌘K" : "Ctrl+Shift+K"}</kbd></span>
                        </button>
                        <button type="button" className="empty-pane-close" aria-label="Close empty pane" onClick={(e) => { e.stopPropagation(); closePane(leaf.id); }}>✕</button>
                      </div>
                    );
                  }
                  const paneInfo = infoOf(leaf.session as string);
                  const paneProcRaw = (paneInfo?.foregroundProcess || "").replace(/^-/, "");
                  // The daemon knows the agent from its hooks; the process name
                  // reports codex as "node" and a restore as its wrapper shell.
                  const paneProc = paneInfo?.agent || (/^\d+\.\d+\.\d+$/.test(paneProcRaw) ? "claude" : paneProcRaw);
                  return (
                    <SecondaryPane
                      onOpenView={openView}
                      sessionName={leaf.session as string}
                      procLabel={paneProc === "zsh" || paneProc === "bash" ? "" : paneProc}
                      wsUrl={resolveTunnelWsUrl()}
                      userName={name}
                      cols={120}
                      rows={30}
                      fontSize={fontSize}
                      theme={resolveTerminalTheme(themeMode)}
                      focused={api.focused}
                      zoomed={api.zoomed}
                      mac={isMacPlatform}
                      dragHandle={api.dragHandle}
                      onFocus={() => setFocusedPaneId(leaf.id)}
                      onClose={() => closePane(leaf.id)}
                      onPromote={() => swapPaneWithPrimary(leaf.id)}
                      onSplit={(side) => splitAndPick(side, leaf.id)}
                      onZoom={() => toggleZoom(leaf.id)}
                    />
                  );
                }}
              />
            );
          })()}
          <SessionSwitcher
            partners={partners}
            ownerFilter={ownerFilter}
            onPartnersChanged={reloadPartners}
            onOpenPartnerSession={openPartnerSession}
            open={switcherOpen}
            sessions={sessions}
            // A killed/ended session is nobody's "current": presenting it as
            // such badged a dead room and anchored keyboard selection on it.
            currentRoom={status === "ended" ? null : session.room}
            onClose={() => { paneTargetRef.current = null; setSwitcherOpen(false); }}
            onSwitch={(next) => {
              const targetPane = paneTargetRef.current;
              if (targetPane) {
                paneTargetRef.current = null;
                fillPane(targetPane, next.name);
              } else {
                switchSession(next as SessionInfo);
              }
              setSwitcherOpen(false);
            }}
            onRefresh={() => fetchSessions({ showLoading: false })}
            onNotice={showToast}
            tileWsBase={resolveTunnelWsUrl()}
            onFocusSession={focusSessionInPlace}
            onFocusedChange={setWallFocus}
            focusRequest={wallFocusReq}
            folders={folders}
            onOpenViews={(scope, item) => setViewsOpen({ session: scope, item })}
            onOpenCodexApp={() => setCodexAppOpen(true)}
            onOpenDesktop={desktopEnabled ? () => setDesktopOpen(true) : undefined}
            onOpenCheckbacks={openCalendar}
            userName={name}
            terminalTheme={resolveTerminalTheme(themeMode)}
            themeMode={themeMode}
            onThemeChange={setThemeMode}
            sidebarDocked={railDocked}
            covered={viewsPage || place !== null}
            wallLead={railDocked ? wallLead : undefined}
            scope={railDocked ? railScope : undefined}
            createSignal={createSignal}
            createName={createName}
            searchPortal={wallSearchPortal}
            onFilterChange={setWallFilter}
            onOpenSettings={openSettings}
            onOpenMessages={openMessages}
            messagesFresh={messagesAt > messagesSeen}
            onOpenAnswers={() => openAnswers(null)}
            answersUnread={answersUnreadTotal}
            onToggleKeyboard={
              isMobile
                ? () => {
                    setSwitcherOpen(false);
                    handleKeyboardToggle();
                  }
                : undefined
            }
            onFind={
              isMobile
                ? () => {
                    setSwitcherOpen(false);
                    openSearch();
                  }
                : undefined
            }
          />
          {passkeyNudge && (
            <div className="passkey-nudge" role="dialog" aria-label="Enable biometric sign-in">
              <span className="passkey-nudge-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 11c0 3-1 6-3 8M8 5.5A7 7 0 0 1 19 11c0 2-.3 4-1 6M5 9a7 7 0 0 0-.5 6M12 7a4 4 0 0 1 4 4c0 1.5-.2 3-.7 4.4M8.5 9.5A4 4 0 0 0 8 11c0 2-.6 4-1.8 5.6"/></svg>
              </span>
              <span className="passkey-nudge-text">
                <strong>{isMacPlatform ? "Sign in with Touch ID next time?" : "Sign in with a passkey next time?"}</strong>
                <span>No authenticator code on this device again.</span>
              </span>
              <button type="button" className="passkey-nudge-yes"
                      onClick={async () => { dismissPasskeyNudge(); await enrollPasskey(); }}>Enable</button>
              <button type="button" className="passkey-nudge-no" onClick={dismissPasskeyNudge}>Not now</button>
            </div>
          )}
          {linkPrompt && (
            <div
              className="context-menu link-menu"
              role="menu"
              aria-label="Open link"
              style={{
                left: Math.max(8, Math.min(linkPrompt.x, window.innerWidth - 268)),
                top: Math.max(8, Math.min(linkPrompt.y + 10, window.innerHeight - 150))
              }}
            >
              <span className="context-menu-title">{linkPrompt.url}</span>
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  openTerminalLink(linkPrompt.url, openView);
                  setLinkPrompt(null);
                }}
              >
                <span>Open link</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(linkPrompt.url);
                    showToast("Link copied");
                  } catch {
                    showToast("Clipboard denied — long-press the URL text instead");
                  }
                  setLinkPrompt(null);
                }}
              >
                <span>Copy link</span>
              </button>
              <div className="context-menu-separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => setLinkPrompt(null)}
              >
                <span>Cancel</span>
                <kbd>esc</kbd>
              </button>
            </div>
          )}
          {isMobile && (
            <MobileKeyboard
              onInput={handleKeyboardInput}
              onPaste={(text) => {
                if (!replaceBoxSelectionRef.current(text, true)) termRef.current?.paste(text);
              }}
              visible={keyboardVisible && !switcherOpen}
              onToggle={handleKeyboardToggle}
              onHeightChange={setKeyboardHeight}
              hapticsEnabled={hapticsEnabled}
              onPasteFailed={() =>
                showToast("Clipboard access denied — long-press the terminal to paste instead.", 3500)
              }
            />
          )}
          {toast && <div className="terminal-toast" role="status" aria-live="polite">{toast}</div>}
        </main>
      )}
      {/* Outside the mode ternary on purpose: Views opens from the hub, from a
          session, and from over the switcher, and it must outlive a switch. */}
      {(railDocked || (railOpen && session)) && (
        <SessionRail
          // A running session is never "closed", whatever the list said.
          closed={closedSessions.filter((c) => !sessions.some((x) => (x.internalName || x.name) === c.internalName && x.active))}
          onBringBack={bringBack}
          onForgetClosed={(c) => {
            setClosedSessions((list) => list.filter((x) => x.internalName !== c.internalName));
            void fetch("/api/sessions/closed/forget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ internalName: c.internalName }) }).catch(() => {});
          }}
          sessions={sessions}
          folders={folders}
          partners={partners}
          ownerFilter={ownerFilter}
          onOpenPartners={openPartnerSetup}
          onPartnersChanged={() => { void reloadPartners(); }}
          currentRoom={place === "partner" ? partnerOpen : sessionKeyOf(selectedRoom)}
          onWall={railOnWall}
          inSessions={!viewsPage && !placePage && !schedTabNow && !feedTabNow}
          searchSlot={railDocked && railOnWall ? setRailSearchEl : undefined}
          externalFilter={wallFilter}
          nav={railNav}
          scope={railScope}
          onScopeChange={changeRailScope}
          onResize={resizeRail}
          onNew={() => newFromRail()}
          focusSignal={railFocusSignal}
          onCreate={(name) => newFromRail(name)}
          onSearchDone={focusSession}
          docked={railDocked}
          canDock={railCanDock}
          onDockChange={setRailDocked}
          actionContext={{ notice: pushNotice, refresh: () => { void fetchSessions({ showLoading: false }); } }}
          onOpenPlace={railDocked ? (s, which) => openSessionTab(s.internalName || s.name, which) : undefined}
          onPick={(next) => {
            if (next.partner) { openPartnerSession(next.name); return; }
            // Opening a parked session unparks it, as the wall does: picked
            // from the sidebar it was opened as it stood, and one stopped
            // with "Stop & park" could not be brought back (the daemon
            // refused the attach; the page sat reconnecting).
            if (next.parked || next.archived) {
              if (next.archived && !next.active) pushNotice(`Resuming ${next.displayName || next.name}…`);
              void unparkSession(next.internalName || next.name).then(() => {
                void fetchSessions({ showLoading: false });
                openPicked({ ...next, parked: false, archived: false } as SessionInfo);
              });
              return;
            }
            openPicked(next as SessionInfo);
          }}
          onAllSessions={() => {
            setRailOpen(false);
            // From Views: back to where you were, on the selected session.
            if (viewsPage || placePage) { backToSessions(); return; }
            // On a session's other tab: its terminal, as from its Views.
            if (schedTabNow || feedTabNow || answersTabNow) { setSideTab(null); focusTerminalSoon(); return; }
            // Full screen: out to the wall (a column beside stays). On the
            // wall already: nothing to do.
            if (session && !switcherOpen) setSwitcherOpen(true);
          }}
          onClose={() => setRailOpen(false)}
        />
      )}
      {feedTabNow === "briefing" && (
        <BriefingPage key={"brief-" + currentKey} inSession editions={briefing.editions} read={briefing.read} sessions={sessions}
                      session={currentKey} onOpenSession={goToSession}
                      onReply={replyToSession}
                      markSeen={briefing.markSeen} markRead={briefing.markRead}
                      onToggleSide={() => feedToSide("briefing", currentKey)}
                      onClose={() => { setSideTab(null); focusTerminalSoon(); }} />
      )}
      {feedTabNow === "pulse" && (
        <PulsePage key={"pulse-" + currentKey} inSession feed={pulse.feed} sessions={sessions} session={currentKey}
                   existing={new Set(sessions.flatMap((x) => [x.name, x.displayName].filter(Boolean) as string[]))}
                   onFollowUp={pulseFollowUp} markSeen={pulse.markSeen}
                   onToggleSide={() => feedToSide("pulse", currentKey)}
                   onClose={() => { setSideTab(null); focusTerminalSoon(); }} />
      )}
      {chatKey && (() => {
        const info = chatSide ? sessions.find((x) => (x.internalName || x.name) === chatKey) : currentInfo;
        return (
          <ChatView key={"chat-" + chatKey} session={chatKey} sessionLabel={chatSide ? info?.displayName || chatKey : sessionLabel} fontSize={fontSize}
                    placement={chatSide ? "side" : sessionTabs ? "tab" : "sheet"} hidden={!visibleChatKey}
                    queued={info?.queued} queuedCount={info?.queuedCount} onQueueOp={queueOp}
                    onToggleSide={() => chatSide ? feedToPage(chatSide) : feedToSide("chat", chatKey)}
                    onResizeSide={resizeViewsSide} onOpenTerminal={closeChat} onClose={closeChat}
                    onOpenView={(s, item) => {
                      if (chatSide) { setViewsOpen({ session: s, item, side: true }); return; }
                      setViewsOpen({ session: s, item, page: chatTabNow && !viewsSide });
                    }}
                    onSent={() => { void fetchSessions({ showLoading: false }); }}
                    needYou={needYou.length} onNextNeedingYou={nextNeedingYou}
                    onRead={() => {
                      if (!info?.answersUnread) return;
                      void fetch("/api/answers/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: chatKey }) })
                        .then(() => fetchSessions({ showLoading: false })).catch(() => {});
                    }} />
        );
      })()}
      {answersTabNow && currentKey && (
        <AnswersPage key={"answers-" + currentKey} placement="tab" sessions={sessions} scope={currentKey}
                     onToggleSide={() => feedToSide("answers", currentKey)}
                     onClose={() => { setSideTab(null); focusTerminalSoon(); }}
                     onOpenSession={(key) => { if (sessionKeyOf(key) === currentKey) { setSideTab(null); focusTerminalSoon(); } else goToSession(key); }}
                     onChanged={() => { void fetchSessions({ showLoading: false }); }} />
      )}
      {schedTabNow && (
        <CheckbacksPanel placement="tab"
          session={currentKey!}
          sessionName={sessionLabel}
          onToggleSide={() => feedToSide("calendar", currentKey)}
          onClose={() => { setSchedTab(false); focusTerminalSoon(); }}
          onChanged={() => { void fetchSessions({ showLoading: false }); }}
        />
      )}
      {placePage && place === "calendar" && (() => {
        return (
          <CheckbacksPanel placement="page" session="*" sessionName="every session"
                           onToggleSide={() => feedToSide("calendar", null)}
                           onClose={() => setPlace(null)}
                           onChanged={() => { void fetchSessions({ showLoading: false }); }}
                           onOpenSession={(internal) => openSessionTab(internal, "calendar")} />
        );
      })()}
      {checkbacksOpen && (
        <CheckbacksPanel
          session={checkbacksOpen}
          sessionName={sessions.find((s) => (s.internalName || s.name) === checkbacksOpen)?.displayName || checkbacksOpen}
          onClose={() => setCheckbacksOpen(null)}
          onChanged={() => { void fetchSessions({ showLoading: false }); }}
          onOpenSession={(internal) => {
            setCheckbacksOpen(null);
            const target = sessions.find((s) => (s.internalName || s.name) === internal);
            window.location.href = buildSessionPath(target?.displayName || internal);
          }}
        />
      )}
      {codexAppOpen && (
        <CodexAppPanel
          onClose={() => setCodexAppOpen(false)}
          onOpen={(_internal, displayName) => { setCodexAppOpen(false); window.location.href = buildSessionPath(displayName); }}
        />
      )}
      {desktopOpen && <DesktopView wsBase={resolveTunnelWsUrl()} onClose={() => setDesktopOpen(false)} />}
      {shortcutHelpOpen && <ShortcutsPanel isMac={isMacPlatform} onClose={() => setShortcutHelpOpen(false)} />}
      {placePage && place === "briefing" && (
        <BriefingPage editions={briefing.editions} read={briefing.read} sessions={sessions}
                      onOpenSession={(key) => { setPlace(null); goToSession(key); }}
                      onReply={session || sessions.length ? replyToSession : undefined}
                      markSeen={briefing.markSeen} markRead={briefing.markRead}
                      onToggleSide={() => feedToSide("briefing", null)}
                      onClose={() => setPlace(null)} />
      )}
      {placePage && place === "pulse" && (
        <PulsePage feed={pulse.feed} sessions={sessions} existing={new Set(sessions.flatMap((x) => [x.name, x.displayName].filter(Boolean) as string[]))}
                   onFollowUp={pulseFollowUp} markSeen={pulse.markSeen}
                   onToggleSide={() => feedToSide("pulse", null)} onClose={() => setPlace(null)} />
      )}
      {sideFeedNow && sideFeedNow.kind !== "chat" && (() => {
        // The column's pane: the selected session is offered as its scope.
        const f = sideFeedNow;
        const sel = sessionKeyOf(selectedRoom);
        const selInfo = sel ? sessions.find((x) => (x.internalName || x.name) === sel) : undefined;
        const scopeLabel = sel ? (selInfo?.displayName || selInfo?.name || sel) : null;
        const onScope = (all: boolean) => setSideFeed({ kind: f.kind, session: all ? null : sel });
        const close = () => { setSideFeed(null); if (!wallUnder) focusTerminalSoon(); };
        const common = { side: true as const, onToggleSide: () => feedToPage(f), onResizeSide: resizeViewsSide, scopeLabel, onScope, onClose: close };
        if (f.kind === "briefing") return (
          <BriefingPage key="side-briefing" {...common} editions={briefing.editions} read={briefing.read} sessions={sessions}
                        session={f.session} onOpenSession={goToSession}
                        onReply={session || sessions.length ? replyToSession : undefined}
                        markSeen={briefing.markSeen} markRead={briefing.markRead} />
        );
        if (f.kind === "pulse") return (
          <PulsePage key="side-pulse" {...common} feed={pulse.feed} sessions={sessions} session={f.session}
                     existing={new Set(sessions.flatMap((x) => [x.name, x.displayName].filter(Boolean) as string[]))}
                     onFollowUp={pulseFollowUp} markSeen={pulse.markSeen} />
        );
        if (f.kind === "answers") return (
          <AnswersPage key="side-answers" placement="side" sessions={sessions} scope={f.session}
                       scopeLabel={scopeLabel} onSideScope={onScope}
                       onToggleSide={common.onToggleSide} onResizeSide={resizeViewsSide} onClose={close}
                       onOpenSession={goToSession}
                       onChanged={() => { void fetchSessions({ showLoading: false }); }} />
        );
        const name = f.session ? (sessions.find((x) => (x.internalName || x.name) === f.session)?.displayName || f.session) : "every session";
        return (
          <CheckbacksPanel key="side-calendar" placement="side" session={f.session || "*"} sessionName={name}
                           onToggleSide={common.onToggleSide} onResizeSide={resizeViewsSide} scopeLabel={scopeLabel} onScope={onScope}
                           onClose={close}
                           onChanged={() => { void fetchSessions({ showLoading: false }); }}
                           onOpenSession={goToSession} />
        );
      })()}
      {place === "partner" && partnerOpen && (
        <PartnerChat fontSize={fontSize} initialMode={sessionMode}
          key={partnerOpen}
          id={partnerOpen}
          partner={partners.find((x) => x.name === readPartnerKey(partnerOpen)?.partner)}
          placement={railDocked ? "page" : "sheet"}
          sessions={sessions}
          onClose={() => { setPlace(null); if (session && !switcherOpen) focusTerminalSoon(); }}
          onOpenSession={(key) => { setPlace(null); goToSession(key); }}
          onOpenSettings={openPartnerSetup}
          terminalTheme={resolveTerminalTheme(themeMode)}
          dark={resolveTerminalTheme(themeMode) === darkTerminalTheme}
        />
      )}
      {place === "answers" && (
        <AnswersPage
          placement={railDocked ? "page" : "sheet"}
          sessions={sessions}
          scope={answersScope}
          onScope={setAnswersScope}
          onToggleSide={railDocked ? () => feedToSide("answers", answersScope) : undefined}
          onClose={closeAnswers}
          onOpenSession={(key) => { setPlace(null); goToSession(key); }}
          onChanged={() => { void fetchSessions({ showLoading: false }); }}
        />
      )}
      {(apps || []).filter((a) => appsLoaded.includes(a.name)).map((a) => (
        <AppPage
          key={a.name}
          app={a}
          shown={place === "app" && appOpen === a.name}
          placement={railDocked ? "page" : "sheet"}
          onClose={closeApp}
          onUnpin={() => unpinApp(a.name)}
        />
      ))}
      {place === "messages" && (
        <MessagesPage
          placement={railDocked ? "page" : "sheet"}
          sessions={sessions}
          onClose={closeMessages}
          onOpenSession={(key) => { if (readPartnerKey(key)) { openPartnerSession(key); return; } setPlace(null); goToSession(key); }}
          onSeen={markMessagesSeen}
        />
      )}
      {usageOpen && (
        <UsagePanel
          data={usage.data} failed={usage.failed} busy={usage.busy} now={usage.now} isMac={isMacPlatform}
          onReload={(refresh) => { void usage.load(refresh); }}
          onClose={closeUsage}
          onOpenSettings={() => { setUsageOpen(false); openSettings(); }}
          onOpenSession={(internalName) => {
            const target = sessions.find((x) => x.internalName === internalName);
            setUsageOpen(false);
            if (target) switchSessionRef.current?.(target);
          }}
        />
      )}
      {place === "settings" && (
        <SettingsPage
          sessions={sessions}
          at={settingsAt}
          onPartnersChanged={() => { void reloadPartners(); }}
          placement={railDocked ? "page" : "sheet"}
          onClose={closeSettings}
          isMac={isMacPlatform}
          touch={isMobile}
          themeMode={themeMode} onTheme={setThemeMode}
          fontSize={fontSize} onFontSize={setFontSize}
          viewMode={viewMode} onViewMode={setViewMode}
          selectionMode={selectionMode} onSelectionMode={setSelectionMode}
          haptics={hapticsEnabled} onHaptics={hapticsSupported ? setHapticsEnabled : undefined}
          notify={notifyBells} onNotify={notificationsSupported ? handleNotifyToggle : undefined}
          name={name} onName={changeName}
          onAddPasskey={isEmbeddedInHop() && passkeysUsable() ? enrollPasskey : undefined}
          native={!!(window as { hopNative?: unknown }).hopNative}
          build={__BUILD_STAMP__}
          onShowUpdate={(u) => setUpdateShown(u)}
          onShowShortcuts={() => setShortcutHelpOpen(true)}
          onNotice={pushNotice}
          onOpenNewSession={(made) => { window.location.href = buildSessionPath(made); }}
        />
      )}
      <ContextMenu request={sessionMenu} onClose={() => setSessionMenu(null)} />
      {updateShown && !(updateOpen && update) && (
        <UpdatePop update={updateShown} onDismiss={() => { dismissUpdate(); setUpdateShown(null); }} onClose={() => setUpdateShown(null)}
                   live={sessions.filter((x) => x.active && x.type !== "port").length}
                   working={sessions.filter((x) => x.agentPhase === "working").length} />
      )}
      {updateOpen && update && (
        <UpdatePop update={update} onDismiss={dismissUpdate} onClose={() => setUpdateOpen(false)}
                   live={sessions.filter((x) => x.active && x.type !== "port").length}
                   working={sessions.filter((x) => x.agentPhase === "working").length} />
      )}
      {viewsOpen && (
        <ViewsPanel key={viewsOpen.item || viewsOpen.found ? `${viewsOpen.session}/${viewsOpen.item || viewsOpen.found}` : "views"}
                    onOpenView={openView} session={viewsOpen.session} item={viewsOpen.item} found={viewsOpen.found} sessions={sessions}
                    // Docked sidebar: Views is a place beside it, like the
                    // wall; elsewhere the centred window.
                    placement={!railDocked ? "modal" : viewsSideNow ? "side" : "page"}
                    onToggleSide={railDocked ? toggleViewsSide : undefined}
                    onResizeSide={resizeViewsSide}
                    onOpenSession={openSessionFromViews}
                    inSession={sessionTabs && viewsPage && !!viewsOpen.session}
                    onClearSession={viewsPage ? () => setViewsOpen({ page: true }) : undefined}
                    onClose={() => setViewsOpen(null)} />
      )}
    </div>
  );
};

export default App;
