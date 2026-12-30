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

test('one outgoing roster uses one runtime list and checks only shared live sessions', async () => {
    const { sharedSessions } = require('../lib/partner-roster');
    const shares = Array.from({ length: 90 }, (_, i) => ({ internalName: 's' + i, about: 'note ' + i, view: i === 2 }));
    const entries = shares.map(({ internalName }, i) => ({ internalName, live: i !== 0, cwd: 'private' })).reverse();
    entries.push({ internalName: 'unshared', live: true });
    let lists = 0, checks = 0;
    const rows = await sharedSessions({
        shared: () => shares,
        snapshot: async () => { lists++; return { entries }; },
        phases: async active => {
            checks++;
            assert.equal(active.length, 89);
            assert.ok(active.every(e => e.live && e.internalName !== 'unshared'));
            return new Map([['s1', { agentPhase: 'working' }]]);
        },
        asking: async e => { assert.notEqual(e.internalName, 's1', 'one at work is not asked about'); if (e.internalName === 's4') throw new Error('unreadable'); return e.internalName === 's3'; },
        describe: id => ({ name: id, agent: 'codex' })
    });
    assert.deepEqual(rows.filter(r => r.waiting).map(r => [r.name, r.presence]), [['s3', 'free']]);
    assert.deepEqual(clean([rows[3], { ...rows[1], waiting: true }]).map(r => r.waiting), [true, undefined]);
    assert.equal(lists, 1);
    assert.equal(checks, 1);
    assert.deepEqual(rows.map(r => r.name), shares.map(s => s.internalName));
    assert.deepEqual(rows[0], { name: 's0', about: 'note 0', agent: 'codex', running: false, presence: 'offline' });
    assert.equal(rows[1].presence, 'busy');
    assert.deepEqual(rows[2], { name: 's2', about: 'note 2', view: true, agent: 'codex', running: true, presence: 'free' });
});

test('no work for an empty roster, and changes to sharing while waiting are respected', async () => {
    const { sharedSessions } = require('../lib/partner-roster');
    assert.deepEqual(await sharedSessions({ shared: () => [] }), []);
    let shares = [{ internalName: 'a' }, { internalName: 'b', view: true }, { internalName: 'c' }];
    const rows = await sharedSessions({
        shared: () => shares,
        snapshot: async () => ({ entries: [{ internalName: 'b', live: true }] }),
        phases: async () => {
            shares = [{ internalName: 'b', about: 'changed' }, { internalName: 'c' }];
            return new Map();
        },
        describe: id => id === 'c' ? null : { name: id, agent: null }
    });
    assert.deepEqual(rows, [{ name: 'b', about: 'changed', agent: null, running: true, presence: 'free' }]);
});

test('missing runtime still reports known shared sessions offline', async () => {
    const { sharedSessions } = require('../lib/partner-roster');
    const rows = await sharedSessions({
        shared: () => [{ internalName: 'one', about: '' }],
        snapshot: async () => { throw new Error('host stopped'); },
        describe: () => ({ name: 'one', agent: null })
    });
    assert.deepEqual(rows, [{ name: 'one', about: '', agent: null, running: false, presence: 'offline' }]);
});
