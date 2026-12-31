import type { IBuffer } from "@xterm/xterm";

export const darkTerminalTheme = {
  // The page's own dark (styles.css --bg / --terminal-bg): a session reads as
  // one surface, as it does in the light theme, instead of a blue-black box
  // set into a grey page. Apps are told this background (OSC 11) and adapt.
  background: "#131218",
  foreground: "#e9e7ef",
  cursor: "#a78bfa",
  cursorAccent: "#131218",
  selectionBackground: "#3d3566",
  selectionForeground: "#f4f2fa",
  // ANSI palette: the VS Code Dark+ terminal colors. The previous set was
  // Tailwind pastels (red #f87171, green #4ade80 …) — pretty, but visibly
  // washed out next to a normal terminal, which is what made Claude Code
  // look duller in hop than in iTerm. These are saturated like a real
  // terminal while staying readable on the dark background.
  black: "#131218",
  red: "#cd3131",
  green: "#0dbc79",
  yellow: "#e5e510",
  blue: "#2472c8",
  magenta: "#bc3fbc",
  cyan: "#11a8cd",
  white: "#e5e5e5",
  brightBlack: "#6b7280",
  brightRed: "#f14c4c",
  brightGreen: "#23d18b",
  brightYellow: "#f5f543",
  brightBlue: "#3b8eea",
  brightMagenta: "#d670d6",
  brightCyan: "#29b8db",
  brightWhite: "#ffffff"
};

// Light theme modeled on iTerm2's "Light Background" profile
export const lightTerminalTheme = {
  background: "#ffffff",
  foreground: "#000000",
  cursor: "#000000",
  cursorAccent: "#ffffff",
  selectionBackground: "#b5d5ff",
  selectionForeground: "#000000",
  selectionInactiveBackground: "#d0d0d0",
  black: "#000000",
  red: "#c91b00",
  green: "#00a600",
  yellow: "#c7c400",
  blue: "#0225c7",
  magenta: "#c930c7",
  cyan: "#00a6b2",
  white: "#c7c7c7",
  brightBlack: "#676767",
  brightRed: "#ff6d67",
  brightGreen: "#5ff967",
  brightYellow: "#fefb67",
  brightBlue: "#6871ff",
  brightMagenta: "#ff76ff",
  brightCyan: "#5ffdff",
  brightWhite: "#feffff"
};

const light = (r: number, g: number, b: number) => {
  const part = (v: number) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
};
const PAPER = 1, INK = light(0x13, 0x12, 0x18);
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
/** The fixed colours: 24-bit, and the 256 beyond the theme's own sixteen. */
const fixed = (rgb: boolean, palette: boolean, c: number) => {
  if (rgb) return light(c >> 16, (c >> 8) & 255, c & 255);
  if (!palette || c < 16) return null;
  if (c >= 232) return light(8 + (c - 232) * 10, 8 + (c - 232) * 10, 8 + (c - 232) * 10);
  const step = (n: number) => n ? 55 + n * 40 : 0;
  return light(step(Math.floor((c - 16) / 36)), step(Math.floor((c - 16) / 6) % 6), step((c - 16) % 6));
};

/**
 * Which background the app on this screen chose its colours for, by the ones
 * that would be hard to read on the other. Null when too little says so.
 */
export const madeFor = (buffer: IBuffer, rows: number): "dark" | "light" | null => {
  let dark = 0, bright = 0;
  let cell = buffer.getNullCell();
  for (let y = buffer.baseY; y < buffer.baseY + rows; y++) {
    const line = buffer.getLine(y);
    for (let x = 0; line && x < line.length; x++) {
      cell = line.getCell(x, cell) ?? cell;
      if (cell.isInverse()) continue;
      const bg = fixed(!!cell.isBgRGB(), !!cell.isBgPalette(), cell.getBgColor());
      if (bg !== null) {
        // The theme's own text on a colour of the app's.
        if (!cell.isFgDefault()) continue;
        if (bg < 0.12) dark++; else if (bg > 0.6) bright++;
        continue;
      }
      if (!cell.isBgDefault() || !cell.getChars().trim()) continue;
      const fg = fixed(!!cell.isFgRGB(), !!cell.isFgPalette(), cell.getFgColor());
      if (fg === null) continue;
      const onPaper = contrast(fg, PAPER), onInk = contrast(fg, INK);
      if (onPaper < 3 && onInk > onPaper * 1.5) dark++;
      else if (onInk < 3.5 && onPaper > onInk * 1.5) bright++;
    }
  }
  if (dark + bright < 20) return null;
  return dark > bright * 2 ? "dark" : bright > dark * 2 ? "light" : null;
};
