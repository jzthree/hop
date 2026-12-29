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

// WebKit can target Copy at the page after xterm's helper textarea loses
// focus. Remember which pane was used, never the contents of a selection.
const terminals = new Map<HTMLElement, () => string>();
let last: HTMLElement | null = null;
const hostOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>(".xterm") : null;
const remember = (event: Event) => { last = hostOf(event.target); };

function onCopy(event: Event) {
  if (event.defaultPrevented) return;
  const focused = document.activeElement;
  const host = !focused || focused === document.body ? last : hostOf(focused);
  if (!host || !terminals.has(host)) return;
  // Preserve native copying (including rich text) in Chat, Views and fields.
  if (document.getSelection()?.toString() ||
      (focused && focused !== document.body && focused !== host && !focused.matches(".xterm-helper-textarea"))) {
    if (hostOf(event.target)) event.stopPropagation();
    return;
  }
  if (!host.isConnected || host.closest("[inert], [hidden]") ||
      host.checkVisibility?.({ visibilityProperty: true }) === false) return;
  const text = terminals.get(host)!();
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

export function installTerminalCopy(term: Pick<Terminal, "element" | "getSelection">, draft?: () => string) {
  const host = term.element!;
  terminals.set(host, () => term.getSelection() || draft?.() || "");
  if (terminals.size === 1) {
    document.addEventListener("pointerdown", remember, true);
    document.addEventListener("focusin", remember, true);
    document.addEventListener("beforecopy", onCopy, true);
    document.addEventListener("copy", onCopy, true);
  }
  return () => {
    if (host === last) last = null;
    terminals.delete(host);
    if (terminals.size === 0) {
      document.removeEventListener("pointerdown", remember, true);
      document.removeEventListener("focusin", remember, true);
      document.removeEventListener("beforecopy", onCopy, true);
      document.removeEventListener("copy", onCopy, true);
    }
  };
}
