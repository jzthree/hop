'use strict';
// A partner looking at a session's terminal has a seat in it, as any other
// window has: its size counts by the room's own rules (whoever types has the
// size; opening or clicking takes it from someone who has not typed for a
// minute). A seat never types. It is given up when its watcher stops asking.

const GONE_MS = 20_000; // a watcher asks again within HOLD_MS (partner-view.js)
const MAX_SEATS = 8; // per partner
const CLICK_MS = 1000; // a click counts at most this often

const whole = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);

/** `attach(session, partner, size)` → { send(message), close() }, or null when it is not running. */
function createSeats({ attach, now = Date.now }) {
    const seats = new Map(); // partner \0 session → { seat, cols, rows, at, clickedAt }
    const leave = (key) => { const s = seats.get(key); seats.delete(key); if (s?.seat) s.seat.close(); };
    return {
        /** `fit`: { cols, rows, open?, passive? }, what its window has room for. */
        async sit(partner, session, fit) {
            const cols = whole(fit?.cols, 20, 500), rows = whole(fit?.rows, 5, 200);
            if (!cols || !rows) return;
            const key = `${partner}\0${session}`;
            let s = seats.get(key);
            if (!s) {
                if ([...seats.keys()].filter((k) => k.startsWith(`${partner}\0`)).length >= MAX_SEATS) return;
                seats.set(key, s = { seat: null, cols: 0, rows: 0, at: now(), clickedAt: 0 });
                try { s.seat = await attach(session, partner, { cols, rows }); } catch (e) { /* not now */ }
                // Given up meanwhile (closed to that partner), or nothing to sit in.
                if (seats.get(key) !== s) { if (s.seat) s.seat.close(); return; }
                if (!s.seat) { seats.delete(key); return; }
            }
            s.at = now();
            if (!s.seat) return; // another question is still taking the seat
            const click = fit.open === true && fit.passive !== true && s.at - s.clickedAt >= CLICK_MS;
            if (!click && s.cols === cols && s.rows === rows) return;
            Object.assign(s, { cols, rows }, click ? { clickedAt: s.at } : {});
            s.seat.send({ type: 'resize', cols, rows, ...(click ? { claim: 'attach', user: true } : fit.passive === true ? { passive: true } : {}) });
        },
        /** Seats nobody asks from any more, or no longer `allowed(partner, session)`. */
        sweep(allowed = () => true) {
            for (const [key, s] of [...seats]) {
                const [partner, session] = key.split('\0');
                if (now() - s.at > GONE_MS || !allowed(partner, session)) leave(key);
            }
        },
        size: () => seats.size
    };
}

module.exports = { createSeats, GONE_MS, MAX_SEATS };
