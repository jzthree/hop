import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { readlink } from "node:fs";
import type { IPty } from "node-pty-prebuilt-multiarch";
import { clientMessageSchema, pickPresenceColor, safeParseClientMessage } from "hay-shared";
import type { ClientMessage, PresenceClient, ServerMessage } from "hay-shared";
import type { PtyFactory } from "./pty";
import { createScreenGrid, loadScreenGridDeps, screenGridsAvailable } from "./screenGrid";
import type { ScreenGrid } from "./screenGrid";

/**
 * Darwin `lsof` probes are rate-limited process-wide, not per room.
 *
 * Each room polls its own cwd on its own timer, so the cost of the fallback
 * scales with the number of live rooms — and `lsof` on macOS is not a cheap
 * syscall but a process that stats every mount, blocking uninterruptibly when
 * any of them is slow. At ~150 rooms the 15s timers align into bursts of ~150
 * concurrent `lsof`s, each holding a 5s timeout; every one of them counts
 * toward the load average. That is how this host drove the machine to a
 * 1-minute load of 367 across 18 cores on 2026-09-01, starving its own event
 * loop until the watchdog restarted it and killed every session inside.
 *
 * A small global ceiling keeps the fallback a fallback. Probes that arrive
 * while the gate is full are DROPPED, not queued: this is a best-effort poll
 * that repeats every 15s anyway, and a queue would just rebuild the burst.
 */
const MAX_CONCURRENT_CWD_PROBES = 4;
let activeCwdProbes = 0;

function runGatedCwdProbe(pid: number, onCwd: (cwdPath: string) => void) {
  if (activeCwdProbes >= MAX_CONCURRENT_CWD_PROBES) return;
  activeCwdProbes++;
  execFile("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { timeout: 5000 }, (err, stdout) => {
    activeCwdProbes--;
    if (err || !stdout) return;
    for (const line of stdout.split("\n")) {
      if (line.startsWith("n/")) {
        onCwd(line.slice(1));
        return;
      }
    }
  });
}

export type SocketAdapter = {
  send: (data: string) => void;
  onMessage: (handler: (data: string) => void) => void;
  onClose: (handler: () => void) => void;
  onError: (handler: (err: Error) => void) => void;
  close: () => void;
  isOpen: () => boolean;
};

export type ClientInfo = {
  id: string;
  name: string;
  // "local-cli" = hop CLI attach; "monitor" = read-only live tile (session
  // switcher wall): excluded from presence and client counts, and given a
  // small snapshot so a wall of tiles doesn't pull megabytes per open.
  source?: string;
  // Stable per-browser-tab identity (device id + tab id). A tab holds one
  // live connection per room, so a new attach bearing the same key means the
  // previous connection is dead even if its socket never closed — it is
  // evicted on the spot instead of haunting presence until TCP notices.
  deviceKey?: string;
  colorIndex: number;
  cols: number;
  rows: number;
  // Optional per-connection cap for the join snapshot (clamped to the
  // room-level bound). 0 = no snapshot at all (live stream only — size-claim
  // and kick-start sockets). Bounded requests (tiles ~64KB, web full screen
  // ~384KB) are served a SERIALIZED grid — complete and a few KB — while
  // larger requests are a deliberate ask for scrollback DEPTH and keep the
  // raw-tail replay. Unset = raw tail at the room default (CLI reattach).
  replayBytes?: number;
  // "attach" = the client claims the size AS it connects — the same
  // election a resize message with claim:"attach" runs, but BEFORE the
  // snapshot goes out, so the first frame the client renders is already
  // its own size. A phone opening a session a desktop was driving used to
  // paint the desktop's grid and reflow ~half a second later.
  sizeClaim?: "attach";
  // False = skip the equal-size attach "wiggle" (the −1/+1 column repaint
  // nudge). Wall tiles decline it: they arrive already showing the current
  // grid (the daemon's headless screen, complete — not a raw byte tail), so
  // the nudge's two SIGWINCHes only produce a visible reflow of the running
  // app at the exact moment the tile goes live — the "twitch".
  nudge?: boolean;
};

// The colors of the LAST viewer anyone had, host-wide. A room usually
// starts headless — the daemon creates it, the app launches and asks "what's
// your background?" within milliseconds, and the browser attaches only
// after — so a per-room memory of "its own last viewer" is empty exactly
// when it is needed. Codex and Claude pick light vs dark from this answer
// ONCE, at startup: told the dark default, Codex drew a charcoal composer
// box on the user's white theme for the rest of the session. The newest
// viewer's colors are what the user is looking at; every new room answers
// with them until a viewer of its own says otherwise. Persisted by the host
// so a restart (restore, keeper re-adoption) keeps the answer.
const viewerColors = { bg: "0d1117", fg: "e6edf3" };
const HEX6 = /^[0-9a-f]{6}$/i;
// A phone does not set the answer once a desktop viewer has. Codex reads the
// background once, when it starts, and keeps the colors it picked: the
// iPhone app in dark mode was the last viewer when 16 Codex sessions started,
// and each drew a charcoal input box on the Mac's white page (2026-12-19).
// Most of the looking is done on the desktop; the phone gets the desktop's
// answer, as before any phone had attached.
const PHONE_SOURCES = new Set(["ios"]);
export const isPhoneSource = (source?: string | null) => PHONE_SOURCES.has(String(source || ""));
let desktopColorsKnown = false;
export const viewerColorsFromDesktop = () => desktopColorsKnown;
/**
 * Remember the viewer's colors for every room created from now on. Returns
 * true when they changed. A phone's are ignored once a desktop's are known.
 */
export function setDefaultViewerColors(bg?: string | null, fg?: string | null, source?: string | null): boolean {
  if (isPhoneSource(source) && desktopColorsKnown) return false;
  if (!isPhoneSource(source) && bg && HEX6.test(bg)) desktopColorsKnown = true;
  let changed = false;
  if (bg && HEX6.test(bg) && bg.toLowerCase() !== viewerColors.bg) { viewerColors.bg = bg.toLowerCase(); changed = true; }
  if (fg && HEX6.test(fg) && fg.toLowerCase() !== viewerColors.fg) { viewerColors.fg = fg.toLowerCase(); changed = true; }
  return changed;
}
export const getDefaultViewerColors = () => ({ ...viewerColors });
/** Whether a background (hex, no '#') is dark: its relative luminance under 0.5 (Rec. 709 weights). */
export function isDarkHex(hex: string): boolean {
  const n = parseInt(hex, 16);
  if (!Number.isFinite(n)) return true;
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
}

export type RoomCreateOptions = {
  cwd: string;
  env?: Record<string, string>;
  shell?: string;
  // Raw terminal output to pre-load into the room's buffer before the PTY
  // starts producing data. Used by `hop restore` to replay a plain-shell
  // session's last screen (so reopening it picks up where it left off) ahead of
  // the fresh shell's first prompt. Clamped to the buffer cap like live output.
  seedOutput?: string;
  // Launch the room ON this command (passed to the shell as argv) instead of
  // typing it in afterwards — see PtyFactoryOptions.command.
  command?: string;
  // ADOPTION (pty-keeper): the terminal already exists and kept running
  // while the host restarted; this is everything it printed so far. Fed
  // through the same buffer + mode tracking as live output (minus the
  // broadcast), so modes, the screen grid and snapshots come back exact.
  adoptReplay?: string;
};

/** What Room.respawn starts in place of the terminal's current program. */
export type RoomRespawnOptions = {
  cwd?: string;
  env?: Record<string, string>;
  shell?: string;
  command?: string;
  /** Written where the old program stopped, before the new one starts. */
  banner?: string;
  /** How long after the old terminal ends before the new one starts (ms). */
  settleMs?: number;
  /** How long the old terminal may take to end before giving up (ms). */
  exitTimeoutMs?: number;
};

// Modes a program turns on and leaves on when it is killed rather than
// quitting: the alternate screen, mouse and focus reporting, bracketed
// paste, kitty keyboard, a hidden cursor, a synchronized update left open.
// Turned off between a respawned terminal's old program and its new one, so
// the banner shows on the normal screen and the new program starts clean.
const RESPAWN_MODE_RESET =
  "\x1b[?2026l\x1b[0m\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[?2031l\x1b[<u\x1b[>4m\x1b[?25h";

export type RoomSummary = {
  id: string;
  cwd: string;
  liveCwd: string;
  foregroundProcess: string;
  lastActivityAt: number;
  bellSeq: number;
  lastBellAt: number;
  clientCount: number;
  localCliCount: number;
};

// Raw output retained for reattach snapshots. Sized for GC, not just
// features: rings live on the V8 heap as strings, and at 20MB x 24 rooms the
// host carried a ~350MB live heap whose major GCs stop the world 3-4s —
// measured on the fleet (2026-08-17: 340 event-loop stalls in a day, every
// one freezing typing everywhere; MarkCompact dominated the CPU sample).
// 6MB still exceeds every reader: the deep-history replay asks 1.5MB, the
// serialized attach reads the grid, and `hop restore` persists 64KB tails.
// Override with HAY_SNAPSHOT_BUFFER_BYTES for deeper rings at GC's expense.
// Output batching (see Room.queueOutput). HAY_OUTPUT_BATCH_MS=0 turns it off.
const OUTPUT_BATCH_MS = (() => {
  const env = Number(process.env.HAY_OUTPUT_BATCH_MS);
  return Number.isFinite(env) && env >= 0 ? env : 2;
})();
const OUTPUT_BATCH_MAX_MS = 16;

// DEC private modes worth restoring on adopt: cursor keys, mouse (any
// flavour and encoding), focus events, alternate screen, bracketed paste,
// cursor visibility.
const TRACKED_DEC_MODES = new Set(["1", "25", "47", "1000", "1002", "1003", "1004", "1005", "1006", "1015", "1047", "1049", "2004", "2031"]);

const MAX_BUFFER_SIZE = (() => {
  const env = Number(process.env.HAY_SNAPSHOT_BUFFER_BYTES);
  return Number.isFinite(env) && env > 0 ? env : 6_000_000;
})();
// Keep rooms alive indefinitely; only explicit kill/remove should end a session.
const CLEANUP_DELAY_MS = 0;
// Join-time replay bound: the room keeps up to MAX_BUFFER_SIZE of history,
// but replaying tens of MB through the client's parser on every open/switch
// is what made sessions feel slow to load (a phone on a tunnel downloads and
// parses all of it before first paint). Send a bounded tail instead; the cut
// avoids starting mid-line so a partial escape sequence can't corrupt the
// replay. Alt-screen apps redraw fully, and mode flags (alternateScreen,
// cursorHidden, keyboardEnhanced) travel separately, so a tail is safe.
const SNAPSHOT_REPLAY_BYTES = (() => {
  const env = Number(process.env.HAY_SNAPSHOT_REPLAY_BYTES);
  return Number.isFinite(env) && env > 0 ? env : 1_500_000;
})();

const boundSnapshotReplay = (buffer: string): string => {
  if (buffer.length <= SNAPSHOT_REPLAY_BYTES) return buffer;
  let tail = buffer.slice(buffer.length - SNAPSHOT_REPLAY_BYTES);
  const nl = tail.indexOf("\n");
  if (nl !== -1 && nl < 8192) {
    tail = tail.slice(nl + 1);
  }
  return tail;
};

// Serialized attach: connections asking for a bounded snapshot (web full
// screen, wall tiles) get the room grid serialized — complete and a few KB —
// instead of a raw tail. Larger requests are a deliberate ask for DEPTH
// (deep-history reload, CLI full-scrollback reattach): raw tail reconstructs
// far more scrollback than the grid retains, so those keep the old path.
// Kill switch: HAY_SERIALIZED_ATTACH=0 reverts every attach to raw tails.
const SERIALIZED_ATTACH_ENABLED = process.env.HAY_SERIALIZED_ATTACH !== "0";
const SERIALIZED_MAX_REQUEST = 524_288;
// Above this much retained raw history, the serialized snapshot is probably
// shallower than what a deep replay could reconstruct — tell the client, so
// its scroll-to-top full-history reload still knows to offer itself (it used
// to infer cappedness from raw snapshot SIZE, which a few-KB serialized
// snapshot never trips).
const SERIALIZED_CAPPED_HINT_BYTES = 262_144;
// Scrollback in an opening snapshot (web full screen, the phone app). The
// grid keeps 1,000 lines; an app that writes its conversation inline (agy)
// fills them, and every open sent ~120 KB the phone parsed while it watched
// it scroll by ("goes through the entire history", 2026-12-11) — a
// full-screen Claude sends ~8 KB. Deeper history: the web's scroll-to-top
// reload. HAY_ATTACH_SCROLLBACK tunes it.
const ATTACH_SCROLLBACK = (() => {
  const env = Number(process.env.HAY_ATTACH_SCROLLBACK);
  return Number.isFinite(env) && env >= 0 ? Math.floor(env) : 300;
})();

// Size ownership: the size belongs to whoever is ACTIVELY TYPING (Jian,
// 2026-10-01: "use the terminal with the active user input's size"). A real
// keystroke takes it at once. Opening / re-attaching / clicking
// (claim:"attach", user:true or not) takes it only when the owner is gone
// or hasn't typed for OWNER_ACTIVE_MS — otherwise a phone waking or a
// desktop tab refocusing yanked the grid out from under the person typing,
// and two open screens traded it back and forth (the flicker: 58x38 <->
// 115x30 four times in 200ms on one wake). An explicit take:true ("take
// mine", Fit) still wins outright. The owner's
// resizes apply unconditionally (their viewport IS the session's size);
// everyone else's are recorded as that client's declared fit and answered
// with a corrective active_size so followers can adopt the owner's grid.
// When a keystroke transfers ownership, the PTY immediately takes the new
// owner's declared fit. Monitors (source=monitor: wall tiles, preview
// sockets) never own the size; they may size an UNATTENDED session so
// previews render true. Wheel/mouse reports are reading, not typing, and
// transfer nothing. SGR mouse reports only — every hop client sends wheel
// as CSI < b;x;y M/m. Anchored and exclusive: a payload containing
// anything besides mouse reports still counts as typing.
const OWNER_ACTIVE_MS = 60_000;
const RESIZE_STORM_MS = 5_000;
const RESIZE_STORM_COUNT = 6;
// Not typing either: the TERMINAL's automatic answers to an app's queries.
// Codex (and other TUIs) ask for the cursor position / device attributes /
// colours on every redraw — every attached client's emulator answers, and
// each answer used to count as a keystroke and TAKE THE SIZE. So a resize →
// Codex redraws and queries → phone and desk both answer → each answer
// transfers ownership → another resize: an endless loop (diagnostic
// 2026-10-05: 56x32 <-> 114x33 every 20–40ms, "severe flickering").
// Mouse reports, CPR, DA1/2/3, focus in/out, DECRPM, kitty keyboard flags,
// DSR status, window reports, OSC replies (colours, clipboard) and DCS
// replies (XTVERSION, DECRQSS) — anchored, exclusive, so a payload with
// anything else still counts as typing.
const PURE_MOUSE_REPORT = new RegExp(
  "^(?:" + [
    "\\x1b\\[<\\d+;\\d+;\\d+[Mm]",          // SGR mouse
    "\\x1b\\[\\d+;\\d+R",                     // CPR
    "\\x1b\\[[?>=][\\d;]*c",                    // DA1/DA2/DA3 replies
    "\\x1b\\[[IO]",                               // focus in/out
    "\\x1b\\[\\??[\\d;]+\\$y",               // DECRPM
    "\\x1b\\[\\?\\d+u",                        // kitty keyboard flags
    "\\x1b\\[\\d+n",                             // DSR status
    "\\x1b\\[\\d+(?:;\\d+)*t",                 // window size reports
    "\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)",  // OSC replies
    "\\x1bP[^\\x1b]*\\x1b\\\\"               // DCS replies
  ].join("|") + ")+$"
);
const CONTROL_SEQUENCE_TAIL = 32;

// What a piece of input looked like, for the resize-storm log — its shape,
// never its text: printable runs become their length (·5), escape
// sequences keep their form with numbers folded (ESC[#;#R), controls ^X.
export const inputShape = (data: string): string => {
  let out = "";
  for (let i = 0; i < data.length && out.length < 48;) {
    const c = data[i];
    if (c === "\x1b") {
      const m = /^\x1b(?:\[[?<>=]?[\d;]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|P[^\x1b]*(?:\x1b\\)?|.)/.exec(data.slice(i));
      const seq = m ? m[0] : c;
      out += seq.replace(/\x1b/g, "ESC").replace(/\d+/g, "#").replace(/(ESC\][#;]*)[^\x07]*/, "$1…").slice(0, 16);
      i += seq.length;
    } else if (c >= " " && c !== "\x7f") {
      let n = 0;
      while (i < data.length && data[i] >= " " && data[i] !== "\x7f" && data[i] !== "\x1b") { n++; i++; }
      out += `·${n}`;
    } else {
      out += c === "\x7f" ? "^?" : `^${String.fromCharCode(c.charCodeAt(0) + 64)}`;
      i++;
    }
  }
  return out;
};
const DEBUG_STATE = process.env.HAY_DEBUG === "1";

const now = () => Date.now();

// Build a useful error for a payload that failed schema validation: name the
// message type and the offending field instead of a bare "Invalid message".
const describeInvalidMessage = (payload: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return "Invalid message: not valid JSON";
  }
  const type = typeof (parsed as { type?: unknown })?.type === "string" ? (parsed as { type: string }).type : null;
  if (!type) {
    return "Invalid message: missing type";
  }
  const result = clientMessageSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path?.filter((part) => typeof part === "string").join(".");
    if (field) {
      return `Invalid ${type} message: ${field} ${issue.message.toLowerCase()}`;
    }
    return `Invalid ${type} message`;
  }
  return "Invalid message";
};

const toPresence = (client: ClientState): PresenceClient => ({
  id: client.id,
  name: client.name,
  color: client.color,
  typing: client.typing,
  lastActive: client.lastActive
});

class ClientState {
  // True from attach until this client's serialized snapshot has been sent.
  // Output broadcasts are withheld meanwhile (see broadcast) and delivered
  // as catch-up appended to the snapshot itself.
  awaitingSnapshot = false;
  snapshotCatchUp: string[] = [];
  id: string;
  name: string;
  color: string;
  typing = false;
  lastActive = now();
  socket: SocketAdapter;
  source: string;
  deviceKey: string;
  // Declared fit: the size this client's viewport wants, updated by every
  // resize message whether or not it applied. Becomes the PTY size the
  // moment a keystroke makes this client the size owner.
  cols: number;
  rows: number;

  constructor(info: ClientInfo, socket: SocketAdapter) {
    this.id = info.id;
    this.name = info.name;
    this.source = info.source || "";
    this.deviceKey = info.deviceKey || "";
    this.color = pickPresenceColor(info.colorIndex);
    this.socket = socket;
    this.cols = info.cols;
    this.rows = info.rows;
  }
}

export class Room extends EventEmitter {
  id: string;
  private pty: IPty;
  private readonly initialCwd: string;
  private liveCwd: string;
  /** The shell reports its own cwd, so the lsof fallback is unnecessary here. */
  private osc7Seen = false;
  private foregroundProcess = "";
  private lastActivityAt = now(); // ms of the most recent PTY output
  // Terminal bells (BEL outside escape sequences) rung by the app — agents and
  // long jobs ring one to ask for attention. Monotonic counter + timestamp so
  // clients can diff against a last-seen value; never reset for a room's life.
  private bellSeq = 0;
  private lastBellAt = 0;
  // Whether the previous output chunk ended inside an unterminated OSC (whose
  // BEL terminator must not count as a bell) — see trackBells.
  private inOscForBells = false;
  private bellEscCarry = false;
  private clients = new Map<string, ClientState>();
  private collabMode = true;
  private controllerId: string | null = null;
  // The client whose last user action (open or keystroke) owns the PTY size.
  // null = up for grabs (fresh room, or the owner detached).
  private sizeOwnerId: string | null = null;
  /** When the size owner last TYPED (0 = took it without typing). */
  private sizeOwnerTypedAt = 0;
  private activeCols: number;
  private activeRows: number;
  // Retained raw output as a chunk ring: append is O(1) and trimming drops
  // whole chunks from the head. NEVER joined in full on the hot path — a flat
  // string here meant every chunk past the 20MB cap re-copied the entire
  // buffer (≈3ms of blocked event loop per 2KB chunk, measured), which froze
  // the host for minutes under a busy fleet and got it killed as unresponsive.
  private outputChunks: string[] = [];
  private outputBytes = 0;
  // Absolute stream offset (UTF-16 units) of the FIRST retained char — i.e.
  // how much has been trimmed off the head over the room's lifetime. Lets
  // getOutputSince hand out stable cursors into an ever-trimming ring.
  private outputStart = 0;
  // Last viewer's terminal colors (6-hex, no '#'), used to answer OSC 10/11
  // while headless. Starts as the host-wide last viewer's (see viewerColors).
  private clientBg = viewerColors.bg;
  private clientFg = viewerColors.fg;
  private alternateScreen = false;
  // Enhanced keyboard reporting requested by the remote app (kitty keyboard protocol
  // or xterm modifyOtherKeys). Tracked like alternateScreen so a reattaching client
  // can restore it on its real terminal (see snapshot below).
  private keyboardEnhanced = false;
  // Mouse tracking requested by the remote app (any of ?1000/1002/1003) and
  // whether it asked for SGR encoding (?1006). Snapshotted so a reattaching
  // client can scroll the app with wheel events instead of Page keys.
  private mouseReporting = false;
  private mouseSgr = false;
  private cursorHidden = false;
  // The DEC private modes an app set (alternate screen, mouse, focus,
  // bracketed paste…), exactly. An app sets them once at startup; a host
  // restart rebuilds the room from a bounded replay that no longer holds
  // that moment, so the room forgot Codex was full-screen and the wheel
  // scrolled the page instead of the app (2026-10-12). The host saves
  // modePrefix() and puts it back in front of the replay on adopt.
  private decModes = new Map<string, boolean>();
  private controlSequenceTail = "";
  private oscBuffer = "";
  private cleanupTimer: NodeJS.Timeout | null = null;
  private ended = false;
  // Set while respawn() is replacing the terminal: the old one's exit starts
  // the new one instead of ending the room.
  private onReplacedExit: (() => void) | null = null;
  // Between the old terminal's end and the new one's start: input has
  // nowhere to go.
  private respawning = false;
  private cwdPollTimer: NodeJS.Timeout | null = null;
  // False until the first client attaches: that client is the one whose
  // connect created the room, so its hello carries created=true.
  private hasHadClient = false;
  // Authoritative screen state for serialized attach (see screenGrid.ts).
  // Start it as soon as a TUI advertises alternate-screen or mouse mode, so
  // rows painted once at startup cannot age out of a bounded replay tail.
  // Plain shells stay lazy and pay no grid cost until somebody attaches.
  private grid: ScreenGrid | null = null;
  private gridHydrated = false;
  private gridStartPending = false;
  private gridUnavailable = false;
  private gridPendingSeed: string[] | null = null;
  private gridPendingSeedBytes = 0;

  constructor(id: string, ptyFactory: PtyFactory, initialSize: { cols: number; rows: number }, options: RoomCreateOptions) {
    super();
    this.id = id;
    this.initialCwd = options.cwd;
    this.liveCwd = options.cwd;
    this.pty = ptyFactory({
      id,
      cols: initialSize.cols,
      rows: initialSize.rows,
      cwd: options.cwd,
      // Tag every session's environment with its room id so a Claude SessionStart
      // hook can map a running claude conversation back to this hop session (used
      // by `hop restore` to resume the exact conversation per session).
      env: { ...(options.env || {}), HOP_SESSION: id },
      shell: options.shell,
      command: options.command
    });
    this.activeCols = initialSize.cols;
    this.activeRows = initialSize.rows;

    // Restore replay: pre-load the previous session's tail output so the first
    // client to attach sees the restored screen (via the snapshot) before the
    // fresh shell repaints. This is raw bytes that already happened, so we only
    // stage it into the buffer — we don't re-broadcast or re-parse it.
    if (options.seedOutput) {
      this.appendOutput(options.seedOutput);
    }
    if (options.adoptReplay) {
      this.appendOutput(options.adoptReplay);
      this.updateTerminalState(options.adoptReplay);
      this.lastActivityAt = now();
    }

    this.wirePty(this.pty);

    // Start PID-based cwd polling as fallback for shells without OSC 7
    this.startCwdPolling();
  }

  /**
   * Output and exit of ONE terminal. A terminal respawn() replaced says
   * nothing more: its late output and its exit belong to no one.
   */
  private wirePty(pty: IPty) {
    pty.onData((data: string) => {
      if (pty !== this.pty) return;
      this.lastActivityAt = now();
      this.appendOutput(data);
      this.updateTerminalState(data);
      this.startTuiGrid();
      this.answerTerminalQueriesIfHeadless(data);
      this.queueOutput(data);
      this.emit("pty_output", { roomId: this.id, data, timestamp: now() });
    });

    const handleExit = (exitCode?: number | null, signal?: number | string) => {
      if (pty !== this.pty) return;
      const normalizedExit = Number.isFinite(exitCode) ? Number(exitCode) : null;
      const normalizedSignal = signal !== undefined && signal !== null ? String(signal) : null;
      console.log(
        `[hay] PTY exit room=${this.id} code=${normalizedExit ?? "null"} signal=${normalizedSignal ?? "null"}`
      );
      // Ended on purpose, to start another in its place (respawn): the room
      // and everyone in it carry on.
      if (this.onReplacedExit) {
        const next = this.onReplacedExit;
        this.onReplacedExit = null;
        next();
        return;
      }
      // Spurious-exit guard: an exit event with the shell still alive must not
      // end the session — a wrongly `ended` room keeps serving output but its
      // cwd poll and cleanup are permanently dead (observed live: a restored
      // session whose cwd froze for hours while the shell ran fine). If the
      // pid still exists shortly after the event, ignore it.
      const pid = (pty as unknown as { pid?: number }).pid;
      const finish = () => this.endSession({
        exitCode: normalizedExit,
        signal: normalizedSignal,
        message: "Session ended"
      });
      if (!pid) {
        finish();
        return;
      }
      setTimeout(() => {
        try {
          process.kill(pid, 0); // throws when the process is gone
          console.log(`[hay] room=${this.id} ignoring spurious exit event (pid ${pid} still alive)`);
        } catch {
          finish();
        }
      }, 150);
    };

    if (typeof pty.onExit === "function") {
      pty.onExit((event) => {
        handleExit(event.exitCode, event.signal);
      });
    } else {
      // Legacy fallback ONLY when onExit is unavailable — registering both
      // fired every real exit twice.
      const legacyOn = (pty as unknown as { on?: (event: string, handler: (...args: any[]) => void) => void }).on;
      if (typeof legacyOn === "function") {
        legacyOn.call(pty, "exit", (exitCode: number, signal?: number) => {
          handleExit(exitCode, signal);
        });
      }
    }
  }

  /**
   * Start another program in this terminal's place without ending the room.
   * The old terminal is ended; once it has gone (and `settleMs` more, for
   * what ran on it to finish dying), `banner` is written below the old
   * screen and the new one starts at the room's current size. Everyone
   * attached stays attached, and the screen and scrollback stay.
   *
   * Closing the room and opening a new one to relaunch an agent (moving a
   * session to another account) told every viewer "Session ended" and took
   * the session out of every list until the new room came up: from the
   * person's side, a session hop was carrying on looked dead (2026-11-26).
   */
  respawn(ptyFactory: PtyFactory, options: RoomRespawnOptions = {}): Promise<{ ok: boolean; error?: string }> {
    if (this.ended) return Promise.resolve({ ok: false, error: "the session has ended" });
    if (this.onReplacedExit || this.respawning) return Promise.resolve({ ok: false, error: "already relaunching" });
    const old = this.pty;
    return new Promise((resolve) => {
      let giveUp: NodeJS.Timeout | null = null;
      const start = () => {
        this.respawning = false;
        if (this.ended) { resolve({ ok: false, error: "the session has ended" }); return; }
        this.injectOutput(RESPAWN_MODE_RESET + (options.banner || ""));
        let next: IPty;
        try {
          next = ptyFactory({
            id: this.id,
            cols: this.activeCols,
            rows: this.activeRows,
            cwd: options.cwd || this.liveCwd || this.initialCwd,
            env: { ...(options.env || {}), HOP_SESSION: this.id },
            shell: options.shell,
            command: options.command
          });
        } catch (e) {
          this.endSession({ exitCode: null, signal: null, message: "Session ended" });
          resolve({ ok: false, error: `could not start the new terminal: ${(e as Error)?.message || e}` });
          return;
        }
        this.pty = next;
        this.foregroundProcess = "";
        this.osc7Seen = false;
        this.wirePty(next);
        console.log(`[hay] room=${this.id} relaunched in place`);
        resolve({ ok: true });
      };
      this.onReplacedExit = () => {
        if (giveUp) { clearTimeout(giveUp); giveUp = null; }
        this.respawning = true;
        setTimeout(start, Math.max(0, options.settleMs ?? 2000));
      };
      // The old terminal would not end: leave the room as it is (its exit,
      // whenever it comes, ends the room as any exit would).
      giveUp = setTimeout(() => {
        giveUp = null;
        if (!this.onReplacedExit) return;
        this.onReplacedExit = null;
        resolve({ ok: false, error: "the old terminal did not end" });
      }, Math.max(1000, options.exitTimeoutMs ?? 10_000));
      try {
        old.kill();
      } catch {
        /* already gone: its exit event still comes */
      }
    });
  }

  /** Output that hop itself writes into the terminal (respawn's banner): as if the program had printed it. */
  private injectOutput(data: string) {
    if (!data) return;
    this.lastActivityAt = now();
    this.appendOutput(data);
    this.updateTerminalState(data);
    this.queueOutput(data);
    this.emit("pty_output", { roomId: this.id, data, timestamp: now() });
  }

  attachClient(info: ClientInfo, socket: SocketAdapter) {
    // Output still waiting to go out belongs to the viewers already here;
    // the newcomer's snapshot already contains it.
    this.flushOutput();
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    // Same tab, same room: the newcomer replaces its predecessor. A phone
    // that dropped off the network never sends a close, so its old
    // connection would otherwise sit in presence as a second "iPhone"
    // until TCP gives up on the corpse.
    // The successor INHERITS the size: a phone waking from sleep is the same
    // person at the same viewport. Without this the owner slot went empty
    // (or stayed on the corpse), the new socket saw its own old grid as a
    // foreign one, adopted it at a shrunken font, then reclaimed — a 3-step
    // size bounce on every wake (diagnostic 2026-10-03: 55 -> 32 -> 34 rows
    // in 70ms).
    let inheritsSize = false;
    const ownerTypedAt = this.sizeOwnerTypedAt;
    if (info.deviceKey) {
      for (const [id, peer] of [...this.clients]) {
        if (peer.deviceKey === info.deviceKey && peer.source !== "monitor") {
          if (this.sizeOwnerId === id) inheritsSize = true;
          try { peer.socket.close(); } catch { /* already dead */ }
          this.removeClient(id);
        }
      }
    }

    const client = new ClientState(info, socket);
    this.clients.set(client.id, client);
    if (inheritsSize && this.sizeOwnerId === null) {
      this.sizeOwnerId = client.id;
      this.sizeOwnerTypedAt = ownerTypedAt;
    }
    const created = !this.hasHadClient;
    this.hasHadClient = true;

    socket.send(
      JSON.stringify({
        type: "hello",
        clientId: client.id,
        roomId: this.id,
        color: client.color,
        collabMode: this.collabMode,
        controllerId: this.controllerId,
        created
      } satisfies ServerMessage)
    );

    // Connect-time size claim (see ClientInfo.sizeClaim): after hello, so
    // the client can tell the resulting active_size is its own, and before
    // the snapshot, so the replay is already at the claimed size.
    if (info.sizeClaim === "attach") {
      this.handleResize(client, info.cols, info.rows, "attach");
    }

    socket.send(
      JSON.stringify({
        type: "active_size",
        clientId: this.sizeOwnerId ?? client.id,
        cols: this.activeCols,
        rows: this.activeRows
      } satisfies ServerMessage)
    );

    const replayRequest = Number.isFinite(info.replayBytes) ? Math.floor(info.replayBytes as number) : null;
    const snapshotFlags = () => ({
      alternateScreen: this.alternateScreen,
      cursorHidden: this.cursorHidden,
      keyboardEnhanced: this.keyboardEnhanced,
      mouseReporting: this.mouseReporting,
      mouseSgr: this.mouseSgr
    });
    const sendRawSnapshot = () => {
      socket.send(JSON.stringify({
        type: "snapshot",
        data: boundSnapshotReplay(this.tailOutput(
          replayRequest !== null && replayRequest > 0
            ? Math.min(SNAPSHOT_REPLAY_BYTES, replayRequest)
            : SNAPSHOT_REPLAY_BYTES
        )),
        ...snapshotFlags()
      } satisfies ServerMessage));
    };
    // A raw TAIL can be missing rows incremental TUIs (Claude Code/Ink) never
    // re-emitted within the window. When this client's size differs from the
    // PTY's, the attach resize triggers a full repaint anyway; when sizes are
    // EQUAL nothing would repaint, so nudge: a one-column wiggle (tmux's
    // redraw trick) makes full-screen apps repaint. Raw-path compensation
    // only — a serialized attach is already complete.
    const wiggle = () => {
      if (
        info.nudge !== false &&
        client.cols === this.activeCols &&
        client.rows === this.activeRows &&
        this.activeCols > 4 &&
        !this.ended
      ) {
        const cols = this.activeCols;
        const rows = this.activeRows;
        try { this.pty.resize(cols - 1, rows); } catch { /* pty may be gone */ }
        setTimeout(() => {
          if (this.ended) return;
          // Only bounce back if nobody claimed a different size meanwhile.
          if (this.activeCols === cols && this.activeRows === rows) {
            try { this.pty.resize(cols, rows); } catch { /* pty may be gone */ }
          }
        }, 60);
      }
    };
    // replay=0 is an explicit "live stream only" (size-claim and kick-start
    // sockets): honor it — these connections used to fall through to the
    // DEFAULT cap and silently pull the full 1.5MB tail they never read.
    const wantsSnapshot = this.outputBytes > 0 && replayRequest !== 0;
    const gridForAttach = wantsSnapshot && replayRequest !== null && replayRequest > 0
      && replayRequest <= SERIALIZED_MAX_REQUEST
      ? this.ensureGrid()
      : null;
    // Scrollback rides along in proportion to the ask: a tile's ~64KB request
    // wants the screen (plus enough history for a casual scroll-up), while
    // the web full screen's ~384KB request wants the grid's full depth.
    const serializedScrollback = replayRequest !== null && replayRequest <= 131_072 ? Math.min(200, ATTACH_SCROLLBACK) : ATTACH_SCROLLBACK;
    if (gridForAttach) {
      // Everything already in the ring at THIS moment will be in the
      // serialized screen; everything after it will not (grid writes queue
      // behind the serialize marker). Mute output to this client until the
      // snapshot goes out, retaining the exact withheld chunks for catch-up.
      client.awaitingSnapshot = true;
      client.snapshotCatchUp = [];
      gridForAttach.serialize((serialized) => {
        if (this.ended || !this.clients.has(client.id) || !socket.isOpen()) {
          client.awaitingSnapshot = false;
          client.snapshotCatchUp = [];
          return;
        }
        if (serialized === null) {
          // Raw fallback reads the ring as it stands NOW. Unmute first so
          // nothing new slips into the handoff (raw has no in-band RIS).
          client.awaitingSnapshot = false;
          client.snapshotCatchUp = [];
          sendRawSnapshot();
          wiggle();
          return;
        }
        // Serialization carries the SCREEN but not private modes — the raw
        // tail incidentally carried the app's mode-enable sequences, and
        // clients (each terminal's own mode state) depend on them to route
        // wheel events to the app vs local scrollback and to gate selection.
        // Re-assert them in-band so every client — including ones that never
        // read the separate flags — ends up in the app's actual modes.
        const modeSeq = (this.mouseReporting ? "\x1b[?1002h" + (this.mouseSgr ? "\x1b[?1006h" : "") : "")
          + (this.cursorHidden ? "\x1b[?25l" : "");
        // Catch-up: output that arrived while the snapshot was being
        // serialized. Appended INSIDE the snapshot payload so snapshot and
        // delta land as one atomic parse — no frame between reset and delta.
        // Batched output not yet sent is behind the serialize marker too:
        // flushing now routes it into this client's catch-up.
        this.flushOutput();
        const catchUp = client.snapshotCatchUp.join("");
        socket.send(JSON.stringify({
          type: "snapshot",
          // In-band RIS: every client applies the serialized screen onto a
          // clean slate, including ones that don't reset on their own.
          data: "\x1bc" + serialized + modeSeq + catchUp,
          // (Or more scrollback in the grid than this carried: the web's
          // scroll-to-top reload offers itself.)
          capped: this.outputBytes > SERIALIZED_CAPPED_HINT_BYTES || (gridForAttach.scrollbackLines?.() ?? 0) > serializedScrollback,
          ...snapshotFlags()
        } satisfies ServerMessage));
        client.awaitingSnapshot = false;
        client.snapshotCatchUp = [];
        // No wiggle: the serialized grid IS the current screen.
      }, serializedScrollback);
    } else {
      if (wantsSnapshot) sendRawSnapshot();
      if (replayRequest !== 0) wiggle();
    }

    // Send current cwd to the new client
    socket.send(JSON.stringify({
      type: "cwd_changed",
      cwd: this.liveCwd
    } satisfies ServerMessage));

    this.broadcastPresence();

    socket.onMessage((payload) => {
      const message = safeParseClientMessage(payload);
      if (!message) {
        socket.send(JSON.stringify({ type: "error", message: describeInvalidMessage(payload) } satisfies ServerMessage));
        return;
      }
      this.handleMessage(client.id, message);
    });

    socket.onClose(() => {
      this.removeClient(client.id);
    });

    socket.onError(() => {
      this.removeClient(client.id);
    });
  }

  private handleMessage(clientId: string, message: ClientMessage) {
    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    switch (message.type) {
      case "input":
        this.handleInput(client, message.data, message.passive === true);
        break;
      case "resize":
        this.handleResize(client, message.cols, message.rows, message.claim, message.user === true, message.take === true, message.passive === true);
        break;
      case "typing":
        client.typing = message.active;
        client.lastActive = now();
        this.broadcastPresence();
        break;
      case "toggle_collab":
        this.collabMode = message.enabled;
        this.controllerId = message.enabled ? null : clientId;
        this.broadcastCollab();
        break;
      case "take_control":
        this.collabMode = false;
        this.controllerId = clientId;
        this.broadcastCollab();
        break;
      case "release_control":
        if (this.controllerId === clientId) {
          this.collabMode = true;
          this.controllerId = null;
          this.broadcastCollab();
        }
        break;
      case "ping":
        client.socket.send(JSON.stringify({ type: "pong", t: message.t } satisfies ServerMessage));
        break;
      case "kill_session":
        this.kill(client.name);
        break;
      case "colors":
        this.setClientColors(message.bg, message.fg, client.source);
        break;
      default:
        break;
    }
  }

  private updateTerminalState(data: string) {
    const combined = this.controlSequenceTail + data;
    const tailLength = this.controlSequenceTail.length;
    const risIndex = combined.lastIndexOf("\x1bc");
    // Only reset tracked state for a RIS that ends in this chunk; one entirely
    // inside the carry tail was already applied on the preceding call. Always
    // ignore bytes before the last RIS so carried pre-reset mode enables cannot
    // be parsed again on the next chunk.
    const hasNewRis = risIndex !== -1 && risIndex + 2 > tailLength;
    const stateInput = risIndex !== -1 ? combined.slice(risIndex + 2) : combined;

    // Parse CSI mode sequences (cursor visibility, alternate screen)
    const regex = /\x1b\[\?([0-9;]*)([hl])/g;
    let match: RegExpExecArray | null;
    let nextAlternate = hasNewRis ? false : this.alternateScreen;
    let nextCursorHidden = hasNewRis ? false : this.cursorHidden;

    let nextMouseReporting = hasNewRis ? false : this.mouseReporting;
    let nextMouseSgr = hasNewRis ? false : this.mouseSgr;
    const modesBefore = this.modePrefix();
    if (hasNewRis) this.decModes.clear();
    while ((match = regex.exec(stateInput)) !== null) {
      const params = match[1].split(";").filter(Boolean);
      const mode = match[2];
      for (const param of params) {
        if (TRACKED_DEC_MODES.has(param)) this.decModes.set(param, mode === "h");
        if (param === "25") {
          nextCursorHidden = mode === "l";
        } else if (param === "47" || param === "1047" || param === "1049") {
          nextAlternate = mode === "h";
        } else if (param === "1000" || param === "1002" || param === "1003") {
          // Mouse tracking (any flavor) — lets a reattaching client know it can
          // scroll the app with wheel events instead of coarse Page keys.
          nextMouseReporting = mode === "h";
        } else if (param === "1006") {
          nextMouseSgr = mode === "h";
        }
      }
    }

    // Enhanced keyboard reporting: kitty keyboard protocol (CSI >flags u push /
    // CSI <n u pop / CSI =flags u set) and xterm modifyOtherKeys (CSI >4;n m).
    let nextKeyboardEnhanced = hasNewRis ? false : this.keyboardEnhanced;
    const kbdRegex = /\x1b\[([<>=])[0-9;:]*u|\x1b\[>([0-9;]*)m/g;
    let kbdMatch: RegExpExecArray | null;
    while ((kbdMatch = kbdRegex.exec(stateInput)) !== null) {
      if (kbdMatch[1] !== undefined) {
        nextKeyboardEnhanced = kbdMatch[1] !== "<"; // push/set = on, pop = off
      } else {
        const parts = (kbdMatch[2] ?? "").split(";");
        if (parts[0] === "4") nextKeyboardEnhanced = (parts[1] ?? "0") !== "0";
      }
    }

    let stateChanged = false;
    if (nextMouseReporting !== this.mouseReporting || nextMouseSgr !== this.mouseSgr) {
      this.mouseReporting = nextMouseReporting;
      this.mouseSgr = nextMouseSgr;
      stateChanged = true;
    }
    if (nextAlternate !== this.alternateScreen) {
      if (DEBUG_STATE) {
        console.log(`[hay] room=${this.id} alternateScreen=${nextAlternate}`);
      }
      this.alternateScreen = nextAlternate;
      stateChanged = true;
    }
    if (nextKeyboardEnhanced !== this.keyboardEnhanced) {
      if (DEBUG_STATE) {
        console.log(`[hay] room=${this.id} keyboardEnhanced=${nextKeyboardEnhanced}`);
      }
      this.keyboardEnhanced = nextKeyboardEnhanced;
      stateChanged = true;
    }
    if (nextCursorHidden !== this.cursorHidden) {
      if (DEBUG_STATE) {
        console.log(`[hay] room=${this.id} cursorHidden=${nextCursorHidden}`);
      }
      this.cursorHidden = nextCursorHidden;
      stateChanged = true;
    }

    const modesAfter = this.modePrefix();
    if (modesAfter !== modesBefore) this.emit("modes", modesAfter);

    if (stateChanged) {
      this.emit("pty_state", {
        roomId: this.id,
        alternateScreen: this.alternateScreen,
        cursorHidden: this.cursorHidden,
        timestamp: now()
      });
    }

    // Parse OSC 7 — only scan when ESC is present (fast path: skip most data chunks)
    if (data.includes("\x1b]7;") || this.oscBuffer) {
      this.parseOsc7(data);
    }

    this.trackBells(data);

    this.controlSequenceTail = combined.slice(-CONTROL_SEQUENCE_TAIL);
  }

  // Count attention bells: BEL bytes that are NOT the terminator of an OSC
  // sequence (title updates, OSC 7 cwd reports, clipboard writes all end in
  // BEL and must not register). Tracks OSC state across chunk boundaries; a
  // trailing lone ESC is carried so a split "\x1b]" still opens an OSC.
  private trackBells(data: string) {
    let chunk = data;
    if (this.bellEscCarry) {
      chunk = "\x1b" + chunk;
      this.bellEscCarry = false;
    }
    if (!this.inOscForBells && chunk.indexOf("\x07") === -1) {
      // Fast path: no bell to classify; just keep the cross-chunk OSC state.
      const lastOsc = chunk.lastIndexOf("\x1b]");
      if (lastOsc !== -1) {
        const tail = chunk.slice(lastOsc);
        this.inOscForBells = tail.indexOf("\x07") === -1 && tail.indexOf("\x1b\\") === -1;
      }
      if (chunk.endsWith("\x1b")) this.bellEscCarry = true;
      return;
    }
    let bells = 0;
    let i = 0;
    const len = chunk.length;
    // Each next-position is searched for again only once the scan has
    // passed it. Searching afresh every step was quadratic: an adoption
    // replay (2 MB) of Codex output holds thousands of ST-terminated OSC 8
    // links and few BELs, so every link re-scanned megabytes for the next
    // BEL, and a host restart sat at 100% CPU for half an hour.
    let belAt = -2;
    let stAt = -2;
    let oscAt = -2;
    const next = (at: number, needle: string): number =>
      at === -1 || at >= i ? at : chunk.indexOf(needle, i);
    while (i < len) {
      if (this.inOscForBells) {
        const bel = (belAt = next(belAt, "\x07"));
        const st = (stAt = next(stAt, "\x1b\\"));
        if (bel === -1 && st === -1) {
          i = len;
          break;
        }
        if (bel !== -1 && (st === -1 || bel < st)) {
          this.inOscForBells = false;
          i = bel + 1;
        } else {
          this.inOscForBells = false;
          i = st + 2;
        }
      } else {
        const bel = (belAt = next(belAt, "\x07"));
        const osc = (oscAt = next(oscAt, "\x1b]"));
        if (bel === -1 && osc === -1) break;
        if (bel !== -1 && (osc === -1 || bel < osc)) {
          bells += 1;
          i = bel + 1;
        } else {
          this.inOscForBells = true;
          i = osc + 2;
        }
      }
    }
    if (!this.inOscForBells && chunk.endsWith("\x1b")) this.bellEscCarry = true;
    if (bells > 0) {
      this.bellSeq += bells;
      this.lastBellAt = now();
      this.emit("bell", { roomId: this.id, bellSeq: this.bellSeq, timestamp: this.lastBellAt });
    }
  }

  // Regex: matches OSC 7 with BEL (\x07) or ST (\x1b\\) terminator
  private static readonly OSC7_RE = /\x1b\]7;([^\x07\x1b]*?)(?:\x07|\x1b\\)/g;

  private parseOsc7(data: string) {
    const chunk = this.oscBuffer + data;
    this.oscBuffer = "";

    // Fast regex scan — no allocations when there's no match
    Room.OSC7_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = Room.OSC7_RE.exec(chunk)) !== null) {
      this.handleOsc7Uri(match[1]);
    }

    // Check for a partial OSC 7 at the end of the chunk (split across packets)
    const tailIdx = chunk.lastIndexOf("\x1b]7;");
    if (tailIdx !== -1) {
      const tail = chunk.slice(tailIdx);
      // If the regex didn't consume this position, it's incomplete
      if (tail.indexOf("\x07") === -1 && tail.indexOf("\x1b\\") === -1 && tail.length < 512) {
        this.oscBuffer = tail;
      }
    }
  }

  private handleOsc7Uri(uri: string) {
    // Parse file://hostname/path URI
    try {
      let cwdPath: string;
      if (uri.startsWith("file://")) {
        // Extract path portion, skipping hostname
        const withoutScheme = uri.slice(7);
        const slashIdx = withoutScheme.indexOf("/");
        if (slashIdx === -1) return;
        cwdPath = decodeURIComponent(withoutScheme.slice(slashIdx));
      } else if (uri.startsWith("/")) {
        cwdPath = decodeURIComponent(uri);
      } else {
        return;
      }

      // The shell reports its own cwd, so the lsof fallback has nothing left to
      // add for this room. Retire the PROBE, not the timer: the same tick also
      // samples the foreground process name, and stopping it outright froze
      // that for every OSC 7 room — the session manager then showed whatever
      // was running when the room started, forever.
      this.osc7Seen = true;

      if (cwdPath && cwdPath !== this.liveCwd) {
        if (DEBUG_STATE) {
          console.log(`[hay] room=${this.id} cwd=${cwdPath}`);
        }
        this.liveCwd = cwdPath;
        this.broadcast({ type: "cwd_changed", cwd: cwdPath });
        this.emit("cwd_changed", { roomId: this.id, cwd: cwdPath, timestamp: now() });
      }
    } catch {
      // Malformed URI — ignore
    }
  }

  /**
   * Start polling PID-based cwd as fallback for shells that don't emit OSC 7.
   * Uses a long interval to avoid system overhead (lsof is expensive on macOS).
   * OSC 7 parsing is the primary mechanism; this is a best-effort fallback.
   */
  startCwdPolling(intervalMs = 15000) {
    this.stopCwdPolling();
    // The pid is read on every tick, not once: a keeper-spawned terminal has
    // none until the keeper answers, and bailing out here left every session
    // created after the keeper with no cwd or foreground tracking at all.
    const currentPid = () => (this.pty as unknown as { pid?: number }).pid || 0;

    const updateCwd = (cwdPath: string) => {
      if (cwdPath && cwdPath !== this.liveCwd) {
        if (DEBUG_STATE) {
          console.log(`[hay] room=${this.id} cwd(poll)=${cwdPath}`);
        }
        this.liveCwd = cwdPath;
        this.broadcast({ type: "cwd_changed", cwd: cwdPath });
        this.emit("cwd_changed", { roomId: this.id, cwd: cwdPath, timestamp: now() });
      }
    };

    const poll = () => {
      if (this.ended) return;
      const pid = currentPid();
      if (!pid) return;
      // node-pty exposes the foreground process name (already short, e.g. "vim",
      // "node", "claude"); cheap getter, sampled on the same cadence as cwd.
      const fg = (this.pty as unknown as { process?: string }).process;
      if (typeof fg === "string" && fg) {
        this.foregroundProcess = fg.replace(/^-/, ""); // strip login-shell "-zsh" dash
      }
      if (this.osc7Seen) return; // cwd comes from the shell itself
      if (process.platform === "darwin") {
        runGatedCwdProbe(pid, updateCwd);
      } else if (process.platform === "linux") {
        readlink(`/proc/${pid}/cwd`, (err, target) => {
          if (err || !target) return;
          updateCwd(target);
        });
      }
    };

    // Jitter both the phase and the period: identical timers started together
    // (a `hop restore` brings up dozens of rooms at once) stay in lockstep for
    // the life of the host, turning a per-room poll into a synchronized burst.
    const jitteredInterval = intervalMs + Math.floor(Math.random() * intervalMs);
    this.cwdPollTimer = setInterval(poll, jitteredInterval);
    // Initial poll with a generous delay to not interfere with startup
    setTimeout(poll, 3000 + Math.floor(Math.random() * intervalMs));
  }

  stopCwdPolling() {
    if (this.cwdPollTimer) {
      clearInterval(this.cwdPollTimer);
      this.cwdPollTimer = null;
    }
  }

  kill(by?: string) {
    this.stopCwdPolling();
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    try {
      this.pty.kill();
    } catch (e) {
      /* swallow – PTY may already be dead */
    }
    this.endSession({ exitCode: null, signal: null, message: "Session terminated", by });
  }

  notifySessionRenamed(displayName: string) {
    this.broadcast({ type: "session_renamed", displayName });
  }

  sendSystemInput(data: string, source = "system") {
    if (!data) return;
    // Mid-respawn there is no program to type into yet.
    if (this.respawning) return;
    this.pty.write(data);
    this.emit("pty_input", {
      roomId: this.id,
      clientId: null,
      actor: "system",
      source,
      data,
      timestamp: now()
    });
  }

  private handleInput(client: ClientState, data: string, passive = false) {
    if (!this.collabMode && this.controllerId !== client.id) {
      client.socket.send(
        JSON.stringify({ type: "input_rejected", reason: "Control is locked" } satisfies ServerMessage)
      );
      return;
    }
    client.lastActive = now();
    // Typing keeps the size (and, below, takes it).
    if (this.sizeOwnerId === client.id && client.source !== "monitor" && !passive && !PURE_MOUSE_REPORT.test(data)) {
      this.sizeOwnerTypedAt = now();
    }
    // A real keystroke takes the size: transfer ownership and bring the PTY
    // to the new owner's declared fit immediately, so typing from a phone
    // reshapes the session even before its next resize message arrives.
    // Wheel/mouse reports are reading, not typing — a phone scrolling claude
    // must not take the size from someone typing at a desk.
    // Only from the window the person is in (not passive): a background
    // window's automatic input — a terminal answering a query, scroll keys
    // from a window that missed the app's mouse mode — took the size, the
    // other window took it back, and the session flashed between their two
    // grids (lightscope, 2026-11-06: 192x53 <-> 136x52, 39 times in 5s).
    if (
      client.source !== "monitor" &&
      !passive &&
      this.sizeOwnerId !== client.id &&
      !PURE_MOUSE_REPORT.test(data)
    ) {
      this.sizeOwnerId = client.id;
      this.sizeOwnerTypedAt = now();
      if (client.cols !== this.activeCols || client.rows !== this.activeRows) {
        this.applySize(client, client.cols, client.rows, `typed ${inputShape(data)}`);
      }
    }
    // Mid-respawn there is no program to type into yet.
    if (this.respawning) return;
    this.pty.write(data);
    this.emit("pty_input", { roomId: this.id, clientId: client.id, data, timestamp: now() });
  }

  /** The owner is someone else who is still here and typed recently. */
  private ownerIsActiveTypist(client: ClientState): boolean {
    if (this.sizeOwnerId === null || this.sizeOwnerId === client.id) return false;
    if (!this.clients.has(this.sizeOwnerId)) return false;
    return now() - this.sizeOwnerTypedAt < OWNER_ACTIVE_MS;
  }

  private handleResize(client: ClientState, cols: number, rows: number, claim?: "attach", userClaim = false, take = false, passive = false) {
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
    if (cols < 1 || cols > 500 || rows < 1 || rows > 200) return;

    // Always record the declared fit, applied or not — a later keystroke
    // makes it the PTY size (see handleInput).
    client.cols = cols;
    client.rows = rows;

    // A wall/watch tile may size an unattended session so previews render
    // true, but must never clip a live client by forcing Claude's alternate
    // screen to the tile's grid — and never takes ownership.
    // Only a session no person has sized yet: once someone has (opened it,
    // typed, dragged a window), a preview shows it scaled and leaves it be.
    // Sizing it to the tile, then back to the person's window on the next
    // open, made the app redraw twice per visit — Antigravity reprints its
    // whole conversation on a resize (Jian, 2026-12-12: "opening agy session
    // still seems to go through all its history"; the phone's Sessions grid
    // did it too, without any terminal open).
    if (client.source === "monitor") {
      const hasInteractivePeer = [...this.clients.values()].some(
        (peer) => peer.id !== client.id && peer.source !== "monitor"
      );
      if (!hasInteractivePeer && !this.sizedByPerson) {
        this.applySize(client, cols, rows, "monitor");
      } else if (cols !== this.activeCols || rows !== this.activeRows) {
        this.sendActiveSize(client, this.sizeOwnerId ?? client.id);
      }
      return;
    }

    // A window the person is not in (it reports passive: it lost focus)
    // never sizes the session over someone else here: two windows on one
    // session each re-fitting it — a reconnect, a display change — flipped
    // it between their sizes. It still sizes a session it owns, and one
    // nobody else is attached to.
    if (passive && !take && this.sizeOwnerId !== client.id) {
      const hasInteractivePeer = [...this.clients.values()].some(
        (peer) => peer.id !== client.id && peer.source !== "monitor"
      );
      if (!hasInteractivePeer) {
        this.applySize(client, cols, rows, "owner");
      } else if (cols !== this.activeCols || rows !== this.activeRows) {
        this.sendActiveSize(client, this.sizeOwnerId ?? "");
      }
      return;
    }

    // Opening the session here (claim:"attach") or a deliberate click
    // (user:true) is a user action: strict recency, it takes ownership
    // outright. Whoever was typing elsewhere takes it back with their next
    // keystroke, so misfires self-heal.
    if (take || ((claim === "attach" || userClaim) && !this.ownerIsActiveTypist(client))) {
      if (this.sizeOwnerId !== client.id) this.sizeOwnerTypedAt = 0;
      this.sizeOwnerId = client.id;
      this.applySize(client, cols, rows, take ? "take" : userClaim ? "user-claim" : "attach-claim");
      return;
    }
    if (claim === "attach" || userClaim) {
      // Someone is typing elsewhere: opening here doesn't take their grid.
      // The declaration is kept; this client's first keystroke applies it.
      if (cols !== this.activeCols || rows !== this.activeRows) {
        this.sendActiveSize(client, this.sizeOwnerId!);
      }
      return;
    }

    // The owner's viewport IS the session's size: its refits (rotation,
    // keyboard show/hide, window drag) flow straight through. While nobody
    // owns the size (fresh room, owner detached), any interactive client
    // may size it without claiming it.
    if (this.sizeOwnerId === client.id || this.sizeOwnerId === null) {
      this.applySize(client, cols, rows, "owner");
      return;
    }

    // Not the owner: the declaration is recorded; snap the client back to
    // the shared size — otherwise its local terminal re-wraps the buffer at
    // a size the PTY isn't, and it has no way to learn the real size until
    // the next broadcast.
    if (cols !== this.activeCols || rows !== this.activeRows) {
      this.sendActiveSize(client, this.sizeOwnerId);
    }
  }

  /** A person's window has sized this session (any size not a preview's). */
  private sizedByPerson = false;

  private applySize(client: ClientState, cols: number, rows: number, why: string) {
    if (client.source !== "monitor") this.sizedByPerson = true;
    if (cols !== this.activeCols || rows !== this.activeRows) {
      // Every change, one line: what is still resizing sessions, and why.
      console.log(`[hay] room=${this.id} size ${this.activeCols}x${this.activeRows} -> ${cols}x${rows} by ${client.source || "web"}/${client.name || "?"} (${why})`);
      this.noteResize(client, cols, rows, why);
    }
    // Mid-respawn the old terminal is gone; the new one starts at activeCols×activeRows.
    if (!this.respawning) this.pty.resize(cols, rows);
    this.activeCols = cols;
    this.activeRows = rows;
    this.grid?.resize(cols, rows);
    // Broadcast to the others so they can adopt — and CONFIRM to the
    // applier: a claimant otherwise learns nothing on success and can only
    // distinguish accept from reject by timeout.
    this.broadcastActiveSize(client);
    this.sendActiveSize(client, client.id);
    this.emit("pty_resize", { roomId: this.id, clientId: client.id, cols, rows, timestamp: now() });
  }

  // Resize storm diagnostics: two clients fighting over the size flash the
  // terminal between two grids. When the size changes RESIZE_STORM_COUNT
  // times within RESIZE_STORM_MS, log who and why (once per storm), so the
  // next fight names its cause instead of having to be reproduced. One
  // client alone is not a fight: a window drag resizes about every 100 ms.
  private recentResizes: Array<{ at: number; who: string; size: string; why: string }> = [];
  private lastStormLogAt = 0;
  private noteResize(client: ClientState, cols: number, rows: number, why: string) {
    const t = now();
    this.recentResizes.push({ at: t, who: `${client.id}/${client.source || "web"}/${client.name}`, size: `${cols}x${rows}`, why });
    while (this.recentResizes.length && t - this.recentResizes[0].at > RESIZE_STORM_MS) this.recentResizes.shift();
    if (this.recentResizes.length >= RESIZE_STORM_COUNT && t - this.lastStormLogAt > RESIZE_STORM_MS
      && new Set(this.recentResizes.map((r) => r.who)).size > 1) {
      this.lastStormLogAt = t;
      const trail = this.recentResizes.slice(-8).map((r) => `${r.size} by ${r.who} (${r.why})`).join("; ");
      console.log(`[hay] room=${this.id} resize storm: ${this.recentResizes.length} size changes in ${RESIZE_STORM_MS / 1000}s — ${trail}`);
    }
  }

  private sendActiveSize(client: ClientState, ownerId: string) {
    this.flushOutput();
    client.socket.send(
      JSON.stringify({
        type: "active_size",
        clientId: ownerId,
        cols: this.activeCols,
        rows: this.activeRows
      } satisfies ServerMessage)
    );
  }

  private broadcastActiveSize(client: ClientState) {
    this.flushOutput();
    // Broadcast to OTHER clients (not the one typing)
    const payload = JSON.stringify({
      type: "active_size",
      clientId: client.id,
      cols: client.cols,
      rows: client.rows
    } satisfies ServerMessage);
    for (const c of this.clients.values()) {
      if (c.id !== client.id && c.socket.isOpen()) {
        c.socket.send(payload);
      }
    }
  }

  /**
   * Live output is sent in screen-sized messages, not one per pty read:
   * Codex writes a redraw in ~10 pieces, so one wheel tick was ten
   * WebSocket messages through the tunnel (321 for 30 ticks). Pieces that
   * arrive within OUTPUT_BATCH_MS of each other go out together, capped at
   * OUTPUT_BATCH_MAX_MS after the first so a steady stream still flows.
   */
  private pendingOutput: string[] = [];
  private pendingOutputSince = 0;
  private outputFlushTimer: NodeJS.Timeout | null = null;

  private queueOutput(data: string) {
    if (OUTPUT_BATCH_MS <= 0) { this.broadcast({ type: "output", data }); return; }
    const t = now();
    if (this.pendingOutput.length === 0) this.pendingOutputSince = t;
    this.pendingOutput.push(data);
    if (this.outputFlushTimer) clearTimeout(this.outputFlushTimer);
    if (t - this.pendingOutputSince >= OUTPUT_BATCH_MAX_MS) { this.flushOutput(); return; }
    this.outputFlushTimer = setTimeout(() => this.flushOutput(), OUTPUT_BATCH_MS);
  }

  private flushOutput() {
    if (this.outputFlushTimer) { clearTimeout(this.outputFlushTimer); this.outputFlushTimer = null; }
    if (this.pendingOutput.length === 0) return;
    const data = this.pendingOutput.length === 1 ? this.pendingOutput[0] : this.pendingOutput.join("");
    this.pendingOutput = [];
    this.sendToClients({ type: "output", data });
  }

  private broadcast(message: ServerMessage) {
    // Anything else keeps its place after the output that preceded it.
    if ((message as { type?: string }).type !== "output") this.flushOutput();
    this.sendToClients(message);
  }

  private sendToClients(message: ServerMessage) {
    const payload = JSON.stringify(message);
    const isOutput = (message as { type?: string }).type === "output";
    for (const client of this.clients.values()) {
      // A client whose serialized snapshot is still being prepared must not
      // receive live output yet: the snapshot opens with an in-band RIS, so
      // output sent before it would be ERASED by it — and the serialized
      // grid does not contain those bytes either (they queued behind the
      // serialize marker). That silent loss was 'the screen is stale until
      // the app repaints' on every attach that raced live output. The
      // withheld bytes are delivered as catch-up appended to the snapshot.
      if (isOutput && client.awaitingSnapshot) {
        client.snapshotCatchUp.push((message as { data: string }).data);
        continue;
      }
      if (client.socket.isOpen()) {
        client.socket.send(payload);
      }
    }
  }

  private broadcastPresence() {
    // Monitor tiles are spectators of the UI, not participants — eight live
    // tiles must not read as eight viewers in every session.
    const clients = [...this.clients.values()].filter((c) => c.source !== "monitor").map(toPresence);
    this.broadcast({ type: "presence", clients });
  }

  private broadcastCollab() {
    this.broadcast({ type: "collab", enabled: this.collabMode, controllerId: this.controllerId });
  }

  private removeClient(clientId: string) {
    const wasController = this.controllerId === clientId;
    this.clients.delete(clientId);
    if (this.sizeOwnerId === clientId) {
      // The owner left: the size is up for grabs, so a remaining client's
      // next refit (not just its next keystroke) may take it.
      this.sizeOwnerId = null;
    }
    if (wasController && !this.collabMode) {
      this.collabMode = true;
      this.controllerId = null;
      this.broadcastCollab();
    }
    this.broadcastPresence();
    this.scheduleCleanup();
  }

  private scheduleCleanup() {
    if (CLEANUP_DELAY_MS <= 0) {
      return;
    }
    if (this.clients.size > 0 || this.cleanupTimer) {
      return;
    }
    this.cleanupTimer = setTimeout(() => {
      if (this.clients.size === 0) {
        this.pty.kill();
        this.emit("empty");
      }
    }, CLEANUP_DELAY_MS);
  }

  /**
   * Headless terminal-identity: hop rooms usually start with NO client
   * attached, so an app's startup probes — "what's your background color?"
   * (OSC 10/11), "who are you?" (DA1), "do you support truecolor?"
   * (XTGETTCAP RGB/Tc) — go unanswered, and the app falls back to its most
   * conservative palette. Measured live: Claude Code emits only 256-color
   * SGR in hop while emitting truecolor in iTerm2, purely because iTerm
   * answers these and nobody here did. When a room is headless, the ROOM is
   * the terminal — answer as one (dark background, truecolor-capable).
   * With a client attached, the real terminal answers and we stay silent.
   */
  private answerTerminalQueriesIfHeadless(data: string) {
    if (this.ended) return;
    if (data.indexOf("\x1b") === -1) return;
    let reply = "";
    // OSC 10/11: foreground / background color queries — answered with the
    // LAST VIEWER'S actual colors, so an app that themes itself from the
    // background (Claude Code picks light vs dark this way) matches what the
    // user is really looking at. Falls back to the dark default before any
    // client has ever attached.
    //
    // Answered even while browsers are attached: the web terminal swallows
    // OSC 10/11 without replying, so "a client will answer" was never true
    // for them, and a Codex started with a tile or a viewer open got no
    // reply — it fell back to its dark palette and an unshaded input box
    // (alphagenome, 2026-10-15). Only a local CLI attach sits in a real
    // terminal that answers for itself.
    const answersColors = [...this.clients.values()].some((client) => client.source === "local-cli");
    const osc = (n: number, hex: string) => {
      const p = (i: number) => hex.slice(i, i + 2).repeat(2);
      return `\x1b]${n};rgb:${p(0)}/${p(2)}/${p(4)}\x1b\\`;
    };
    if (!answersColors) {
      if (/\x1b\]10;\?(?:\x07|\x1b\\)/.test(data)) reply += osc(10, this.clientFg);
      if (/\x1b\]11;\?(?:\x07|\x1b\\)/.test(data)) reply += osc(11, this.clientBg);
      // "Dark or light?" (CSI ?996n), the query that goes with mode 2031.
      if (data.includes("\x1b[?996n")) reply += `\x1b[?997;${isDarkHex(this.clientBg) ? 1 : 2}n`;
    }
    // The rest xterm.js answers itself, so only a room nobody watches does.
    if (this.clients.size > 0) {
      if (reply) {
        try { this.pty.write(reply); } catch { /* pty gone */ }
      }
      return;
    }
    // DA1: identify as a VT220-class terminal (matches xterm.js's own reply).
    if (/\x1b\[0?c/.test(data)) reply += "\x1b[?62;22c";
    // DSR 5 (status): "OK".
    if (/\x1b\[5n/.test(data)) reply += "\x1b[0n";
    // XTGETTCAP: confirm truecolor for the two conventional capability names
    // (RGB / Tc, hex-encoded); other capability requests get a valid "not
    // recognized" so the app never hangs waiting.
    const tcap = data.match(/\x1bP\+q([0-9a-fA-F;]+)\x1b\\/g);
    if (tcap) {
      for (const q of tcap) {
        const names = (q.slice(4, -2) || "").split(";"); // strip ESC P + q … ESC \
        for (const hex of names) {
          const name = Buffer.from(hex, "hex").toString("utf8");
          if (name === "RGB" || name === "Tc") reply += `\x1bP1+r${hex}\x1b\\`;
          else reply += `\x1bP0+r${hex}\x1b\\`;
        }
      }
    }
    if (reply) {
      try {
        this.pty.write(reply);
      } catch {
        /* pty gone — nothing to answer */
      }
    }
  }

  // Incremental TUIs paint some rows once and then update other regions for
  // hours. Reconstructing their first grid from any bounded tail can therefore
  // omit cells until the app happens to repaint (for example, on scroll).
  // Begin tracking at TUI entry; dependency loading is shared and normally
  // finishes first, but the callback covers a TUI that starts immediately.
  /**
   * The escape sequences that put a fresh terminal into this app's current
   * modes: the alternate screen first (so the rest apply to it), then each
   * mode that is on, and a hidden cursor. "" for a plain shell.
   */
  modePrefix(): string {
    let alt = "", rest = "";
    for (const [mode, on] of this.decModes) {
      if (mode === "25") { if (!on) rest += "\x1b[?25l"; continue; }
      if (!on) continue;
      if (mode === "1049" || mode === "1047" || mode === "47") alt = `\x1b[?${mode}h`;
      else rest += `\x1b[?${mode}h`;
    }
    return alt + rest;
  }

  /** After an adoption replay: bring the screen grid up from the ring. */
  resumeAfterAdopt() {
    this.startTuiGrid();
  }

  private startTuiGrid() {
    if (!SERIALIZED_ATTACH_ENABLED || this.grid || this.gridStartPending || this.gridUnavailable || this.ended) return;
    if (!this.alternateScreen && !this.mouseReporting) return;
    if (screenGridsAvailable()) {
      this.gridUnavailable = this.ensureGrid() === null;
      return;
    }
    this.gridStartPending = true;
    this.gridPendingSeed = [this.tailOutput(MAX_BUFFER_SIZE)];
    this.gridPendingSeedBytes = this.gridPendingSeed[0].length;
    void loadScreenGridDeps().then((available) => {
      this.gridStartPending = false;
      this.gridUnavailable = !available;
      const seed = this.gridPendingSeed?.join("") ?? "";
      this.gridPendingSeed = null;
      this.gridPendingSeedBytes = 0;
      if (available && !this.ended) {
        this.gridUnavailable = this.ensureGrid(seed) === null;
      }
    });
  }

  // Plain-shell grids remain lazy until the first serialized attach. Creation
  // hydrates from a bounded ring tail; append-only shell output is safely
  // reconstructible from that tail, unlike the incremental TUI path above.
  private static readonly GRID_HYDRATE_BYTES = 2_000_000;
  private ensureGrid(seed?: string): ScreenGrid | null {
    if (!SERIALIZED_ATTACH_ENABLED || this.ended) return this.grid;
    if (!this.grid && screenGridsAvailable()) {
      this.grid = createScreenGrid(this.activeCols, this.activeRows);
      if (this.grid && !this.gridHydrated) {
        this.gridHydrated = true;
        if (this.outputBytes > 0) {
          // Cut at a line boundary (same trick as boundSnapshotReplay) so a
          // slice landing mid-escape-sequence can't garble the parse head.
          let tail = seed ?? this.tailOutput(Room.GRID_HYDRATE_BYTES);
          if (seed === undefined && this.outputBytes > tail.length) {
            const nl = tail.indexOf("\n");
            if (nl !== -1 && nl < 8192) tail = tail.slice(nl + 1);
          }
          // The tail rarely reaches back to where the app set its modes
          // (an adopted room's saved prefix sits at the very front of the
          // ring): put the room's current modes first, or the grid serializes
          // a full-screen app as a plain shell. The tail's own changes win.
          this.grid.write(this.modePrefix() + tail);
        }
      }
    }
    return this.grid;
  }

  /** O(1) append; trims whole chunks from the head past MAX_BUFFER_SIZE. */
  private appendOutput(data: string) {
    if (!data) return;
    if (this.gridPendingSeed) {
      this.gridPendingSeed.push(data);
      this.gridPendingSeedBytes += data.length;
      while (this.gridPendingSeed.length > 1
          && this.gridPendingSeedBytes - this.gridPendingSeed[0].length >= MAX_BUFFER_SIZE) {
        this.gridPendingSeedBytes -= this.gridPendingSeed[0].length;
        this.gridPendingSeed.shift();
      }
      if (this.gridPendingSeed.length === 1 && this.gridPendingSeedBytes > MAX_BUFFER_SIZE) {
        const tail = this.gridPendingSeed[0].slice(-MAX_BUFFER_SIZE);
        this.gridPendingSeed[0] = tail;
        this.gridPendingSeedBytes = tail.length;
      }
    }
    this.outputChunks.push(data);
    this.outputBytes += data.length;
    while (this.outputChunks.length > 1 && this.outputBytes - this.outputChunks[0].length >= MAX_BUFFER_SIZE) {
      this.outputBytes -= this.outputChunks[0].length;
      this.outputStart += this.outputChunks[0].length;
      this.outputChunks.shift();
    }
    // A single chunk larger than the whole cap (giant seed/paste): slice once.
    if (this.outputChunks.length === 1 && this.outputBytes > MAX_BUFFER_SIZE) {
      const only = this.outputChunks[0].slice(this.outputChunks[0].length - MAX_BUFFER_SIZE);
      this.outputStart += this.outputChunks[0].length - only.length;
      this.outputChunks[0] = only;
      this.outputBytes = only.length;
    }
    // Lazily-created grids hydrate from the ring at creation; here the grid
    // (when it exists) just follows along with the delta.
    this.grid?.write(data);
  }

  /**
   * Join at most the last maxBytes of retained output. Every consumer
   * (snapshot replay, preview, persistence) needs only a bounded tail, so the
   * full ring is never flattened.
   */
  private tailOutput(maxBytes: number): string {
    if (this.outputBytes === 0 || maxBytes <= 0) return "";
    const cap = Math.min(maxBytes, this.outputBytes);
    const parts: string[] = [];
    let collected = 0;
    for (let i = this.outputChunks.length - 1; i >= 0 && collected < cap; i--) {
      parts.push(this.outputChunks[i]);
      collected += this.outputChunks[i].length;
    }
    parts.reverse();
    const joined = parts.join("");
    return joined.length > cap ? joined.slice(joined.length - cap) : joined;
  }

  private endSession(payload: { exitCode: number | null; signal: string | null; message: string; by?: string }) {
    if (this.ended) return;
    this.ended = true;
    this.stopCwdPolling();
    this.grid?.dispose();
    this.grid = null;
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    const message = JSON.stringify({ type: "session_ended", ...payload } satisfies ServerMessage);
    for (const client of this.clients.values()) {
      try {
        if (client.socket.isOpen()) {
          client.socket.send(message);
        }
        client.socket.close();
      } catch (e) {
        /* swallow – don't let one bad socket kill the loop */
      }
    }
    this.clients.clear();
    this.emit("session_end", { roomId: this.id, ...payload, timestamp: now() });
    this.emit("empty");
  }

  /**
   * Bounded source for an on-demand screen preview: the terminal's size plus a
   * tail of the raw output (enough to reconstruct the visible screen for the
   * common case of full-repaint TUIs). The actual rendering happens in the
   * daemon, on demand, only when someone is looking — so idle rooms cost nothing.
   */
  getPreviewSource(maxBytes = 65536): { cols: number; rows: number; output: string } {
    return { cols: this.activeCols, rows: this.activeRows, output: this.tailOutput(maxBytes) };
  }

  /**
   * The room's current screen, serialized — IDENTICAL in geometry and bytes
   * to what a live attach snapshots. Previews painted from this cannot
   * disagree with the terminal a click turns them into: that disagreement
   * (daemon-side grids rendering at their own capped size while the room ran
   * at another) was the preview → terminal size change. Modes ride in-band
   * like the attach path so cursor/mouse state present identically too.
   */
  serializeScreen(
    callback: (result: { data: string; cols: number; rows: number; offset: number } | null) => void,
    scrollback = 200
  ) {
    if (this.outputBytes === 0) { callback(null); return; }
    const grid = this.ensureGrid();
    if (!grid) { callback(null); return; }
    // The output cursor this screen reflects: everything in the ring NOW is
    // queued into the grid ahead of the serialize marker, everything that
    // arrives later lands behind it. A consumer that keeps its own parser
    // (the daemon's preview grids) continues from here with /output?since=
    // and never misses or repeats a byte — which is what let it seed from a
    // whole screen instead of a raw tail cut mid-frame (a differential TUI
    // never re-sends the cells such a tail lost: Codex previews stayed
    // partially wrong until the app repainted, 2026-09-09).
    const offset = this.outputStart + this.outputBytes;
    grid.serialize((serialized) => {
      if (serialized === null) { callback(null); return; }
      const modeSeq = (this.mouseReporting ? "\x1b[?1002h" + (this.mouseSgr ? "\x1b[?1006h" : "") : "")
        + (this.cursorHidden ? "\x1b[?25l" : "");
      callback({ data: "\x1bc" + serialized + modeSeq, cols: this.activeCols, rows: this.activeRows, offset });
    }, scrollback);
  }

  /**
   * Incremental output for a persistent consumer-side screen parser (the
   * daemon's preview grids). `since` is an absolute cursor from a previous
   * call's `offset`; the response is exactly the chars appended after it, so
   * parser state carries forward with no arbitrary cut points. A cursor
   * that's unknown, ahead of the stream, fallen off the retained ring, or too
   * far behind to be worth replaying comes back as `reset: true` with a
   * bounded tail and a fresh cursor — the caller re-seeds.
   */
  /**
   * Remember the viewer's terminal colors for headless OSC 10/11 answers.
   * When the background flips between dark and light (a theme switch) and
   * the app asked to hear of it (DEC mode 2031: Claude Code's "Auto (match
   * terminal)" theme), tell it now, as a real terminal would: CSI ?997;1n
   * dark, ;2n light. It then asks the colors again and gets the new ones.
   * xterm.js sends no such notice itself. Not when a real terminal is
   * attached (a local CLI): that one speaks for itself.
   */
  setClientColors(bg?: string | null, fg?: string | null, source?: string | null) {
    if (isPhoneSource(source) && desktopColorsKnown) return;
    const wasDark = isDarkHex(this.clientBg);
    if (bg && HEX6.test(bg)) this.clientBg = bg.toLowerCase();
    if (fg && HEX6.test(fg)) this.clientFg = fg.toLowerCase();
    setDefaultViewerColors(bg, fg, source);
    const dark = isDarkHex(this.clientBg);
    if (dark !== wasDark && this.decModes.get("2031") === true && !this.ended && !this.hasLocalTerminal()) {
      try { this.pty.write(`\x1b[?997;${dark ? 1 : 2}n`); } catch { /* pty gone */ }
    }
  }

  private hasLocalTerminal() {
    return [...this.clients.values()].some((client) => client.source === "local-cli");
  }

  getOutputSince(
    since?: number,
    maxBytes = 1_048_576
  ): { offset: number; data: string; reset: boolean; cols: number; rows: number } {
    const end = this.outputStart + this.outputBytes;
    const dims = { cols: this.activeCols, rows: this.activeRows };
    if (
      typeof since !== "number" ||
      !Number.isFinite(since) ||
      since < this.outputStart ||
      since > end ||
      end - since > maxBytes
    ) {
      return { offset: end, data: this.tailOutput(maxBytes), reset: true, ...dims };
    }
    // The delta from `since` to the end IS the tail of that length, and
    // since >= outputStart guarantees every char of it is still retained.
    const deltaLen = end - since;
    return { offset: end, data: deltaLen === 0 ? "" : this.tailOutput(deltaLen), reset: false, ...dims };
  }

  /**
   * A bounded tail of the raw output, for persisting across a host restart so
   * `hop restore` can replay the last screen of a plain-shell session. Returns
   * an empty string for an empty buffer so callers can skip writing a file.
   */
  getPersistableBuffer(maxBytes = 65536): string {
    return this.tailOutput(maxBytes);
  }

  hasEnded() {
    return this.ended;
  }

  getSummary(): RoomSummary {
    const localCliCount = [...this.clients.values()].filter((client) => client.source === "local-cli").length;
    // The foreground process name comes from the poll tick, never from a live
    // read here. node-pty's `.process` getter is a synchronous native call, and
    // /rooms summarizes EVERY room in one request — 57 of them on this host —
    // so the "cheap getter" it was billed as cost one blocking syscall per room
    // per request, several times a minute. That is a request-path cost the
    // terminal websockets share, and it tracked the host's multi-second
    // event-loop stalls (2026-09-01: /rooms at 155-817ms with stalls to match,
    // which is what made scrolling judder). The polled sample is the same
    // getter read on a jittered timer, so nothing is lost but the stall.
    const foregroundProcess = this.foregroundProcess;
    return {
      id: this.id,
      cwd: this.initialCwd,
      liveCwd: this.liveCwd,
      foregroundProcess,
      lastActivityAt: this.lastActivityAt,
      bellSeq: this.bellSeq,
      lastBellAt: this.lastBellAt,
      clientCount: [...this.clients.values()].filter((c) => c.source !== "monitor").length,
      localCliCount
    };
  }
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private ptyFactory: PtyFactory;

  constructor(ptyFactory: PtyFactory) {
    this.ptyFactory = ptyFactory;
    // Start loading the headless deps now so the first attach can serialize;
    // rooms hydrate their grid from the ring when the load wins the race late.
    if (SERIALIZED_ATTACH_ENABLED) void loadScreenGridDeps();
  }

  getRoom(roomId: string, initialSize: { cols: number; rows: number }, cwdOrOptions: string | RoomCreateOptions) {
    const existing = this.rooms.get(roomId);
    // Never hand out a room that already ended — its poll/cleanup are dead and
    // its pty is (supposed to be) gone. Replace it with a fresh generation.
    if (existing && !existing.hasEnded()) {
      return existing;
    }
    const options = typeof cwdOrOptions === "string"
      ? { cwd: cwdOrOptions }
      : cwdOrOptions;
    if (!options.cwd) {
      throw new Error(`[RoomManager] cwd is required when creating room "${roomId}"`);
    }
    const room = new Room(roomId, this.ptyFactory, initialSize, options);
    room.on("empty", () => {
      // Generation-safe delete: only remove the mapping if it still points at
      // THIS room. A late 'empty' from a dead generation must not evict a
      // freshly created successor under the same id.
      if (this.rooms.get(roomId) === room) {
        this.rooms.delete(roomId);
      }
    });
    this.rooms.set(roomId, room);
    return room;
  }

  hasRoom(roomId: string) {
    return this.rooms.has(roomId);
  }

  /**
   * Re-create a room around a terminal that is ALREADY running (pty-keeper):
   * no spawn, the given terminal and its output so far. Used when a host
   * restarts — the agents never noticed.
   */
  adoptRoom(roomId: string, size: { cols: number; rows: number }, cwd: string, pty: unknown, replay: string, modePrefix = "") {
    const existing = this.rooms.get(roomId);
    if (existing && !existing.hasEnded()) return existing;
    // modePrefix: the modes the app had set when the last host saw it (see
    // Room.modePrefix). Applied BEFORE the replay, so anything the app
    // changed since still wins.
    const room = new Room(roomId, (() => pty) as unknown as PtyFactory, size, { cwd, adoptReplay: modePrefix + replay });
    room.on("empty", () => {
      if (this.rooms.get(roomId) === room) {
        this.rooms.delete(roomId);
      }
    });
    this.rooms.set(roomId, room);
    room.resumeAfterAdopt();
    return room;
  }

  /**
   * Relaunch a live room's program in place (Room.respawn) through this
   * manager's terminal factory — an adopted room's own factory only hands
   * back the terminal it adopted.
   */
  respawnRoom(roomId: string, options: RoomRespawnOptions): Promise<{ ok: boolean; error?: string }> {
    const room = this.rooms.get(roomId);
    if (!room || room.hasEnded()) return Promise.resolve({ ok: false, error: "no such session" });
    return room.respawn(this.ptyFactory, options);
  }

  closeRoom(roomId: string) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    try {
      room.kill();
    } catch (e) {
      /* swallow – ensure we still remove the room from the map */
    }
    this.rooms.delete(roomId);
  }

  closeAll() {
    for (const roomId of this.rooms.keys()) {
      this.closeRoom(roomId);
    }
  }

  getRoomPreviewSource(id: string, maxBytes?: number) {
    const room = this.rooms.get(id);
    return room ? room.getPreviewSource(maxBytes) : null;
  }

  serializeRoomScreen(
    id: string,
    callback: (result: { data: string; cols: number; rows: number; offset: number } | null) => void,
    scrollback?: number
  ) {
    const room = this.rooms.get(id);
    if (!room) { callback(null); return; }
    room.serializeScreen(callback, scrollback);
  }

  getRoomOutputSince(id: string, since?: number, maxBytes?: number) {
    const room = this.rooms.get(id);
    return room ? room.getOutputSince(since, maxBytes) : null;
  }

  /**
   * Snapshot every live room's tail buffer for persistence across a host
   * restart. Rooms with no output are omitted. The host script writes these to
   * disk on shutdown; `hop restore` replays them as `seedOutput`.
   */
  getPersistableBuffers(maxBytes?: number): Array<{ id: string; output: string }> {
    const out: Array<{ id: string; output: string }> = [];
    for (const room of this.rooms.values()) {
      const output = room.getPersistableBuffer(maxBytes);
      if (output) out.push({ id: room.id, output });
    }
    return out;
  }

  listRooms(): RoomSummary[] {
    return Array.from(this.rooms.values()).map((room) => room.getSummary());
  }
}
