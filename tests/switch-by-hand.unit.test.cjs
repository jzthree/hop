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

function setup({ screens = [], stop = null, agent = 'claude', restarted = true, promptAt = 0, pending = false, locked = 0, turn = null, copies = 1, goal = null, refuse = null } = {}) {
  const did = [];
  const env = {
    Date, Map, Promise, String, Number, Math, did, YELLOW: '', CYAN: '', shuttingDown: false, SETTLE_MS: 400,
    settling: new Map(),
    sleepMs: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    log: (m) => did.push(`log ${m}`),
    getSessionDisplayName: () => 'mine',
    takeDeliveryLock: () => locked-- <= 0, releaseDeliveryLock: () => {},
    readRoomComposer: async () => (turn ? turn() : screens.length > 1 ? screens.shift() : screens[0]),
    stepPastAgyFirstRun: async () => did.push('agy first run'),
    stepPastClaudeFirstRun: async () => did.push('claude first run'),
    answerTrustQuestion: async () => did.push('trust'),
    answerStanding: async () => did.push('standing'),
    resolveSessionInternalName: (n) => n, sessionAgentKind: () => agent, sessionAgentHome: () => ({ dir: '/a' }),
    getSessionConfig: () => ({}), getEffectiveSessionConfig: () => ({}),
    agySessionLimitStop: async () => stop, sessionLimitStop: () => (stop && !stop.out ? stop : null),
    sessionSignedOutStop: () => (stop && stop.out ? stop : null), sessionSignInStop: () => null,
    switchSessionAgentHome: async (_n, _h, { prepare } = {}) => {
      const x = prepare && await prepare(!!turn);
      if (x && x.error) return { status: 409, body: { error: x.error } };
      if (refuse) return { status: 409, body: { error: refuse } };
      did.push('moved');
      turn = null;
      return { status: 200, body: { ok: true, restarted } };
    },
    solid: (s) => String(s).replace(/\s+/g, ''), claudeTranscriptCopies: () => Array(copies).fill({}), readClaudeSessionRecord: () => ({ sessionId: 'x' }),
    codexRolloutCopies: () => Array(copies).fill('f'), codexRootThreadId: (x) => x, readTurnInfo: () => ({ sessionId: 'x' }),
    attachTerminalApiClient: async () => ({ id: 1 }), closeTerminalApiEntry: () => {}, sendTerminalInput: async (_e, k) => did.push(k === '\x1b' ? 'esc' : k),
    codexGoalStatusFor: () => (did.includes('esc') && goal ? 'paused' : goal), noteSetAsideDraft: (_n, d) => did.push(`kept ${d}`),
    putDraftBack: async (_e, _n, _a, d) => did.push(`draft ${d.how === 'stash' ? 'unstashed' : 'back'} ${d.text}`),
    setDraftAside: async () => { did.push('aside'); return { ok: true }; },
    checkbacks: { normalizeCheckback: (c) => ({ ...c, status: 'pending' }) }, loadCheckbacks: () => ({ items: [] }), saveCheckbacks: () => {},
    attemptQueuedNow: async (c) => { did.push(`sent ${c.createdBy}: ${c.message}`); c.status = 'sent'; },
    recordAccountAction: (a) => did.push(`recorded ${a.kind}`),
    noteAccountByHand: (name, dir) => did.push(`log chosen ${name} ${dir}`),
    readPromptAt: () => promptAt, continuePending: () => pending,
    queueContinue: (_n, m) => did.push(`continue ${m}`)
  };
  const code = ['stopBeforeSwitch', 'settleAfterSwitch', 'interruptForSwitch', 'switchAccountByHand'].map(fnSource).join('\n').replace('every = 1500', 'every = 1');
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
  assert.deepEqual(s.did.slice(0, 3), ['moved', 'recorded resume', 'claude first run']);
  assert.match(s.did[3], /^continue .*usage limit/);
  const out = setup({ screens: [box], stop: { at: 5, text: 'out', out: true } });
  await out.switchAccountByHand('a', '/b'); await settled(out);
  assert.match(out.did[2], /^continue .*signed out/);
  const idle = setup({ screens: [box] });
  await idle.switchAccountByHand('a', '/b'); await settled(idle);
  assert.deepEqual(idle.did, ['moved']);
});

test('no second continue: its person already went on, one is waiting, the reply had finished, or nothing was relaunched', async () => {
  const stop = { at: 5, text: 'limit' };
  for (const o of [{ promptAt: Date.now() + 60_000 }, { pending: true }, { restarted: false }, { agent: 'antigravity', stop: { ...stop, answered: true } }]) {
    const s = setup({ screens: [box], stop, ...o });
    await s.switchAccountByHand('a', '/b'); await settled(s);
    assert.ok(!s.did.some((d) => d.startsWith('continue')), JSON.stringify(o));
  }
});

// Its person picks another account while it works: stop now, move now, go on there.
const screen = (text, working = false, more = {}) => ({ working, state: { found: true, isEmpty: !text }, full: { found: true, text, ...more } });
const cutBy = async (o, first, after, escs = 1) => {
  let s = null;
  s = setup({ screens: [box], ...o, turn: () => (s.did.filter((d) => d === 'esc').length >= escs ? after : first) });
  const r = await s.switchAccountByHand('a', '/b', { interrupt: true });
  await settled(s);
  assert.equal(s.did.some((d) => d.startsWith('log chosen')), s.did.includes('moved'), 'their choice is kept, when it was made good');
  return { did: s.did.filter((d) => !d.startsWith('log')), r };
};

test('mid-turn: the turn is stopped, the session moved, and told to continue', async () => {
  const { did } = await cutBy({}, screen('', true), screen(''));
  assert.deepEqual(did.slice(0, 2), ['esc', 'moved']);
  assert.match(did[2], /^sent system: Continue where you left off\. .*middle of a turn/);
  assert.equal(did.length, 3);
  // Esc again only while a turn still runs.
  assert.equal((await cutBy({}, screen('', true), screen(''), 2)).did.filter((d) => d === 'esc').length, 2);
});

test('a draft in the box comes back after the move; a message it had not taken yet is sent again', async () => {
  // Claude shows no sign of its turn while something is typed: only with the draft aside.
  const s = setup({ screens: [box], turn: () => (!s.did.includes('aside') ? screen('half a thought') : screen('', !s.did.includes('esc'))) });
  await s.switchAccountByHand('a', '/b', { interrupt: true }); await settled(s);
  const d = s.did.filter((x) => !x.startsWith('log'));
  assert.deepEqual([...d.slice(0, 4), d[5]], ['aside', 'esc', 'moved', 'kept half a thought', 'draft back half a thought']);
  assert.match(d[4], /^sent system: Continue/);
  const q = (await cutBy({}, screen('', true), screen('also check B'))).did;
  assert.match(q[2], /^sent user: also check B\n\n\(/);
});

test('its own queued message starts another turn: that one is stopped too', async () => {
  let reads = 0;
  const s = setup({ screens: [box], turn: () => { reads++; return screen('', reads < 3 || (reads > 3 && s.did.filter((d) => d === 'esc').length < 2)); } });
  await s.switchAccountByHand('a', '/b', { interrupt: true }); await settled(s);
  assert.deepEqual(s.did.filter((d) => !d.startsWith('log')).slice(0, 3), ['esc', 'esc', 'moved']);
});

test('a Codex goal stopped with the turn is resumed', async () => {
  assert.equal((await cutBy({ agent: 'codex', goal: 'active' }, screen('', true), screen(''))).did[2], 'sent system: /goal resume');
});

test('the turn is left alone when the move could not work, or would lose a paste', async () => {
  for (const [o, first] of [[{ copies: 0 }, screen('', true)], [{ copies: 0, agent: 'codex' }, screen('', true)], [{}, screen('[Pasted text]', true, { collapsed: true })], [{}, screen('')]]) { // (busy with something that is not a turn)
    const { did, r } = await cutBy(o, first, first);
    assert.equal(r.status, 409);
    assert.deepEqual(did, []);
  }
});

test('one that will not stop is not moved; one stopped and then refused goes on where it is', async () => {
  const stuck = await cutBy({}, screen('', true), screen(''), 99);
  assert.match(stuck.r.body.error, /did not stop/);
  assert.ok(!stuck.did.includes('moved'));
  const typing = await cutBy({ refuse: 'no room' }, screen('half'), screen('half'));
  assert.ok(typing.did.includes('draft unstashed half'));
  const refused = await cutBy({ refuse: 'no room' }, screen('', true), screen(''));
  assert.equal(refused.r.status, 409);
  assert.match(refused.did[1], /^sent system: Continue .*did not work/);
});
