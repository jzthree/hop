'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vr = require('../lib/views-read.js');

const T = 1_800_000_000; // seconds
const view = (over = {}) => ({ session: 's_a', name: 'roc.html', title: 'ROC', path: '/view/s_a/roc.html/inline', mtime: T + 60, ...over });
const fresh = () => vr.normalizeStore(null, T * 1000);
const after = (...notes) => { const s = fresh(); for (const n of notes) vr.note(s, view(), n); return vr.stateOf(s, view()); };

test('unread, skimmed, likely read: by time and how far down', () => {
    assert.equal(after(), 'unread');
    assert.equal(after({ opened: true }), 'skimmed');
    assert.equal(after({ opened: true }, { visibleMs: 5000, scrollPct: 100 }), 'skimmed', 'a glance');
    assert.equal(after({ opened: true }, { visibleMs: 40000, scrollPct: 20 }), 'skimmed', 'long, but only the top');
    assert.equal(after({ opened: true }, { visibleMs: 7000, scrollPct: 30 }, { visibleMs: 7000, scrollPct: 60 }), 'likely_read');
    assert.equal(after({ opened: true }, { visibleMs: 12000, scrollPct: null }), 'likely_read', 'scrolling out of sight: time decides');
    assert.equal(after({ opened: true }, { replied: true }), 'likely_read');
});

test('its person\'s word goes over what was seen; coming back to one marked unread starts it over', () => {
    assert.equal(after({ state: 'read' }), 'likely_read');
    const read = [{ opened: true }, { visibleMs: 20000, scrollPct: 100 }];
    assert.equal(after(...read, { state: 'unread' }), 'unread');
    assert.equal(after(...read, { state: 'unread' }, { visibleMs: 5000, scrollPct: 100 }), 'unread', 'still open after');
    assert.equal(after(...read, { state: 'unread' }, { opened: true }), 'skimmed');
});

test('published again: unread again; from before the record: no word', () => {
    const s = fresh();
    vr.note(s, view(), { opened: true, visibleMs: 20000, scrollPct: 100 });
    assert.equal(vr.stateOf(s, view()), 'likely_read');
    assert.equal(vr.stateOf(s, view({ mtime: T + 90 })), 'unread');
    assert.equal(vr.stateOf(s, view({ name: 'old.png', mtime: T - 5 })), null);
    vr.note(s, view({ name: 'old.png', mtime: T - 5 }), { opened: true });
    assert.equal(vr.stateOf(s, view({ name: 'old.png', mtime: T - 5 })), 'skimmed');
    // The start is kept with the store, not reset by a later load.
    assert.equal(vr.stateOf(vr.normalizeStore(JSON.parse(JSON.stringify(s)), (T + 9999) * 1000), view({ name: 'new.png' })), 'unread');
});

test('a page left open overnight does not run up hours in one report', () => {
    const s = fresh();
    assert.equal(vr.note(s, view(), { opened: true, visibleMs: 8 * 3600e3 }).visibleMs, 60_000);
});

test('the list: unread, newest first, since when asked; the numbers only when asked for', () => {
    const s = fresh();
    const views = [view(), view({ name: 'b.md', mtime: T + 500 }), view({ name: 'c.md', mtime: T + 300 }), view({ name: 'old.md', mtime: T - 1 })];
    vr.note(s, views[0], { opened: true, visibleMs: 3000, scrollPct: 10 });
    assert.deepEqual(vr.unread(s, views).map((x) => x.name), ['b.md', 'c.md']);
    assert.deepEqual(vr.unread(s, views, { since: (T + 400) * 1000 }).map((x) => x.name), ['b.md']);
    const all = vr.unread(s, views, { skimmed: true });
    assert.deepEqual(all.map((x) => [x.name, x.readState]), [['b.md', 'unread'], ['c.md', 'unread'], ['roc.html', 'skimmed']]);
    assert.ok(all.every((x) => !('visibleMs' in x) && !('maxScrollPct' in x)));
    assert.equal(vr.unread(s, views, { skimmed: true, numbers: true })[2].visibleMs, 3000);
    assert.deepEqual(vr.states(s, views), { 's_a/roc.html': 'skimmed', 's_a/b.md': 'unread', 's_a/c.md': 'unread' });
});

test('past the limit the oldest records go, never the start', () => {
    const s = fresh();
    for (let i = 0; i < vr.KEEP_MAX + 3; i++) vr.note(s, view({ name: `f${i}` }), { opened: true });
    assert.equal(s.items.length, vr.KEEP_MAX);
    assert.equal(s.items[0].since, T);
});
