'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createRoster, clean, FRESH_MS } = require('../lib/partner-roster');

const setup = (over = {}) => {
    const t = { at: 1_000_000, asks: 0, saved: null, answer: [{ name: 'tooling', about: 'x', agent: 'claude', running: true, presence: 'busy' }], fail: false };
    const partners = { list: () => [{ name: 'ada', paired: true, paused: false, shared: [{ internalName: 's_1' }], ...over }] };
    const roster = createRoster({
        partners, now: () => t.at, load: () => t.saved, save: (d) => { t.saved = JSON.parse(JSON.stringify(d)); },
        ask: async () => { t.asks++; if (t.fail) throw new Error('No answer from ada'); return t.answer; }
    });
    return { t, roster };
};
const settle = () => new Promise((r) => setImmediate(r));

test('answers at once, then with what the partner said; asks again only when old', async () => {
    const { t, roster } = setup();
    let [p] = roster.list();
    assert.equal(p.loading, true); assert.deepEqual(p.sessions, []); assert.equal(p.reachable, true);
    await settle();
    [p] = roster.list();
    assert.equal(p.loading, false); assert.equal(p.sessions[0].name, 'tooling'); assert.deepEqual(p.shared, ['s_1']);
    assert.equal(t.asks, 1);
    t.at += FRESH_MS + 1; roster.list(); assert.equal(t.asks, 2);
});

test('a hop that is off keeps its last list, marked', async () => {
    const { t, roster } = setup();
    roster.list(); await settle();
    t.fail = true; t.at += FRESH_MS + 1;
    roster.list(); await settle();
    const [p] = roster.list();
    assert.equal(p.reachable, false); assert.equal(p.sessions.length, 1);
});

test('paused: nobody is asked', () => {
    const { t, roster } = setup({ paused: true });
    assert.equal(roster.list()[0].reachable, false);
    assert.equal(t.asks, 0);
});

test('a folder given here stays with the session, and goes with the partner', async () => {
    const { t, roster } = setup();
    roster.list(); await settle();
    roster.file('ada', 'tooling', 'f1');
    assert.equal(roster.list()[0].sessions[0].folderId, 'f1');
    assert.equal(t.saved.filed['ada/tooling'], 'f1');
    roster.forget('ada');
    assert.deepEqual(t.saved, { sessions: {}, filed: {} });
});

test('what a partner says is cut to size and kind', () => {
    const out = clean([{ name: 'a\nb', about: 'y'.repeat(900), agent: 'evil', running: 'yes', presence: '<b>' }, { name: 'a b' }, null, { name: 5 }]);
    assert.deepEqual(out, [{ name: 'a b', about: 'y'.repeat(200), agent: null, running: false, view: false, presence: 'offline' }]);
});

test('names a partner gives its sessions carry no control or invisible characters', () => {
    const { clean } = require('../lib/partner-roster');
    const [s] = clean([{ name: 'or\x1b]52;c;eA==\x07bit\u202e\u200b\n\x9bx', about: '\u2066a\x07' }]);
    assert.doesNotMatch(s.name + s.about, /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/);
});
