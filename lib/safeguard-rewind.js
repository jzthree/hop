'use strict';
// Claude Code, when its safeguards flag a session, drops the message that
// was flagged and says so: "Claude no longer sees what you sent that got the
// error. Repeat anything you still need. If messages keep getting flagged,
// rewind further back." Jian, 2026-12-18: "help me automatically rewind and
// prevent the same message being sent again".
//
// Here, pure: reading a flag off the end of a conversation, the message it
// stopped, and the keys for Claude Code's /rewind screens (2.1.352):
//
//   Rewind
//   Restore the code and/or conversation to the point before…
//     Say just: alpha
//     No code changes
//   ❯ Say just: beta
//     No code changes
//     (current)
//   ↑/↓ to navigate · enter to continue · esc to cancel
//
//   Rewind
//   Restore to the point before you sent this message:
//   │ Say just: beta
//   ❯ 1. Restore conversation
//     2. Summarize from here …
//   enter to confirm · esc to go back
//
// Only "Restore conversation": the files on disk stay as the agent left them.

const UP = '\x1b[A', DOWN = '\x1b[B', ENTER = '\r';
const FLAG_RE = /safeguards flagged this session/;

function linesFromEnd(tail) {
    const lines = String(tail || '').split('\n');
    const out = [];
    for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i].trim();
        if (!l) continue;
        try { out.push(JSON.parse(l)); } catch (e) { /* a cut line */ }
    }
    return out;
}
const textOf = (rec) => {
    const c = rec?.message?.content;
    if (typeof c === 'string') return c;
    return (Array.isArray(c) ? c : []).map((x) => (x && x.type === 'text' && typeof x.text === 'string' ? x.text : '')).join('\n');
};
const isPrompt = (rec) => rec && rec.type === 'user' && !rec.isMeta && !rec.isSidechain && !(Array.isArray(rec.message?.content) && rec.message.content.some((x) => x && x.type === 'tool_result')) && !!textOf(rec).trim();

/**
 * The conversation's tail → { at, text, category, prompt } when its last
 * turn ended on a safeguard flag, else null. `prompt`: the message the flag
 * stopped (the person's, hop's or another agent's).
 */
function flagStop(tail) {
    const recs = linesFromEnd(tail);
    for (let i = 0; i < recs.length; i++) {
        const rec = recs[i];
        if (!rec || rec.isSidechain === true) continue;
        if (rec.type !== 'assistant' && rec.type !== 'user') continue;
        if (rec.type === 'assistant' && rec.isApiErrorMessage === true && FLAG_RE.test(textOf(rec))) {
            const at = Date.parse(rec.timestamp) || 0;
            const text = textOf(rec).replace(/\s+/g, ' ').trim();
            const category = (/Details: `\[([\w-]+)\]`/.exec(text) || [])[1] || null;
            let prompt = null;
            for (let j = i + 1; j < recs.length; j++) { if (isPrompt(recs[j])) { prompt = textOf(recs[j]); break; } }
            return { at, text: text.slice(0, 200), category, prompt };
        }
        return null;
    }
    return null;
}

/** A message's identity, whitespace aside (the app wraps what it echoes). */
function promptKey(text) {
    const s = String(text || '').replace(/\s+/g, '');
    if (!s) return null;
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16) + ':' + s.length;
}

/** The picker on screen: { selected, atCurrent } or null. rows: visible rows. */
function rewindPicker(rows) {
    const lines = (rows || []).map((l) => String(l || ''));
    const head = lines.findIndex((l) => /Restore the code and\/or conversation to the point before/.test(l));
    if (head < 0) return null;
    const foot = lines.findIndex((l, i) => i > head && /to navigate · enter to continue · esc to cancel/i.test(l));
    if (foot < 0) return null;
    const sel = lines.slice(head + 1, foot).find((l) => /^\s*❯\s/.test(l));
    if (!sel) return null;
    const selected = sel.replace(/^\s*❯\s*/, '').trim();
    return { selected, atCurrent: selected === '(current)' };
}

/** The confirmation: { keys } that choose "Restore conversation", or null. */
function rewindConfirmStep(rows) {
    const lines = (rows || []).map((l) => String(l || ''));
    if (!lines.some((l) => /Restore to the point before you sent this message/.test(l))) return null;
    if (!lines.some((l) => /enter to confirm · esc to go back/i.test(l))) return null;
    const opts = [];
    for (const l of lines) {
        const m = /^\s*(❯)?\s*(\d+)\.\s+(\S.*?)\s*$/.exec(l);
        if (m) opts.push({ on: !!m[1], n: Number(m[2]), text: m[3] });
    }
    const want = opts.find((o) => o.text === 'Restore conversation');
    const at = opts.find((o) => o.on);
    if (!want || !at) return null;
    const d = want.n - at.n;
    return { keys: (d > 0 ? DOWN : UP).repeat(Math.abs(d)), ready: d === 0, enter: ENTER };
}

module.exports = { flagStop, promptKey, rewindPicker, rewindConfirmStep, FLAG_RE, UP, DOWN, ENTER };

/** Did the agent answer (a reply that is not an error) after `at` (ms)? */
function repliedSince(tail, at) {
    for (const rec of linesFromEnd(tail)) {
        const t = Date.parse(rec?.timestamp) || 0;
        if (t && t <= at) return false;
        if (rec && rec.type === 'assistant' && !rec.isSidechain && rec.isApiErrorMessage !== true && textOf(rec).trim()) return true;
    }
    return false;
}
module.exports.repliedSince = repliedSince;
