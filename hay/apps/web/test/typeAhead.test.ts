import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/headless";
import { createTypeAhead, GIVE_UP_MS, type TypeAheadScreen } from "../src/utils/typeAhead";

const rig = async (initial: string) => {
  let clock = 0;
  const t = new Terminal({ cols: 60, rows: 5, allowProposedApi: true });
  const put = (s: string) => new Promise<void>((r) => t.write(s, r));
  await put(initial);
  const screen: TypeAheadScreen = {
    cols: 60,
    cursor: () => ({ x: t.buffer.active.cursorX, line: t.buffer.active.baseY + t.buffer.active.cursorY }),
    charAt: (x, line) => t.buffer.active.getLine(line)?.getCell(x)?.getChars() ?? ""
  };
  const ahead = createTypeAhead(() => clock);
  return {
    ahead, screen,
    wait: (ms: number) => { clock += ms; },
    key: (k: string, on = true) => ahead.onInput(k, on, screen),
    server: async (s: string) => { await put(s); ahead.onParsed(screen); },
    guess: () => ahead.guess(screen)?.text ?? null,
    line: () => t.buffer.active.getLine(t.buffer.active.baseY + t.buffer.active.cursorY)!.translateToString(true),
    /** The line as a person sees it: the terminal with the guess over it. */
    seen: () => {
      const b = t.buffer.active;
      const cells = b.getLine(b.baseY + b.cursorY)!.translateToString(false).split("");
      const g = ahead.guess(screen);
      if (g) [...g.text].forEach((c, i) => { cells[g.x + i] = c; });
      return cells.join("").trimEnd();
    }
  };
};
type Rig = Awaited<ReturnType<typeof rig>>;
/** One slow, confirmed echo: from here on guesses are shown. */
const slowLink = async (r: Rig, ch = "a") => { r.key(ch); r.wait(120); await r.server(ch); };

describe("type-ahead", () => {
  it("shows what was typed on a slow link, and hands over to the echo", async () => {
    const r = await rig("$ ");
    await slowLink(r);
    r.key("b"); r.key("c");
    expect(r.seen()).toBe("$ abc");
    expect(r.line()).toBe("$ a");           // the terminal itself is untouched
    r.wait(100); await r.server("b");
    expect(r.guess()).toBe("c");
    await r.server("c");
    expect(r.guess()).toBe(null);
    expect(r.line()).toBe("$ abc");
  });

  it("shows nothing on a fast link", async () => {
    const r = await rig("$ ");
    for (const c of "abcdef") { r.key(c); expect(r.guess()).toBe(null); r.wait(8); await r.server(c); }
  });

  it("never shows a password", async () => {
    const r = await rig("$ ");
    await slowLink(r);
    r.key("\r"); r.wait(100); await r.server("\r\nPassword: ");
    for (const c of "s3cret") { r.key(c); expect(r.guess()).toBe(null); r.wait(30); }
    r.key("\r"); expect(r.guess()).toBe(null);
    r.wait(100); await r.server("\r\nok");
    expect(r.line()).toBe("ok");
  });

  it("finds its place again when typing goes on without a pause", async () => {
    const r = await rig("$ ");
    await slowLink(r);
    r.key("\r");
    for (const c of "echo hi") { r.wait(20); r.key(c); }
    r.wait(20); await r.server("\r\n$ ");
    expect(r.guess()).toBe(null);
    r.wait(10); await r.server("ech");
    expect(r.seen()).toBe("$ echo hi");
    await r.server("o hi");
    expect(r.guess()).toBe(null);
    expect(r.line()).toBe("$ echo hi");
  });

  it("does not guess in the middle of a line", async () => {
    const r = await rig("$ hello wrld");
    await slowLink(r, "x");
    await r.server("\b\b\b");
    r.key("o");
    expect(r.seen()).toBe("$ hello wrldx");
  });

  it("types over a matching autosuggestion", async () => {
    const r = await rig("$ ");
    await slowLink(r, "g");
    await r.server("\x1b[90mit status\x1b[0m\x1b[9D");
    r.key("i");
    expect(r.guess()).toBe("i");
    r.key("x");                               // parts from the suggestion
    expect(r.guess()).toBe(null);
  });

  it("gives up on an echo that does not come", async () => {
    const r = await rig("$ ");
    await slowLink(r);
    r.key("b");
    expect(r.guess()).toBe("b");
    r.wait(GIVE_UP_MS + 1);
    expect(r.guess()).toBe(null);
  });

  it("an app that repaints part of the screen keeps every other cell", async () => {
    // Antigravity's prompt: "j" is a command there and nothing is echoed.
    const r = await rig("> Auto mode\x1b[1;3H");
    r.key("f"); r.wait(200); await r.server("\x1b[2;1H");
    expect(r.guess()).toBe(null);
    await r.server("\x1b[1;3H");
    expect(r.line()).toBe("> Auto mode");
  });
});

// A shell line editor echoing like bash ("\b \b"), zsh ("\b\x1b[K"), or zsh
// with highlighting (redraws the word); answers are late and may coalesce.
type Style = "bash" | "zsh" | "zshhl";
const answer = (buf: string[], key: string, style: Style): string => {
  if (key === "\x7f") {
    if (!buf.length) return "\x07";
    buf.pop();
    return style === "bash" ? "\b \b" : "\b\x1b[K";
  }
  buf.push(key);
  if (style !== "zshhl" || key === " ") return key;
  const word = buf.join("").split(" ").pop() || "";
  return (word.length > 1 ? "\b".repeat(word.length - 1) : "") + "\x1b[32m" + word + "\x1b[0m";
};
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

describe("type-ahead, fuzzed: only ever shows a state the shell really reaches", () => {
  for (const style of ["bash", "zsh", "zshhl"] as Style[]) {
    it(style, async () => {
      const wrong: string[] = [];
      let shown = 0;
      for (let seed = 1; seed <= 60; seed++) {
        const rand = random(seed);
        const r = await rig("$ ");
        const buf: string[] = [];
        const real = new Set(["$"]);
        const rtt = 20 + Math.floor(rand() * 300);
        const events: { at: number; key?: string; out?: string }[] = [];
        let at = 0;
        let lastOut = 0;
        for (let k = 0; k < 30; k++) {
          const key = rand() < 0.15 ? "\x7f" : "abcde f"[Math.floor(rand() * 7)];
          at += Math.floor(rand() * 160);
          events.push({ at, key });
          const out = answer(buf, key, style);
          real.add(("$ " + buf.join("")).trimEnd());
          lastOut = Math.max(lastOut, at + rtt + Math.floor(rand() * 40));
          const prev = events.filter((e) => e.out !== undefined).pop();
          if (prev && prev.at > at && rand() < 0.3) { prev.out += out; prev.at = lastOut; }
          else events.push({ at: lastOut, out });
        }
        events.sort((a, b) => a.at - b.at);
        let clock = 0;
        for (const e of events) {
          r.wait(e.at - clock); clock = e.at;
          if (e.key) r.key(e.key); else await r.server(e.out!);
          if (r.guess()) { shown++; if (!real.has(r.seen())) wrong.push(`seed ${seed}: ${JSON.stringify(r.seen())}`); }
        }
        if (r.line().trimEnd() !== ("$ " + buf.join("")).trimEnd()) wrong.push(`seed ${seed}: ends as ${JSON.stringify(r.line())}`);
      }
      expect(wrong.slice(0, 5)).toEqual([]);
      expect(shown).toBeGreaterThan(100);   // it is really being exercised
    }, 60_000);
  }
});
