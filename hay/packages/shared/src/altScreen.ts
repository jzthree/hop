type AltScreenTerminal = { onResize(listener: (size: { cols: number; rows: number }) => void): unknown };
type LineList = { length: number; maxLength: number };

/**
 * Keep xterm's alternate screen exactly as tall as the terminal.
 *
 * xterm 6 adjusts a buffer's capacity on resize only while the buffer holds
 * lines, and the alternate one is empty whenever it is not in use. A terminal
 * made shorter then (a phone taking the size) keeps the taller capacity, and
 * the next full-screen program gets scrollback on a screen that has none. Made
 * taller again, the screen sits past the end of its own lines, and the next
 * scroll puts ONE line object in many rows: every write shows in all of them,
 * and no clear or redraw repairs it (an Antigravity session, 2026-12-24:
 * 70 rows -> 42 on a phone, relaunched full-screen, -> 53 on a desktop).
 *
 * Call once, right after making the terminal.
 */
export const keepAltScreenHeight = (terminal: AltScreenTerminal): void => {
  terminal.onResize(({ rows }) => {
    try {
      const core = (terminal as { _core?: { _bufferService?: { buffers?: { alt?: { lines?: LineList } } } } })._core;
      const lines = core?._bufferService?.buffers?.alt?.lines;
      if (lines && lines.length === 0 && lines.maxLength !== rows) lines.maxLength = rows;
    } catch { /* internals moved: xterm's own behavior */ }
  });
};
