'use strict';
const fs = require('fs');

// The directory the dialog is asking about, so an answer is only ever given
// for the workspace the session was launched in - never for wherever a
// shell happened to wander.
// Claude Code 2.1.35x asks "Trust this folder?" and names the folder on the
// row under it ("/Users/me", "~/Code/x"); a path cut short with "…" names no
// folder for sure, so none. The path is the whole row, spaces and all:
// "~/Code/nebula-notebook 2" read as no folder, or as another one, and its
// session sat at the question after every move (2026-12-27). A path too long
// for the row goes on in the next ones: taken as the session's own folder
// (`sessionCwd`) when together they spell exactly that.
const BORDER = '\\s\\u2500\\u2502\\u2503|';
const rowText = (l) => String(l || '').replace(new RegExp(`^[${BORDER}]+|[${BORDER}]+$`, 'g'), '');
const tidy = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
function trustDialogWorkspace(screenText, sessionCwd = null) {
    const lines = String(screenText || '').split('\n');
    let at = -1, first = '';
    for (let i = 0; i < lines.length && at < 0; i++) {
        const m = /Accessing\s*workspace:?\s*(.*)$/i.exec(rowText(lines[i]));
        if (m) at = i;
        else if (/^Trust\s+this\s+folder\?$/i.test(rowText(lines[i]))) at = i;
        else continue;
        // On the heading's row, or the next one with anything on it.
        first = m ? m[1] : '';
        while (!first && ++at < lines.length) first = rowText(lines[at]);
    }
    if (!/^(?:~(?:\/|$)|\/)/.test(first)) return null;
    const full = (p) => tidy(p.startsWith('~') ? require('os').homedir() + p.slice(1) : p);
    if (sessionCwd) {
        const own = tidy(String(sessionCwd));
        for (let n = 1, a = first, b = first; n <= 4; n++) {
            const more = rowText(lines[at + n]);
            if (!more) break;
            a += more; b += ` ${more}`;
            if (full(a) === own || full(b) === own) return own;
        }
    }
    if (/\u2026|\.\.\.$/.test(first)) return null;
    return full(first);
}
/**
 * What a trust dialog on screen is asking, and the exact keys that say yes.
 *
 * Two variants exist. The classic one names the workspace ("Accessing
 * workspace: /path") and numbers its options ("1. Yes, proceed / 2. No,
 * exit"): typing the number answers it. The other appears when the folder's
 * .claude/settings.json pre-approves tool permissions: it names no path (the
 * folder IS the launch directory), lists "No, exit" FIRST, and is an ARROW
 * SELECTOR — a ❯ marks the highlighted option and Enter confirms it. Typing
 * a digit does nothing there, and the Enter that follows confirms the
 * default: "No, exit". That is exactly how motif's restore was declined
 * three times over — "1\r" on 2026-09-04, "2\r" on 2026-09-10 — and the
 * session came back as a shell each time. So the answer is read off the
 * screen: the number when the options are numbered, otherwise enough arrow
 * presses to move the highlight onto the yes option, then Enter.
 */
function trustDialogAnswer(screenText, sessionCwd) {
    const text = String(screenText || '');
    const asked = trustDialogWorkspace(text, sessionCwd);
    const preapproval = /pre-?approves\s*\d+\s*tool\s*permissions|Only\s*proceed\s*if\s*you\s*trust\s*this\s*configuration/i.test(text);
    const lines = text.split('\n');
    const isYes = (l) => /Yes,?\s*(I\s*trust\s*this\s*folder|proceed)/i.test(l);
    const isOption = (l) => isYes(l) || /No,?\s*exit/i.test(l);
    const yesIdx = lines.findIndex(isYes);
    let input = '1\r';
    let how = 'option 1';
    if (yesIdx >= 0) {
        const numbered = /(?:^|\s)(\d+)\.\s*Yes/i.exec(lines[yesIdx]);
        if (numbered) {
            input = `${numbered[1]}\r`;
            how = `option ${numbered[1]}`;
        } else {
            // Highlighted row → yes row, counting only option rows between.
            const highlighted = lines.findIndex((l) => /[❯›>]\s*(Yes|No)/i.test(l));
            const from = highlighted >= 0 ? highlighted : lines.findIndex(isOption);
            const between = lines.slice(Math.min(from, yesIdx), Math.max(from, yesIdx)).filter(isOption).length;
            const steps = from === yesIdx ? 0 : Math.max(0, between - (from < yesIdx ? 0 : 0));
            const arrow = from < yesIdx ? '\x1b[B' : '\x1b[A';
            input = arrow.repeat(from === yesIdx ? 0 : Math.max(1, steps)) + '\r';
            how = from === yesIdx ? 'Enter on the highlighted yes' : `${from < yesIdx ? 'down' : 'up'} ×${Math.max(1, steps)} + Enter`;
        }
    }
    const ours = asked ? samePath(asked, sessionCwd) : preapproval;
    return { input, how, asked, preapproval, ours };
}
/**
 * Is a trust dialog up on this screen, or do its words only appear in text?
 *
 * The dialog draws its heading and each option as a row of its own
 * ("Quick safety check…", "❯ 1. Yes, I trust this folder", "  No, exit").
 * The same words inside a sentence are an agent describing the dialog in its
 * reply: on 2026-11-30 a reply that quoted the options held every message
 * to that session as "asking to trust a folder". So a dialog needs a row
 * that BEGINS with its heading or with one of its options (after any border,
 * highlight mark or option number). One such row is enough: a dialog half
 * drawn still counts, so nothing is typed into it.
 *
 * And the dialog takes the input box's place. A reply can begin a row with
 * the same words (a numbered list, a quoted screen, a line that wraps
 * there), but a conversation has Claude Code's input line under it: a `❯`
 * row below the last of the dialog's rows means there is no dialog. (hop
 * types the answer into a dialog, and restarts a session parked at one, so
 * a conversation taken for one is typed into, or restarted mid-turn.)
 */
const DIALOG_ROW_LEAD = '^[\\s\\u2502\\u2503|]*';
const DIALOG_HEAD_ROW = new RegExp(`${DIALOG_ROW_LEAD}(?:[⚠!]\\s*)?(?:Quick\\s*safety\\s*check|Trust\\s*this\\s*folder\\?|Is\\s*this\\s*a\\s*project\\s*you\\s*created\\s*or\\s*one\\s*you\\s*trust)`, 'i');
const DIALOG_OPTION_ROW = new RegExp(`${DIALOG_ROW_LEAD}(?:[❯›>]\\s*)?(?:\\d+\\.\\s*)?(?:Yes,?\\s*(?:I\\s*trust\\s*this\\s*folder|proceed)|No,?\\s*exit)`, 'i');
// `inputGlyph`: what the app's input line begins with (agy asks the same
// question with the same options, and its line begins with ">").
function trustDialogUp(screenText, inputGlyph = '❯') {
    const inputRow = new RegExp(`${DIALOG_ROW_LEAD}${inputGlyph}`);
    const lines = String(screenText || '').split('\n');
    let last = -1;
    lines.forEach((l, i) => { if (DIALOG_HEAD_ROW.test(l) || DIALOG_OPTION_ROW.test(l)) last = i; });
    return last >= 0 && !lines.slice(last + 1).some((l) => inputRow.test(l));
}
function samePath(a, b) {
    const norm = (p) => {
        let v = String(p || '').replace(/\/+$/, '');
        try { v = fs.realpathSync(v); } catch (e) { /* keep as-is */ }
        return v;
    };
    return !!a && !!b && norm(a) === norm(b);
}

module.exports = { trustDialogWorkspace, trustDialogAnswer, trustDialogUp, samePath };
