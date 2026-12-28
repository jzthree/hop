'use strict';
// After the rotation moves a session to another account, hop types
// "continue" — soon (as soon as the relaunched claude shows its input box),
// and only while the conversation still ends on the usage-limit notice: once
// the person's own "continue" got it going, hop's would start a stray turn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const checkbacks = require('../lib/checkbacks');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
function fnSource(name) {
  const m = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(SRC);
  assert.ok(m, `hop defines ${name}`);
  let depth = 0;
  for (let i = SRC.indexOf('{', SRC.indexOf(')', m.index)); i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) return SRC.slice(m.index, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const constSource = (name) => {
  const m = new RegExp(`^const ${name} = .*;$`, 'm').exec(SRC);
  assert.ok(m, `hop defines ${name}`);
  return m[0];
};
const run = (code, sandbox) => vm.runInNewContext(code, { Date, Math, JSON, Number, String, Map, Set, Promise, ...sandbox });

// ---- the relaunched claude is ready for it --------------------------------------

const ready = run(`${['TRUST_PROMPT_RE', 'RESUME_PROMPT_RE', 'CLAUDE_FOOTER_RE', 'claudeTrustDialogOn'].map(constSource).join('\n')}
  ${fnSource('claudeInputReady')}; claudeInputReady`, { trustDialogUp: require('../lib/trust-dialog.js').trustDialogUp });

test('the input box at the foot of the screen, nothing asked: ready', () => {
  const screen = [
    '⏺ Reading why the evolve run failed',
    '  ⎿  $ tail -25 run.log',
    '─────────────────────────────── Fix the tunnel ─',
    '❯ ',
    '────────────────────────────────────────────────',
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
  ].join('\n');
  assert.equal(ready(screen), true);
  assert.equal(ready(screen.replace('bypass permissions on (shift+tab to cycle)', 'auto mode on (shift+tab to cycle) · esc to interrupt')), true);
});

test('a startup question open at the foot of the screen: not ready', () => {
  const trust = [
    'Quick safety check: Is this a project you created or one you trust?',
    '❯ 1. Yes, I trust this folder',
    '  2. No, exit',
    'Enter to confirm · Esc to cancel'
  ].join('\n');
  assert.equal(ready(trust), false);
  const resume = ['This session is 412k tokens.', '❯ 1. Resume from summary (recommended)', '  2. Resume full session as-is', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');
  assert.equal(ready(resume), false);
  assert.equal(ready(''), false);
  assert.equal(ready('jian@mac ~ % '), false, 'a shell is not claude');
});

test("the dialog's words in the last lines of a reply, the input box under them: ready", () => {
  const talk = ['⏺ Its options are:', '  1. Yes, I trust this folder', '  2. No, exit', '', '❯ ', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');
  assert.equal(ready(talk), true);
});

test('a dialog answered long ago, scrolled up by the conversation, does not count', () => {
  const lines = ['Quick safety check: Is this a project you created or one you trust?', '❯ 1. Yes, I trust this folder'];
  for (let i = 0; i < 14; i++) lines.push(`⏺ step ${i}`);
  lines.push('❯ ', '  ⏵⏵ bypass permissions on (shift+tab to cycle)');
  assert.equal(ready(lines.join('\n')), true);
});

// ---- queued once per stop, marked "only if still stopped" --------------------

function continueEnv(items, { goals = {}, held = [], forkedFrom = {} } = {}) {
  const store = { items };
  let saved = 0;
  const env = run(`${fnSource('continuePending')}; ${fnSource('continueMessageFor')}; ${fnSource('codexGoalStatusFor')}; ${fnSource('queueContinue')}; ({ continuePending, queueContinue })`, {
    checkbacks, loadCheckbacks: () => store, saveCheckbacks: () => { saved++; },
    goalHeld: (n) => held.includes(n),
    codexForkedFrom: new Map(Object.entries(forkedFrom)),
    sessionAgentKind: (n) => (n.startsWith('x_') ? 'codex' : 'claude'),
    readTurnInfo: (n) => ({ sessionId: `thread-${n}` }),
    getSessionConfig: () => ({ env: { CODEX_HOME: '/h/.codex_b' } }), getEffectiveSessionConfig: () => null,
    process: { env: {} }, path: require('node:path'), os: { homedir: () => '/h' },
    accountMove: { codexGoalStatus: (file, thread) => { assert.equal(file, '/h/.codex_b/goals_1.sqlite'); return goals[thread] || null; } }
  });
  return { ...env, store, saved: () => saved };
}

test("a Codex goal stopped at the limit is picked up again with /goal resume", () => {
  const env = continueEnv([], { goals: { 'thread-x_goal': 'usage_limited', 'thread-x_done': 'complete' } });
  assert.equal(env.queueContinue('x_goal', 'Continue where you left off.').message, '/goal resume');
  assert.equal(env.queueContinue('x_done', 'Continue where you left off.').message, 'Continue where you left off.');
  assert.equal(env.queueContinue('x_none', 'Continue where you left off.').message, 'Continue where you left off.');
  assert.equal(env.queueContinue('burrow', 'Continue where you left off.').message, 'Continue where you left off.', 'Claude has no goals file');
});

test("a goal its person put on hold is not picked up again: the plain continue goes", () => {
  const env = continueEnv([], { goals: { 'thread-x_goal': 'usage_limited', 'thread-x_other': 'usage_limited' }, held: ['x_goal'] });
  assert.equal(env.queueContinue('x_goal', 'Continue where you left off.').message, 'Continue where you left off.');
  assert.equal(env.queueContinue('x_other', 'Continue where you left off.').message, '/goal resume', 'a hold is one session\'s');
});

test("a session hop forked since its last turn gets the plain continue: the goal on record is the earlier conversation's", () => {
  const goals = { 'thread-x_goal': 'usage_limited', 'thread-x_later': 'usage_limited' };
  // (hop's record still names the conversation it was forked from.)
  const env = continueEnv([], { goals, forkedFrom: { x_goal: 'thread-x_goal', x_later: 'an-older-thread' } });
  assert.equal(env.queueContinue('x_goal', 'Continue where you left off.').message, 'Continue where you left off.');
  // A fork from before the record moved on: the goal on record is this conversation's own.
  assert.equal(env.queueContinue('x_later', 'Continue where you left off.').message, '/goal resume');
});

// ---- the hold itself ---------------------------------------------------------
function holdEnv({ sessions = ['x_goal', 's_abc'], names = { s_abc: 'puffin-codex' }, items = [] } = {}) {
  const files = new Map();
  const store = { items };
  const logs = [];
  let saved = 0;
  const env = run(`const CYAN = ''; const GOAL_HOLDS_FILE = '/h/.hop2/goal-holds.json';
    ${fnSource('loadGoalHolds')}; ${fnSource('goalHeld')}; ${fnSource('listGoalHolds')}; ${fnSource('setGoalHold')}; ({ goalHeld, listGoalHolds, setGoalHold })`, {
    JSON, Array, String, Date,
    fs: { readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); } },
    writePrivateFile: (f, data) => files.set(f, data),
    resolveSessionInternalName: (n) => (sessions.includes(n) ? n : Object.keys(names).find((k) => names[k] === n) || `s_${n}`),
    getEffectiveSessionConfig: (n) => (sessions.includes(n) ? {} : null), hopSessionExists: () => false,
    getSessionDisplayName: (n) => names[n] || null,
    loadCheckbacks: () => store, saveCheckbacks: () => { saved++; },
    log: (line) => logs.push(line)
  });
  return { ...env, files, store, logs, saved: () => saved };
}

test('hop goal hold: by either name, kept in a file, lifted again; an unknown session is refused', () => {
  const env = holdEnv();
  assert.equal(env.goalHeld('s_abc'), false);
  const r = env.setGoalHold('puffin-codex', true, { note: 'stopped by its person', by: 'CEO' });
  assert.deepEqual({ ok: r.ok, held: r.held, name: r.name, session: r.session, was: r.was }, { ok: true, held: true, name: 'puffin-codex', session: 's_abc', was: false });
  assert.equal(env.goalHeld('s_abc'), true);
  assert.equal(env.goalHeld('x_goal'), false);
  assert.equal(env.setGoalHold('x_goal', true).ok, true);
  assert.deepEqual(env.listGoalHolds().map((h) => [h.session, h.name, h.note, h.by]), [['s_abc', 'puffin-codex', 'stopped by its person', 'CEO'], ['x_goal', 'x_goal', '', '']]);
  // Twice is once.
  assert.equal(env.setGoalHold('s_abc', true).was, true);
  assert.equal(env.listGoalHolds().length, 2);
  assert.match(env.setGoalHold('nobody', true).error, /No session named "nobody"/);
  const off = env.setGoalHold('s_abc', false);
  assert.deepEqual({ held: off.held, was: off.was }, { held: false, was: true });
  assert.equal(env.goalHeld('s_abc'), false);
  assert.equal(env.goalHeld('x_goal'), true);
  assert.equal(env.logs.length, 3, 'said once per change');
});

test('a "/goal resume" hop already owes the session goes when its goal is put on hold; nothing else does', () => {
  const items = [
    { id: 'a', session: 's_abc', status: 'pending', createdBy: 'system', from: 'hop', message: '/goal resume' },
    { id: 'b', session: 's_abc', status: 'pending', createdBy: 'system', from: 'hop', message: 'Continue where you left off.' },
    { id: 'c', session: 's_abc', status: 'pending', createdBy: 'user', from: 'you', message: '/goal resume' },
    { id: 'd', session: 'x_goal', status: 'pending', createdBy: 'system', from: 'hop', message: '/goal resume' },
    { id: 'e', session: 's_abc', status: 'delivered', createdBy: 'system', from: 'hop', message: '/goal resume' }
  ];
  const env = holdEnv({ items });
  assert.equal(env.setGoalHold('s_abc', true).dropped, 1);
  assert.deepEqual(items.map((c) => c.status), ['cancelled', 'pending', 'pending', 'pending', 'delivered']);
  assert.equal(env.saved(), 1);
});

test('the continue is marked to go only to a conversation still stopped at the limit', () => {
  const env = continueEnv([]);
  const cb = env.queueContinue('burrow', 'Continue where you left off.');
  assert.equal(cb.ifStopped, true);
  assert.equal(cb.queued, true);
  assert.equal(cb.from, 'hop');
  assert.equal(env.continuePending('burrow', cb.createdAt - 1000), true, 'queued after this stop: it is the one');
});

test('a continue queued before the newest stop was for an earlier one: it goes, and the new stop is acted on', () => {
  const old = { id: 'cb_old', session: 'burrow', status: 'pending', queued: true, from: 'hop', createdBy: 'system', createdAt: 1000 };
  const theirs = { id: 'cb_theirs', session: 'burrow', status: 'pending', queued: true, from: 'you', createdBy: 'user', createdAt: 500 };
  const env = continueEnv([old, theirs]);
  assert.equal(env.continuePending('burrow', 2000), false);
  assert.equal(old.status, 'cancelled');
  assert.equal(theirs.status, 'pending', "the person's own queued message is not hop's to drop");
  assert.equal(env.saved(), 1);
});

test('the sweep asks about the continue for this very stop', () => {
  assert.match(fnSource('runAccountSweep'), /continuePending\(entry\.internalName, stop\.at\)/);
});

// ---- dropped at delivery when the conversation carried on -------------------

function deliveryEnv({ items, stillStopped, held = null }) {
  const store = { items };
  const calls = { delivered: [], logs: [] };
  const env = run(`let shuttingDown = false; let checkbackSweepBusy = false, checkbackSweepStartedAt = 0, checkbackSweepGen = 0;
    const CHECKBACK_SWEEP_STUCK_MS = 600000, YELLOW = '', DIM = '';
    ${fnSource('runCheckbackSweep')}; runCheckbackSweep`, {
    checkbacks, fs,
    log: (m) => calls.logs.push(m),
    loadCheckbacks: () => store, saveCheckbacks: () => {}, pruneCheckbacks: () => {},
    listAllSessionEntriesRuntimeFirst: async () => ({ entries: [{ internalName: 'burrow', displayName: 'burrow', live: true, lastActivityAt: 0 }] }),
    agentPhaseFieldsForAll: async () => new Map([['burrow', { agentPhase: 'done' }]]),
    runShellProbe: async () => 0,
    agentScreenReady: async () => ({ ok: true }),
    sessionStillAtLimit: () => stillStopped,
    heldAtLimit: (cb) => (cb.ifStopped ? null : held), moveBeforeDelivery: async () => null,
    deliverIntoAgent: async (cb) => { calls.delivered.push(cb.id); return { ok: true }; },
    applyDelivery: (cb, r) => { if (r.ok) cb.status = 'delivered'; return true; }
  });
  return { sweep: env, calls, store };
}
const hopContinue = () => ({ ...checkbacks.normalizeCheckback({ session: 'burrow', message: 'Continue where you left off.', idle: true, queued: true, from: 'hop', createdBy: 'system' }, Date.now() - 60_000), ifStopped: true });

test('still stopped at the limit: the continue is typed', async () => {
  const cb = hopContinue();
  const env = deliveryEnv({ items: [cb], stillStopped: true });
  await env.sweep();
  assert.deepEqual(env.calls.delivered, [cb.id]);
  assert.equal(cb.status, 'delivered');
});

test('carried on since (the person typed "continue"): it is dropped, not typed', async () => {
  const cb = hopContinue();
  const mine = checkbacks.normalizeCheckback({ session: 'burrow', message: 'and then tidy the README', idle: true, queued: true, from: 'you', createdBy: 'user' }, Date.now() - 60_000);
  const env = deliveryEnv({ items: [cb, mine], stillStopped: false });
  await env.sweep();
  assert.deepEqual(env.calls.delivered, [mine.id], 'only the message without the condition');
  assert.equal(cb.status, 'cancelled');
  assert.match(cb.lastError, /already carried on/);
});

test("a message for a conversation stopped at a usage limit waits; hop's continue goes first", async () => {
  // Typed into a stopped conversation it is answered with the limit notice
  // and nothing is done with it: eight went that way on 2026-11-29.
  const mine = checkbacks.normalizeCheckback({ session: 'burrow', message: 'and then tidy the README', idle: true, queued: true, from: 'you', createdBy: 'user' }, Date.now() - 60_000);
  const cb = hopContinue();
  const env = deliveryEnv({ items: [mine, cb], stillStopped: true, held: 'waiting: the session is stopped at a usage limit' });
  await env.sweep();
  assert.deepEqual(env.calls.delivered, [cb.id], "hop's continue, not the message");
  assert.equal(mine.status, 'pending');
  assert.match(mine.lastError, /stopped at a usage limit/);

  const stops = { burrow: { at: Date.now() - 3600_000, text: 'limit' }, old: { at: Date.now() - 8 * 86_400_000, text: 'limit' } };
  const heldAtLimit = run(`${constSource('LIMIT_HOLD_MS')} ${fnSource('heldAtLimit')}; heldAtLimit`, {
    readTurnInfo: (name) => (name === 'shell' ? null : { agent: 'codex' }),
    sessionLimitStop: (name) => stops[name] || null,
    // A Codex that lost its sign-in while running (runCodexSignInSweep): held
    // while the sweep knows its process still sits on that ending.
    sessionSignInStop: (name) => (name === 'unsigned' || name === 'unsigned-restarted-elsewhere' ? { at: 77, text: 'sign in again' } : null),
    signInStale: new Map([['unsigned', 77]])
  });
  const now = Date.now();
  assert.match(heldAtLimit({ session: 'unsigned' }, { agent: 'codex' }, now), /lost its sign-in/);
  assert.equal(heldAtLimit({ session: 'unsigned', ifStopped: true }, { agent: 'codex' }, now), null, "hop's continue after the restart");
  assert.equal(heldAtLimit({ session: 'unsigned-restarted-elsewhere' }, { agent: 'codex' }, now), null, 'an ending under a Codex started since holds nothing');
  assert.match(heldAtLimit({ session: 'burrow' }, { agent: 'codex' }, now), /stopped at a usage limit/);
  assert.equal(heldAtLimit({ session: 'burrow', ifStopped: true }, { agent: 'codex' }, now), null, "hop's own continue");
  assert.equal(heldAtLimit({ session: 'burrow', sendNow: true }, { agent: 'codex' }, now), null, 'send now means now');
  assert.equal(heldAtLimit({ session: 'going' }, { agent: 'codex' }, now), null, 'a conversation that carried on');
  assert.equal(heldAtLimit({ session: 'old' }, { agent: 'codex' }, now), null, 'a notice older than any usage window');
  assert.equal(heldAtLimit({ session: 'burrow' }, { agent: 'antigravity' }, now), null);
  assert.equal(heldAtLimit({ session: 'shell' }, { agent: null }, now), null);
});

test('nothing is typed into an agent hop restarted a moment ago', async () => {
  // Its screen still shows the agent that ended; a message typed 3 s after a
  // restart went to the one starting up and was lost (2026-11-29).
  const relaunchedAt = new Map([['fresh', Date.now() - 3000], ['settled', Date.now() - 60_000]]);
  const ready = run(`${constSource('RELAUNCH_SETTLE_MS')} ${fnSource('agentScreenReady')}; agentScreenReady`, {
    relaunchedAt, roomIsRedoable: async () => ({ ok: false, agentIdle: true }), isShellProcName: () => false
  });
  const fresh = await ready({ internalName: 'fresh', live: true });
  assert.equal(fresh.ok, false);
  assert.equal(fresh.reason, 'waiting: the agent was just restarted');
  assert.equal((await ready({ internalName: 'settled', live: true })).ok, true);
  assert.equal((await ready({ internalName: 'never', live: true })).ok, true);
});

test('whether it is still stopped: read from Claude and Codex conversations; Antigravity by a turn begun since', () => {
  const stops = { c_stopped: { at: 1, text: 'limit' }, x_stopped: { at: 1, text: 'limit' } };
  const kinds = { c_stopped: 'claude', c_going: 'claude', x_stopped: 'codex', x_going: 'codex', g: 'antigravity', g_typed: 'antigravity' };
  // The move at 1000; the person typed into g_typed at 1060 (2026-11-22).
  const prompts = { g: 900, g_typed: 1060 };
  const still = run(`${fnSource('sessionStillAtLimit')}; sessionStillAtLimit`, {
    sessionAgentKind: (n) => kinds[n],
    sessionLimitStop: (n, agent) => { assert.equal(agent, kinds[n]); return stops[n] || null; },
    sessionSignInStop: (n) => (n === 'x_unsigned' ? { at: 1, text: 'sign in again' } : null),
    sessionStops: (n) => (n === 'c_refused' ? { limit: null, signIn: { at: 1, text: 'Login expired · Please run /login' } } : null),
    readPromptAt: (n) => prompts[n] || 0
  });
  kinds.x_unsigned = 'codex';
  kinds.c_refused = 'claude';
  assert.equal(still('c_refused', 1000), true, "a Claude whose login refused it still waits for its continue");
  assert.equal(still('x_unsigned', 1000), true, 'a Codex that lost its sign-in still waits for its continue');
  assert.deepEqual(['c_stopped', 'c_going', 'x_stopped', 'x_going', 'g', 'g_typed'].map((n) => still(n, 1000)), [true, false, true, false, true, false]);
  assert.equal(still('g_typed'), true, 'with no time to go by, it is assumed to wait');
});
