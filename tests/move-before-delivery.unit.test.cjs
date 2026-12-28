'use strict';
// A message due in a session whose account has run out for its model: the
// session goes to an account with room first, then the message (2026-12-27).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const agentUsage = require('../lib/agent-usage');
const agentHomesLib = require('../lib/agent-homes');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
const fnSource = (name) => { const i = SRC.search(new RegExp(`^(async )?function ${name}\\(`, 'm')); assert.ok(i > 0, name); return SRC.slice(i, SRC.indexOf('\n}\n', i) + 2); };

const T = Date.now();
const meter = (id, percent, model) => ({ id, label: id, percent, resetsAt: T + 5 * 3600e3, ...(model ? { model } : {}) });
const acct = (dir, meters, over = {}) => ({ dir, label: dir.slice(1), loggedIn: true, pooled: true, email: `${dir}@x`, usage: { available: true, meters }, usageAt: T, ...over });
const FABLE_OUT = [meter('week', 40), meter('fable', 100, 'fable')];
const OUT = [meter('week', 100)], ROOM = [meter('week', 20)];
const plan = (model, accounts, history = []) => agentUsage.planBeforeDelivery({ session: { model, homeDir: '/a' }, accounts, history, now: T });

test('by the session\'s own model: Fable used up moves a Fable session, and leaves one on Opus alone', () => {
    const accounts = [acct('/a', FABLE_OUT), acct('/b', [meter('week', 20), meter('fable', 30, 'fable')])];
    assert.equal(plan('claude-fable-5-2', accounts).target.dir, '/b');
    assert.equal(plan('claude-opus-5-6', accounts).action, 'none');
    assert.equal(plan(null, accounts).action, 'none', 'model not known: left alone');
});

test('nowhere better, just acted on, an old reading, unlimited credits: it goes as it is', () => {
    assert.equal(plan('claude-opus-5-6', [acct('/a', OUT), acct('/b', OUT)]).action, 'none');
    assert.equal(plan('claude-opus-5-6', [acct('/a', OUT), acct('/b', ROOM, { pooled: false })]).action, 'none', 'kept out of the rotation');
    assert.equal(plan('claude-opus-5-6', [acct('/a', OUT), acct('/b', ROOM)], [{ kind: 'move', at: T - 60e3 }]).action, 'none');
    assert.equal(plan('claude-opus-5-6', [acct('/a', OUT, { usageAt: T - 3600e3 }), acct('/b', ROOM)]).action, 'none');
    assert.equal(plan('gpt-6.3-astra', [acct('/a', OUT, { usage: { available: true, meters: OUT, credits: { unlimited: true } } }), acct('/b', ROOM)]).action, 'none');
    assert.equal(plan('claude-opus-5-6', [acct('/a', OUT), acct('/b', ROOM)]).action, 'move');
});

function setup({ mine = OUT, other = ROOM, box = { state: { found: true, isEmpty: true } }, status = 200, auto = true, stop = null, busy = false } = {}) {
    const did = [], actions = [];
    let asked = 0;
    const list = [acct('/a', mine), acct('/b', other)];
    const env = {
        Date, Map, Set, String, Number, Math, Promise, os, path, agentUsage, agentHomesLib, YELLOW: '', CYAN: '',
        loadAccountsState: () => ({ autoSwitch: auto, actions }),
        cachedAgentUsage: () => ({ at: T, usage: list[0].usage }),
        listAccounts: async ({ agents }) => { asked++; return { [agents[0]]: list.map((a) => ({ ...a, login: { loggedIn: true, email: a.email } })) }; },
        agySessionLimitStop: async () => stop, codexInGoalRun: () => false,
        readRoomComposer: async () => box,
        switchSessionAgentHome: async (n, dir) => { did.push(`${n} → ${dir}`); return { status, body: { ok: status === 200, restarted: true, error: 'no' } }; },
        recordAccountAction: (a) => actions.push(a), settleAfterSwitch: async () => { did.push('settled'); }, log: () => {}
    };
    const fns = vm.runInNewContext(`let accountSweepBusy = ${busy}, accountSweepStartedAt = Date.now(), accountSweepGen = 0;
      const movingFirst = new Set(), noRoomElsewhere = new Map(); ${fnSource('moveBeforeDelivery')}; ({ moveBeforeDelivery, busy: () => accountSweepBusy })`, env);
    const go = (cb = {}, entry = {}, phase = 'done') => fns.moveBeforeDelivery({ session: 's', createdBy: 'user', ...cb }, { agent: 'claude', agentModel: 'claude-opus-5-6', agentHome: { dir: '/a' }, ...entry }, phase);
    return { did, actions, go, asked: () => asked, busy: fns.busy };
}

test('moved first, on record, and the message waits for the app to be back', async () => {
    const s = setup();
    assert.match(await s.go(), /moving this session/);
    assert.deepEqual(s.did, ['s → /b', 'settled']);
    assert.deepEqual([s.actions[0].kind, s.actions[0].from, s.actions[0].to], ['move', '/a', '/b']);
    assert.equal(s.busy(), false, 'the account sweep may run again');
});

test('two messages at once: one move, both wait', async () => {
    const s = setup();
    const both = await Promise.all([s.go(), s.go()]);
    assert.ok(both.every((x) => /^waiting: /.test(x)));
    assert.equal(s.did.filter((x) => x.includes('→')).length, 1);
});

test('nothing is asked of any account while this one has room', async () => {
    const s = setup({ mine: ROOM });
    assert.equal(await s.go(), null);
    assert.equal(s.asked(), 0);
});

test('left alone: mid-turn, a draft in the box, send now, hop\'s own keys, switching off, no known model, stopped already', async () => {
    assert.equal(await setup().go({}, {}, 'working'), null);
    for (const cb of [{ sendNow: true }, { force: true }, { createdBy: 'system' }, { ifStopped: true }]) assert.equal(await setup().go(cb), null);
    assert.equal(await setup({ auto: false }).go(), null);
    assert.equal(await setup().go({}, { agentModel: null }), null);
    const typed = setup({ box: { state: { found: true, isEmpty: false } } });
    assert.equal(await typed.go(), null);
    const stopped = setup({ stop: { at: T } });
    assert.equal(await stopped.go({}, { agent: 'antigravity' }), null);
    assert.deepEqual([...typed.did, ...stopped.did], []);
});

test('nowhere to go: the message goes now, and the accounts are not asked again at once', async () => {
    const s = setup({ other: OUT });
    assert.equal(await s.go(), null);
    assert.equal(await s.go(), null);
    assert.equal(s.asked(), 1);
});

test('the move fails: on record, and the message goes as it would have', async () => {
    const s = setup({ status: 409 });
    assert.equal(await s.go(), null);
    assert.equal(s.actions[0].kind, 'failed');
    assert.deepEqual(s.did, ['s → /b']);
});

test('while the account sweep is at work, the message waits its turn', async () => {
    const s = setup({ busy: true });
    assert.match(await s.go(), /looking for an account/);
    assert.deepEqual(s.did, []);
});
