// Draws the type-ahead guess (typeAhead.ts) over the terminal, never into it.
import type { Terminal } from "@xterm/xterm";
import { createTypeAhead, GIVE_UP_MS, type TypeAheadScreen } from "./typeAhead";

export type TypeAheadLayer = {
  onInput: (data: string, enabled: boolean) => void;
  /** Call from the write callback, once output is in the buffer. */
  onParsed: () => void;
  reset: () => void;
  dispose: () => void;
};

export const installTypeAhead = (terminal: Terminal): TypeAheadLayer => {
  const model = createTypeAhead();
  const screen: TypeAheadScreen = {
    get cols() { return terminal.cols; },
    cursor: () => {
      const b = terminal.buffer.active;
      return { x: b.cursorX, line: b.baseY + b.cursorY };
    },
    charAt: (x, line) => terminal.buffer.active.getLine(line)?.getCell(x)?.getChars() ?? ""
  };
  let el: HTMLDivElement | null = null;
  let timer = 0;

  const draw = () => {
    const g = model.guess(screen);
    const b = terminal.buffer.active;
    const cell = (terminal as any)._core?._renderService?.dimensions?.css?.cell as { width: number; height: number } | undefined;
    const host = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!g || !cell?.width || !host || b.viewportY !== b.baseY) {
      if (el && !el.hidden) el.hidden = true;
      return;
    }
    if (!el) {
      el = document.createElement("div");
      el.className = "hop-type-ahead";
      el.setAttribute("aria-hidden", "true");
      host.appendChild(el);
    }
    const theme = terminal.options.theme ?? {};
    const s = el.style;
    s.left = `${g.x * cell.width}px`;
    s.top = `${(g.line - b.baseY) * cell.height}px`;
    s.height = s.lineHeight = `${cell.height}px`;
    s.fontFamily = terminal.options.fontFamily ?? "monospace";
    s.fontSize = `${terminal.options.fontSize ?? 14}px`;
    s.color = theme.foreground ?? "";
    s.background = theme.background ?? "";
    // One box per cell, as the terminal lays them out; the last is the cursor.
    el.replaceChildren(...[...g.text, ""].map((ch, i) => {
      const box = document.createElement("span");
      box.style.width = `${cell.width}px`;
      box.textContent = ch;
      if (i === g.text.length) box.style.background = theme.cursor ?? theme.foreground ?? "";
      return box;
    }));
    el.hidden = false;
  };

  // The layer changes in the same frame as the terminal under it, so an echoed
  // character passes from one to the other without a gap.
  const rendered = terminal.onRender(draw);

  return {
    onInput: (data, enabled) => {
      model.onInput(data, enabled, screen);
      draw();
      window.clearTimeout(timer);
      timer = window.setTimeout(draw, GIVE_UP_MS + 50);
    },
    onParsed: () => model.onParsed(screen),
    reset: () => { model.reset(); draw(); },
    dispose: () => { window.clearTimeout(timer); rendered.dispose(); el?.remove(); el = null; }
  };
};
