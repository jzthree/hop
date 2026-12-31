'use strict';
// The commands check-backs wait on (`hop checkback --when-cmd`), run beside
// the sweep that delivers messages, a few at a time. In the sweep, one after
// another, 127 of them (many an ssh with 20 s to answer) held every message
// for up to an hour (2026-12-28).

/**
 * `run(cb)` → exit code; `done(id, exit)` with each answer. `add` ignores one already waiting or running.
 * `lane(cb)` → { key, max, held } for one that shares a host (lib/host-holds.js): at most `max` of a
 * lane run together, and one that is held is put down unasked, to be added again by a later sweep.
 */
function createShellProbes({ run, done, max = 6, lane = () => null }) {
    const waiting = new Map(); // id → the check-back as it was asked for
    const running = new Map(); // id → its lane's key, or null
    const pump = () => {
        for (const [id, cb] of [...waiting]) {
            if (running.size >= max) return;
            if (!waiting.has(id)) continue;
            const l = lane(cb);
            if (l?.held) { waiting.delete(id); continue; }
            if (l && [...running.values()].filter((k) => k === l.key).length >= l.max) continue;
            waiting.delete(id);
            running.set(id, l ? l.key : null);
            Promise.resolve().then(() => run(cb)).catch(() => 1).then((exit) => {
                running.delete(id);
                try { done(id, exit); } finally { pump(); }
            }).catch(() => { /* `done` is the caller's; the rest go on */ });
        }
    };
    return {
        add(cb) {
            if (waiting.has(cb.id) || running.has(cb.id)) return false;
            waiting.set(cb.id, cb);
            pump();
            return true;
        },
        size: () => ({ waiting: waiting.size, running: running.size })
    };
}

module.exports = { createShellProbes };
