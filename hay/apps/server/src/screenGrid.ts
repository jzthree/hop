// Server-side screen state — the authoritative grid behind serialized attach.
//
// The attach snapshot used to be a raw byte TAIL of the output ring. For
// incremental TUIs (Claude Code/Ink) a tail is structurally incomplete: rows
// that haven't changed recently were emitted before the tail window began, so
// a freshly attached client rendered holes until the app happened to repaint.
// That is the whole "have to scroll before it renders correctly" bug — the
// wheel event reaches the app through mouse reporting and provokes a redraw
// that resends the pixels the snapshot never carried.
//
// Feeding the room's output through a headless terminal instead means every
// attach can serialize the complete current screen — a few KB, always whole —
// and the resize "wiggle" repaint trick becomes unnecessary on this path.
//
// Loaded lazily and failure-tolerant: when @xterm/headless is unavailable a
// room silently falls back to the raw-tail snapshot (+ wiggle), so a broken
// dependency degrades to the old behavior instead of breaking attach.

import { keepAltScreenHeight } from "hay-shared";
import { injectHyperlinks } from "./hyperlinks";

type HeadlessCell = { getChars(): string; getWidth(): number; extended?: { urlId?: number } };
type HeadlessTerminal = {
  rows?: number;
  cols?: number;
  buffer?: { active: { type?: string; baseY?: number; length: number; getLine(y: number): { getCell(x: number): HeadlessCell | undefined; translateToString?(trimRight?: boolean): string } | undefined } };
  // Internals the serialize addon drops (OSC 8 targets); read guardedly.
  _core?: { _oscLinkService?: { getLinkData(id: number): { uri?: string } | undefined; _dataByLinkId?: Map<number, unknown> } };
  write(data: string, callback?: () => void): void;
  resize(cols: number, rows: number): void;
  loadAddon(addon: unknown): void;
  onResize(listener: (size: { cols: number; rows: number }) => void): unknown;
  dispose(): void;
};

type SerializeAddonLike = {
  serialize(options?: { scrollback?: number }): string;
};

type GridDeps = {
  Terminal: new (options: Record<string, unknown>) => HeadlessTerminal;
  SerializeAddon: new () => SerializeAddonLike;
};

// Scrollback lines the grid retains (and serialized attaches can carry).
// This bounds host memory per room — deeper history stays in the raw output
// ring and reaches clients through the existing deep-history replay path.
export const GRID_SCROLLBACK = (() => {
  const env = Number(process.env.HAY_GRID_SCROLLBACK);
  return Number.isFinite(env) && env >= 0 ? Math.floor(env) : 1000;
})();
// Preserve ordinary shrink/grow sequences exactly while bounding an abusive
// resize storm's retained work behind a single xterm write marker.
const MAX_QUEUED_RESIZE_TRANSITIONS = 256;

let deps: GridDeps | null = null;
let loading: Promise<boolean> | null = null;

export const screenGridsAvailable = (): boolean => deps !== null;

export const loadScreenGridDeps = (): Promise<boolean> => {
  if (deps) return Promise.resolve(true);
  if (loading) return loading;
  loading = (async () => {
    try {
      // Some xterm builds touch browser globals at import time; shim the few
      // they reach for (same trick the daemon uses for preview rendering).
      const g = globalThis as Record<string, unknown>;
      if (!g.window) g.window = g;
      if (!g.self) g.self = g;
      const [headless, serialize] = await Promise.all([
        import("@xterm/headless"),
        import("@xterm/addon-serialize")
      ]);
      // Both packages ship UMD/CJS: under Node's ESM interop the named
      // exports may only exist on `default`, so check both shapes.
      type HeadlessModule = { Terminal?: GridDeps["Terminal"]; default?: { Terminal?: GridDeps["Terminal"] } };
      type SerializeModule = { SerializeAddon?: GridDeps["SerializeAddon"]; default?: { SerializeAddon?: GridDeps["SerializeAddon"] } };
      const Terminal = (headless as HeadlessModule).Terminal ?? (headless as HeadlessModule).default?.Terminal;
      const SerializeAddon = (serialize as SerializeModule).SerializeAddon
        ?? (serialize as SerializeModule).default?.SerializeAddon;
      if (typeof Terminal !== "function" || typeof SerializeAddon !== "function") {
        console.log("[hay] serialized attach unavailable (xterm exports not found) — raw-tail snapshots");
        return false;
      }
      deps = { Terminal, SerializeAddon };
      return true;
    } catch (error) {
      console.log(`[hay] serialized attach unavailable (${(error as Error)?.message || "load failed"}) — raw-tail snapshots`);
      return false;
    }
  })();
  return loading;
};

export type ScreenGrid = {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /**
   * Serialize AFTER everything already written has been parsed (xterm's
   * write path is asynchronous). Calls back with null on failure so the
   * caller can fall back to the raw-tail snapshot. `scrollback` bounds how
   * many history lines ride along (tiles need far fewer than a full screen).
   */
  serialize(callback: (data: string | null) => void, scrollback?: number): void;
  /** The words on the screen, after everything already written has been parsed; null on failure. */
  screenText?(callback: (screen: { text: string; fullScreen: boolean } | null) => void): void;
  /** History lines the grid holds above its screen. */
  scrollbackLines?(): number;
  dispose(): void;
};

// The serialize addon drops OSC 8 hyperlinks; put them back from the
// buffer's own link ids (see hyperlinks.ts). Skipped outright when the grid
// has registered no link at all — the common case, at no cost.
const withHyperlinks = (term: HeadlessTerminal, serialized: string, scrollback: number): string => {
  try {
    const svc = term._core?._oscLinkService;
    const buf = term.buffer?.active;
    if (!svc || !buf || !term.rows) return serialized;
    if (svc._dataByLinkId && svc._dataByLinkId.size === 0) return serialized;
    const rowCount = Math.min(buf.length, scrollback + term.rows);
    return injectHyperlinks(serialized, {
      cols: term.cols ?? 0, startRow: buf.length - rowCount, rowCount,
      getCell: (y, x) => { const c = buf.getLine(y)?.getCell(x); return c ? { chars: c.getChars(), width: c.getWidth(), urlId: c.extended?.urlId || 0 } : null; },
      uriOf: (id) => svc.getLinkData(id)?.uri
    });
  } catch {
    return serialized;
  }
};

// The serialize addon puts the cursor back with RELATIVE moves, counted from
// where its own text left off — and after a row written to the last column
// it counts from one past the edge, where xterm clamps first: the replayed
// cursor landed one cell left. Antigravity's status line ends at the right
// edge, so every snapshot of agy misplaced its cursor, and what agy drew next
// (the letter typed) landed on the wrong cell in the browser. The live
// screen's own position, absolute, ends the snapshot.
type CursorBuffer = { cursorX?: number; cursorY?: number };
const withCursor = (term: HeadlessTerminal, serialized: string): string => {
  try {
    const buf = term.buffer?.active as CursorBuffer | undefined;
    const x = buf?.cursorX, y = buf?.cursorY;
    // Under origin mode a position counts from the scroll region, unknown here.
    if (!Number.isInteger(x) || !Number.isInteger(y) || (term as { modes?: { originMode?: boolean } }).modes?.originMode) return serialized;
    return `${serialized}\x1b[${(y as number) + 1};${Math.min(x as number, Math.max(0, (term.cols ?? 1) - 1)) + 1}H`;
  } catch {
    return serialized;
  }
};

export const createScreenGrid = (cols: number, rows: number): ScreenGrid | null => {
  if (!deps) return null;
  let term: HeadlessTerminal;
  let addon: SerializeAddonLike;
  try {
    term = new deps.Terminal({
      cols: Math.max(2, cols),
      rows: Math.max(1, rows),
      scrollback: GRID_SCROLLBACK,
      allowProposedApi: true
    });
    keepAltScreenHeight(term);
    addon = new deps.SerializeAddon();
    term.loadAddon(addon);
  } catch {
    return null;
  }
  let disposed = false;
  let coalescibleResizes: number[] | null = null;
  return {
    write(data: string) {
      if (disposed) return;
      // Output is an ordering boundary: a later resize must run after it,
      // rather than coalescing into a resize marker queued before it.
      if (data) coalescibleResizes = null;
      try { term.write(data); } catch { /* parser hiccup — next write continues */ }
    },
    resize(nextCols: number, nextRows: number) {
      if (disposed) return;
      const cols = Math.max(2, nextCols);
      const rows = Math.max(1, nextRows);
      if (coalescibleResizes) {
        if (coalescibleResizes.length < MAX_QUEUED_RESIZE_TRANSITIONS * 2) {
          coalescibleResizes.push(cols, rows);
        } else {
          coalescibleResizes[coalescibleResizes.length - 2] = cols;
          coalescibleResizes[coalescibleResizes.length - 1] = rows;
        }
        return;
      }
      const scheduled = [cols, rows];
      coalescibleResizes = scheduled;
      try {
        // xterm parses write() asynchronously. Queue the resize behind every
        // earlier byte so room order stays PTY output → SIGWINCH, while later
        // writes naturally queue behind this callback's synchronous resize.
        // Consecutive resizes share this marker. Replay ordinary geometry
        // changes exactly: shrink/grow transitions mutate xterm's grid even
        // without output. Only an abusive overflow degrades to the latest size.
        term.write("", () => {
          if (disposed) return;
          if (coalescibleResizes === scheduled) coalescibleResizes = null;
          for (let i = 0; i < scheduled.length; i += 2) {
            try { term.resize(scheduled[i], scheduled[i + 1]); } catch { /* keep previous size */ }
          }
        });
      } catch {
        if (coalescibleResizes === scheduled) coalescibleResizes = null;
      }
    },
    serialize(callback: (data: string | null) => void, scrollback: number = GRID_SCROLLBACK) {
      if (disposed) { callback(null); return; }
      // A later resize must not move ahead of this point-in-time snapshot.
      coalescibleResizes = null;
      try {
        // An empty write's callback fires once all queued data has parsed —
        // the serialize then reflects every byte up to this attach.
        term.write("", () => {
          if (disposed) { callback(null); return; }
          try {
            const sb = Math.max(0, Math.min(scrollback, GRID_SCROLLBACK));
            callback(withCursor(term, withHyperlinks(term, addon.serialize({ scrollback: sb }), sb)));
          } catch {
            callback(null);
          }
        });
      } catch {
        callback(null);
      }
    },
    screenText(callback) {
      if (disposed) { callback(null); return; }
      // As serialize: a later resize stays behind this read.
      coalescibleResizes = null;
      try {
        term.write("", () => {
          if (disposed) { callback(null); return; }
          try {
            const buf = term.buffer!.active;
            const top = buf.baseY ?? Math.max(0, buf.length - (term.rows ?? 0));
            const lines: string[] = [];
            for (let y = top; y < top + (term.rows ?? 0); y++) lines.push(buf.getLine(y)?.translateToString?.(true) ?? "");
            callback({ text: lines.join("\n"), fullScreen: buf.type === "alternate" });
          } catch {
            callback(null);
          }
        });
      } catch {
        callback(null);
      }
    },
    scrollbackLines() {
      try { return Math.max(0, (term.buffer?.active.length ?? 0) - (term.rows ?? 0)); } catch { return 0; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try { term.dispose(); } catch { /* already gone */ }
    }
  };
};
