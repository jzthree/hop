import { describe, it, expect } from "vitest";
import { Terminal } from "@xterm/headless";
import { createOptimisticEcho } from "./optimisticEcho";

// A shell line editor (prompt "$ "), echoing like bash ("\b \b") or zsh ("\b\x1b[K"),
// or zsh with highlighting redrawing the word. Keystrokes reach it after a delay and
// its echo comes back in chunks that may coalesce; the client paints predictions.
type Style = "bash" | "zsh" | "zshhl";
const serverEcho = (buf: string[], key: string, style: Style): string => {
  if (key === "\x7f") {
    if (!buf.length) return "\x07";
    buf.pop();
    return style === "bash" ? "\b \b" : "\b\x1b[K";
  }
  buf.push(key);
  if (style === "zshhl" && key !== " ") {
    // redraw the current word with colour, cursor back over it first
    const word = buf.join("").split(" ").pop() || "";
    const back = word.length - 1;
    return (back > 0 ? "\b".repeat(back) : "") + "\x1b[32m" + word + "\x1b[0m";
  }
  return key;
};
const rnd = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const line = (t: Terminal) => t.buffer.active.getLine(t.buffer.active.cursorY)!.translateToString(true);
const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));

describe("optimistic echo with backspace, fuzzed", () => {
  for (const [style, on] of [["bash", true], ["zsh", true], ["zshhl", true], ["zshhl", false]] as [Style, boolean][]) {
    it(`${style}${on ? "" : " (no local echo)"}: the screen ends as the shell has it`, async () => {
      let fails: string[] = [];
      for (let seed = 1; seed <= 60; seed++) {
        const r = rnd(seed);
        let clock = 0;
        const echo = createOptimisticEcho({ now: () => clock });
        const t = new Terminal({ cols: 120, rows: 5, allowProposedApi: true });
        await write(t, "$ ");
        const buf: string[] = [];
        // keystrokes, then the shell's answers arriving later, interleaved by time
        const keys: string[] = [];
        for (let k = 0; k < 25; k++) keys.push(r() < 0.3 ? "\x7f" : "abcde f"[Math.floor(r() * 7)]);
        type Ev = { at: number; kind: "key" | "out"; data: string };
        const evs: Ev[] = [];
        let at = 0;
        const rtt = 20 + Math.floor(r() * 300);
        let outs: Ev[] = [];
        for (const k of keys) {
          at += Math.floor(r() * 120);
          evs.push({ at, kind: "key", data: k });
          outs.push({ at: at + rtt + Math.floor(r() * 40), kind: "out", data: "" });
        }
        // server processes in order; coalesce some outputs
        const outEvs: Ev[] = [];
        keys.forEach((k, i) => {
          const data = serverEcho(buf, k, style);
          const o = { ...outs[i], at: Math.max(outs[i].at, outEvs.length ? outEvs[outEvs.length - 1].at : 0), data };
          if (outEvs.length && r() < 0.3) outEvs[outEvs.length - 1].data += data, outEvs[outEvs.length - 1].at = o.at;
          else outEvs.push(o);
        });
        const all = [...evs, ...outEvs].sort((a, b) => a.at - b.at || (a.kind === "key" ? -1 : 1));
        for (const ev of all) {
          clock = ev.at;
          if (ev.kind === "key") { const p = echo.onInput(ev.data, on); if (p) await write(t, p); }
          else { const o = echo.reconcileOutput(ev.data); if (o) await write(t, o); }
        }
        const want = "$ " + buf.join("");
        const got = line(t).replace(/\s+$/, "");
        const cur = t.buffer.active.cursorX;
        if (got !== want.replace(/\s+$/, "") || cur !== want.length) fails.push(`seed ${seed} rtt ${rtt}: keys ${JSON.stringify(keys.join(""))} want ${JSON.stringify(want)} got ${JSON.stringify(got)} cursor ${cur}/${want.length} pending ${JSON.stringify(echo.getPending())}`);
        t.dispose();
      }
      expect(fails.slice(0, 5)).toEqual([]);
    }, 120_000);
  }
});
