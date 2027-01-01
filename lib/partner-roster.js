'use strict';
// The sessions partners share with this hop, as last heard, so the session
// list can show them beside this hop's own without waiting on another
// person's computer: a list is answered from here at once, and a partner's
// part of it is asked for again when it is old. Also the folder each was put
// in here (filing is this person's; their hop never hears of it).
//
// What a partner says is theirs: cut to size, plain text, nothing else kept.

const agents = require('./agents');
const FRESH_MS = 45_000;
const MAX_SESSIONS = 300;

const { words: text } = require('./partner-link');
function clean(list) {
    const seen = new Set(), out = [];
    for (const s of Array.isArray(list) ? list : []) {
        const name = text(s && s.name, 100);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        out.push({
            name, about: text(s.about, 200),
            agent: agents.isKnown(s.agent) ? s.agent : null,
            running: s.running === true, view: s.view === true,
            presence: ['free', 'busy'].includes(s.presence) ? s.presence : 'offline',
            ...(s.waiting === true && s.presence === 'free' ? { waiting: true } : {})
        });
        if (out.length >= MAX_SESSIONS) break;
    }
    return out;
}

/** `load()` / `save(d)`: { sessions: { partner: { at, list } }, filed: { "partner/name": folderId } }. */
function createRoster({ partners, ask, safety = () => null, load, save, now = () => Date.now() }) {
    let d = null;
    const data = () => {
        if (d) return d;
        let raw = {};
        try { raw = load() || {}; } catch (e) { /* asked for again */ }
        return (d = { sessions: raw.sessions || {}, filed: raw.filed || {} });
    };
    const asked = new Map(); // partner → { at, ok, error, running }
    const refresh = (name) => {
        const a = asked.get(name) || {};
        if (a.running) return a.running;
        a.running = ask(name).then((list) => {
            Object.assign(a, { ok: true, error: null });
            const next = clean(list), was = data().sessions[name];
            data().sessions[name] = { at: now(), list: next };
            if (!was || JSON.stringify(was.list) !== JSON.stringify(next)) save(data());
        }, (e) => { Object.assign(a, { ok: false, error: String((e && e.message) || 'No answer') }); })
            .finally(() => { a.at = now(); a.running = null; });
        asked.set(name, a);
        return a.running;
    };
    return {
        refresh,
        /** Every partner with its sessions as last heard; the old ones are being asked for again. */
        list() {
            return partners.list().map((p) => {
                const open = p.paired && !p.paused;
                const a = asked.get(p.name);
                if (open && !(a && (a.running || now() - a.at < FRESH_MS))) refresh(p.name).catch(() => {});
                const b = asked.get(p.name);
                const known = data().sessions[p.name];
                return {
                    name: p.name, paired: p.paired, paused: p.paused, safety: safety(p.fp),
                    // Not answering is only said once it was asked.
                    reachable: !open ? false : !(b && b.ok === false),
                    loading: !!(open && !known && b && b.running),
                    at: known ? known.at : null,
                    shared: p.shared.map((x) => x.internalName),
                    viewable: p.shared.filter((x) => x.view).map((x) => x.internalName),
                    sessions: !p.paired || !known ? [] : known.list.map((s) => ({ ...s, folderId: data().filed[`${p.name}/${s.name}`] || null }))
                };
            });
        },
        file(partner, session, folderId) {
            const key = `${partner}/${session}`;
            if (folderId) data().filed[key] = String(folderId).slice(0, 100); else delete data().filed[key];
            save(data());
        },
        forget(partner) {
            delete data().sessions[partner];
            for (const k of Object.keys(data().filed)) if (k.startsWith(`${partner}/`)) delete data().filed[k];
            asked.delete(partner);
            save(data());
        }
    };
}

// Outgoing roster. One request used to rebuild the entire local session
// list for every share, blocking the daemon for hundreds of milliseconds.
async function sharedSessions({ shared, snapshot, phases, asking = async () => false, describe }) {
    const ids = new Set(shared().map(s => s.internalName));
    if (!ids.size) return [];
    const { entries } = await snapshot().catch(() => ({ entries: [] }));
    const live = entries.filter(e => e.live === true && ids.has(e.internalName));
    const running = new Set(live.map(e => e.internalName));
    const states = live.length ? await phases(live) : new Map();
    // Stopped at a question for its own person. Only that, never the question.
    const waiting = new Set((await Promise.all(live.map(async (e) =>
        states.get(e.internalName)?.agentPhase !== 'working' && await asking(e).catch(() => false) ? e.internalName : null))).filter(Boolean));
    const rows = [];
    // Re-read once after the asynchronous screen checks. A share or its
    // viewing permission may have been taken back in the meantime.
    for (const { internalName, about, view } of shared()) {
        if (!ids.has(internalName)) continue;
        const info = describe(internalName);
        if (!info) continue;
        const up = running.has(internalName);
        const busy = states.get(internalName)?.agentPhase === 'working';
        rows.push({ name: info.name, about, ...(view ? { view: true } : {}), agent: info.agent,
            running: up, presence: !up ? 'offline' : busy ? 'busy' : 'free',
            // (Beside presence: a hop from before this reads an unknown one as offline.)
            ...(up && !busy && waiting.has(internalName) ? { waiting: true } : {}) });
    }
    return rows;
}

module.exports = { createRoster, clean, FRESH_MS, sharedSessions };
