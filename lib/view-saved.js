'use strict';
// What its person set on a view: the boxes ticked, choices made, ratings and
// notes of a page whose controls carry data-hop-save (lib/view-page.client.js).
// Kept with the view (its session folder and file name), so they are there on
// every device and after the page is published again, and the session that
// made it can read them whenever it next runs. Only the person sets them.
//
// Pure: the daemon does the I/O. One item per view.

const KEYS_MAX = 300;
const KEY_CHARS = 120;
const TEXT_MAX = 8000;
const LIST_MAX = 100;
const KEEP_MAX = 4000;

const emptyStore = () => ({ version: 1, items: [] });
const idOf = (session, name) => `${session}/${name}`;

function normalizeStore(raw) {
    const items = raw && Array.isArray(raw.items) ? raw.items : [];
    return { version: 1, items: items.filter((x) => x && typeof x.id === 'string' && x.values && typeof x.values === 'object') };
}

/** A value as kept: text, a number, yes/no, or a list of texts. undefined: not one. */
function clean(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
    if (typeof v === 'string') return v.slice(0, TEXT_MAX);
    if (Array.isArray(v) && v.length <= LIST_MAX && v.every((x) => typeof x === 'string')) return v.map((x) => x.slice(0, 500));
    return undefined;
}

/**
 * Its person set some of a view's controls; null takes one back. The others
 * keep what they had. { error } when it cannot be kept, and then nothing is.
 */
function set(store, { session, name, values }, now = Date.now()) {
    const given = values && typeof values === 'object' && !Array.isArray(values) ? Object.entries(values) : [];
    if (!given.length) return { error: 'values: { name: what was set }' };
    const id = idOf(session, name);
    const had = store.items.find((x) => x.id === id);
    const next = new Map(Object.entries(had?.values || {}));
    for (const [k, v] of given) {
        if (!k || k.length > KEY_CHARS) return { error: `A control's name is 1 to ${KEY_CHARS} characters` };
        if (v === null) { next.delete(k); continue; }
        const c = clean(v);
        if (c === undefined) return { error: `"${k}": text, a number, yes/no, or a list of texts` };
        const was = next.get(k);
        if (!was || JSON.stringify(was.value) !== JSON.stringify(c)) next.set(k, { value: c, at: now });
    }
    if (next.size > KEYS_MAX) return { error: `At most ${KEYS_MAX} controls on a view` };
    // fromEntries, not assignment: a control may be named __proto__.
    const item = { id, session, name, values: Object.fromEntries(next), at: now };
    store.items = [...store.items.filter((x) => x.id !== id), item].slice(-KEEP_MAX);
    return { item };
}

/** What is set on a view: { values: { name: value }, at }. */
function get(store, session, name) {
    const x = store.items.find((i) => i.id === idOf(session, name));
    return { values: Object.fromEntries(Object.entries(x?.values || {}).map(([k, v]) => [k, v.value])), at: x?.at || null };
}

/** A session's views with something set, newest first. */
function listFor(store, session) {
    return store.items.filter((x) => x.session === session && Object.keys(x.values).length)
        .sort((a, b) => b.at - a.at).map((x) => ({ session: x.session, name: x.name, ...get(store, x.session, x.name) }));
}

module.exports = { KEYS_MAX, KEEP_MAX, emptyStore, normalizeStore, set, get, listFor };
