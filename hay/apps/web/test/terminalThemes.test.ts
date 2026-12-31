import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/xterm";
import { madeFor } from "../src/utils/terminalThemes";

const on = async (text: string) => {
  const term = new Terminal({ cols: 60, rows: 8, allowProposedApi: true });
  await new Promise<void>((done) => term.write(text, done));
  const made = madeFor(term.buffer.active, term.rows);
  term.dispose();
  return made;
};
const words = "the quick brown fox jumps over it";

describe("the background a screen was made for", () => {
  it.each([
    ["pale text", `\x1b[38;2;230;230;230m${words}`, "dark"],
    ["grey notes of a dark theme", `\x1b[38;2;153;153;153m${words}`, "dark"],
    ["pale text from the 256 colours", `\x1b[38;5;252m${words}`, "dark"],
    ["plain text on a dark bar", `\x1b[48;2;55;55;55m${words}`, "dark"],
    ["dark text", `\x1b[38;2;40;40;40m${words}`, "light"],
    ["grey notes of a light theme", `\x1b[38;2;102;102;102m${words}`, "light"],
    ["plain text on a pale bar", `\x1b[48;2;240;240;240m${words}`, "light"]
  ])("%s", async (_name, text, made) => expect(await on(text)).toBe(made));

  it("says nothing when the colours follow the theme, bring their own background, or are too few", async () => {
    expect(await on(`${words}\r\n\x1b[31m${words}\x1b[97m${words}`)).toBeNull();
    expect(await on(`\x1b[38;2;230;230;230;48;2;0;0;90m${words}`)).toBeNull();
    expect(await on("\x1b[38;2;230;230;230mshort")).toBeNull();
  });
});
