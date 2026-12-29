import { WebLinksAddon } from "@xterm/addon-web-links";
import type { Terminal } from "@xterm/xterm";
import { cellAtPoint, oscUrlAtCell, urlAtCell } from "./urlAtCell";
import { openTerminalLink, parseViewLink, type OpenView } from "./viewLinks";

/** Resolve both a titled OSC 8 link and a URL the TUI laid out across rows. */
export const terminalUrlAtPoint = (term: Terminal, x: number, y: number): string | null => {
  const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
  if (!screen) return null;
  const rows = screen.querySelector<HTMLElement>(".xterm-rows");
  const cell = cellAtPoint(screen, rows, term.cols, term.rows, x, y);
  if (!cell) return null;
  const buf = term.buffer.active;
  const row = buf.viewportY + cell.row;
  const url = oscUrlAtCell(term, row, cell.col) || urlAtCell(
    (i) => { const l = buf.getLine(i); return l ? { text: l.translateToString(false), wrapped: l.isWrapped } : null; },
    buf.length, term.cols, row, cell.col
  );
  try {
    if (localStorage.getItem("hay_debug_links")) {
      console.log("[links]", JSON.stringify({ cell, cols: term.cols, rows: term.rows, viewportY: buf.viewportY, url }));
    }
  } catch { /* diagnostics only */ }
  return url;
};

/** Install after term.open so xterm's element is available for the click fallback. */
export const installTerminalLinks = (term: Terminal, openView?: OpenView) => {
  const host = term.element!;
  // xterm activates links on mouseup. Only handle the subsequent click
  // ourselves when it missed, e.g. on a hard-wrapped continuation row.
  let activated = false;
  const onDown = () => { activated = false; };
  const activate = (event: MouseEvent, uri: string) => {
    event.preventDefault();
    activated = true;
    openTerminalLink(uri, openView, event);
  };
  term.options.linkHandler = { activate };
  term.loadAddon(new WebLinksAddon((event, uri) => {
    const joined = terminalUrlAtPoint(term, event.clientX, event.clientY);
    // The addon can stop early at a hard break or swallow punctuation after /inline.
    const whole = joined && (joined.startsWith(uri) || (uri.startsWith(joined) && parseViewLink(joined)));
    activate(event, whole ? joined : uri);
  }));
  const onClick = (event: MouseEvent) => {
    if (activated || event.defaultPrevented || event.button !== 0 || term.hasSelection()) return;
    if (!(event.target as Element | null)?.closest?.(".xterm-screen")) return;
    const url = terminalUrlAtPoint(term, event.clientX, event.clientY);
    if (url) activate(event, url);
  };
  host.addEventListener("mousedown", onDown, true);
  host.addEventListener("click", onClick);
  return () => {
    host.removeEventListener("mousedown", onDown, true);
    host.removeEventListener("click", onClick);
  };
};
