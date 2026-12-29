'use strict';
// When the content of each session last changed, kept across restarts.
const fs = require('fs');

const SAVE_EVERY_MS = 60_000;
const KEEP_MS = 60 * 24 * 3600_000;

function create({ file, now = Date.now }) {
    let times = null;
    let savedAt = 0;
    let dirty = false;
    const load = () => {
        if (times) return times;
        times = {};
        try {
            const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
            for (const [k, v] of Object.entries(kept || {})) if (Number.isFinite(v)) times[k] = v;
        } catch (e) { /* none yet */ }
        return times;
    };
    const save = () => {
        if (!dirty || now() - savedAt < SAVE_EVERY_MS) return;
        savedAt = now();
        try {
            for (const [k, v] of Object.entries(times)) if (now() - v > KEEP_MS) delete times[k];
            const tmp = `${file}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(times), { mode: 0o600 });
            fs.renameSync(tmp, file);
            dirty = false;
        } catch (e) { /* tried again in a minute */ }
    };
    /**
     * @param {object} s          a session entry: internalName, lastActivityAt, contentChangedAt
     * @param {object} [activity] its agent's records: turnAt, promptAt
     */
    function of(s, activity) {
        // An older session host, or no terminal: the only time there is.
        if (!Number.isFinite(s.contentChangedAt)) return s.lastActivityAt;
        const known = load();
        let at = Math.max(s.contentChangedAt, known[s.internalName] || 0, Number(activity?.turnAt) || 0, Number(activity?.promptAt) || 0);
        // Nothing seen yet: the first time there is stays, or every restart would move it.
        if (!at) at = Number(s.lastActivityAt) || 0;
        if (!at) return s.lastActivityAt;
        if (at > (known[s.internalName] || 0)) { known[s.internalName] = at; dirty = true; }
        save();
        return at;
    }
    return { of };
}

module.exports = { create };
