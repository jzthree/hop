'use strict';
// What every session has been called. hop's own lists name a session by its
// id, so they follow a rename; words written before it (a briefing, a view, a
// check-back's "from") do not, and a session that was removed takes its name
// with it, leaving an id. This keeps, per session, the name it goes by (or
// went by last) and the ones it had before.
//
// Pure: the daemon does the I/O.

const KEEP_WAS = 12;
const KEEP_SESSIONS = 3000;

function normalize(raw) {
    const out = { version: 1, sessions: {} };
    for (const [id, s] of Object.entries((raw && raw.sessions) || {})) {
        if (!s || typeof s.now !== 'string' || !s.now) continue;
        out.sessions[id] = { now: s.now, was: Array.isArray(s.was) ? s.was.filter((n) => typeof n === 'string' && n) : [], at: Number(s.at) || 0 };
    }
    return out;
}

/** The session goes by this name now. True when that is news. */
function note(store, id, name, at = Date.now()) {
    if (!id || typeof name !== 'string' || !name) return false;
    const s = store.sessions[id];
    if (!s) {
        // Born with a name of its own (a session from before ids were opaque).
        store.sessions[id] = { now: name, was: id !== name && !/^s_[0-9a-f]+$/.test(id) ? [id] : [], at };
        prune(store);
        return true;
    }
    if (s.now === name) return false;
    s.was = [s.now, ...s.was.filter((n) => n !== s.now && n !== name)].slice(0, KEEP_WAS);
    s.now = name;
    s.at = at;
    return true;
}

/** A name it is known to have had (an older record's word). */
function noteFormer(store, id, name) {
    const s = store.sessions[id];
    if (!s || typeof name !== 'string' || !name || name === s.now || name === id || s.was.includes(name) || s.was.length >= KEEP_WAS) return false;
    s.was.push(name);
    return true;
}

function prune(store) {
    const ids = Object.keys(store.sessions);
    if (ids.length <= KEEP_SESSIONS) return;
    ids.sort((a, b) => store.sessions[a].at - store.sessions[b].at);
    for (const id of ids.slice(0, ids.length - KEEP_SESSIONS)) delete store.sessions[id];
}

/** Former name → the name now. Not one that some session goes by today, nor one two sessions had. */
function renames(store) {
    const inUse = new Set(Object.values(store.sessions).map((s) => s.now));
    const out = new Map(), twice = new Set();
    for (const s of Object.values(store.sessions)) {
        for (const n of s.was) {
            if (inUse.has(n) || twice.has(n)) continue;
            if (out.has(n) && out.get(n) !== s.now) { out.delete(n); twice.add(n); continue; }
            out.set(n, s.now);
        }
    }
    return out;
}

// In running text only a name that cannot be an ordinary word is replaced:
// "atlas-codex" is a session, "Atlas" may be the subject.
// So are the star names hop itself gives, but for those that also name a
// machine, a model, a program or a thing one writes about.
const ALSO_A_WORD = new Set(('Apollo Astra Atlas Aurora Comet Corona Cosmos Eclipse Flare Galaxy Gemini Helix Hydra Io Kepler Leo Luna Lunar Lyric '
    + 'Mars Mercury Meteor Nebula Nova Orbit Parallax Phoenix Pulsar Sol Supernova Titan Umbra Zenith Zodiac').split(' '));
const GIVEN = new Set(require('./naming-themes').THEMES.astro.pool.filter((n) => !ALSO_A_WORD.has(n)));
const distinctive = (n) => GIVEN.has(n) || (n.length >= 5 && /[A-Za-z0-9][-_][A-Za-z0-9]/.test(n));
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A page, piece by piece: a whole element that is not prose, a comment, a tag, words.
const PIECE = /(<(?:script|style|pre|textarea|template|svg)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/(?:script|style|pre|textarea|template|svg)\s*>)|(<!--[\s\S]*?-->)|(<[a-zA-Z/!](?:[^>"']|"[^"]*"|'[^']*')*>)|([^<]+|<)/gi;
/** { label, text, html }: a label, some words, a page, in the names of today. */
function speaker(map) {
    const words = [...map.keys()].filter(distinctive).sort((a, b) => b.length - a.length);
    // Not inside a longer name, a path, an address or a file's name.
    const re = words.length ? new RegExp(`(?<![\\w/.@#=-])(${words.map(escapeRe).join('|')})(?![\\w/@=-]|\\.\\w)`, 'g') : null;
    const text = (t) => (re && typeof t === 'string' && t ? t.replace(re, (m) => map.get(m) || m) : t);
    return {
        text,
        /** The whole of it is a name, perhaps with "(where)" after it. */
        label(t) {
            if (typeof t !== 'string') return t;
            if (map.has(t)) return map.get(t);
            const m = /^(.+?)( \([^()]*\))$/.exec(t);
            return m && map.has(m[1]) ? map.get(m[1]) + m[2] : t;
        },
        /** Only what is read: never a tag, a script, or text shown as typed. */
        html(h) {
            if (!re || !words.some((w) => h.includes(w))) return h;
            return h.replace(PIECE, (all, block, comment, tag, words) => (words ? text(words) : all));
        }
    };
}

module.exports = { normalize, note, noteFormer, renames, speaker, distinctive };
