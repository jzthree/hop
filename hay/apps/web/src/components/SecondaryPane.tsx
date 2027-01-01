import { agentsOffered } from "../utils/agents";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { installTerminalLinks } from "../utils/terminalLinks";
import { pauseCoveredTerminal } from "../utils/terminalPaint";
import { codexDraftSelection, installTerminalCopy } from "../utils/terminalCopy";
import type { OpenView } from "../utils/viewLinks";
import { attachScrollFlywheel, batchWheelInput } from "../utils/scrollFlywheel";
import { installDragSelect } from "../utils/dragSelect";
import { bufferLooksLikeClaude } from "../utils/voiceHold";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { keepAltScreenHeight, safeParseServerMessage } from "hay-shared";
import { PaneButtons, PaneIcon, type DragHandle } from "./PaneLayout";
import { enableMathHover } from "../utils/mathLinkProvider";
import { getMathTip } from "../utils/mathTooltip";
import type { Side } from "../utils/paneTree";
import { currentWsBase, noteSocketClosed } from "../utils/localLink";
import { watchLiveness } from "../utils/socketLiveness";
import { sendColors } from "../utils/viewerColors";

// A lightweight additional pane: its own WS attach + xterm for one session,
// typing forwarded when focused. A FOCUSED pane claims its box size (crisp
// 1:1, like the primary); an unfocused one renders the room's elected size
// scaled to fit, so it can watch a session without fighting the primary
// viewer — or your phone — over the shared PTY size.
//
// Kept minimal by design (no optimistic echo, no find, no touch layer): the
// full-featured primary terminal is where heavy interaction happens; panes
// are for driving a fleet. Desktop-only. Its title bar is the drag handle
// for re-docking (see PaneLayout) and carries the split / zoom / swap /
// close controls.

type Props = {
  sessionName: string;
  procLabel?: string;
  wsUrl: string;
  userName: string;
  cols: number;
  rows: number;
  fontSize: number;
  theme: object;
  focused: boolean;
  zoomed?: boolean;
  mac?: boolean;
  dragHandle?: DragHandle;
  onFocus: () => void;
  onClose: () => void;
  onOpenView: OpenView;
  onPromote?: () => void;
  onSplit?: (side: Side) => void;
  onZoom?: () => void;
};

export const SecondaryPane = ({
  sessionName,
  procLabel,
  wsUrl,
  userName,
  cols,
  rows,
  fontSize,
  theme,
  focused,
  zoomed = false,
  mac = true,
  dragHandle,
  onFocus,
  onClose,
  onOpenView,
  onPromote,
  onSplit,
  onZoom
}: Props) => {
  const procLabelRef = useRef(procLabel);
  procLabelRef.current = procLabel;
  const hostRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const themeRef = useRef(theme as { background?: string; foreground?: string });
  themeRef.current = theme as { background?: string; foreground?: string };
  const [status, setStatus] = useState<"connecting" | "connected" | "ended" | "closed">("connecting");
  const [scale, setScale] = useState(1);
  const [activity, setActivity] = useState(false);
  const sizeRef = useRef({ cols, rows });
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const fitRef = useRef<() => void>(() => {});

  // Terminal + connection lifecycle.
  useEffect(() => {
    if (!hostRef.current) return;
    const term = new Terminal({
      cols: sizeRef.current.cols,
      rows: sizeRef.current.rows,
      fontSize,
      macOptionClickForcesSelection: true,
      // Decorations (inline hop view cards, utils/viewBlocks.ts) are a
      // proposed xterm API; this is the switch that lets them register.
      allowProposedApi: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      theme: theme as never,
      scrollback: 2000,
      convertEol: false
    });
    keepAltScreenHeight(term);
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    enableMathHover(term, getMathTip());
    term.open(hostRef.current);
    pauseCoveredTerminal(term);
    const uninstallLinks = installTerminalLinks(term, onOpenView);
    const uninstallCopy = installTerminalCopy(
      term,
      () => /^codex$/i.test(procLabelRef.current || "") ? codexDraftSelection(term) : "",
      {
        paste: (text, fallback) => {
          if (!fallback) return false;
          term.paste(text);
          return true;
        }
      }
    );
    // Plain drag selects in Claude/Codex/Antigravity panes even when they track
    // the mouse; the wheel still reaches them. See utils/dragSelect.ts.
    const uninstallDragSelect = installDragSelect(term as never, hostRef.current, () =>
      agentsOffered().some((a) => [a.id, a.command].includes((procLabelRef.current || "").toLowerCase())) || bufferLooksLikeClaude(term as never));
    termRef.current = term;
    let lastOutputAt = 0;
    const detachWheel = attachScrollFlywheel(hostRef.current, () => termRef.current, {
      linesPerNotch: 4,
      connection: () => wsRef.current,
      lineHeightPx: () => ((term as any)._core?._renderService?.dimensions?.css?.cell?.height) || fontSize,
      lastOutputAt: () => lastOutputAt
    });

    let shouldReconnect = true;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    // The "connecting" label waits out a grace window on RECONNECTS, so a
    // sub-second drop repaints nothing. First connect shows honestly.
    let chromeTimer = 0;
    let everConnected = false;
    const showConnecting = () => {
      if (!everConnected) { setStatus("connecting"); return; }
      window.clearTimeout(chromeTimer);
      chromeTimer = window.setTimeout(() => setStatus("connecting"), 1200);
    };

    const connect = () => {
      // The fast path while it works, else the tunnel url this pane was given.
      const base = currentWsBase(wsUrl);
      const sep = base.includes("?") ? "&" : "?";
      const url = `${base}${sep}room=${encodeURIComponent(sessionName)}&name=${encodeURIComponent(userName + " (pane)")}` +
          `&cols=${sizeRef.current.cols}&rows=${sizeRef.current.rows}`;
      const ws = new WebSocket(url);
      watchLiveness(ws); // a hung or silently dead socket closes, and so reconnects
      wsRef.current = ws;
      showConnecting();
      let opened = false;
      ws.onopen = () => {
        opened = true;
        everConnected = true;
        sendColors(ws, themeRef.current);
        attempt = 0; // a healed link earns a fresh immediate retry next time
        window.clearTimeout(chromeTimer);
        setStatus("connected");
      };
      ws.onmessage = (event) => {
        const message = safeParseServerMessage(String(event.data));
        if (!message) return;
        if (message.type === "output") {
          lastOutputAt = performance.now();
          term.write(message.data);
          if (!focusedRef.current && message.data.trim()) setActivity(true);
        } else if (message.type === "snapshot") {
          term.reset();
          // The replay tail can't contain modes the app enabled once at
          // startup — seed them from the server-tracked flags so the pane
          // renders into the right buffer, and so xterm itself encodes wheel
          // events (SGR) that our onData then forwards: wheel-scrolling a
          // Claude pane scrolls Claude.
          let prelude = "";
          if (message.alternateScreen) prelude += "\x1b[?1049h";
          // Explicit DISABLES when the server says off: xterm mouse state from
          // a previous connection must never survive into a session whose app
          // has no mouse mode (it would turn mouse movement into junk input).
          prelude += message.mouseReporting ? "\x1b[?1002h" : "\x1b[?1000l\x1b[?1002l\x1b[?1003l";
          prelude += message.mouseSgr ? "\x1b[?1006h" : "\x1b[?1006l";
          // Re-assert private modes after message.data too: serialized
          // snapshots start with RIS (\x1bc), which resets prelude modes.
          const coda = (message.mouseReporting ? "\x1b[?1002h" + (message.mouseSgr ? "\x1b[?1006h" : "") : "")
            + (message.bracketedPaste ? "\x1b[?2004h" : "")
            + (message.cursorHidden ? "\x1b[?25l" : "");
          term.write(prelude + message.data + coda, () => term.scrollToBottom());
        } else if (message.type === "session_ended") {
          shouldReconnect = false;
          window.clearTimeout(chromeTimer);
          setStatus("ended");
        } else if (message.type === "active_size") {
          // Someone else became active — follow the room's elected size. A
          // focused pane owns the size (it just claimed its box), so it
          // ignores foreign elections until the next box change.
          if (message.cols >= 2 && message.rows >= 2 && !focusedRef.current &&
              (message.cols !== sizeRef.current.cols || message.rows !== sizeRef.current.rows)) {
            sizeRef.current = { cols: message.cols, rows: message.rows };
            term.resize(message.cols, message.rows);
            requestAnimationFrame(fit);
          }
        }
      };
      ws.onclose = () => {
        noteSocketClosed(url, opened);
        if (!shouldReconnect) return;
        showConnecting();
        // Immediate first retry: most drops are a tunnel blip that has
        // already healed; backoff starts once that retry has failed.
        const delay = attempt === 0 ? 0 : Math.min(1000 * 2 ** (attempt - 1), 15000);
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };
    connect();

    // Typing routes to the session (input only — never resize).
    const dataSub = term.onData(batchWheelInput((data) => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data, ...(document.hasFocus() ? {} : { passive: true }) }));
      }
    }));

    // A pane is a viewport. When FOCUSED it auto-fits like the main terminal:
    // it computes cols/rows for its box and CLAIMS that size (resize → wins the
    // active-size election), rendering crisp 1:1. When UNFOCUSED it can't claim
    // without fighting other viewers, so it renders the room's elected size
    // scaled to fit (letterboxed) — resizing its own term would garble output,
    // which was wrapped by the PTY at the room's width.
    const fitFocused = () => {
      // FitAddon computes cols/rows from measured font metrics. Guard hard
      // against unready metrics: an early read once produced garbage cell
      // sizes and CLAIMED 432x60 onto real sessions, re-wrapping their
      // scrollback everywhere. Never claim an implausible size.
      const dims = fitAddon.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return;
      const cols = Math.floor(dims.cols);
      const rows = Math.floor(dims.rows);
      if (cols < 20 || cols > 320 || rows < 6 || rows > 120) return;
      if (cols !== sizeRef.current.cols || rows !== sizeRef.current.rows) {
        sizeRef.current = { cols, rows };
        term.resize(cols, rows);
        const ws = wsRef.current;
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
      setScale(1);
    };
    const scaleToFit = () => {
      const box = boxRef.current;
      const inner = hostRef.current;
      if (!box || !inner) return;
      const bw = box.clientWidth - 8;
      const bh = box.clientHeight - 8;
      const iw = inner.scrollWidth;
      const ih = inner.scrollHeight;
      if (iw > 0 && ih > 0 && bw > 0 && bh > 0) setScale(Math.min(bw / iw, bh / ih, 1.4));
    };
    const fit = () => (focusedRef.current ? fitFocused() : scaleToFit());
    fitRef.current = fit;
    const ro = new ResizeObserver(fit);
    if (boxRef.current) ro.observe(boxRef.current);
    const fitTimer = window.setTimeout(fit, 300);

    return () => {
      shouldReconnect = false;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      window.clearTimeout(chromeTimer);
      window.clearTimeout(fitTimer);
      ro.disconnect();
      detachWheel();
      dataSub.dispose();
      try { wsRef.current?.close(); } catch { /* ignore */ }
      uninstallLinks();
      uninstallCopy();
      uninstallDragSelect();
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionName, wsUrl]);

  useEffect(() => {
    if (termRef.current) termRef.current.options.fontSize = fontSize;
  }, [fontSize]);
  // A theme switch reaches this pane at once, as it does the main terminal.
  useEffect(() => {
    const t = termRef.current;
    if (!t) return;
    t.options.theme = theme as never;
    t.refresh(0, t.rows - 1);
    sendColors(wsRef.current, theme as { background?: string; foreground?: string });
  }, [theme]);

  useEffect(() => {
    if (focused) { termRef.current?.focus(); setActivity(false); }
    // Focus change flips fit mode: gaining focus claims the box size (crisp),
    // losing it falls back to letterbox.
    requestAnimationFrame(() => fitRef.current());
  }, [focused]);

  const k = (m: string, o: string) => (mac ? m : o);
  const swallow = (e: ReactPointerEvent) => e.stopPropagation();

  return (
    <div
      className={`secondary-pane${focused ? " focused" : ""}${zoomed ? " zoomed" : ""}`}
      onMouseDown={onFocus}
    >
      <div
        className="secondary-pane-bar"
        onPointerDown={dragHandle?.onPointerDown}
        title={dragHandle ? "Drag to move this pane" : undefined}
      >
        {activity && !focused && <span className="secondary-pane-dot" title="New output" />}
        <span className="secondary-pane-name">{sessionName}</span>
        {procLabel ? <span className="secondary-pane-proc">{procLabel}</span> : null}
        <span className={`secondary-pane-status ${status}`}>{status === "connected" ? "" : status}</span>
        <span className="pane-actions">
          {onSplit && onZoom && (
            <PaneButtons label={sessionName} mac={mac} zoomed={zoomed} onSplit={onSplit} onZoom={onZoom} />
          )}
          {onPromote && (
            <button
              type="button"
              className="pane-btn"
              aria-label={`Swap ${sessionName} with primary`}
              title={`Swap with primary (${k("⌘⇧E", "Ctrl+Shift+E")})`}
              onPointerDown={swallow}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => { e.stopPropagation(); onPromote(); }}
            >
              <PaneIcon kind="swap" />
            </button>
          )}
          <button
            type="button"
            className="pane-btn"
            aria-label={`Close pane ${sessionName}`}
            title={`Close pane (${k("⌘⇧K", "Ctrl+Shift+K")})`}
            onPointerDown={swallow}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => { e.stopPropagation(); onClose(); }}
          >
            <PaneIcon kind="close" />
          </button>
        </span>
      </div>
      <div className="secondary-pane-box" ref={boxRef}>
        <div className="secondary-pane-scale" style={{ transform: `scale(${scale})` }}>
          <div ref={hostRef} />
        </div>
      </div>
    </div>
  );
};
