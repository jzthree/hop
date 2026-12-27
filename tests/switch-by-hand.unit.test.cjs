'use strict';
// A session its person moves to another account is seen through what its app
// asks on the way back up, like one the rotation moves (2026-12-27).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
function fnSource(name) {
  const m = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(SRC);
  assert.ok(m, `hop defines ${name}`);
  const end = SRC.indexOf('\n}\n', m.index);
  return SRC.slice(m.index, end + 2);
}
const box = { state: { found: true, isEmpty: true } };
const asking = (x) => ({ state: { found: false }, ...x });

function setup({ screens = [], stop = null, agent = 'claude', restarted = true, promptAt = 0, pending = false, locked = 0 } = {}) {
  const did = [];
  const env = {
    Date, Map, Promise, String, Number, Math, did, YELLOW: '', CYAN: '', shuttingDown: false, SETTLE_MS: 400,
    settling: new Map(),
    sleepMs: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    log: (m) => did.push(`log ${m}`),
    getSessionDisplayName: () => 'mine',
    takeDeliveryLock: () => locked-- <= 0, releaseDeliveryLock: () => {},
    readRoomComposer: async () => (screens.length > 1 ? screens.shift() : screens[0]),
    stepPastAgyFirstRun: async () => did.push('agy first run'),
    stepPastClaudeFirstRun: async () => did.push('claude first run'),
    answerTrustQuestion: async () => did.push('trust'),
    answerStanding: async () => did.push('standing'),
    resolveSessionInternalName: (n) => n, sessionAgentKind: () => agent, sessionAgentHome: () => ({ dir: '/a' }),
    getSessionConfig: () => ({}), getEffectiveSessionConfig: () => ({}),
    agySessionLimitStop: async () => stop, sessionLimitStop: () => (stop && !stop.out ? stop : null),
    sessionSignedOutStop: () => (stop && stop.out ? stop : null), sessionSignInStop: () => null,
    switchSessionAgentHome: async () => ({ status: 200, body: { ok: true, restarted } }),
    recordAccountAction: (a) => did.push(`recorded ${a.kind}`),
    readPromptAt: () => promptAt, continuePending: () => pending,
    queueContinue: (_n, m) => did.push(`continue ${m}`)
  };
  const code = ['stopBeforeSwitch', 'settleAfterSwitch', 'switchAccountByHand'].map(fnSource).join('\n').replace('every = 1500', 'every = 1');
  const fns = vm.runInNewContext(`${code}; ({ settleAfterSwitch, switchAccountByHand })`, env);
  return { did, env, ...fns };
}
const settled = async (s) => { for (let i = 0; i < 200 && s.env.settling.size; i++) await new Promise((r) => setTimeout(r, 5)); await new Promise((r) => setTimeout(r, 5)); };

test('each start-up question is answered in turn, until the input box stays', async () => {
  const s = setup({ screens: [asking({ claudeFirstRun: {} }), asking({ claudeTrust: { ours: true } }), box, asking({ standing: {} }), null, box] });
  assert.equal(await s.settleAfterSwitch('a', 'claude'), 'ready');
  assert.deepEqual(s.did, ['claude first run', 'trust', 'standing']);
  const agy = setup({ screens: [asking({ agyWelcome: true }), asking({ agyTerms: {} }), asking({ agyTrust: { ours: true } }), box] });
  assert.equal(await agy.settleAfterSwitch('a', 'antigravity'), 'ready');
  assert.deepEqual(agy.did, ['agy first run', 'agy first run', 'trust']);
});

test('another folder\'s trust, and a question hop has no answer for, are left', async () => {
  const s = setup({ screens: [asking({ claudeTrust: { ours: false } })] });
  assert.equal(await s.settleAfterSwitch('a', 'claude'), 'asks to trust another folder');
  const q = setup({ screens: [asking({})] });
  assert.equal(await q.settleAfterSwitch('a', 'claude', { within: 60 }), 'still not at its input box');
  assert.deepEqual([...s.did, ...q.did], []);
  assert.equal(s.env.settling.size + q.env.settling.size, 0);
});

test('nothing is answered while a message is on its way in', async () => {
  const s = setup({ locked: 5, screens: [asking({ standing: {} }), box] });
  assert.equal(await s.settleAfterSwitch('a', 'claude'), 'ready');
  assert.deepEqual(s.did, ['standing']);
});

test('one stopped at a limit is told to continue, once it is ready; an idle one is not', async () => {
  const s = setup({ screens: [asking({ claudeFirstRun: {} }), box], stop: { at: 5, text: 'limit' } });
  await s.switchAccountByHand('a', '/b'); await settled(s);
  assert.deepEqual(s.did.slice(0, 2), ['recorded resume', 'claude first run']);
  assert.match(s.did[2], /^continue .*usage limit/);
  const out = setup({ screens: [box], stop: { at: 5, text: 'out', out: true } });
  await out.switchAccountByHand('a', '/b'); await settled(out);
  assert.match(out.did[1], /^continue .*signed out/);
  const idle = setup({ screens: [box] });
  await idle.switchAccountByHand('a', '/b'); await settled(idle);
  assert.deepEqual(idle.did, []);
});

test('no second continue: its person already went on, one is waiting, the reply had finished, or nothing was relaunched', async () => {
  const stop = { at: 5, text: 'limit' };
  for (const o of [{ promptAt: Date.now() + 60_000 }, { pending: true }, { restarted: false }, { agent: 'antigravity', stop: { ...stop, answered: true } }]) {
    const s = setup({ screens: [box], stop, ...o });
    await s.switchAccountByHand('a', '/b'); await settled(s);
    assert.ok(!s.did.some((d) => d.startsWith('continue')), JSON.stringify(o));
  }
});
