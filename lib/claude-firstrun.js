'use strict';
// Claude Code's first run in an account folder it has not set up yet: a
// theme picker, security notes, an offer to change the terminal's settings,
// and (with the Chrome extension installed) whether to use the browser, or
// a notice that it can.
// hop moves a session into such a folder when it changes accounts, and the
// relaunched session then sits on these screens while hop's "continue"
// waits for an input box that never comes.
//
// Here: which of those screens is up, and the keys that answer it the way a
// careful person would — the theme they already chose elsewhere, Enter past
// the notes, "No" to changing the terminal, browser tools left off. Only
// these screens, and the usage-limit question Jian answers the same way
// every time (limitMenuStep): any other question (trusting a folder,
// CLAUDE.md imports, a permission) is the person's, and gets no keys. Pure.

const UP = '\x1b[A', DOWN = '\x1b[B', ENTER = '\r', ESC = '\x1b';

// Claude Code's theme ids → the words its picker shows.
const THEME_LABEL = {
    auto: 'Auto (match terminal)',
    dark: 'Dark mode',
    light: 'Light mode',
    'dark-daltonized': 'Dark mode (colorblind-friendly)',
    'light-daltonized': 'Light mode (colorblind-friendly)',
    'dark-ansi': 'Dark mode (ANSI colors only)',
    'light-ansi': 'Light mode (ANSI colors only)'
};

const clean = (line) => String(line).replace(/[❯✔›>]/g, ' ').replace(/\s+/g, ' ').trim();

/** Keys that move a picker's ❯ from where it is onto the option reading `label`, or null. */
function moveTo(lines, label) {
    let at = -1, want = -1;
    lines.forEach((l, i) => {
        if (/❯/.test(l)) at = i;
        if (clean(l).replace(/^\d+\.\s*/, '') === label) want = i;
    });
    if (at < 0 || want < 0) return null;
    // Options are one per line; blank lines were dropped, so the distance is in options.
    const n = want - at;
    return (n > 0 ? DOWN : UP).repeat(Math.abs(n));
}

/**
 * The first-run screen on `screenText` (the visible rows, ANSI stripped),
 * and the keys that answer it: { kind, keys } or null.
 * `theme` is the theme id to choose (the person's own, from another folder);
 * without one the picker's own choice is kept.
 */
function firstRunStep(screenText, { theme = null } = {}) {
    const lines = String(screenText || '').split('\n').filter((l) => l.trim());
    const text = lines.join('\n');
    if (/Claude in Chrome extension detected/.test(text) && /Esc to keep browser tools off/.test(text)) {
        return { kind: 'chrome', keys: ESC };
    }
    // Claude Code 2.1.3xx: the same question as a picker ("Yes, use my
    // browser" / "No, keep browser tools off"), and a notice about the
    // extension shown once in a folder ("Enter to continue · Esc to close").
    if (/Claude in Chrome extension detected/.test(text) && /No, keep browser tools off/.test(text)) {
        const move = moveTo(lines, 'No, keep browser tools off');
        return move === null ? null : { kind: 'chrome', keys: move + ENTER };
    }
    if (/^\s*Claude in Chrome\s*$/m.test(text) && /Claude can use Chrome through its extension/.test(text) && /Esc to close/.test(text)) {
        return { kind: 'chrome-notice', keys: ESC };
    }
    if (/Choose the text style that looks best with your terminal/.test(text) && /To change this later, run \/theme/.test(text)) {
        const label = theme && THEME_LABEL[theme];
        const move = label ? moveTo(lines, label) : '';
        return { kind: 'theme', keys: (move || '') + ENTER };
    }
    // (Its "press Enter" line has had more than one wording: the notes themselves say which screen this is.)
    if (/Security notes:/.test(text) && /Claude can make mistakes/.test(text) && !/❯/.test(text)) {
        return { kind: 'notes', keys: ENTER };
    }
    // A conversation resumed under another login (hop moved the session to
    // another account at a usage limit): "This session belongs to another
    // account … ❯ Exit Claude Code / Change login / Copy to <login> and
    // continue". The move is hop's own doing, so the answer is the copy:
    // the conversation carries on in the account it was moved to. Left
    // unanswered, every Claude session hop moved sat on it (Jian, Dec 12).
    if (/This session belongs to another account/.test(text)) {
        const copy = lines.map((l) => clean(l).replace(/^\d+\.\s*/, '')).find((l) => /^Copy to .+ and continue$/.test(l));
        const move = copy ? moveTo(lines, copy) : null;
        return move === null ? null : { kind: 'other-account', keys: move + ENTER };
    }
    if (/Use Claude Code's terminal setup\?/.test(text)) {
        const move = moveTo(lines, 'No, maybe later with /terminal-setup');
        return move === null ? null : { kind: 'terminal-setup', keys: move + ENTER };
    }
    return null;
}

/**
 * Claude Code's usage-limit question, when a turn stops at a limit:
 *   What do you want to do?
 *   ❯ 1. Stop and wait for limit to reset
 *     2. Wait here, then continue automatically at Dec 4 at 8am
 *     3. Switch to usage credits
 *   Enter to confirm · Esc to cancel
 * Jian's answer, always 1 (2026-11-28: "hop should deal with this menu and
 * my answer is always 1"): Stop and wait. hop's own "continue" goes once
 * the limit has reset; never usage credits. Returns { kind: 'limit',
 * selected, keys }: Enter when 1 is selected, else the Up presses that
 * bring the ❯ to it (the next read confirms it is there before Enter).
 * Null when the question is not up.
 */
function limitMenuStep(screenText) {
    const lines = String(screenText || '').split('\n').filter((l) => l.trim());
    const text = lines.join('\n');
    if (!/What do you want to do\?/.test(text) || !/Enter to confirm/i.test(text)) return null;
    const first = lines.find((l) => /^\s*(?:❯\s*)?1\.\s+Stop and wait for limit to reset\s*$/.test(l));
    if (!first) return null;
    const sel = lines.map((l) => /^\s*❯\s*(\d+)\.\s/.exec(l)).find(Boolean);
    const selected = sel ? Number(sel[1]) : null;
    if (!selected) return null;
    return { kind: 'limit', selected, keys: selected === 1 ? ENTER : UP.repeat(selected - 1) };
}

module.exports = { firstRunStep, limitMenuStep, THEME_LABEL };
