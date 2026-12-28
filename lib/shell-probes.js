'use strict';
// The commands check-backs wait on (`hop checkback --when-cmd`), run beside
// the sweep that delivers messages, a few at a time. In the sweep, one after
// another, 127 of them (many an ssh with 20 s to answer) held every message
// for up to an hour (2026-12-28).

/** `run(cb)` → exit code; `done(id, exit)` with each answer. `add` ignores one already waiting or running. */
function createShellProbes({ run, done, max = 6 }) {
    const waiting = new Map(); // id → the check-back as it was asked for
    const running = new Set();
    const pump = () => {
        while (running.size < max && waiting.size) {
            const [id, cb] = waiting.entries().next().value;
            waiting.delete(id);
            running.add(id);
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
