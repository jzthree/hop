'use strict';
// Badges: a short line another program puts on a session — "6 running on
// the cluster · 2 queued" from a job monitor, "build red" from CI — so its
// person sees, on the session itself, what that session has going on
// outside hop. A program sets them with `hop badge` (POST
// /api/sessions/badge); every client gets them in GET /api/sessions.
//
// Each badge has a key (one program's line: "gpu", "ci") and expires: a
// program that stops saying it leaves no stale line behind. A program that
// reports on every session at once replaces its key wholesale, so a session
// it no longer lists loses the line on the same call.
//
// Nothing of any one program is in hop. Pure, so it is tested without the daemon.

const TEXT_MAX = 64;
const LINK_MAX = 500;
const KEYS_PER_SESSION = 4;
const SESSIONS_MAX = 1000;
const TTL_DEFAULT_MS = 30 * 60 * 1000;
const TTL_MIN_MS = 60 * 1000;
const TTL_MAX_MS = 7 * 24 * 3600 * 1000;
const TONES = new Set(['ok', 'warn', 'bad']);
const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

function empty() { return { version: 1, items: {} }; }

/** A store read from disk, made safe to use whatever was in the file. */
function normalize(raw) {
    const out = empty();
    const items = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object' ? raw.items : {};
    for (const [session, keys] of Object.entries(items)) {
        if (!keys || typeof keys !== 'object') continue;
        for (const [key, b] of Object.entries(keys)) {
            if (!KEY_RE.test(key) || !b || typeof b.text !== 'string' || !Number.isFinite(b.expiresAt)) continue;
            (out.items[session] ||= {})[key] = b;
        }
    }
    return out;
}

function cleanKey(key) {
    const k = String(key ?? 'status').trim().toLowerCase();
    return KEY_RE.test(k) ? k : null;
}

/**
 * One badge's fields from what a program sent: { text, tone, link, ttlMs } or { error }.
 * `input` is the text alone, or { text, tone, link, ttl } (ttl in ms or "15m" / "2h" / "1d").
 */
function cleanInput(input, ttlDefault = TTL_DEFAULT_MS) {
    const o = typeof input === 'string' ? { text: input } : (input && typeof input === 'object' ? input : null);
    if (!o) return { error: 'A badge is its text, or { text, tone, link, ttl }.' };
    const text = String(o.text ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return { error: 'A badge needs some text (or clear it).' };
    const tone = o.tone == null || o.tone === '' ? null : String(o.tone).toLowerCase();
    if (tone !== null && !TONES.has(tone)) return { error: `tone is one of ${[...TONES].join(', ')}.` };
    let link = o.link == null || o.link === '' ? null : String(o.link).trim();
    if (link !== null && (!/^https?:\/\/\S+$/i.test(link) || link.length > LINK_MAX)) return { error: 'link must be an http(s) address.' };
    const ttlMs = o.ttl == null || o.ttl === '' ? ttlDefault : parseTtl(o.ttl);
    if (ttlMs === null) return { error: 'ttl is a number of milliseconds, or like 15m, 2h, 1d.' };
    return { text: text.length > TEXT_MAX ? text.slice(0, TEXT_MAX - 1).trimEnd() + '…' : text, tone, link, ttlMs: Math.min(TTL_MAX_MS, Math.max(TTL_MIN_MS, ttlMs)) };
}

/** "90s" / "15m" / "2h" / "1d" / a number of ms → ms; null when it is neither. */
function parseTtl(v) {
    if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
    const m = String(v).trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i);
    if (!m) return null;
    const unit = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[(m[2] || 'ms').toLowerCase()];
    const ms = Number(m[1]) * unit;
    return ms > 0 ? ms : null;
}

function prune(store, now = Date.now()) {
    for (const [session, keys] of Object.entries(store.items)) {
        for (const [key, b] of Object.entries(keys)) if (!(b.expiresAt > now)) delete keys[key];
        if (!Object.keys(keys).length) delete store.items[session];
    }
    return store;
}

/** Put one badge on a session. { ok, badge } or { error }; the store is changed in place. */
function set(store, session, key, input, { now = Date.now(), by = null, ttlDefault } = {}) {
    const k = cleanKey(key);
    if (!k) return { error: 'A key is lowercase letters, digits, - or _, up to 24 (say "gpu").' };
    if (!session) return { error: 'Which session?' };
    const c = cleanInput(input, ttlDefault);
    if (c.error) return c;
    prune(store, now);
    const keys = store.items[session] || {};
    if (!keys[k] && Object.keys(keys).length >= KEYS_PER_SESSION) return { error: `A session has at most ${KEYS_PER_SESSION} badges; clear one first.` };
    if (!store.items[session] && Object.keys(store.items).length >= SESSIONS_MAX) return { error: 'Too many sessions have badges.' };
    const badge = { text: c.text, tone: c.tone, link: c.link, by: by || null, setAt: now, expiresAt: now + c.ttlMs };
    store.items[session] = { ...keys, [k]: badge };
    return { ok: true, key: k, badge };
}

/** Take a session's badge off (`key`), or all its badges (key null). Returns how many went. */
function clear(store, session, key = null) {
    const keys = store.items[session];
    if (!keys) return 0;
    if (key == null) { const n = Object.keys(keys).length; delete store.items[session]; return n; }
    const k = cleanKey(key);
    if (!k || !keys[k]) return 0;
    delete keys[k];
    if (!Object.keys(keys).length) delete store.items[session];
    return 1;
}

/**
 * One program's line on every session at once: `map` is { session: input }.
 * Those sessions get it; every other session loses that key. { ok, set, cleared, errors }.
 */
function replaceKey(store, key, map, opts = {}) {
    const k = cleanKey(key);
    if (!k) return { error: 'A key is lowercase letters, digits, - or _, up to 24 (say "gpu").' };
    if (!map || typeof map !== 'object' || Array.isArray(map)) return { error: 'Give { "session": "text" | { text, tone, link } }.' };
    const errors = {};
    let setN = 0;
    for (const [session, input] of Object.entries(map)) {
        const r = set(store, session, k, input, opts);
        if (r.error) errors[session] = r.error; else setN++;
    }
    let cleared = 0;
    for (const session of Object.keys(store.items)) {
        if (!Object.prototype.hasOwnProperty.call(map, session)) cleared += clear(store, session, k);
    }
    return { ok: true, key: k, set: setN, cleared, errors };
}

/** A session's live badges, for clients: [{ key, text, tone, link, by, setAt }] by key, or null. */
function forSession(store, session, now = Date.now()) {
    const keys = store.items[session];
    if (!keys) return null;
    const list = Object.entries(keys).filter(([, b]) => b.expiresAt > now).sort(([a], [b]) => a.localeCompare(b))
        .map(([key, b]) => ({ key, text: b.text, tone: b.tone || null, link: b.link || null, by: b.by || null, setAt: b.setAt }));
    return list.length ? list : null;
}

module.exports = { empty, normalize, cleanKey, cleanInput, parseTtl, prune, set, clear, replaceKey, forSession, TEXT_MAX, KEYS_PER_SESSION, TTL_DEFAULT_MS };
