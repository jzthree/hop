import type { Terminal } from "@xterm/xterm";
import { contentStart, inputBoxRows } from "./inputBox";

// Codex handles drags in its editor itself. It paints the selected cells in
// reverse video, so xterm has no selection. Read only the visible draft at
// copy time, never a clipboard escape sequence from the remote process.
export function codexDraftSelection(term: Pick<Terminal, "buffer" | "cols">): string {
  const buf = term.buffer.active;
  const cursor = buf.baseY + buf.cursorY;
  const line = (row: number) => buf.getLine(row)?.translateToString(true);
  const box = inputBoxRows(line, cursor);
  if (!box || !/^\s*› /.test(line(box.start) ?? "") || buf.viewportY !== buf.baseY) return "";
  let text = "";
  let touchesCursor = false;
  let lastRow = -1;
  let lastCol = -1;
  for (let y = box.start; y <= box.end; y++) {
    const row = buf.getLine(y)!;
    const start = contentStart(line(y)!, y === box.start);
    for (let x = start; x < term.cols; x++) {
      const cell = row.getCell(x);
      if (!cell?.isInverse() || !cell.getWidth()) continue;
      if (lastRow === y && x !== lastCol) return "";
      if (lastRow >= 0 && y !== lastRow) {
        if (y !== lastRow + 1 || x !== start) return "";
        if (lastCol < term.cols && !row.isWrapped) text += "\n";
      }
      lastRow = y;
      lastCol = x + cell.getWidth();
      if (y === cursor && (x === buf.cursorX || lastCol === buf.cursorX)) touchesCursor = true;
      text += cell.getChars() || " ";
    }
  }
  return touchesCursor ? text : "";
}

// WebKit can target Copy/Cut/Paste at the page after xterm's helper textarea
// loses focus. Remember which pane was used, never the contents of a selection.
export type TerminalClipboardOptions = {
  /** Whether the current selection can be cut (inside an editable agent box). */
  canCut?: () => boolean;
  /** Delete the cut selection after copying it to the clipboard. */
  cut?: () => boolean;
  /** Whether the terminal accepts pasted text (false for read-only tiles). */
  canPaste?: () => boolean;
  /**
   * Handle pasted text. `fallback` is true when WebKit targeted the page
   * instead of xterm's textarea; return true when handled so xterm does not
   * paste a second time.
   */
  paste?: (text: string, fallback: boolean) => boolean;
};

type Entry = {
  copy: () => string;
  canCut?: () => boolean;
  cut?: () => boolean;
  canPaste?: () => boolean;
  paste?: (text: string, fallback: boolean) => boolean;
};

const terminals = new Map<HTMLElement, Entry>();
let last: HTMLElement | null = null;
const hostOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>(".xterm") : null;
const remember = (event: Event) => { last = hostOf(event.target); };

function resolveTarget(event: Event, allowDomSelection = false) {
  if (event.defaultPrevented) return null;
  const focused = document.activeElement;
  const fromPage = !focused || focused === document.body;
  const host = fromPage ? last : hostOf(focused);
  if (!host || !terminals.has(host)) return null;
  // Preserve native copying/cutting/pasting in Chat, Views and other inputs.
  if ((!allowDomSelection && document.getSelection()?.toString()) ||
      (!fromPage && focused !== host && !focused.matches(".xterm-helper-textarea"))) {
    if (hostOf(event.target)) event.stopPropagation();
    return null;
  }
  if (!host.isConnected || host.closest("[inert], [hidden]") ||
      host.checkVisibility?.({ visibilityProperty: true }) === false) return null;
  return { host, entry: terminals.get(host)!, fromPage };
}

function onCopy(event: Event) {
  const hit = resolveTarget(event);
  if (!hit) return;
  const text = hit.entry.copy();
  if (!text) return;
  if (event.type === "copy") {
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    data.setData("text/plain", text);
  }
  // Cancelling beforecopy enables Edit → Copy for a non-DOM selection.
  event.preventDefault();
  event.stopPropagation();
}

function onCut(event: Event) {
  const hit = resolveTarget(event);
  if (!hit || !hit.entry.cut || !hit.entry.canCut?.()) return;
  const text = hit.entry.copy();
  if (!text) return;
  if (event.type === "cut") {
    const data = (event as ClipboardEvent).clipboardData;
    if (!data || !hit.entry.cut()) return;
    data.setData("text/plain", text);
  }
  event.preventDefault();
  event.stopPropagation();
}

function onPaste(event: Event) {
  const hit = resolveTarget(event, true);
  if (!hit || !hit.entry.paste || hit.entry.canPaste?.() === false) return;
  if (event.type === "beforepaste") {
    if (!hit.fromPage) return;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const text = (event as ClipboardEvent).clipboardData?.getData("text/plain");
  if (!text) return;
  if (hit.entry.paste(text, hit.fromPage)) {
    event.preventDefault();
    event.stopPropagation();
  }
}

export function installTerminalCopy(
  term: Pick<Terminal, "element" | "getSelection">,
  draft?: () => string,
  options?: TerminalClipboardOptions
) {
  const host = term.element!;
  terminals.set(host, {
    copy: () => term.getSelection() || draft?.() || "",
    canCut: options?.canCut,
    cut: options?.cut,
    canPaste: options?.canPaste,
    paste: options?.paste
  });
  if (terminals.size === 1) {
    document.addEventListener("pointerdown", remember, true);
    document.addEventListener("focusin", remember, true);
    document.addEventListener("beforecopy", onCopy, true);
    document.addEventListener("copy", onCopy, true);
    document.addEventListener("beforecut", onCut, true);
    document.addEventListener("cut", onCut, true);
    document.addEventListener("beforepaste", onPaste, true);
    document.addEventListener("paste", onPaste, true);
  }
  return () => {
    if (host === last) last = null;
    terminals.delete(host);
    if (terminals.size === 0) {
      document.removeEventListener("pointerdown", remember, true);
      document.removeEventListener("focusin", remember, true);
      document.removeEventListener("beforecopy", onCopy, true);
      document.removeEventListener("copy", onCopy, true);
      document.removeEventListener("beforecut", onCut, true);
      document.removeEventListener("cut", onCut, true);
      document.removeEventListener("beforepaste", onPaste, true);
      document.removeEventListener("paste", onPaste, true);
    }
  };
}
