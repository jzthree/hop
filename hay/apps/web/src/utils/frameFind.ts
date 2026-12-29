// Find in a framed page (a view, a pinned app such as the wiki): the text of
// the page's own document, searched from outside it. The Mac app's web view
// has no find of its own, and a browser's stops at nothing hop can style.
//
// Matches are ranges over the page's text nodes — nothing in the page is
// changed. A match may run across elements ("a <b>bold</b> word") and any run
// of spaces in the query stands for any white space in the page. They are
// painted with the CSS Custom Highlight API where the page's engine has it,
// and the current one is also the selection (so it shows everywhere).

const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "OPTION"]);
const BLOCK_START = new Set(["P", "H4", "H5", "BR", "LI", "TH", "TD", "DT", "DD", "PRE"]);
export const MAX_MATCHES = 2000;
const STYLE_ID = "hop-frame-find-style";
const ALL = "hop-find", CURRENT = "hop-find-current";

/** The query as a pattern: literal, case ignored, white space loose. Null for nothing to look for. */
export const findPattern = (query: string): RegExp | null => {
  const q = query.trim();
  if (!q) return null;
  const src = q.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp(src, "gi");
};

/** Every match in the document, in reading order (at most MAX_MATCHES), as ranges. Unrendered text is left out. */
export const findRanges = (doc: Document, query: string, root: Element = doc.body): Range[] => {
  const re = findPattern(query);
  if (!re || !root) return [];
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  // In rendered message prose, the search index separates adjacent cells,
  // lines and blocks with spaces and leaves out the copy controls.
  const prose = root !== doc.body;
  const walker = doc.createTreeWalker(root, prose ? 5 /* elements and text */ : 4 /* text */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 1) {
      if (BLOCK_START.has(n.nodeName)) text += " ";
      continue;
    }
    const parent = (n as Text).parentElement;
    if (!parent || SKIP.has(parent.tagName)) continue;
    if (prose && parent.closest("button, .prose-box")) continue;
    const data = (n as Text).data;
    if (!data) continue;
    nodes.push(n as Text);
    starts.push(text.length);
    text += data;
  }
  const at = (pos: number, end: boolean): [Text, number] | null => {
    // The node holding `pos`; an end sits in the node the match's last character is in.
    let lo = 0, hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] < pos || (!end && starts[mid] === pos)) lo = mid; else hi = mid - 1;
    }
    const node = nodes[lo];
    return node ? [node, Math.min(node.data.length, pos - starts[lo])] : null;
  };
  const out: Range[] = [];
  for (let m = re.exec(text); m && out.length < MAX_MATCHES; m = re.exec(text)) {
    if (!m[0]) { re.lastIndex++; continue; }
    const a = at(m.index, false), b = at(m.index + m[0].length, true);
    if (!a || !b) continue;
    try {
      const r = doc.createRange();
      r.setStart(a[0], a[1]);
      r.setEnd(b[0], b[1]);
      // (A collapsed section, a hidden menu: text that is in the page and not on it.)
      if (typeof r.getClientRects === "function" && r.getClientRects().length === 0) continue;
      out.push(r);
    } catch { /* the page changed under the walk */ }
  }
  return out;
};

type HighlightWindow = Window & {
  Highlight?: new (...ranges: Range[]) => unknown;
  CSS?: { highlights?: { set: (name: string, h: unknown) => void; delete: (name: string) => void } };
};

/** Paint the matches in the page and bring the current one into view. */
export const showMatches = (w: Window, ranges: Range[], index: number): void => {
  const doc = w.document;
  const hw = w as HighlightWindow;
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `::highlight(${ALL}){background:#ffe066;color:#111}::highlight(${CURRENT}){background:#ff9632;color:#111}`
      + `html.hop-finding ::selection{background:#ff9632;color:#111}`;
    (doc.head || doc.documentElement).appendChild(style);
  }
  doc.documentElement.classList.add("hop-finding");
  const current = ranges[index] || null;
  try {
    if (hw.Highlight && hw.CSS?.highlights) {
      hw.CSS.highlights.set(ALL, new hw.Highlight(...ranges));
      if (current) hw.CSS.highlights.set(CURRENT, new hw.Highlight(current)); else hw.CSS.highlights.delete(CURRENT);
    }
  } catch { /* an engine without it: the selection shows the current one */ }
  try {
    const sel = w.getSelection();
    sel?.removeAllRanges();
    if (current) {
      sel?.addRange(current.cloneRange());
      const el = current.startContainer.parentElement;
      const r = current.getBoundingClientRect();
      const inView = r.top >= 0 && r.bottom <= (w.innerHeight || doc.documentElement.clientHeight);
      if (el && !inView) el.scrollIntoView({ block: "center", inline: "nearest" });
    }
  } catch { /* navigated away */ }
};

/** Take the paint off again (the selection stays: it is where the reader was). */
export const clearMatches = (w: Window): void => {
  try {
    const hw = w as HighlightWindow;
    hw.CSS?.highlights?.delete(ALL);
    hw.CSS?.highlights?.delete(CURRENT);
    w.document.documentElement.classList.remove("hop-finding");
    w.document.getElementById(STYLE_ID)?.remove();
  } catch { /* gone */ }
};

/** The match to start on: the first at or after where the reader is (the selection, else the top of what shows). */
export const firstFrom = (w: Window, ranges: Range[]): number => {
  if (!ranges.length) return -1;
  try {
    const sel = w.getSelection();
    if (sel && sel.rangeCount) {
      const here = sel.getRangeAt(0);
      const i = ranges.findIndex((r) => r.compareBoundaryPoints(0 /* START_TO_START */, here) >= 0);
      if (i >= 0) return i;
    }
    const i = ranges.findIndex((r) => r.getBoundingClientRect().bottom >= 0);
    return i >= 0 ? i : 0;
  } catch { return 0; }
};
