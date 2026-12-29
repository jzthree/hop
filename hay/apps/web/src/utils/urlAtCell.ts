// The URL under a terminal cell, reassembled across the rows it spans.
//
// xterm's web-links addon joins rows only when the terminal itself wrapped
// them (the `isWrapped` flag). A TUI that lays out its own text — Codex,
// ratatui apps generally — breaks a long URL at the column boundary with a
// HARD break: each row is positioned on its own, nothing is flagged wrapped,
// and the addon sees two unrelated lines. In a wide full-screen terminal the
// URL fits one row and clicks work; in a narrow tile it breaks and the same
// click opens a truncated fragment or nothing. So this joins a row that runs
// to the right edge with the row below when the continuation looks like the
// rest of a URL, and searches the joined text for the URL covering the cell.

export type CellLine = { text: string; wrapped: boolean };

/**
 * The OSC 8 hyperlink under a cell, if the app printed one. Codex renders a
 * markdown link as its TITLE text carrying the URL as an OSC 8 target —
 * "proposed next experiments" on screen, the hop view URL underneath — so
 * there is no URL text for the regex-based addon or urlAtCell to find.
 * xterm keeps the target on the cell (its link id) and in its link service;
 * neither is public API, so this reads them guardedly and returns null on
 * any other xterm. http(s) only: a file:// or custom-scheme target is not
 * something a click in a browser can open.
 */
export const oscUrlAtCell = (term: unknown, bufferRow: number, col: number): string | null => {
  try {
    const t = term as {
      buffer: { active: { getLine: (r: number) => { getCell: (c: number) => unknown } | undefined } };
      _core?: { _oscLinkService?: { getLinkData: (id: number) => { uri?: string } | undefined } };
    };
    const cell = t.buffer.active.getLine(bufferRow)?.getCell(col) as { extended?: { urlId?: number } } | undefined;
    const id = cell?.extended?.urlId;
    if (!id) return null;
    const uri = t._core?._oscLinkService?.getLinkData(id)?.uri;
    return uri && /^https?:\/\//i.test(uri) ? uri : null;
  } catch {
    return null;
  }
};

/**
 * The (row, col) under a viewport point. With the DOM renderer each row is
 * an element, so the row comes from whichever one contains the point —
 * exact even when the terminal is scaled, cropped, or bottom-anchored
 * inside a tile, where dividing the screen's height by `rows` was off by
 * enough to land on the wrong line. Canvas/WebGL renderers keep no row
 * elements; those fall back to the proportional split.
 */
export const cellAtPoint = (
  screen: HTMLElement,
  rowsEl: HTMLElement | null,
  cols: number,
  rows: number,
  clientX: number,
  clientY: number
): { row: number; col: number } | null => {
  const sr = screen.getBoundingClientRect();
  if (clientX < sr.left || clientX >= sr.right) return null;
  const col = Math.floor(((clientX - sr.left) / sr.width) * cols);
  const kids = rowsEl ? Array.from(rowsEl.children) as HTMLElement[] : [];
  if (kids.length) {
    const row = kids.findIndex((el) => { const r = el.getBoundingClientRect(); return clientY >= r.top && clientY < r.bottom; });
    return row < 0 ? null : { row, col };
  }
  if (clientY < sr.top || clientY >= sr.bottom) return null;
  return { row: Math.floor(((clientY - sr.top) / sr.height) * rows), col };
};

const URL_CHAR = /^[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]/;
// Only characters a URL can carry unescaped: prose glued to the end of one
// ("…/inline)—all", a CJK sentence) is not part of it.
const URL_RE = /https?:\/\/[A-Za-z0-9._~:/?#@!$&()*+,;=%[\]-]+/g;

// Sentence punctuation after a URL is not part of it, nor is a closing
// bracket with no opener inside the URL — "(see https://x/y)" — while
// "https://x/Foo_(bar)" keeps its own.
const trimUrlEnd = (url: string) => {
  let u = url;
  for (;;) {
    const last = u[u.length - 1];
    if (/[.,;:!?]/.test(last)) { u = u.slice(0, -1); continue; }
    const open = { ")": "(", "]": "[" }[last as ")" | "]"];
    if (open && u.split(open).length <= u.split(last).length - 1) { u = u.slice(0, -1); continue; }
    return u;
  }
};

/**
 * Does `next` read as the hard-broken continuation of `prev` at width `cols`?
 * Three signs together: `prev` runs to the right edge, the URL on it is what
 * reaches the edge (not prose that happens to end there), and the first
 * token of `next` looks like more URL — punctuation a URL carries, or a
 * token too long for a word. "Then the agent continued." after a URL that
 * ends at the edge is prose, and stays separate.
 */
const hardContinues = (prev: CellLine, next: CellLine, cols: number, text: string) => {
  if (prev.text.trimEnd().length < cols - 1) return false;
  const prevText = text.trimEnd();
  let url = "";
  URL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_RE.exec(prevText)) !== null) {
    if (m.index + m[0].length === prevText.length) url = m[0];
  }
  if (!url || /\/view\/[^/]+\/[^/]+\/inline$/.test(url)) return false;
  const token = next.text.replace(/^\s+/, "").split(/\s/)[0] || "";
  if (/^https?:\/\//i.test(token)) return false;
  // Even "ne" can be the last row of a view link ending in /inline.
  if (/\/view\/[^/]+\/[^/]+\/inline$/.test(url + token) && token) return true;
  return token.length > 0 && URL_CHAR.test(token) && (/[/?=&%#._-]/.test(token) || token.length > 12);
};

/**
 * @param getLine buffer accessor (absolute row → line, or null)
 * @param length  buffer length (rows)
 * @param cols    terminal width
 * @param bufferRow / col  the cell clicked
 */
export const urlAtCell = (
  getLine: (row: number) => CellLine | null,
  length: number,
  cols: number,
  bufferRow: number,
  col: number
): string | null => {
  const at = (r: number) => (r >= 0 && r < length ? getLine(r) : null);
  if (!at(bufferRow)) return null;
  // Work forward from a bounded lookback. A third row continues the URL
  // on the assembled line even though the second row has no scheme.
  let text = "";
  let offset = -1;
  let prev: CellLine | null = null;
  for (let r = Math.max(0, bufferRow - 7); r < Math.min(length, bufferRow + 8); r++) {
    const line = at(r);
    if (!line) {
      if (r >= bufferRow) break;
      text = "";
      prev = null;
      continue;
    }
    let lead = 0;
    if (prev && !line.wrapped) {
      if (hardContinues(prev, line, cols, text)) {
        text = text.trimEnd();
        lead = line.text.length - line.text.trimStart().length;
      } else {
        if (r > bufferRow) break;
        text = "";
      }
    }
    if (r === bufferRow) offset = text.length + Math.max(0, Math.min(col, cols - 1) - lead);
    text += line.text.slice(lead);
    prev = line;
  }
  if (offset < 0) return null;
  let m: RegExpExecArray | null;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(text)) !== null) {
    if (offset >= m.index && offset <= m.index + m[0].length) {
      return trimUrlEnd(m[0]);
    }
  }
  return null;
};
