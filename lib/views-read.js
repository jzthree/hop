'use strict';
// Which views their person has likely read. One record per view, about the
// copy it is now: published again, it is unread again. What the reader saw:
// opened, how long it was on screen, how far down it was scrolled, whether it
// was answered; from that, one word:
//
//   unread       never opened (or marked unread)
//   skimmed      opened, but not long or far enough to call it read
//   likely_read  replied to, or on screen a while and seen past the middle,
//                or marked read
//
// Views from before this was kept have no word: calling thousands of old
// results unread would bury the new ones. The numbers are the person's; an
// agent is told only the word.
//
// Pure: the daemon does the I/O.

const READ_MS = 12_000;
const READ_SCROLL_PCT = 50;
const KEEP_MAX = 5000;
// One report covers seconds, not a page left open overnight.
const REPORT_MAX_MS = 60_000;
const SINCE = '*';

const keyOf = (session, name) => `${session}/${name}`;

/** `now` starts the record when there is none yet. */
function normalizeStore(raw, now = Date.now()) {
    const items = raw && Array.isArray(raw.items) ? raw.items.filter((x) => x && typeof x.id === 'string') : [];
    const start = items.find((x) => x.id === SINCE && Number.isFinite(x.since)) || { id: SINCE, since: Math.floor(now / 1000) };
    // The start stays first: the limit takes from after it.
    return { version: 1, items: [start, ...items.filter((x) => x.id !== SINCE)] };
}

const sinceOf = (store) => store.items.find((x) => x.id === SINCE)?.since || 0;
const indexOf = (store) => new Map(store.items.map((x) => [x.id, x]));

function classify(r) {
    if (r.manualState === 'read') return 'likely_read';
    if (r.manualState === 'unread') return 'unread';
    if (r.replied) return 'likely_read';
    if (!r.openCount) return 'unread';
    // A page whose scrolling can't be seen (another site's) goes by time.
    return r.visibleMs >= READ_MS && (r.maxScrollPct ?? 100) >= READ_SCROLL_PCT ? 'likely_read' : 'skimmed';
}

/** One view's word; null when it is from before the record. mtime in seconds. */
function stateOf(store, view, index = null) {
    const r = index ? index.get(keyOf(view.session, view.name)) : store.items.find((x) => x.id === keyOf(view.session, view.name));
    const mtime = Number(view.mtime) || 0;
    if (r && r.mtime === mtime) return classify(r);
    return mtime >= sinceOf(store) ? 'unread' : null;
}

/** What the reader saw, or what its person says: { opened, visibleMs, scrollPct (null: can't tell), replied, state }. */
function note(store, { session, name, mtime }, seen, now = Date.now()) {
    const id = keyOf(session, name);
    let r = store.items.find((x) => x.id === id);
    if (!r || r.mtime !== mtime) {
        store.items = store.items.filter((x) => x.id !== id);
        r = { id, mtime, openedAt: null, openCount: 0, visibleMs: 0, maxScrollPct: 0, replied: false };
        store.items.push(r);
        if (store.items.length > KEEP_MAX) store.items.splice(1, store.items.length - KEEP_MAX);
    }
    if (seen.opened) {
        // Marked unread to come back to: coming back starts it over.
        if (r.manualState === 'unread') { delete r.manualState; r.visibleMs = 0; r.maxScrollPct = 0; r.replied = false; }
        r.openCount++;
        r.openedAt = now;
    }
    const ms = Number(seen.visibleMs);
    if (ms > 0) r.visibleMs += Math.min(ms, REPORT_MAX_MS);
    if (seen.scrollPct === null) r.maxScrollPct = r.maxScrollPct || null;
    else if (Number(seen.scrollPct) > 0) r.maxScrollPct = Math.max(r.maxScrollPct || 0, Math.min(100, Math.round(Number(seen.scrollPct))));
    if (seen.replied) { r.replied = true; delete r.manualState; }
    if (seen.state === 'read' || seen.state === 'unread') r.manualState = seen.state;
    return r;
}

/** The words for the cards: { "<session>/<name>": state }, views without one left out. */
function states(store, views) {
    const index = indexOf(store), out = {};
    for (const v of views || []) {
        const s = stateOf(store, v, index);
        if (s) out[keyOf(v.session, v.name)] = s;
    }
    return out;
}

/** The views not read, newest first; `since` in ms, `skimmed` includes those only glanced at, `numbers` for the person. */
function unread(store, views, { since = 0, skimmed = false, numbers = false } = {}) {
    const index = indexOf(store);
    return (views || []).map((v) => ({ v, state: stateOf(store, v, index), r: index.get(keyOf(v.session, v.name)) }))
        .filter(({ v, state }) => (state === 'unread' || (skimmed && state === 'skimmed')) && (Number(v.mtime) || 0) * 1000 >= since)
        .sort((a, b) => (b.v.mtime || 0) - (a.v.mtime || 0))
        .map(({ v, state, r }) => ({
            session: v.session, name: v.name, title: v.title || '', mtime: v.mtime, path: v.path, readState: state,
            ...(numbers ? { visibleMs: r && r.mtime === v.mtime ? r.visibleMs : 0, maxScrollPct: r && r.mtime === v.mtime ? r.maxScrollPct : 0 } : {})
        }));
}

module.exports = { READ_MS, READ_SCROLL_PCT, KEEP_MAX, normalizeStore, stateOf, note, states, unread };
