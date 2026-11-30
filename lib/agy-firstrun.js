'use strict';
// agy's first run in an account folder it has not finished setting up: after
// the colour-scheme welcome it shows Google's "Terms of Service & Data Use"
// with one box, ticked as it comes:
//
//     > [x] Yes, I agree to help improve Antigravity CLI by allowing
//         Google to collect and use my Interactions data, …
//       [Previous]      [Done]
//     ↑/↓ Navigate · enter Toggle
//
// Jian, 2026-11-29: "antigravity restart need to handle googles' term of
// service (choose do not help improve and then done)". Five sessions hop had
// moved to a new account folder sat on it, their "continue" behind it (the
// "> [x] Yes…" line read as an input box with a draft in it).
//
// So: the box is cleared, then Done. One key a read: Enter goes onto [Done]
// only when a fresh read shows the box empty and [Done] the one selected,
// and the box is only ever cleared, never ticked. Pure.

const UP = '\x1b[A', DOWN = '\x1b[B', RIGHT = '\x1b[C', ENTER = '\r';

const TERMS_RE = /^\s*Terms of Service & Data Use\s*$/;
const CONSENT_RE = /^(\s*)(>?)\s*\[([xX ])\] Yes, I agree to help improve Antigravity CLI\b/;
// The button the cursor is on loses its brackets: ">  Previous       [Done]".
const BUTTONS_RE = /^\s*(>\s+Previous|\[Previous\])\s+(>\s+Done|\[Done\])\s*$/;
const HINT_RE = /↑\/↓ Navigate · enter (\w+)/;
// For the log and beside a waiting message.
const SAID = "Antigravity's terms of service (no to helping improve it, then Done)";

/**
 * The terms screen as it is on the rows given, or null:
 * { ticked, focus: 'consent' | 'previous' | 'done' | null, hint }.
 * The whole of it must be up, in order: the heading, the box, the two
 * buttons, the keys named under them — the same words in a conversation
 * (this file read aloud by an agent) have an input box below them, not these.
 */
function termsScreen(rows) {
    const lines = (rows || []).map((l) => String(l || ''));
    const head = lines.findIndex((l) => TERMS_RE.test(l));
    if (head < 0) return null;
    const boxAt = lines.findIndex((l, i) => i > head && CONSENT_RE.test(l));
    if (boxAt < 0) return null;
    const buttonsAt = lines.findIndex((l, i) => i > boxAt && BUTTONS_RE.test(l));
    if (buttonsAt < 0) return null;
    const hintAt = lines.findIndex((l, i) => i > buttonsAt && HINT_RE.test(l));
    if (hintAt < 0 || hintAt - buttonsAt > 4) return null;
    // Nothing of a conversation under it: at most agy's status line.
    if (lines.slice(hintAt + 1).filter((l) => l.trim()).length > 1) return null;
    const box = CONSENT_RE.exec(lines[boxAt]);
    const buttons = BUTTONS_RE.exec(lines[buttonsAt]);
    const marks = [box[2] ? 'consent' : null, buttons[1][0] === '>' ? 'previous' : null, buttons[2][0] === '>' ? 'done' : null].filter(Boolean);
    return {
        ticked: box[3] !== ' ',
        focus: marks.length === 1 ? marks[0] : null,
        hint: HINT_RE.exec(lines[hintAt])[1]
    };
}

/**
 * The next key on the terms screen, or null (not that screen, or not a state
 * this knows): { kind: 'terms', keys, last, said }. `last`: this Enter is
 * the one on [Done].
 */
function termsStep(rows) {
    const s = termsScreen(rows);
    if (!s || !s.focus) return null;
    const said = SAID;
    if (s.ticked) {
        // Only on the box itself does Enter clear it ("enter Toggle").
        if (s.focus === 'consent') return s.hint === 'Toggle' ? { kind: 'terms', keys: ENTER, last: false, said } : null;
        return { kind: 'terms', keys: UP, last: false, said };
    }
    // ↓ from the box lands on [Previous]; → from there on [Done] (↓ again stays).
    if (s.focus === 'consent') return { kind: 'terms', keys: DOWN, last: false, said };
    if (s.focus === 'previous') return { kind: 'terms', keys: RIGHT, last: false, said };
    return s.hint === 'Confirm' ? { kind: 'terms', keys: ENTER, last: true, said } : null;
}

module.exports = { termsScreen, termsStep, SAID, TERMS_WORDS_RE: /Terms of Service & Data Use/ };
