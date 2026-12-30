'use strict';
// Replies on a view: what its person wrote back while reading a result, and
// what the session that made it answered. Kept with the view (its session
// folder and file name), so the conversation about a figure is under the
// figure and not only in a terminal that has scrolled on.
//
// A reply travels as an ordinary queued message (lib/messages.js): typed when
// the agent is free, in its person's words, with one line of context saying
// which view it is about. When the turn it started ends, the agent's last
// words (the same ones Answers keeps) are put under it. Flat: one item per
// message, oldest first. The person's alone, and never part of a public link.
//
// Pure: the daemon does the I/O and the sending.

const { unwrapPastes } = require('./answers.js');

const KEEP_MAX = 4000;
const TEXT_MAX = 64 * 1024;
// A reply still without an answer this long after is no longer waited for.
const WAIT_MS = 7 * 24 * 60 * 60 * 1000;

const emptyStore = () => ({ version: 1, items: [] });

function normalizeStore(raw) {
    const items = raw && Array.isArray(raw.items) ? raw.items : [];
    return {
        version: 1,
        items: items.filter((x) => x && typeof x.id === 'string' && typeof x.session === 'string' && typeof x.name === 'string'
            && (x.role === 'user' || x.role === 'agent') && Number.isFinite(x.at)).sort((a, b) => a.at - b.at)
    };
}

const oneLine = (t, max) => { const s = String(t || '').replace(/[\s"]+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };

/** The reply as the agent reads it. */
function messageFor({ title, name, text, set = 0, button = false }) {
    const file = oneLine(name, 160);
    // Something set on the page's own controls (lib/view-saved.js): where to read it.
    const more = set ? `\n[They also set ${set} ${set === 1 ? 'control' : 'controls'} on it: hop view --saved ${/^[\w.-]+$/.test(file) ? file : `"${file}"`}]` : '';
    return `[${button ? 'Button pressed' : 'Reply'} on view "${oneLine(title, 120) || file}" (${file})]: ${String(text || '').trim()}${more}`;
}

/** Its person wrote on a view: kept, with the queued message carrying it. */
function addReply(store, { id, session, name, text, to, message, sent }, now = Date.now()) {
    const item = { id: String(id), session, name, role: 'user', text: String(text).trim().slice(0, TEXT_MAX), at: now, status: 'queued', to, message, sent };
    store.items.push(item);
    if (store.items.length > KEEP_MAX) store.items.splice(0, store.items.length - KEEP_MAX);
    return item;
}

const STATUS = { pending: 'queued', delivered: 'sent', failed: 'failed', cancelled: 'cancelled' };
const isWaiting = (x, now = Date.now()) => x.role === 'user' && !x.answered && x.status !== 'failed' && x.status !== 'cancelled' && now - x.at < WAIT_MS;

/** How each unanswered reply's message is doing, from the queue's records. Returns whether anything changed. */
function syncStatus(store, messages, now = Date.now()) {
    const open = store.items.filter((x) => x.role === 'user' && !x.answered && now - x.at < WAIT_MS);
    if (!open.length) return false;
    const byId = new Map((messages || []).map((m) => [m.id, m]));
    let changed = false;
    for (const x of open) {
        const m = byId.get(x.message);
        // Dropped from the queue's records: only a finished one is.
        const next = m ? STATUS[m.status] || x.status : x.status === 'queued' ? 'sent' : x.status;
        if (next !== x.status) { x.status = next; changed = true; }
    }
    return changed;
}

const solid = (t) => unwrapPastes(t).replace(/\s+/g, '');

/**
 * A turn of `session` ended with `text`, started by `prompts`: put under every
 * reply among them. Several replies on one view in one turn get one answer.
 * Returns the answers added.
 */
function answer(store, { session, prompts, text, agent, at, newId }) {
    const waiting = store.items.filter((i) => i.to === session && isWaiting(i, at) && i.at <= at);
    const asked = waiting.length ? solid((prompts || []).join('\n')) : '';
    const said = String(text || '').trim();
    if (!asked || !said) return [];
    const added = [];
    for (const x of waiting) {
        // Long ones may be recorded short: their first part is proof enough.
        if (!asked.includes(solid(x.sent).slice(0, 600))) continue;
        x.answered = true;
        x.status = 'answered';
        if (added.some((a) => a.session === x.session && a.name === x.name)) continue;
        const item = { id: newId(), session: x.session, name: x.name, role: 'agent', agent: agent || null, text: said.slice(0, TEXT_MAX), at, readAt: null };
        added.push(item);
    }
    store.items.push(...added);
    return added;
}

const of = (store, session, name) => store.items.filter((x) => x.session === session && x.name === name);

/** One view's conversation, as its reader shows it. */
function thread(store, session, name) {
    return of(store, session, name).map((x) => ({
        id: x.id, role: x.role, text: x.text, at: x.at,
        ...(x.role === 'user' ? { status: x.status } : { agent: x.agent, unread: !x.readAt })
    }));
}

/** The answers on a view have been read. Returns how many were new. */
function markRead(store, session, name, now = Date.now()) {
    let n = 0;
    for (const x of of(store, session, name)) if (x.role === 'agent' && !x.readAt) { x.readAt = now; n++; }
    return n;
}

/** For the cards: { "<session>/<name>": { n, unread, waiting } }. */
function summary(store, now = Date.now()) {
    const out = {};
    for (const x of store.items) {
        const s = out[`${x.session}/${x.name}`] ||= { n: 0, unread: 0, waiting: 0 };
        s.n++;
        if (x.role === 'agent' && !x.readAt) s.unread++;
        if (isWaiting(x, now)) s.waiting++;
    }
    return out;
}

module.exports = { KEEP_MAX, emptyStore, normalizeStore, messageFor, addReply, syncStatus, answer, thread, markRead, summary, isWaiting };
