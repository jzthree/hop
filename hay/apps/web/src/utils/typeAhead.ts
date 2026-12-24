// Type-ahead: on a slow link, show what was typed before the far end echoes it.
//
// The guess is NEVER written into the terminal. It used to be, and was erased
// again when the server's output disagreed; erasing cannot bring back what the
// guess had covered. Typing inside a word showed "wroad" for a moment instead
// of "wroald", a full-screen app that repaints only the cells it changed kept a
// hole where the guess had been, and a password prompt showed the password.
// Now the terminal's buffer is always exactly what the server sent, and the
// guess is a separate layer drawn over it (see typeAheadLayer.ts).
//
// What was typed is checked against the buffer itself, not by parsing output:
// after each write, the cursor must have advanced over exactly the characters
// that were typed. Anything else drops the guess. A guess is shown only
//  - once this app has echoed a typed character since the last control key, so
//    never at a password prompt, in vim's normal mode or in an app's menu;
//  - when the echo is slow enough to notice (on a fast link the real echo is
//    there within a frame or two, and a guess could only add flicker);
//  - over blank cells, or cells that already hold the same character (a
//    shell's autosuggestion): typing mid-line shifts text, which is not guessed.

export type TypeAheadScreen = {
  cols: number;
  /** Cursor column, and its line counted from the top of the whole buffer. */
  cursor: () => { x: number; line: number };
  /** The character in a cell; "" or " " when blank. */
  charAt: (x: number, line: number) => string;
};

export type Guess = { text: string; x: number; line: number };

export type TypeAhead = {
  /** The person typed `data`; call before it is sent. */
  onInput: (data: string, enabled: boolean, screen: TypeAheadScreen) => void;
  /** Output has been parsed into the buffer. */
  onParsed: (screen: TypeAheadScreen) => void;
  /** What to draw now, or null. */
  guess: (screen: TypeAheadScreen) => Guess | null;
  reset: () => void;
};

/** Echo slower than this gets a guess; one that is on stays on down to HIDE_MS. */
export const SHOW_MS = 45;
export const HIDE_MS = 25;
/** An unanswered guess is dropped after this long. */
export const GIVE_UP_MS = 1200;
const LATENCY_SAMPLES = 5;
/** Echoed characters in a row that place a guess beyond coincidence. */
const REALIGN_CHARS = 3;
/** Typing this far ahead of the echo is a paste or a stall, not guessed. */
const SENT_MAX = 200;

const PRINTABLE = /^[\x20-\x7e]+$/;

export const createTypeAhead = (now: () => number = () => performance.now()): TypeAhead => {
  let typed: { ch: string; at: number }[] = [];
  let x = 0;
  let line = 0;
  // A key whose effect is not guessed is on its way: what is typed after it
  // does not follow on from the guess.
  let closed = false;
  // Whether the guess being closed had been earning its place on screen.
  let closedShown = false;
  let echoes = false;
  // Until then, answers to keys outside the guess may still arrive. A guess
  // started now would take them for its own and stand in the wrong column.
  let unsettledUntil = 0;
  // Everything printable sent since the last other key: how a guess finds its
  // place again while the person keeps typing (see realign).
  let sent: { ch: string; at: number }[] = [];
  let samples: number[] = [];
  let slow = false;

  const drop = () => { typed = []; closed = false; };
  const unsettle = () => {
    unsettledUntil = now() + (samples.length ? Math.max(...samples) * 1.5 + 100 : 400);
  };
  /** The buffer does not bear the guess out. */
  const refute = () => { drop(); echoes = false; unsettle(); };

  const learn = (ms: number) => {
    samples.push(ms);
    if (samples.length > LATENCY_SAMPLES) samples.shift();
    const mid = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
    slow = slow ? mid >= HIDE_MS : mid >= SHOW_MS;
  };

  const expire = () => {
    if (typed.length && now() - typed[0].at > GIVE_UP_MS) refute();
  };

  const onInput = (data: string, enabled: boolean, screen: TypeAheadScreen) => {
    if (!enabled) { refute(); sent = []; return; }
    expire();
    if (!PRINTABLE.test(data)) {
      if (!closed) closedShown = echoes;
      echoes = false;
      closed = typed.length > 0;
      unsettle();
      sent = [];
      return;
    }
    const at = now();
    const chars = [...data].map((ch) => ({ ch, at }));
    sent = sent.length + chars.length > SENT_MAX ? [] : [...sent, ...chars];
    if (closed || (!typed.length && now() < unsettledUntil)) { unsettle(); return; }
    if (typed.length === 0) {
      const c = screen.cursor();
      x = c.x;
      line = c.line;
    }
    typed.push(...chars);
  };

  // The guess lost its place (Enter, a backspace) and typing has not paused
  // since. Once the line up to the cursor ends with the first few characters
  // sent after that key, the rest of them is what is still on its way.
  const realign = (screen: TypeAheadScreen) => {
    const c = screen.cursor();
    for (let k = Math.min(sent.length, c.x); k >= REALIGN_CHARS; k -= 1) {
      let i = 0;
      while (i < k && (screen.charAt(c.x - k + i, c.line) || " ") === sent[i].ch) i += 1;
      if (i < k) continue;
      learn(now() - sent[k - 1].at);
      typed = sent.slice(k);
      x = c.x;
      line = c.line;
      closed = false;
      echoes = true;
      unsettledUntil = 0;
      return;
    }
  };

  const onParsed = (screen: TypeAheadScreen) => {
    if (!typed.length) { if (now() < unsettledUntil) realign(screen); return; }
    const c = screen.cursor();
    const n = c.x - x;
    if (c.line !== line || n < 0 || n > typed.length) { refute(); return; }
    for (let i = 0; i < n; i += 1) {
      if ((screen.charAt(x + i, line) || " ") !== typed[i].ch) { refute(); return; }
    }
    // Output that did not echo the next character is the other key's effect.
    if (n === 0 && closed) { refute(); return; }
    if (n > 0) {
      learn(now() - typed[n - 1].at);
      typed = typed.slice(n);
      x = c.x;
      if (!closed) echoes = true;
      if (!typed.length) closed = false;
    }
  };

  const guess = (screen: TypeAheadScreen): Guess | null => {
    expire();
    if (!typed.length || !slow || !(closed ? closedShown : echoes)) return null;
    // At the right edge the text wraps, or the app scrolls it: not guessed.
    if (x + typed.length >= screen.cols) return null;
    const c = screen.cursor();
    if (c.x !== x || c.line !== line) return null;
    for (let i = 0; i < typed.length; i += 1) {
      const there = screen.charAt(x + i, line) || " ";
      if (there !== " " && there !== typed[i].ch) return null;
    }
    return { text: typed.map((t) => t.ch).join(""), x, line };
  };

  return { onInput, onParsed, guess, reset: () => { refute(); sent = []; } };
};
