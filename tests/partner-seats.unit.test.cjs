'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSeats, GONE_MS, MAX_SEATS } = require('../lib/partner-seats');

const setup = () => {
    const t = { now: 100_000, sent: [], open: 0, live: true };
    t.seats = createSeats({ now: () => t.now, attach: async (session) => {
        if (!t.live) return null;
        t.open++;
        return { send: (m) => t.sent.push([session, m]), close: () => { t.open--; } };
    } });
    return t;
};

test('a watcher sizes the terminal as a window does: opening claims, resizing says so, the same size says nothing', async () => {
    const t = setup();
    await t.seats.sit('ada', 's_1', { cols: 120, rows: 40, open: true });
    await t.seats.sit('ada', 's_1', { cols: 120, rows: 40 });
    await t.seats.sit('ada', 's_1', { cols: 100, rows: 40 });
    await t.seats.sit('ada', 's_1', { cols: 90, rows: 40, open: true, passive: true });
    assert.deepEqual(t.sent.map((x) => x[1]), [
        { type: 'resize', cols: 120, rows: 40, claim: 'attach', user: true },
        { type: 'resize', cols: 100, rows: 40 },
        { type: 'resize', cols: 90, rows: 40, passive: true }
    ]);
    t.now += 2000;
    await t.seats.sit('ada', 's_1', { cols: 90, rows: 40, open: true });
    assert.equal(t.sent[3][1].claim, 'attach', 'a click takes it back at the same size');
    assert.equal(t.open, 1, 'one seat for one watcher');
});

test('a seat is only a size, for a running session, and is given up', async () => {
    const t = setup();
    for (const fit of [null, {}, { cols: 2, rows: 40 }, { cols: '120', rows: 40 }, { cols: 9999, rows: 40 }, { cols: 120.5, rows: 40 }]) await t.seats.sit('ada', 's_1', fit);
    t.live = false;
    await t.seats.sit('ada', 's_1', { cols: 120, rows: 40 });
    assert.equal(t.seats.size(), 0);
    t.live = true;
    for (let i = 0; i < MAX_SEATS + 3; i++) await t.seats.sit('ada', `s_${i}`, { cols: 120, rows: 40 });
    assert.equal(t.open, MAX_SEATS);
    t.seats.sweep((p, s) => s !== 's_0');
    assert.equal(t.open, MAX_SEATS - 1, 'no longer allowed: gone at once');
    t.now += GONE_MS + 1;
    t.seats.sweep();
    assert.equal(t.open, 0);
});
