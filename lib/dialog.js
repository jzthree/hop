'use strict';
// An open question on an agent's screen (Claude Code's questions, plans and
// permission prompts, Codex's approvals), read so that Chat can show it, and
// answered with the keys its person would press. Every step is checked on the
// screen: Enter is only pressed with the wanted choice highlighted in the
// very question that was shown.
const crypto = require('node:crypto');

const UP = '\x1b[A', DOWN = '\x1b[B', RIGHT = '\x1b[C';
const HINT_RE = /\besc to cancel\b/i;
const OWN_WORDS_RE = /^(?:Type something else|Tell Claude what to change)$/;
const RULE_RE = /^[─▔]{20,}\s*$/;

/**
 * rows: the visible rows, index = column. Null: no question hop can read.
 * { sig, question, detail, options: [{ n, label, note?, checked?, text? }],
 *   selected, multi, more } — `text`: the person's own words go there;
 * `more`: → leads to the next question, or to the review before submitting.
 */
function readDialog(rows) {
    const lines = (rows || []).map((l) => String(l || '').replace(/\s+$/, ''));
    let end = lines.length - 1;
    while (end >= 0 && !lines[end]) end--;
    // The question takes the input box's place, so its keys end the screen.
    // The same words with a box under them are a conversation about it.
    let hint = end;
    while (hint >= 0 && end - hint < 3 && !HINT_RE.test(lines[hint])) hint--;
    if (hint < 0 || !HINT_RE.test(lines[hint])) return null;
    let at = -1, m = null;
    for (let i = hint - 1; i >= 0 && hint - i <= 40 && !m; i--) if ((m = /^(\s*)[❯›] (?:(\d{1,2})\. +\S|\s+(?:Next|Submit)$)/.exec(lines[i]))) at = i;
    if (!m) return null;
    const col = m[1].length + 2;
    // The row under a list of ticks: Enter there hands the answer in.
    const onSubmit = !m[2];
    const option = (i) => {
        const o = /^(\d{1,2})\. +(?:\[([ ✔x])\] )?(.+)$/.exec(lines[i].slice(col));
        return o && (i === at || !lines[i].slice(0, col).trim()) ? { n: Number(o[1]), label: o[3].replace(/ \((?:[a-z]|esc)\)$/, ''), row: i, ...(o[2] !== undefined ? { checked: o[2] !== ' ' } : {}) } : null;
    };
    const under = (i) => lines[i] && !lines[i].slice(0, col + 1).trim();
    const options = [];
    let top = onSubmit ? at - 1 : at;
    while (top >= 0) {
        const o = option(top);
        if (o) { options.unshift(o); if (o.n === 1) break; } else if (!under(top)) return null;
        top--;
    }
    for (let i = at + 1; !onSubmit && i < hint && lines[i]; i++) {
        const o = option(i);
        if (o) options.push(o); else if (!under(i)) return null;
    }
    if (options.length < 2 || options.some((o, i) => o.n !== i + 1)) return null;
    const multi = options.every((o) => o.checked !== undefined);
    options.forEach((o, i) => {
        const note = lines.slice(o.row + 1, options[i + 1]?.row ?? hint).map((l) => l.trim()).filter((l) => l && !/^(?:[❯›]?\s*(?:Next|Submit)|shift\+tab to .*)$/.test(l)).join(' ');
        if (note) o.note = note;
        if (OWN_WORDS_RE.test(o.label)) o.text = true;
        delete o.row;
    });
    let head = top;
    while (head > 0 && top - head < 40 && !RULE_RE.test(lines[head - 1]) && !/^\s*[▸•✗■⚠]\s|^›\s/.test(lines[head - 1])) head--;
    const above = lines.slice(head, top).filter((l) => !/^\s*Ask(?: · \S|\s{2,}\S)/.test(l) && !/^\s*[─╌]{20,}$/.test(l));
    const paragraphs = above.join('\n').split(/\n\s*\n/).map((p) => p.replace(/^\n+|\s+$/g, '')).filter(Boolean);
    const asks = (p) => /\?\s*$/m.test(p);
    let question = '';
    const plain = paragraphs.findIndex((p) => /^\s*Would you like .*\?$/.test(p));
    const q = plain >= 0 ? plain : paragraphs.findLastIndex(asks);
    if (q >= 0) {
        // The sentence that asks, with what it wraps over; the rest is what it is about.
        const own = paragraphs[q].split('\n');
        const last = own.findLastIndex((l) => /\?\s*$/.test(l));
        let first = last;
        while (first > 0 && own[first - 1].trim().length > 60) first--;
        question = own.slice(first, last + 1).map((l) => l.trim()).join(' ');
        paragraphs[q] = [...own.slice(0, first), ...own.slice(last + 1)].join('\n');
    }
    const text = paragraphs.filter((p) => p.trim()).join('\n');
    const indent = Math.min(...text.split('\n').filter((l) => l.trim()).map((l) => l.search(/\S/)));
    const detail = text ? text.split('\n').map((l) => l.slice(indent)).join('\n') : '';
    const sig = crypto.createHash('sha1').update(JSON.stringify([question, detail, options.map((o) => o.label)])).digest('hex').slice(0, 12);
    return { sig, question, detail, options, selected: Number(m[2]) || 0, ...(onSubmit ? { onSubmit } : {}), multi, more: multi || /←\/→ to switch/.test(lines[hint]) };
}

/**
 * One step of an answer: { op: 'choose', n, text? } or { op: 'next' }.
 * read(): the rows now; press(keys): types them; wait(ms).
 * Resolves { ok, dialog } (what is asked next, or null) or { ok: false, error, dialog }.
 */
async function answerDialog({ sig, op, n, text }, { read, press, wait }) {
    const look = async () => readDialog(await read());
    let d = await look();
    const changed = (dialog) => ({ ok: false, error: dialog ? 'The question changed. Read it again before you answer.' : 'That question is no longer open.', dialog });
    if (!d || d.sig !== sig) return changed(d);
    // Until the screen shows what the key did, or it clearly did nothing.
    const until = async (done) => {
        for (let i = 0; i < 20; i++) {
            await wait(100);
            d = await look();
            if (done(d)) return true;
        }
        return false;
    };
    const stamp = (x) => x && JSON.stringify([x.sig, x.options.map((o) => o.checked)]);
    const before = stamp(d);
    const moved = (x) => stamp(x) !== before;
    if (op === 'next') {
        if (!d.more) return { ok: false, error: 'There is nothing after this question.', dialog: d };
        if (!d.onSubmit) {
            await press(RIGHT);
            await until((x) => moved(x) || x?.onSubmit);
        }
        if (d?.sig === sig && d.onSubmit) await press('\r');
        return await until(moved) ? { ok: true, dialog: d } : { ok: false, error: 'The agent did not move on. Answer in Terminal.', dialog: d };
    }
    const want = d.options.find((o) => o.n === n);
    if (op !== 'choose' || !want) return { ok: false, error: 'No such choice', dialog: d };
    const words = String(text || '').replace(/\s+/g, ' ').trim();
    if (!!want.text !== !!words || (words && d.multi)) return { ok: false, error: want.text ? 'Write your answer first.' : 'That choice takes no words.', dialog: d };
    for (let i = 0; i < 12 && d.selected !== n; i++) {
        const from = d.selected;
        await press(from && from < n ? DOWN : UP);
        if (!await until((x) => !x || x.sig !== sig || x.selected !== from)) break;
        if (!d || d.sig !== sig) return changed(d);
    }
    if (d.selected !== n) return { ok: false, error: 'Could not reach that choice. Answer in Terminal.', dialog: d };
    if (words) {
        await press(words);
        // Long words wrap: their start says they arrived.
        const start = words.slice(0, 24);
        if (!await until((x) => x && x.selected === n && x.options[n - 1].label.startsWith(start.trim()))) return { ok: false, error: 'Your words did not arrive. Answer in Terminal.', dialog: d };
        const typed = stamp(d);
        await press('\r');
        return await until((x) => stamp(x) !== typed) ? { ok: true, dialog: d } : { ok: false, error: 'The agent did not take the answer. Look in Terminal.', dialog: d };
    }
    await press(d.multi ? ' ' : '\r');
    return await until(moved) ? { ok: true, dialog: d } : { ok: false, error: 'The agent did not take the answer. Look in Terminal.', dialog: d };
}

module.exports = { readDialog, answerDialog };
