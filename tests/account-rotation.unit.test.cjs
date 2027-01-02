'use strict';
// The daemon's side of the account rotation, run on its own: the helper that
// asks an agent's CLI one thing and always cleans up after it, and the sweep
// that moves a session stopped at its limit — one per sweep, only when the
// rotation is on, never a session that is working or long since stopped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn, execFileSync } = require('node:child_process');
const agentUsage = require('../lib/agent-usage');
const agentHomesLib = require('../lib/agent-homes');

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
const run = (code, sandbox) => vm.runInNewContext(code, { setTimeout, clearTimeout, Promise, Date, Math, JSON, ...sandbox });

// ---- the helper -------------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-probe-test-'));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* best effort */ } });
const fakeCli = (name, body) => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return file;
};
// (Generous: an answer ends the wait at once, and a loaded machine is slow to start node.)
const probe = (timeout = 5000) => run(`const USAGE_PROBE_DIR = ${JSON.stringify(path.join(tmp, 'cwd'))}; const USAGE_PROBE_TIMEOUT_MS = ${timeout};
  ${fnSource('runAgentProbe')}; runAgentProbe`, { fs, spawn, process });

test('the helper asks one thing, hears the answer, and stops the CLI', async () => {
  const marker = `hop-probe-ok-${process.pid}-${Date.now()}`;
  // Answers a request, then would sit there forever.
  const cli = fakeCli('answers.js', `process.stdin.on('data', (d) => { const j = JSON.parse(String(d)); console.log('not json'); console.log(JSON.stringify({ id: j.id, cwd: process.cwd() })); }); setInterval(() => {}, 1000);`);
  const reply = await probe()(cli, [marker], {
    env: process.env,
    onStart: (send) => send({ id: 7 }),
    onLine: (j, send, finish) => { if (j.id === 7) finish(j); }
  });
  assert.equal(reply.id, 7);
  assert.equal(fs.realpathSync(reply.cwd), fs.realpathSync(path.join(tmp, 'cwd')), "it runs in hop's own folder, not a project");
  await new Promise((r) => setTimeout(r, 150));
  let left = '';
  try { left = execFileSync('/usr/bin/pgrep', ['-f', marker], { encoding: 'utf8' }); } catch (e) { /* none */ }
  assert.equal(left.trim(), '', 'the CLI is not left running');
});

test('a CLI that never answers is given up on, with whatever it started', { skip: process.platform === 'win32' }, async () => {
  const marker = `hop-probe-hang-${process.pid}-${Date.now()}`;
  const cli = fakeCli('hangs.js', `require('child_process').spawn('/bin/sh', ['-c', 'sleep 30', ${JSON.stringify(marker)}], { stdio: 'ignore' }); setInterval(() => {}, 1000);`);
  const t0 = Date.now();
  assert.equal(await probe(300)(cli, [], { env: process.env, onLine: () => {} }), null);
  assert.ok(Date.now() - t0 < 3000);
  await new Promise((r) => setTimeout(r, 200));
  let left = '';
  try { left = execFileSync('/usr/bin/pgrep', ['-f', marker], { encoding: 'utf8' }); } catch (e) { /* none */ }
  assert.equal(left.trim(), '', 'nothing it started is left running');
});

test('a CLI that exits without the answer, or is not there, resolves null', async () => {
  const cli = fakeCli('exits.js', `console.log(JSON.stringify({ other: true }));`);
  assert.equal(await probe(5000)(cli, [], { env: process.env, onLine: (j, send, finish) => { if (j.id === 1) finish(j); } }), null);
  assert.equal(await probe(5000)(path.join(tmp, 'missing'), [], { env: process.env, onLine: () => {} }), null);
});

// ---- the sweep --------------------------------------------------------------

const NOW = Date.now();
const LATER = new Date(NOW + 2 * 86400_000).toISOString();
const claudeUsage = (rows) => agentUsage.parseClaudeUsage({ subscription_type: 'max', rate_limits_available: true, rate_limits: { limits: rows } });
const row = (kind, percent) => ({ kind, group: kind === 'session' ? 'session' : 'weekly', percent, resets_at: LATER, scope: null });
const FULL = claudeUsage([row('session', 100)]);
const ROOMY = claudeUsage([row('weekly_all', 10)]);
const account = (dir, usage, more = {}) => ({ dir, label: dir, login: { loggedIn: true, email: `${dir}@example.org` }, pooled: true, usage, usageAt: Date.now(), ...more });
const live = (name, more = {}) => ({ internalName: name, displayName: name, live: true, agent: 'claude', agentModel: 'claude-opus-5-5', agentHome: { dir: 'a' }, ...more });

// A `const name = …;` of hop's, up to the line that ends it.
function constSource(name) {
  const m = new RegExp('^const ' + name + ' = [\\s\\S]*?;$', 'm').exec(SRC);
  assert.ok(m, 'hop defines ' + name);
  return m[0];
}

function sweepEnv({ autoSwitch = true, entries, stops, accounts, byAgent = null, working = [], pending = [], moveResult = { status: 200, body: { ok: true, restarted: true } },
  resetOutcome = { outcome: 'reset' }, boxes = {}, cached = {}, modelResult = { status: 200, body: { ok: true, was: null } }, errors = {}, agyDefaults = {}, signedOut = {}, codex = {}, movedAt = {}, asideFails = false }) {
  const calls = { drafts: [], moves: [], continues: [], actions: [], logs: [], listed: 0, listedAgents: [], resets: [], boxReads: [], models: [], cleared: [], saves: 0, typed: [], restores: [], restarts: [], held: [] };
  const state = { autoSwitch, excluded: [], actions: [], keepLast: [] };
  const soon = { n: 0 }; // sweeps asked for ahead of the next tick
  const liveRe = /^const AGY_LIVE_MODEL_RE = .*$/m.exec(SRC);
  assert.ok(liveRe, 'hop defines AGY_LIVE_MODEL_RE');
  const env = run(`let shuttingDown = false; const CYAN = '', YELLOW = '', DIM = ''; ${liveRe[0]}
    const ACCOUNT_SWEEP_STUCK_MS = 600000;
    let accountSweepBusy = false, accountSweepStartedAt = 0, accountSweepGen = 0, accountWaiting = [];
    const lastAccountStays = new Map();
    ${fnSource('isKeptLast')} ${fnSource('chosenByHand')} ${constSource('folderKeptLast')}
    ${fnSource('carryOutReset')}
    const AGENT_BIN = { codex: 'codex' };
    ${fnSource('codexAuthAt')}
    ${fnSource('reloadCodexLogin')}
    ${fnSource('restartStoppedCodex')}
    ${fnSource('closeAgyQuota')}
    ${fnSource('codexSwitchReady')}
    const DRAFT_STILL_MS = 60000; const stoppedDrafts = new Map();
    ${fnSource('draftToCarry')}
    ${fnSource('carryDraft')}
    ${fnSource('prepareCodexSwitch')}
    const noteAgyAnswer = () => {};
    const accountSweepSoon = () => { soon.n++; };
    ${fnSource('runAccountSweep')}; ({ sweep: runAccountSweep, waiting: () => accountWaiting, stillFor: (ms) => stoppedDrafts.forEach((d) => { d.at -= ms; }) })`, {
    takeDeliveryLock: () => true, releaseDeliveryLock: () => calls.drafts.push('unlock'),
    setDraftAside: async (e, name, agent, aside) => { calls.drafts.push(`aside ${aside.text}`); if (!asideFails) boxes[name] = undefined; return { ok: !asideFails }; },
    putDraftBack: async (e, name, agent, aside) => { calls.drafts.push(`back ${aside.text}`); return true; },
    settleAfterSwitch: async () => 'ready',
    os, path, agentUsage, agentHomesLib, soon,
    contentTimeOf: (e) => e.contentAt ?? e.lastActivityAt ?? 0,
    process: { env: codex.env || {} },
    fs: { statSync: () => ({ mtimeMs: codex.authAt }) },
    psAgeSnapshot: async () => 'ps',
    codexHelpers: { codexStartedAt: () => codex.startedAt },
    loadCodexRestarts: () => calls.restarts,
    recordCodexRestart: (r) => calls.restarts.push(r),
    restoreSavedSessions: async (opts) => {
      if (opts.dryRun) {
        if (codex.onProbe) codex.onProbe();
        return { restored: [{ command: 'codex resume abc' }] };
      }
      calls.restores.push(opts);
      return { restored: codex.failed ? [] : opts.only };
    },
    listAgentHomes: (agent) => ((byAgent || { claude: accounts })[agent] || []).map((a) => ({ dir: a.dir, label: a.label })),
    consumeCodexReset: async (home) => { calls.resets.push(home.dir); return resetOutcome; },
    agentUsageCache: new Map(),
    // A reading hop already has: none unless a test gives one, so the sweep reads.
    cachedAgentUsage: (agent, dir) => cached[dir] || null,
    sleepMs: async () => {},
    readRoomComposer: async (name) => {
      calls.boxReads.push(name);
      const box = boxes[name];
      if (typeof box === 'function') return box();
      return box === undefined ? { state: { found: true, isEmpty: true }, working: false } : box;
    },
    log: (m) => calls.logs.push(m),
    loadAccountsState: () => state,
    listAllSessionEntriesRuntimeFirst: async () => ({ entries }),
    agentPhaseFieldsForAll: async (list) => new Map(list.map((e) => [e.internalName, { agentPhase: working.includes(e.internalName) ? 'working' : 'idle' }])),
    sessionLimitStop: (name) => stops[name] || null,
    readClaudeSessionMeta: (name) => ({ accountAt: movedAt[name] }),
    noteHeldQuota: (agent, dir) => calls.held.push(dir),
    agySessionLimitStop: async (name) => stops[name] || null,
    attachTerminalApiClient: async (name) => ({ id: name, adapter: {} }),
    sendTerminalInput: async (client, key) => calls.typed.push([client.id, key]),
    closeTerminalApiEntry: () => {},
    agyBridgeErrorStop: (name) => errors[name] || null,
    sessionSignedOutStop: (name) => signedOut[name] || null,
    signedOutLogged: new Map(),
    agyBridgeErrorLogged: new Map(),
    // The model a login's settings name, and hop's own `/model` typed into a session.
    agyDefaultModel: (dir) => agyDefaults[dir] || null,
    queueAgyModel: (name, model) => { calls.typed.push([name, `/model ${model}`]); return { id: 'cb_x', session: name }; },
    attemptQueuedNow: async () => {},
    // Like the real one: only the agents asked for.
    listAccounts: async ({ agents }) => {
      calls.listed++; calls.listedAgents.push(...agents);
      const all = byAgent || { claude: accounts, codex: [], antigravity: [] };
      return Object.fromEntries(agents.map((a) => [a, all[a] || []]));
    },
    switchSessionAgentHome: async (name, dir) => { calls.moves.push([name, dir]); return moveResult; },
    switchSessionModel: async (name, model, opts) => { calls.models.push([name, model, opts.homeDir]); return modelResult; },
    clearSessionLaunchModel: (name, model) => { calls.cleared.push([name, model]); return true; },
    saveAccountsState: () => { calls.saves++; },
    continuePending: (name) => pending.includes(name),
    queueContinue: (name, message) => calls.continues.push([name, message]),
    recordAccountAction: (a) => { calls.actions.push(a); state.actions.push(a); }
  });
  // (What the sweep leaves is made in its own context: copy it into this one to compare.)
  return { sweep: env.sweep, stillFor: env.stillFor, waiting: () => JSON.parse(JSON.stringify(env.waiting())), calls, state, soon };
}
const stopAt = (minutesAgo) => ({ at: Date.now() - minutesAgo * 60_000, text: "You've hit your 5-hour limit" });

test('a session stopped at its limit is moved to the account with room and told to continue', async () => {
  const env = sweepEnv({ entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', FULL), account('b', ROOMY)] });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.equal(env.calls.continues.length, 1);
  assert.match(env.calls.continues[0][1], /^Continue where you left off\. \(hop moved this session to another account/);
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.session, a.from, a.to]), [['move', 's_1', 'a', 'b']]);
  assert.deepEqual(env.waiting(), []);
  // The record keeps it from being acted on again at once.
  await env.sweep();
  assert.equal(env.calls.moves.length, 1);
});

test('a dated notice marks the login it came from as out, never the one its session was moved to since', async () => {
  const day = new Date(Date.now() + 5 * 86400_000);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.getMonth()];
  const stop = { at: Date.now() - 60_000, text: `You've hit your usage limit. Try again at ${month} ${day.getDate()}th, ${day.getFullYear()} 8:17 PM.` };
  const held = async (movedAt) => {
    const env = sweepEnv({ entries: [live('s_1')], stops: { s_1: stop }, movedAt: { s_1: movedAt }, accounts: [account('a', FULL), account('b', ROOMY)] });
    await env.sweep();
    return env.calls.held;
  };
  assert.deepEqual(await held(undefined), ['a']);
  assert.deepEqual(await held(stop.at - 3600_000), ['a'], 'it ran out here');
  assert.deepEqual(await held(stop.at + 30_000), [], 'moved here after the notice');
});

test('with the rotation off nothing is read and nothing moves', async () => {
  const env = sweepEnv({ autoSwitch: false, entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', FULL), account('b', ROOMY)] });
  await env.sweep();
  assert.equal(env.calls.listed, 0);
  assert.deepEqual(env.calls.moves, []);
});

test('a login that runs out right after a session was moved to it is left at once, not after the cooldown', () => {
  const now = Date.now(), min = 60_000;
  const acct = (dir, usage, ago = 0) => ({ dir, loggedIn: true, email: `${dir}@example.org`, pooled: true, usage, usageAt: now - ago });
  const plan = (own, history, stop = { at: now - 5000, text: 'limit' }) => agentUsage.planForStop({ stop, session: { model: 'claude-opus-5-5', homeDir: 'b' }, accounts: [own, acct('c', ROOMY)], history, now }).action;
  const moved = [{ at: now - 3 * min, kind: 'move', to: 'b' }];
  assert.equal(plan(acct('b', FULL), moved), 'move');
  assert.equal(plan(acct('b', FULL, 10_000), moved), 'none', 'a reading from before the stop');
  assert.equal(plan(acct('b', ROOMY), moved), 'none', 'the meters show room');
  assert.equal(plan(acct('b', FULL), moved, { at: now - 4 * min, text: 'limit' }), 'none', 'a notice from before the move');
  assert.equal(plan(acct('b', FULL), [...moved, { at: now - min, kind: 'failed', to: 'c' }]), 'none', 'a move that just failed waits');
  assert.equal(plan(acct('b', FULL), Array.from({ length: 12 }, (_, i) => ({ at: now - (3 + i) * min, kind: 'move', to: 'b' }))), 'wait', 'the daily limit on moves stands');
});

test('a crowd that stopped together moves one per sweep', async () => {
  const env = sweepEnv({ entries: [live('s_1'), live('s_2'), live('s_3')], stops: { s_1: stopAt(1), s_2: stopAt(1), s_3: stopAt(1) }, accounts: [account('a', FULL), account('b', ROOMY)] });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.deepEqual(env.waiting().map((w) => [w.session, w.reason]), [['s_2', 'next in line'], ['s_3', 'next in line']]);
  assert.equal(env.soon.n, 1, 'the next one does not wait for the tick');
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'b'], ['s_2', 'b']]);
  await env.sweep();
  assert.equal(env.calls.moves.length, 3);
  const n = env.soon.n;
  await env.sweep();
  assert.equal(env.soon.n, n, 'nothing left in line: back to the tick');
});

test('Antigravity: a refused prompt is looked for right after it, and a sweep already running is waited out', async () => {
  const timers = [];
  let stop = null, sweeps = 0;
  const f = run(`let shuttingDown = false, accountSweepBusy = false, accountSweepTimer = null; const ACCOUNT_SWEEP_NEXT_MS = 1000;
    ${constSource('AGY_REFUSAL_LOOKS_MS')} const agyRefusalLooks = new Map();
    ${fnSource('accountSweepSoon')} ${fnSource('lookForAgyRefusal')} ({ look: lookForAgyRefusal, busy: (b) => { accountSweepBusy = b; } })`, {
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    loadAccountsState: () => ({ autoSwitch: true }), agySessionLimitStop: async () => stop, runAccountSweep: () => { sweeps++; }
  });
  const fire = async () => { const t = timers.shift(); await t.fn(); return t.ms; };
  f.look('s_1'); f.look('s_1');
  assert.equal(timers.length, 1, 'one look at a time per session');
  assert.equal(await fire(), 3000);
  assert.equal(await fire(), 7000);
  assert.equal(timers.length, 0, 'not refused: left to the tick');
  stop = { text: 'x' };
  f.look('s_1'); await fire();
  f.look('s_2'); await timers.splice(1, 1)[0].fn();
  assert.equal(timers.length, 1, 'one sweep for both');
  f.busy(true); await fire();
  assert.equal(sweeps, 0);
  f.busy(false); await fire();
  assert.equal(sweeps, 1);
});

test("agy's refusal without a picker, with a clock time (1.6.4)", () => {
  const id = (n) => `Error ID: 12345678-abcd-4000-8000-123456789abc-${n}`;
  const notice = (n) => `⚠ You've reached your Antigravity Starter Quota limit. Resets 3:55 PM.\nFree users and Google AI Plus users receive the minimum base limits on Antigravity.\nUpgrade your plan:\nhttps://example.org/upgrade\n${id(n)}\n`;
  const box = '────────\n>\n────────\n? for shortcuts';
  const stop = agentUsage.agyLimitStop(notice(40) + '\n' + notice(43) + box);
  assert.deepEqual(JSON.parse(JSON.stringify(stop)), { text: "⚠ You've reached your Antigravity Starter Quota limit. Resets 3:55 PM.", errorStep: 43 });
  assert.equal(agentUsage.agyLimitStop(notice(43).replace('Resets 3', 'Resets\n3') + box).text, stop.text, 'wrapped');
  assert.equal(agentUsage.agyLimitStop("It said you've reached your Antigravity limit.\n" + box), null);
  const at = (h, m) => new Date(2026, 11, 26, h, m).getTime();
  assert.equal(agentUsage.stopResetsAt({ ...stop, at: at(15, 27) }), at(15, 55));
  assert.equal(agentUsage.stopResetsAt({ ...stop, at: at(16, 30) }), null, 'an old notice, first seen after its reset');
  assert.equal(agentUsage.stopResetsAt({ text: stop.text.replace('3:55 PM', '1:10 AM'), at: at(23, 0) }), new Date(2026, 11, 27, 1, 10).getTime());
});

test('a working session, a shell, and a stopped session that is not running are left alone', async () => {
  const env = sweepEnv({
    entries: [live('s_busy'), live('s_shell', { agent: null }), live('s_down', { live: false })],
    stops: { s_busy: stopAt(1), s_shell: stopAt(1), s_down: stopAt(1) },
    working: ['s_busy'], accounts: [account('a', FULL), account('b', ROOMY)]
  });
  await env.sweep();
  assert.deepEqual(env.calls.moves, []);
  assert.equal(env.calls.listed, 0, 'no account is even read for them');
});

test('a session whose "continue" is still waiting to be typed is not sent another', async () => {
  const env = sweepEnv({ entries: [live('s_1', { agentHome: { dir: 'b' } })], stops: { s_1: stopAt(30) }, pending: ['s_1'], accounts: [account('a', FULL), account('b', ROOMY)] });
  await env.sweep();
  assert.deepEqual(env.calls.continues, []);
  assert.deepEqual(env.calls.moves, []);
});

test('a move that does not happen is recorded, and no "continue" is sent', async () => {
  const env = sweepEnv({ entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', FULL), account('b', ROOMY)],
    moveResult: { status: 409, body: { error: 's_1 is mid-turn — switch accounts when it is idle' } } });
  await env.sweep();
  assert.deepEqual(env.calls.continues, []);
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.why]), [['failed', 's_1 is mid-turn — switch accounts when it is idle']]);
  // …and it is not retried on the very next sweep.
  await env.sweep();
  assert.equal(env.calls.moves.length, 1);
});

test('with room nowhere it waits; when its own account has room again it continues in place', async () => {
  const none = sweepEnv({ entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', FULL), account('b', FULL)] });
  await none.sweep();
  assert.deepEqual(none.calls.moves, []);
  assert.deepEqual(none.waiting().map((w) => [w.session, w.reason, w.until]), [['s_1', 'no account in the rotation has room', Date.parse(LATER)]]);

  const back = sweepEnv({ entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', ROOMY), account('b', ROOMY)] });
  await back.sweep();
  assert.deepEqual(back.calls.moves, []);
  assert.match(back.calls.continues[0][1], /the usage limit this session stopped at has reset/);
  assert.deepEqual(back.calls.actions.map((a) => a.kind), ['resume']);
});

test('a session only ever moves to an account of its own agent: Claude to Claude, Codex to Codex, Antigravity to Antigravity', async () => {
  // Every Claude account is full; the Codex and Antigravity ones have room.
  const byAgent = {
    claude: [account('/h/.claude', FULL), account('/h/.claude2', FULL)],
    codex: [account('/h/.codex', FULL), account('/h/.codex_spare', ROOMY)],
    antigravity: [account('/h/.gemini', FULL), account('/h/.gemini_lab', ROOMY)]
  };
  const claude = sweepEnv({ entries: [live('s_c', { agentHome: { dir: '/h/.claude' } })], stops: { s_c: stopAt(1) }, byAgent });
  await claude.sweep();
  assert.deepEqual(claude.calls.listedAgents, ['claude']);
  assert.deepEqual(claude.calls.moves, [], 'never to a Codex or Antigravity account');
  assert.deepEqual(claude.waiting().map((w) => [w.session, w.reason]), [['s_c', 'no account in the rotation has room']]);

  for (const [agent, from, to] of [['codex', '/h/.codex', '/h/.codex_spare'], ['antigravity', '/h/.gemini', '/h/.gemini_lab']]) {
    const env = sweepEnv({ entries: [live('s_x', { agent, agentModel: null, agentHome: { dir: from } })], stops: { s_x: stopAt(1) }, byAgent });
    await env.sweep();
    assert.deepEqual(env.calls.listedAgents, [agent]);
    assert.deepEqual(env.calls.moves, [['s_x', to]]);
  }
});

test("switching a session's account refuses a folder that belongs to another agent", async () => {
  const homes = { claude: [{ dir: '/h/.claude', isDefault: true }, { dir: '/h/.claude2' }], codex: [{ dir: '/h/.codex_spare' }], antigravity: [{ dir: '/h/.gemini_lab' }] };
  const touched = [];
  const sw = run(`${fnSource('switchSessionAgentHome')}; switchSessionAgentHome`, {
    resolveSessionInternalName: (n) => n,
    sessionAgentKind: () => 'claude',
    listAgentHomes: (agent) => homes[agent],
    // Anything past the check would come here.
    getSessionConfig: () => { touched.push('config'); return {}; },
    getEffectiveSessionConfig: () => { touched.push('config'); return {}; }
  });
  for (const dir of ['/h/.codex_spare', '/h/.gemini_lab']) {
    const r = await sw('s_c', dir);
    assert.equal(r.status, 400);
    assert.equal(r.body.error, `No claude account at ${dir}`);
  }
  assert.deepEqual(touched, []);
  // A Claude folder is never offered to Codex or Antigravity either.
  const exists = () => true;
  const entries = ['.claude', '.claude2', '.codex', '.codex_spare1', '.gemini', '.gemini_lab'];
  assert.ok(agentHomesLib.discoverAgentHomes('codex', { homeDir: '/h', entries, exists, envDir: null }).every((h) => /\/\.codex/.test(h.dir)));
  assert.ok(agentHomesLib.discoverAgentHomes('claude', { homeDir: '/h', entries, exists, envDir: null }).every((h) => /\/\.claude/.test(h.dir)));
});

test('a session stopped a day ago is still moved: sessions are kept running as long as any account can', async () => {
  const env = sweepEnv({ entries: [live('s_old')], stops: { s_old: stopAt(25 * 60) }, accounts: [account('a', FULL), account('b', ROOMY)] });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_old', 'b']]);
  assert.equal(env.calls.continues.length, 1);
});

// The Fable week is its own limit: a Fable session can stop on it while its
// account has room for everything else.
const fableRow = (percent) => ({ kind: 'weekly_scoped', group: 'weekly', percent, resets_at: LATER, scope: { model: { display_name: 'Fable' } } });
const fableStop = (minutesAgo) => ({ at: Date.now() - minutesAgo * 60_000, text: "You've reached your Fable limit. Run /usage-credits to continue or switch models with /model." });

test('only the Fable limit hit: a Fable session moves to an account with Fable left, even past one with more room overall', async () => {
  const accounts = [
    account('a', claudeUsage([row('weekly_all', 50), fableRow(100)])),   // its own: Fable spent
    account('opus-roomy', claudeUsage([row('weekly_all', 5), fableRow(100)])),
    account('fable-left', claudeUsage([row('weekly_all', 60), fableRow(20)]))
  ];
  const env = sweepEnv({ entries: [live('s_f', { agentModel: 'claude-fable-5-2' })], stops: { s_f: fableStop(1) }, accounts });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_f', 'fable-left']]);
  assert.match(env.calls.continues[0][1], /^Continue where you left off/);
});

test('only the Fable limit hit and no account has Fable left: it waits for the first Fable reset, then moves', async () => {
  const soon = new Date(Date.now() + 3 * 3600_000).toISOString();
  const spentFor5h = claudeUsage([{ kind: 'session', group: 'session', percent: 100, resets_at: soon, scope: null }, row('weekly_all', 45), fableRow(70)]);
  const accounts = [account('a', claudeUsage([row('weekly_all', 74), fableRow(100)])), account('b', spentFor5h)];
  const env = sweepEnv({ entries: [live('s_f', { agentModel: 'claude-fable-5-2' })], stops: { s_f: fableStop(25 * 60) }, accounts });
  await env.sweep();
  assert.deepEqual(env.calls.moves, []);
  assert.deepEqual(env.waiting().map((w) => [w.session, w.reason, w.until]), [['s_f', 'no account in the rotation has room', Date.parse(soon)]]);
  // b's five hours are up: now it goes.
  accounts[1] = account('b', claudeUsage([row('weekly_all', 45), fableRow(70)]));
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_f', 'b']]);
});

// ---- banked resets (Codex), and accounts used up first -----------------------

const codexUsage = (percent, { resets = 0, credits = false, expires = null } = {}) => agentUsage.parseCodexUsage(
  { account: { planType: 'prolite', email: null } },
  {
    ordinaryUsageAllowed: percent < 100,
    rateLimits: { limitId: 'codex', primary: { usedPercent: percent, windowDurationMins: 10080, resetsAt: Math.round((NOW + 3 * 86400_000) / 1000) },
      credits: credits ? { hasCredits: true, unlimited: false, balance: '500.4' } : null, rateLimitReachedType: percent >= 100 ? 'rate_limit_reached' : null },
    rateLimitResetCredits: { availableCount: resets, credits: Array.from({ length: resets }, (_, i) => ({ id: `r${i}`, status: 'available', expiresAt: expires ? Math.round(expires / 1000) + i : null })) }
  });
const cx = (name, more = {}) => live(name, { agent: 'codex', agentModel: 'gpt-6.2', agentHome: { dir: 'default' }, ...more });
const codexAccounts = (list) => ({ claude: [], codex: list, antigravity: [] });

const limitDialog = (key) => ({ codexLimitKey: key, working: false, state: { found: false, menu: true } });
const emptyPrompt = { state: { found: true, isEmpty: true }, working: false };
function stoppedCodex(screens, extra = {}) {
  return sweepEnv({
    entries: [cx('s_1')], stops: { s_1: { ...stopAt(1), text: 'Your workspace is out of credits.' } },
    byAgent: codexAccounts([account('default', codexUsage(100)), account('other', codexUsage(2))]),
    boxes: { s_1: () => screens.length > 1 ? screens.shift() : screens[0] }, ...extra
  });
}

test('Codex: No, dismiss only a following model offer, move once, then continue once', async () => {
  const owner = limitDialog('n'), model = limitDialog('\x1b');
  for (const follow of [[], [model, model]]) {
    const keys = follow.length ? ['n', '\x1b'] : ['n'];
    const env = stoppedCodex([owner, owner, ...follow, emptyPrompt]);
    await env.sweep();
    await env.sweep();
    assert.deepEqual(env.calls.typed, keys.map((key) => ['s_1', key]));
    assert.deepEqual(env.calls.moves, [['s_1', 'other']]);
    assert.equal(env.calls.continues.length, 1);
    assert.deepEqual(env.calls.resets, []);
  }
});

test('Codex: recheck the failed turn and screen before each key and preserve new drafts and approvals', async () => {
  const owner = limitDialog('n'), model = limitDialog('\x1b');
  const approval = { state: { found: false, menu: true } };
  const draft = { ...emptyPrompt, full: { text: 'draft beyond cursor' } };
  const stops = { s_1: stopAt(1) };
  const changed = stoppedCodex([], { stops, boxes: { s_1: () => { delete stops.s_1; return owner; } } });
  for (const env of [changed, stoppedCodex([owner], { autoSwitch: false }), stoppedCodex([owner], { working: ['s_1'] }),
    stoppedCodex([owner], { pending: ['s_1'] }), stoppedCodex([approval]), stoppedCodex([owner, draft]),
    stoppedCodex([owner, approval]), stoppedCodex([owner, { ...owner, working: true }])]) {
    await env.sweep();
    assert.deepEqual([env.calls.typed, env.calls.moves, env.calls.continues], [[], [], []]);
  }
  for (const after of [[owner], [draft], [approval], [model, approval], [null]]) {
    const env = stoppedCodex([owner, owner, ...after]);
    await env.sweep();
    assert.deepEqual(env.calls.typed, [['s_1', 'n']]);
    assert.deepEqual([env.calls.moves, env.calls.continues], [[], []]);
  }
});

test('Codex: a host outage gets one fast retry, never a continue before a successful switch', async () => {
  for (const recovers of [true, false]) {
    const moveResult = { status: 503, body: { error: 'the terminal host is not answering', retryable: true, restarted: false } };
    const env = stoppedCodex([emptyPrompt], { moveResult });
    await env.sweep();
    assert.equal(env.calls.continues.length, 0);
    if (recovers) Object.assign(moveResult, { status: 200, body: { ok: true, restarted: true } });
    await env.sweep();
    await env.sweep();
    assert.equal(env.calls.moves.length, 2);
    assert.equal(env.calls.continues.length, recovers ? 1 : 0);
    assert.equal(env.calls.actions[0].retryNextSweep, true);
    assert.equal(env.calls.actions[1].retryNextSweep, undefined);
  }
});

test('Codex: only commit the new account once the terminal host has accepted the relaunch', async () => {
  for (const failure of ['preflight', 'launch', null]) {
    let meta = { accountEnv: { CODEX_HOME: '/old' }, accountAt: 7 };
    let config = { env: { CODEX_HOME: '/old', OTHER: 'kept' } };
    const attempts = [];
    const sw = run(`${fnSource('switchSessionAgentHome')}; switchSessionAgentHome`, {
      path, os, agentHomesLib, AGENT_BIN: { codex: 'codex' }, AGENT_TITLE: {}, CYAN: '', log: () => {},
      resolveSessionInternalName: (n) => n, sessionAgentKind: () => 'codex', accountSwitches: new Map(),
      listAgentHomes: () => [{ dir: '/new', label: 'new' }], sessionAgentHome: () => ({ dir: '/old' }),
      getSessionConfig: () => config, setSessionConfig: (_, next) => { config = next; },
      readClaudeSessionMeta: () => meta, writeClaudeSessionMeta: (_, next) => { meta = next; },
      readTurnInfo: () => ({ sessionId: 'abc' }), codexRootThreadId: (id) => id,
      codexRolloutCopies: () => ['/old/sessions/abc.jsonl'], codexRolloutRoots: () => ['/old'], codexRolloutSegments: () => [],
      accountMove: { newestCopy: (a) => a[0], codexForkLineage: async () => [], copyIfNewer() {}, copyCodexGoal() {}, ensureCodexHookTrust() {} },
      restoreSavedSessions: async (opts) => {
        assert.equal(meta.accountEnv.CODEX_HOME, '/old');
        assert.equal(config.env.CODEX_HOME, '/old');
        if (!opts.dryRun) {
          attempts.push(opts.codexMove.env.CODEX_HOME);
          assert.equal(opts.codexMove.stopAt, 123);
        }
        if (failure === (opts.dryRun ? 'preflight' : 'launch')) return { restored: [], skipped: [{ reason: 'the terminal host is not answering' }] };
        return { restored: [{ command: 'codex resume abc' }] };
      }
    });
    const result = await sw('s_1', '/new', { codexStopAt: 123 });
    assert.deepEqual(attempts, failure === 'preflight' ? [] : ['/new']);
    assert.equal(result.status, failure ? 503 : 200);
    assert.equal(result.body.restarted, !failure);
    assert.equal(meta.accountEnv.CODEX_HOME, failure ? '/old' : '/new');
    assert.equal(config.env.CODEX_HOME, meta.accountEnv.CODEX_HOME);
    assert.equal(config.env.OTHER, 'kept');
    if (failure) assert.equal(meta.accountAt, 7);
  }
});

test('a running Codex still on the exhausted workspace reloads the new login before continuing', async () => {
  const stop = { at: NOW - 60_000, text: 'Your workspace is out of credits.', codexPlan: 'sci' };
  const codex = { startedAt: NOW - 3600_000, authAt: NOW - 120_000 };
  const byAgent = codexAccounts([account('default', { ...codexUsage(3), plan: 'pro' }), account('other', codexUsage(0))]);
  const setup = (extra = {}, box) => sweepEnv({
    entries: [cx('s_1')], stops: { s_1: stop }, byAgent, codex: { ...codex, ...extra }, boxes: { s_1: box }
  });
  const env = setup();
  await env.sweep();
  assert.deepEqual(env.calls.restores.map((r) => [Array.from(r.only), r.replaceIdleAgent]), [[['s_1'], true]]);
  assert.equal(env.calls.restarts[0].why, 'plan-change');
  assert.equal(env.calls.continues.length, 1);
  assert.doesNotMatch(env.calls.continues[0][1], /reset/);
  assert.deepEqual(env.calls.moves, []);
  assert.deepEqual(env.calls.resets, []);
  await env.sweep();
  assert.equal(env.calls.restores.length, 1);
  assert.equal(env.calls.continues.length, 1);

  for (const guarded of [setup({ env: { HOP_CODEX_RESTART: '0' } }), setup({ startedAt: null }),
    setup({ authAt: NOW - 7200_000 }), setup({ authAt: NOW + 3600_000 }), setup({}, null),
    setup({}, { working: true }), setup({}, { state: { found: true, isEmpty: false } }),
    setup({}, { state: { found: true, isEmpty: true }, full: { text: 'a draft beyond the cursor' } })]) {
    await guarded.sweep();
    assert.equal(guarded.calls.restores.length, 0);
    assert.equal(guarded.calls.continues.length, 0);
    assert.equal(guarded.waiting().length, 1);
  }
  const failed = setup({ failed: true });
  await failed.sweep();
  assert.equal(failed.calls.continues.length, 0);
  assert.equal(failed.calls.actions.length, 0);
  assert.equal(failed.waiting().length, 1);
  const recovered = setup({ startedAt: NOW - 5000 });
  await recovered.sweep();
  assert.equal(recovered.calls.restores.length, 0);
  assert.equal(recovered.calls.continues.length, 1);
  const stops = { s_1: stop };
  const changed = sweepEnv({ entries: [cx('s_1')], byAgent, stops, codex: { ...codex, onProbe: () => { delete stops.s_1; } } });
  await changed.sweep();
  assert.equal(changed.calls.restores.length, 0);
  assert.equal(changed.calls.continues.length, 0);
});

test('a known workspace switch on the same plan leaves the old reset time behind', async () => {
  const env = sweepEnv({
    entries: [cx('s_1')], stops: { s_1: { ...stopAt(1), text: 'Usage limit. Resets in 5h.', codexPlan: 'prolite' } },
    byAgent: codexAccounts([account('default', codexUsage(3))]),
    codex: { startedAt: NOW - 3600_000, authAt: NOW - 120_000 }
  });
  env.state.logins = { 'codex:default': { since: NOW - 110_000 } };
  await env.sweep();
  assert.equal(env.calls.restores.length, 1);
  assert.equal(env.calls.continues.length, 1);
  assert.equal(agentUsage.stopResetsAt({ text: env.calls.actions[0].why }), null);
});

test('credit estimates follow a login across aliases without changing the readings used for rotation', () => {
  let saved = 0;
  const show = run(`${fnSource('showCreditEstimates')}; showCreditEstimates`, { agentUsage, saveAccountsState() { saved++; } });
  const at = Date.now();
  const login = { email: 'test@example.org', org: 'acct', loggedIn: true };
  const account = (value) => ({ login, usageAt: at, usage: { spend: { canPay: true, enabled: true, used: { value, unit: 'USD' } } } });
  const state = { creditRefs: [agentUsage.creditReference(account(1), 20, at)] };
  const a = account(5), alias = account(5), other = { ...account(5), login: { ...login, org: 'other' } };
  const cached = a.usage;
  show([a, alias, other], state);
  assert.equal(a.usage.spend.estimate.value, 16);
  assert.equal(alias.usage.spend.estimate.value, 16);
  assert.equal(other.usage.spend.estimate, undefined);
  assert.equal(cached.spend.estimate, undefined);
  assert.equal(saved, 0);
  show([account(0)], state);
  assert.equal(state.creditRefs.length, 0);
  assert.equal(saved, 1);
});

test('the Codex reading keeps the banked resets, when they expire, and the paid credits', () => {
  const u = codexUsage(100, { resets: 2, credits: true, expires: NOW + 86400_000 });
  assert.equal(u.resets, 2);
  assert.equal(u.resetsExpire.length, 2);
  assert.ok(u.resetsExpire[0] <= u.resetsExpire[1]);
  assert.deepEqual(u.credits, { has: true, unlimited: false, balance: 500.4 });
  assert.equal(agentUsage.onPaidUsage(u, 'gpt-6.2'), true, 'past its limit, still running on credits');
  assert.equal(agentUsage.onPaidUsage(codexUsage(40, { credits: true }), 'gpt-6.2'), false, 'within its limit: the plan pays');
  assert.equal(agentUsage.onPaidUsage(codexUsage(100), 'gpt-6.2'), false, 'no credits: it simply stops');
});

test('stopped on an account to be used up first: one of its own resets is spent, and it continues there', async () => {
  const env = sweepEnv({
    entries: [cx('s_1', { agentHome: { dir: 'spare1' } })], stops: { s_1: stopAt(1) },
    byAgent: codexAccounts([account('spare1', codexUsage(100, { resets: 3 }), { spendFirst: true }), account('other', codexUsage(0))])
  });
  await env.sweep();
  assert.deepEqual(env.calls.resets, ['spare1']);
  assert.deepEqual(env.calls.moves, [], 'no move: the account itself has room again');
  assert.equal(env.calls.continues.length, 1);
  assert.match(env.calls.continues[0][1], /has been reset/);
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.to]), [['reset', 'spare1']]);
});

test('stopped elsewhere: an account to be used up first is preferred over one with more room', async () => {
  const env = sweepEnv({
    entries: [cx('s_1')], stops: { s_1: stopAt(1) },
    byAgent: codexAccounts([account('default', codexUsage(100, { resets: 3 })), account('other', codexUsage(0)), account('spare1', codexUsage(60), { spendFirst: true })])
  });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'spare1']]);
  assert.deepEqual(env.calls.resets, [], "free room comes before the default's own banked resets");
});

test('an account to be used up first, at its limit with resets: reset there and move there, before free room elsewhere', async () => {
  const env = sweepEnv({
    entries: [cx('s_1')], stops: { s_1: stopAt(1) },
    byAgent: codexAccounts([account('default', codexUsage(100, { resets: 3 })), account('other', codexUsage(0)), account('spare2', codexUsage(100, { resets: 2 }), { spendFirst: true })])
  });
  await env.sweep();
  assert.deepEqual(env.calls.resets, ['spare2']);
  assert.deepEqual(env.calls.moves, [['s_1', 'spare2']]);
  assert.deepEqual(env.calls.actions.map((a) => a.kind), ['reset', 'move']);
  assert.match(env.calls.continues[0][1], /moved this session to another account/);
});

test('no room anywhere: its own banked reset is spent rather than waiting', async () => {
  const env = sweepEnv({
    entries: [cx('s_1')], stops: { s_1: stopAt(1) },
    byAgent: codexAccounts([account('default', codexUsage(100, { resets: 1 })), account('other', codexUsage(100))])
  });
  await env.sweep();
  assert.deepEqual(env.calls.resets, ['default']);
  assert.deepEqual(env.waiting(), []);
});

test('a reset hop just spent is not spent again on a reading from before it', () => {
  const own = account('spare1', codexUsage(100, { resets: 2 }), { spendFirst: true, lastResetAt: Date.now() - 5 * 60_000 });
  const plan = agentUsage.planForStop({ stop: stopAt(1), session: { model: 'gpt-6.2', homeDir: 'spare1' }, accounts: [own], history: [] });
  assert.equal(plan.action, 'wait');
});

test('a reset the backend refuses is recorded as a failure, and nothing is typed', async () => {
  const env = sweepEnv({
    entries: [cx('s_1', { agentHome: { dir: 'spare1' } })], stops: { s_1: stopAt(1) },
    byAgent: codexAccounts([account('spare1', codexUsage(100, { resets: 1 }), { spendFirst: true })]),
    resetOutcome: { outcome: 'noCredit' }
  });
  await env.sweep();
  assert.deepEqual(env.calls.continues, []);
  assert.deepEqual(env.calls.actions.map((a) => a.kind), ['failed']);
});

test('idle on an account spending paid credits: moved to one to be used up first, with nothing typed', async () => {
  const quiet = { lastActivityAt: Date.now() - 10 * 60_000 };
  const env = sweepEnv({
    entries: [cx('s_1', quiet)], stops: {},
    byAgent: codexAccounts([account('default', codexUsage(100, { resets: 3, credits: true })), account('other', codexUsage(0)), account('spare1', codexUsage(0), { spendFirst: true })])
  });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'spare1']]);
  assert.deepEqual(env.calls.continues, [], 'it was not stopped: nothing to continue');
  assert.equal(env.calls.actions[0].paid, true);
});

test('idle on an account to be used last, however it got there: off it once another has room, with nothing typed', async () => {
  const set = (b, more) => { const env = sweepEnv({ entries: [live('s_1', more)], stops: {}, accounts: [account('a', ROOMY, { keepLast: true }), account('b', b)], cached: { a: { usage: ROOMY, at: Date.now() } } }); env.state.keepLast = [{ agent: 'claude', dir: 'a' }]; return env; };
  const put = { at: Date.now() - 3600_000, kind: 'move', session: 's_1', from: 'b', to: 'a' };
  const env = set(ROOMY);
  env.state.actions.push(put);
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.deepEqual(env.calls.continues, []);
  assert.match(env.calls.actions[0].why, /is used last/);
  assert.equal(env.calls.actions[0].paid, false);
  // Never moved by hop (it started there, or that login came to its folder): off it too.
  const born = set(ROOMY);
  await born.sweep();
  assert.deepEqual(born.calls.moves, [['s_1', 'b']]);
  // No room elsewhere yet, or its person put it there: it stays.
  const full = set(FULL); full.state.actions.push(put);
  await full.sweep();
  assert.deepEqual(full.calls.moves, []);
  const own = set(ROOMY);
  own.state.byHand = { s_1: { dir: 'a', at: Date.now() - 60_000 } };
  await own.sweep();
  assert.deepEqual(own.calls.moves, []);
  // Another login in that folder since: that was not their choice.
  own.state.logins = { 'claude:a': { email: null, since: Date.now() } };
  await own.sweep();
  assert.deepEqual(own.calls.moves, [['s_1', 'b']]);
  // An idle Codex redraws every minute: that is not someone at work there.
  for (const [contentAt, moves] of [[Date.now() - 600_000, 1], [Date.now() - 5000, 0]]) {
    const redraws = set(ROOMY, { lastActivityAt: Date.now(), contentAt });
    await redraws.sweep();
    assert.equal(redraws.calls.moves.length, moves);
  }
  // One that could not be moved is left for an hour.
  const failed = set(ROOMY);
  failed.state.actions.push({ at: Date.now() - 20 * 60_000, kind: 'failed', session: 's_1', from: 'a', to: 'b' });
  await failed.sweep();
  assert.deepEqual(failed.calls.moves, []);
});

test('a new session does not start on a default login that is used last, unless nothing else has room', async () => {
  let accounts; const state = { autoSwitch: true, keepLast: [{ agent: 'codex', dir: '/h/.codex' }] };
  const f = run(`${fnSource('isKeptLast')} ${constSource('folderKeptLast')} ${fnSource('homeForNewSession')}; homeForNewSession`,
    { os: { homedir: () => '/h' }, agentHomesLib: { defaultHome: () => '/h/.codex' }, agentUsage, loadAccountsState: () => state, listAccounts: async () => ({ codex: accounts }) });
  const mine = account('/h/.codex', ROOMY, { keepLast: true });
  accounts = [mine, account('b', FULL), account('c', ROOMY)];
  assert.equal(await f('codex -c model_reasoning_effort=high'), 'c');
  assert.equal(await f('codex resume abc'), null, 'an old conversation is in its own folder');
  assert.equal(await f('zsh'), null);
  accounts = [mine, account('b', FULL)];
  assert.equal(await f('codex'), null);
  accounts = [mine, account('c', ROOMY)];
  state.keepLast = [];
  assert.equal(await f('codex'), null);
});

test('used last goes with the login, not the folder; a notice from before another login was signed in is dropped', () => {
  let state = { keepLast: [{ agent: 'codex', dir: '/x/.codex_p', email: 'p@example.org', org: 'personal' }], logins: {}, held: {}, actions: [] };
  const f = run(`const UNLISTED_METER_ID = 'notice'; const agyAnsweredAt = new Map(); ${constSource('quotaHolds')} ${['isKeptLast', 'noteFolderLogin', 'heldFromActions', 'withHeldQuota'].map(fnSource).join('\n')}; ({ isKeptLast, noteFolderLogin, withHeldQuota })`,
    { agentUsage, loadAccountsState: () => state, saveAccountsState: () => {} });
  const at = (dir, email, org) => ({ dir, login: { loggedIn: true, email, org }, usage: { meters: [] } });
  assert.equal(f.isKeptLast('codex', at('/x/.codex_p', 'p@example.org', 'personal')), true);
  assert.equal(f.isKeptLast('codex', at('/x/.codex', 'p@example.org', 'personal')), true, 'the same login in the default folder');
  assert.equal(f.isKeptLast('codex', at('/x/.codex', 'p@example.org', 'workspace')), false, 'its other workspace is another login');
  assert.equal(f.isKeptLast('codex', at('/x/.codex_p', 'q@example.org', 'personal')), false, 'the folder signed in to someone else');
  assert.equal(f.isKeptLast('antigravity', at('/x/.gemini', 'p@example.org', null)), false, 'another agent');
  // A limit noted under the first login; then the folder is signed in to another workspace.
  const first = at('/x/.codex', 'p@example.org', 'personal');
  f.noteFolderLogin('codex', first);
  state.held = { 'codex:/x/.codex': { agent: 'codex', dir: '/x/.codex', until: Date.now() + 9e7, text: 't', at: Date.now() - 1000 } };
  assert.equal(f.withHeldQuota('codex', first, []).usage.meters.length, 1);
  f.noteFolderLogin('codex', at('/x/.codex', 'p@example.org', null));
  assert.equal(f.withHeldQuota('codex', first, []).usage.meters.length, 1, 'a reading without the workspace changes nothing');
  const second = at('/x/.codex', 'p@example.org', 'workspace');
  f.noteFolderLogin('codex', second);
  assert.equal(f.withHeldQuota('codex', second, []).usage.meters.length, 0);
});

test('idle on paid credits, but someone is at it: text in its box, or output just now — left alone', async () => {
  const accounts = codexAccounts([account('default', codexUsage(100, { credits: true })), account('spare1', codexUsage(0), { spendFirst: true })]);
  const typing = sweepEnv({ entries: [cx('s_1', { lastActivityAt: Date.now() - 600_000 })], stops: {}, byAgent: accounts, boxes: { s_1: { state: { found: true, isEmpty: false }, working: false } } });
  await typing.sweep();
  assert.deepEqual(typing.calls.moves, []);
  const fresh = sweepEnv({ entries: [cx('s_1', { lastActivityAt: Date.now() - 5_000 })], stops: {}, byAgent: accounts });
  await fresh.sweep();
  assert.deepEqual(fresh.calls.moves, []);
  const working = sweepEnv({ entries: [cx('s_1', { lastActivityAt: Date.now() - 600_000 })], stops: {}, byAgent: accounts, working: ['s_1'] });
  await working.sweep();
  assert.deepEqual(working.calls.moves, []);
});

test('idle within its plan: not read again while a recent reading says so, and never moved', async () => {
  const env = sweepEnv({
    entries: [cx('s_1', { lastActivityAt: 0 })], stops: {},
    byAgent: codexAccounts([account('default', codexUsage(30)), account('spare1', codexUsage(0), { spendFirst: true })]),
    cached: { default: { at: Date.now() - 60_000, usage: codexUsage(30) } }
  });
  await env.sweep();
  assert.equal(env.calls.listed, 0);
  assert.deepEqual(env.calls.moves, []);
});

test('the sweep finishes without a failure in every one of these', async () => {
  const env = sweepEnv({
    entries: [cx('s_1', { lastActivityAt: 0 }), cx('s_2')], stops: { s_2: stopAt(1) },
    byAgent: codexAccounts([account('default', codexUsage(100, { resets: 1, credits: true })), account('spare1', codexUsage(100, { resets: 1 }), { spendFirst: true })])
  });
  await env.sweep();
  await env.sweep();
  assert.deepEqual(env.calls.logs.filter((l) => /sweep failed/.test(l)), []);
});

// ---- banked resets, paced (Settings → Agent accounts → Spend banked resets) --

test('paced: a second banked reset is not spent until the gap has passed; the session waits', async () => {
  const accounts = () => codexAccounts([account('default', codexUsage(100, { resets: 1 })), account('other', codexUsage(100, { resets: 1 }))]);
  const env = sweepEnv({ entries: [cx('s_1')], stops: { s_1: stopAt(1) }, byAgent: accounts() });
  env.state.resetGapHours = 36;
  env.state.lastResets = { other: Date.now() - 2 * 3600_000 };
  await env.sweep();
  assert.deepEqual(env.calls.resets, [], 'held: one went two hours ago');
  assert.deepEqual(env.calls.continues, []);
  const [w] = env.waiting();
  assert.match(w.reason, /at most one every 36 hours/);
  assert.ok(w.held > Date.now() + 33 * 3600_000 && w.held <= Date.now() + 34 * 3600_000, 'the hold lifts 36 hours after the last spend');
  assert.equal(w.until, w.held, 'sooner than the weekly reset');
  // The same stop with the gap behind it: spent, as before.
  const later = sweepEnv({ entries: [cx('s_1')], stops: { s_1: stopAt(1) }, byAgent: accounts() });
  later.state.resetGapHours = 36;
  later.state.lastResets = { other: Date.now() - 37 * 3600_000 };
  await later.sweep();
  assert.deepEqual(later.calls.resets, ['default']);
});

// ---- another model when a session's own has no room anywhere ------------------
// Fable has a weekly limit of its own: with it full on every login, the plan's
// week can still run Opus 5.5.

const fableFull = (week) => claudeUsage([row('weekly_all', week), fableRow(100)]);
const onFable = (name, dir = 'a') => live(name, { agentModel: 'claude-fable-5-2', agentHome: { dir } });

test('off unless turned on: a Fable session with no Fable usage anywhere waits', async () => {
  const env = sweepEnv({ entries: [onFable('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', fableFull(60)), account('b', fableFull(20))] });
  await env.sweep();
  assert.deepEqual(env.calls.models, []);
  assert.equal(env.waiting().length, 1);
});

test('on: it goes on with Opus where it is, when its own account has room for that', async () => {
  const env = sweepEnv({ entries: [onFable('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', fableFull(60)), account('b', fableFull(20))] });
  env.state.modelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, [['s_1', 'claude-opus-5-6', null]], 'relaunched in place: nothing to carry over');
  assert.deepEqual(env.calls.moves, []);
  assert.match(env.calls.continues[0][1], /no account has claude-fable-5-2 usage left, so this session now runs on claude-opus-5-6 until one does/);
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.model, a.to]), [['model', 'claude-opus-5-6', 'a']]);
  assert.deepEqual(JSON.parse(JSON.stringify(env.state.bridged.s_1)).from, 'claude-fable-5-2');
  assert.equal(env.state.bridged.s_1.to, 'claude-opus-5-6');
});

test('on: its own account full for everything — Opus on the account with room', async () => {
  const env = sweepEnv({ entries: [onFable('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', fableFull(100)), account('b', fableFull(20))],
    modelResult: { status: 200, body: { ok: true, was: 'fable[1m]' } } });
  env.state.modelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, [['s_1', 'claude-opus-5-6', 'b']]);
  assert.equal(env.state.bridged.s_1.flag, 'fable[1m]', 'the model it had been launched with is kept for the way back');
});

test('on: a newer Opus that a session has answered on is the one used, and is remembered', async () => {
  const env = sweepEnv({ entries: [onFable('s_1'), live('s_2', { agentModel: 'claude-opus-7' })], stops: { s_1: stopAt(1) }, accounts: [account('a', fableFull(60))] });
  env.state.modelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, [['s_1', 'claude-opus-7', null]]);
  assert.equal(env.state.newestOpus.claude, 'claude-opus-7');
});

test('on: Fable usage on another account comes first — an ordinary move, no change of model', async () => {
  const env = sweepEnv({ entries: [onFable('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', fableFull(60)), account('b', claudeUsage([row('weekly_all', 20), fableRow(30)]))] });
  env.state.modelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.deepEqual(env.calls.models, []);
  assert.equal(env.state.bridged, undefined);
});

test('a session already on Opus is never given another model', async () => {
  const env = sweepEnv({ entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', FULL), account('b', FULL)] });
  env.state.modelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, []);
});

test('a relaunch that does not happen is recorded as a try, and nothing is typed', async () => {
  const env = sweepEnv({ entries: [onFable('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', fableFull(60))], modelResult: { status: 409, body: { error: 'mid-turn' } } });
  env.state.modelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.why]), [['failed', 'mid-turn']]);
  assert.deepEqual(env.calls.continues, []);
  assert.equal(env.state.bridged, undefined);
});

test('back on Fable at its next stop, once an account has Fable usage again', async () => {
  // Bridged yesterday; now on Opus, stopped at the 5-hour limit, and `b` has a fresh Fable week.
  const spent5h = claudeUsage([{ kind: 'session', group: 'session', percent: 100, resets_at: LATER, scope: null }, row('weekly_all', 70), fableRow(100)]);
  const env = sweepEnv({ entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', spent5h), account('b', claudeUsage([row('weekly_all', 5), fableRow(0)]))] });
  env.state.modelFallback = true;
  env.state.bridged = { s_1: { from: 'claude-fable-5-2', flag: null, to: 'claude-opus-5-5', at: Date.now() - 86400_000, seen: true } };
  await env.sweep();
  assert.deepEqual(env.calls.models, [['s_1', 'claude-fable-5-2', 'b']], 'moved there, on its own model');
  assert.match(env.calls.continues[0][1], /claude-fable-5-2 has usage left again, so this session is back on it/);
  assert.deepEqual(Object.keys(env.state.bridged), []);
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.back, a.to]), [['model', true, 'b']]);
});

test('still no Fable usage anywhere at its next stop: it stays on Opus and moves as an Opus session does', async () => {
  const env = sweepEnv({ entries: [live('s_1')], stops: { s_1: stopAt(1) }, accounts: [account('a', fableFull(100)), account('b', fableFull(10))] });
  env.state.modelFallback = true;
  env.state.bridged = { s_1: { from: 'claude-fable-5-2', flag: null, to: 'claude-opus-5-5', at: Date.now() - 3600_000, seen: true } };
  await env.sweep();
  assert.deepEqual(env.calls.models, []);
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.ok(env.state.bridged.s_1, 'still to be put back');
});

test('a model changed by hand since is the person’s: hop no longer changes it back', async () => {
  // Bridged to Opus, seen running on it, and now the transcript says Sonnet.
  const env = sweepEnv({ entries: [live('s_1', { agentModel: 'claude-sonnet-5-5' }), live('s_2')], stops: {}, accounts: [account('a', ROOMY)] });
  env.state.bridged = {
    s_1: { from: 'claude-fable-5-2', flag: null, to: 'claude-opus-5-5', at: Date.now() - 3600_000, seen: true },
    s_2: { from: 'claude-fable-5-2', flag: null, to: 'claude-opus-5-5', at: Date.now() - 60_000 }
  };
  await env.sweep();
  assert.deepEqual(Object.keys(env.state.bridged), ['s_2']);
  assert.deepEqual(env.calls.cleared, [['s_1', 'claude-opus-5-5']], 'its recorded launch no longer forces Opus');
  assert.equal(env.state.bridged.s_2.seen, true, 'seen on the new model: from now a change is the person’s');
  // Not yet seen on the new model (no turn since): its transcript still names the old one.
  const fresh = sweepEnv({ entries: [onFable('s_3')], stops: {}, accounts: [account('a', ROOMY)] });
  fresh.state.bridged = { s_3: { from: 'claude-fable-5-2', flag: null, to: 'claude-opus-5-5', at: Date.now() - 60_000 } };
  await fresh.sweep();
  assert.ok(fresh.state.bridged.s_3);
  assert.deepEqual(fresh.calls.cleared, []);
});

// ---- the relaunch on another model (switchSessionModel) ------------------------

function modelEnv({ rec, kind = 'claude', home = 'a', restored = true, busy = false, moveResult = { status: 200, body: { ok: true, restarted: true } } }) {
  const calls = { writes: [], restores: [], moves: [], logs: [] };
  let record = rec ? { ...rec } : null;
  const flags = /const CLAUDE_VALUE_FLAGS = new Set\(\[[\s\S]*?\]\);/.exec(SRC);
  assert.ok(flags, 'hop defines CLAUDE_VALUE_FLAGS');
  const env = run(`const CYAN = ''; ${flags[0]}
    const AGY_ALLOW_ALL = ['--dangerously-skip-permissions'];
    const AGENT_TITLE = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
    const CLAUDE_SESSIONS_DIR = '/s';
    ${fnSource('agyResumeFlags')}
    ${fnSource('rebuildClaudeLaunch')}
    ${fnSource('switchSessionModel')}
    ${fnSource('clearSessionLaunchModel')}; ({ switchSessionModel, clearSessionLaunchModel })`, {
    accountMove: require('../lib/account-move'),
    resolveSessionInternalName: (n) => n,
    sessionAgentKind: () => kind,
    path,
    readClaudeSessionRecord: () => (kind !== 'antigravity' && record ? { ...record } : null),
    writeClaudeSessionRecord: (name, r) => { record = { ...r }; calls.writes.push(r.launchCmd); },
    // An Antigravity session's record is its own file.
    readAgyRecord: () => (kind === 'antigravity' && record ? { ...record } : null),
    agyRecordIsCurrent: () => (kind === 'antigravity' && record ? { ...record } : null),
    writePrivateFile: (file, data) => { assert.equal(file, '/s/s_1.agy'); record = JSON.parse(data); calls.writes.push(record.launchCmd); },
    restoreSavedSessions: async (o) => {
      if (o.dryRun) return { skipped: busy ? [{ reason: 'busy (mid-turn)' }] : [] };
      calls.restores.push(record.launchCmd);
      return restored ? { restored: [o.only[0]] } : { restored: [], skipped: [{ reason: 'already running' }] };
    },
    getSessionDisplayName: (n) => n, getSessionConfig: () => ({}), getEffectiveSessionConfig: () => ({}),
    sessionAgentHome: () => ({ dir: home }),
    switchSessionAgentHome: async (name, dir) => { calls.moves.push([dir, record.launchCmd]); return moveResult; },
    tildePath: (p) => p, log: (m) => calls.logs.push(m)
  });
  return { ...env, calls, record: () => record };
}
const REC = { sessionId: 'abc', launchCmd: 'claude --permission-mode auto --resume abc' };

test('a relaunch on another model: the record carries it before the relaunch, and says what it had', async () => {
  const env = modelEnv({ rec: REC });
  const r = await env.switchSessionModel('s_1', 'claude-opus-5-5');
  assert.deepEqual([r.status, r.body.ok, r.body.was], [200, true, null]);
  assert.deepEqual(env.calls.restores, ['claude --model claude-opus-5-5 --permission-mode auto --resume abc'], 'in place: relaunched from the new record');
  assert.deepEqual(env.calls.moves, []);
  // …and back, with the model it was launched with.
  const back = modelEnv({ rec: { sessionId: 'abc', launchCmd: 'claude --model claude-opus-5-5 --permission-mode auto --resume abc' } });
  assert.equal((await back.switchSessionModel('s_1', 'fable[1m]')).body.was, 'claude-opus-5-5');
  assert.equal(back.record().launchCmd, 'claude --model fable[1m] --permission-mode auto --resume abc');
});

test('a relaunch on another model in another account goes through the move', async () => {
  const env = modelEnv({ rec: REC });
  const r = await env.switchSessionModel('s_1', 'claude-opus-5-5', { homeDir: 'b' });
  assert.equal(r.status, 200);
  assert.deepEqual(env.calls.moves, [['b', 'claude --model claude-opus-5-5 --permission-mode auto --resume abc']]);
  assert.deepEqual(env.calls.restores, [], 'the move relaunches it');
  // Already there: only the model changes.
  const same = modelEnv({ rec: REC, home: 'b' });
  await same.switchSessionModel('s_1', 'claude-opus-5-5', { homeDir: 'b' });
  assert.deepEqual(same.calls.moves, []);
  assert.equal(same.calls.restores.length, 1);
});

test('a relaunch that does not happen leaves the record as it was', async () => {
  const stuck = modelEnv({ rec: REC, restored: false });
  const s = await stuck.switchSessionModel('s_1', 'claude-opus-5-5');
  assert.deepEqual([s.status, s.body.error], [409, 'already running']);
  assert.equal(stuck.record().launchCmd, REC.launchCmd);
  const moved = modelEnv({ rec: REC, moveResult: { status: 409, body: { error: 'no transcript' } } });
  const r = await moved.switchSessionModel('s_1', 'claude-opus-5-5', { homeDir: 'b' });
  assert.deepEqual([r.status, r.body.error], [409, 'no transcript']);
  assert.equal(moved.record().launchCmd, REC.launchCmd);
  // Mid-turn, not Claude, no record, or a launch it cannot read: nothing is written.
  const busy = modelEnv({ rec: REC, busy: true });
  assert.equal((await busy.switchSessionModel('s_1', 'claude-opus-5-5')).status, 409);
  assert.deepEqual(busy.calls.writes, []);
  assert.equal((await modelEnv({ rec: REC, kind: 'codex' }).switchSessionModel('s_1', 'claude-opus-5-5')).status, 409);
  assert.equal((await modelEnv({ rec: null }).switchSessionModel('s_1', 'claude-opus-5-5')).status, 409);
  const odd = modelEnv({ rec: { sessionId: 'abc', launchCmd: 'CLAUDE_CONFIG_DIR=/x claude --resume abc' } });
  assert.equal((await odd.switchSessionModel('s_1', 'claude-opus-5-5')).status, 409);
  assert.deepEqual(odd.calls.writes, []);
});

test('the forced model comes off a recorded launch only when it is the one named', () => {
  const env = modelEnv({ rec: { sessionId: 'abc', launchCmd: 'claude --model claude-opus-5-5 --resume abc' } });
  assert.equal(env.clearSessionLaunchModel('s_1', 'claude-sonnet-5-5'), false);
  assert.equal(env.clearSessionLaunchModel('s_1', 'claude-opus-5-5'), true);
  assert.equal(env.record().launchCmd, 'claude --resume abc');
});

// ---- Antigravity: Opus 5.5, in the same agy, when Gemini has no room anywhere ---
// agy counts its Claude models apart from Gemini. A switch there and back keeps
// the conversation (tried on a scratch one, 2026-11-30).

const SOON = new Date(NOW + 3600_000).toISOString();
const agyUsage = ({ gemini, claude = 0, geminiResets = LATER }) => agentUsage.parseAgyQuota({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
  { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen', buckets: [
    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 1 - gemini / 100, reset_time: geminiResets }] },
  { name: 'Claude and GPT models', description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5', buckets: [
    { id: '3p-weekly', window: 'weekly', remaining_fraction: 1 - claude / 100, reset_time: LATER }] }
] } } });
const onGemini = (name, dir = 'g1', more = {}) => live(name, { agent: 'antigravity', agentModel: 'gemini-4-carbon-high', agentHome: { dir }, ...more });
const agyStop = (minutesAgo) => ({ at: Date.now() - minutesAgo * 60_000, text: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached', screen: true });
const agyEnv = (o) => sweepEnv({ ...o, byAgent: { claude: [], codex: [], antigravity: o.accounts } });

const quotaScreen = [
  '>', '─'.repeat(100),
  'Antigravity CLI  quota limit reached', 'Quota limit reached  (Google AI Ultra)', '',
  '> Add AI credits', '  Purchase top-up credits in your browser',
  '  Switch model', '  Continue with another available model (/model)', '  Not now', '',
  'Keyboard: ↑/↓ Navigate  enter Select  esc Close', '', '  auto · Gemini Neon · xhigh'
].join('\r\n');

const starterScreen = quotaScreen.replace('Google AI Ultra', 'Antigravity Starter Quota')
  .replace('Add AI credits', 'Upgrade your plan')
  .replace('Purchase top-up credits in your browser', 'Higher rate limits and faster quota refreshes')
  .replace('Not now', 'Not now\r\n  Wait until quota resets 9:00 PM');

// With a line about the plan above the first offer (agy 1.6.4, 2026-12-26).
const bestPlanScreen = quotaScreen.replace('(Google AI Ultra)', '(Google AI Ultra)\r\nYou are subscribed to the best Google AI plan.')
  .replace('Not now', 'Not now\r\n  Wait until quota resets 10:21 AM');

const compactQuota = [
  ' ◆ Agent View', '  ● Current conversation', ' ? all keys · alt+[ list', '─'.repeat(80),
  ' ◆ Current conversation', '', quotaScreen.slice(quotaScreen.indexOf('> Add AI credits'))
].join('\r\n');

test('an Antigravity login that answered after its quota notice is in use again', () => {
  const step = (at, extra = {}) => JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(at).toISOString(), ...extra });
  const at = Math.floor(Date.now() / 1000) * 1000 - 3600_000; // the notice
  const dir = '/h/.gemini_b';
  let tail = '', accountAt = 0, reads = 0;
  const state = { actions: [], logins: {}, held: { x: { agent: 'antigravity', dir, until: Date.now() + 86400_000, text: 'Individual quota reached', at } } };
  const f = run(`const UNLISTED_METER_ID = 'notice'; const agyAnsweredAt = new Map(); ${constSource('quotaHolds')}
    ${['heldFromActions', 'noteAgyAnswer', 'withHeldQuota'].map(fnSource).join('\n')}; ({ noteAgyAnswer, withHeldQuota })`, {
    agentUsage, os, agentHomesLib, AGY_DATA_DIR: tmp, loadAccountsState: () => state,
    readAgyRecord: () => ({ sessionId: 'thread-a' }), trajectoryExtract: { antigravityTranscript: () => 'steps' },
    readFileTail: () => { reads++; return tail; }, readClaudeSessionMeta: () => ({ accountAt })
  });
  const entry = { internalName: 's_1', agentHome: { dir } };
  const out = () => f.withHeldQuota('antigravity', { dir, usage: { meters: [] } }, []).held;
  for (const t of ['', step(at - 5000), step(at + 5000, { status: 'ERROR' }), 'not json PLANNER_RESPONSE']) {
    tail = t; f.noteAgyAnswer(entry);
    assert.ok(out(), 'no answer since the notice');
  }
  tail = step(at + 5000); accountAt = at + 9000; f.noteAgyAnswer(entry);
  assert.ok(out(), 'answered on the login it was on before');
  accountAt = 0; f.noteAgyAnswer(entry);
  assert.equal(out(), undefined);
  const n = reads; f.noteAgyAnswer(entry);
  assert.equal(reads, n, 'nothing is read once no notice is held');
  state.held.x.at = at + 60_000; // refused again since
  f.noteAgyAnswer(entry);
  assert.ok(out());
});

test('Antigravity quota picker detection does not depend on the billing offer or highlighted choice', () => {
  for (const screen of [starterScreen, quotaScreen, bestPlanScreen]) {
    assert.equal(agentUsage.agyLimitStop(screen)?.quotaMenu, true);
    for (const choice of ['Switch model', 'Not now']) {
      const moved = screen.replace('> ', '  ').replace('  ' + choice, '> ' + choice);
      assert.equal(agentUsage.agyLimitStop(moved)?.quotaMenu, true);
    }
    assert.equal(agentUsage.agyLimitStop(screen.replace('> ', '  ')), null);
    assert.equal(agentUsage.agyLimitStop(screen.replace('Switch model', 'Other action')), null);
    assert.equal(agentUsage.agyLimitStop(screen.replace('esc Close', 'esc Cancel')), null);
  }
});

test('Antigravity quota menu: only the live picker, with an empty prompt and matching conversation', async (t) => {
  const composerLib = require('../lib/composer');
  if (!composerLib.loadHeadlessTerminal()) return t.skip('xterm-headless unavailable');
  const raw = '\x1b[?25l' + quotaScreen;
  const promptAt = NOW - 90000;
  const step = { type: 'PLANNER_RESPONSE', created_at: new Date(NOW - 30000).toISOString(), status: 'DONE', content: 'Completed.' };
  let data = raw, last = step, sessionId = 'thread-a';
  const read = run(`const agyStopSeen = new Map();
    ${fnSource('stripAnsiForSearch')}; ${fnSource('agySessionLimitStop')}; agySessionLimitStop`, {
    agentUsage, composerLib, path, CLAUDE_SESSIONS_DIR: tmp, AGY_DATA_DIR: tmp,
    readCached: () => JSON.stringify({ sessionId, at: new Date(promptAt).toISOString() }),
    callExternalHayHostApi: async () => ({ data: { data, cols: 100, rows: 16 } }),
    readAgyRecord: () => ({ sessionId: 'thread-a' }), readTurnSessionId: () => 'thread-a', readTurnAt: () => NOW,
    screenSaysWorking: require('../lib/agent-phase').screenSaysWorking,
    trajectoryExtract: { antigravityTranscript: () => 'steps' }, readFileTail: () => JSON.stringify(last) + '\n'
  });
  const shown = await read('s_1');
  assert.ok(shown?.quotaMenu && shown.screen && shown.answered);
  assert.equal((await read('s_1')).at, shown.at);
  data = raw.replace('Not now', 'Not now\r\n  Wait until quota resets 4:10 PM');
  assert.equal((await read('s_1')).at, shown.at, 'the optional reset clock is part of the same picker');
  last = { ...step, created_at: new Date(promptAt - 5000).toISOString() };
  assert.equal((await read('s_1')).answered, false, 'the previous reply does not count');
  last = { type: 'ERROR_MESSAGE' };
  assert.equal((await read('s_1')).answered, false);
  data = '\x1b[?25l' + starterScreen;
  const starter = await read('s_1');
  assert.ok(starter?.quotaMenu && !starter.answered);
  data = '\x1b[?25l' + bestPlanScreen;
  assert.ok((await read('s_1'))?.quotaMenu, 'a line about the plan above the first offer');
  data = '\x1b[?25l' + compactQuota;
  assert.equal((await read('s_1')).agentViewTitle, '◆ Current conversation');
  for (data of [compactQuota, data.replace('Agent View', 'Transcript'), data.replace('Add AI credits', 'Allow'),
    data.replace('  Not now', '> Not now'), data.replace('esc Close', 'esc Cancel'), data + '\r\n> draft']) {
    assert.equal(await read('s_1'), null);
  }
  for (data of [quotaScreen, raw.replace('>', '> draft'), raw.replace('esc Close', 'esc Cancel'), raw.replace('Switch model', 'Other choice'),
    raw + '\r\n\r\n> new input', 'An article about quota limit reached', '> Allow\r\n  Deny\r\n↑/↓ Navigate  enter Select  esc Close']) {
    assert.equal(await read('s_1'), null);
  }
  data = raw;
  sessionId = 'thread-b';
  assert.equal(await read('s_1'), null);
  data = '\x1b[?25l' + compactQuota;
  assert.equal(await read('s_1'), null);
});

test('Antigravity in compact Agent View closes the picker before deciding whether to move', async () => {
  const stop = { ...agentUsage.agyLimitStop(compactQuota), screen: true, at: NOW - 1000, answered: false };
  const env = agyEnv({ entries: [onGemini('s_1')], stops: { s_1: stop }, accounts: [] });
  await env.sweep();
  assert.deepEqual(env.calls.typed, [['s_1', '\x1b']]);
  assert.deepEqual(env.calls.moves, []);
  assert.deepEqual(env.calls.continues, []);
  const notice = "⚠ You've reached your Google AI Ultra quota limit. Resets 4:59 PM.\r\nAdd AI credits:\r\n" +
    'Error ID: 12345678-abcd-4000-8000-123456789abc-1311\r\n─'.padEnd(80, '─') + '\r\n>';
  assert.equal(agentUsage.agyLimitStop(notice)?.errorStep, 1311);
});

test('Antigravity: a replayed error does not block the login a session moved to', async () => {
  let promptAt = NOW - 10000;
  const notice = '⚠ Individual quota reached. Resets in 1h27m24s.\r\nError ID: 12345678-abcd-4000-8000-123456789abc-123\r\n> ';
  let step = { type: 'USER_INPUT', status: 'DONE', step_index: 122 };
  const read = run(`const agyStopSeen = new Map();
    ${fnSource('stripAnsiForSearch')}; ${fnSource('agySessionLimitStop')}; agySessionLimitStop`, {
    agentUsage, AGY_DATA_DIR: tmp,
    callExternalHayHostApi: async () => ({ data: { data: notice } }),
    readClaudeSessionMeta: () => ({ accountAt: NOW - 5000 }), readPromptAt: () => promptAt,
    readAgyRecord: () => ({ sessionId: 'thread-a' }),
    trajectoryExtract: { antigravityTranscript: () => 'steps' },
    readFileTail: () => 'partial line\n' + JSON.stringify(step) + '\n'
  });
  assert.equal(await read('s_1'), null, 'no request since switching accounts');
  promptAt = NOW;
  step.step_index = 124;
  assert.equal(await read('s_1'), null, 'the session has already carried on past this error');
  step.step_index = 122;
  assert.equal((await read('s_1')).errorStep, 123, 'a refusal after the latest prompt still counts');
});

test('Antigravity quota menu: a refusal outweighs apparent room, but a finished reply needs only Escape', async () => {
  const menu = { ...agentUsage.agyLimitStop(starterScreen), at: NOW - 60000, screen: true };
  const setup = (answered, accounts, more = {}) => agyEnv({ entries: [onGemini('s_1')], stops: { s_1: { ...menu, answered } }, accounts, ...more });
  const own = account('g1', agyUsage({ gemini: 3.1 }));
  const other = account('g2', agyUsage({ gemini: 30 }));
  const blocked = setup(false, [own, other]);
  await blocked.sweep();
  assert.deepEqual(blocked.calls.moves, [['s_1', 'g2']]);
  assert.equal(blocked.calls.continues.length, 1);
  assert.deepEqual(blocked.calls.typed, []);
  const done = setup(true, [own, other]);
  await done.sweep();
  assert.deepEqual(done.calls.typed, [['s_1', '\x1b']]);
  assert.deepEqual(done.calls.moves, []);
  assert.deepEqual(done.calls.continues, []);
  const full = setup(true, [account('g1', agyUsage({ gemini: 100 })), other]);
  await full.sweep();
  assert.deepEqual(full.calls.moves, [['s_1', 'g2']]);
  assert.deepEqual(full.calls.continues, []);
  const alone = setup(false, [own]);
  await alone.sweep();
  assert.equal(alone.waiting().length, 1);
  assert.deepEqual(alone.calls.typed, []);
  assert.deepEqual(alone.calls.continues, []);
  const failed = setup(false, [own, other], {
    stops: { s_1: { ...menu, at: NOW - 20 * 60000, answered: false } },
    moveResult: { status: 200, body: { ok: true, restarted: false } }
  });
  await failed.sweep();
  assert.equal(failed.calls.actions[0].kind, 'failed');
  assert.deepEqual(failed.calls.continues, []);
  await failed.sweep();
  assert.equal(failed.calls.moves.length, 1, 'respect the cooldown');
  failed.calls.actions[0].at -= 11 * 60000;
  await failed.sweep();
  assert.equal(failed.calls.moves.length, 2, 'a failed switch does not suppress the picker forever');
  for (const opts of [{ autoSwitch: false }, { working: ['s_1'] }]) {
    const skip = setup(true, [own, other], opts);
    await skip.sweep();
    assert.deepEqual(skip.calls.typed, []);
    assert.deepEqual(skip.calls.moves, []);
  }
});

test('Antigravity quota menu: never press Escape if the screen or turn changed while attaching', async () => {
  const stop = { quotaMenu: true, answered: true, at: NOW };
  const keys = [], closed = [];
  let live;
  const close = run(`${fnSource('closeAgyQuota')}; closeAgyQuota`, {
    attachTerminalApiClient: async () => ({ id: 'client', adapter: {} }),
    closeTerminalApiEntry: (id) => closed.push(id),
    agySessionLimitStop: async () => live,
    sendTerminalInput: async (_, key) => keys.push(key)
  });
  for (live of [null, { ...stop, at: NOW + 1 }, { ...stop, answered: false }, { ...stop, agentViewTitle: '◆ Other' }]) {
    assert.equal(await close('s_1', 'test', stop), false);
  }
  assert.deepEqual(keys, []);
  assert.equal(closed.length, 4);
});

test('Antigravity, off unless turned on: a Gemini session with no Gemini usage on any login waits — the Claude Code setting is not it', async () => {
  const env = agyEnv({ entries: [onGemini('s_1')], stops: { s_1: agyStop(1) }, accounts: [account('g1', agyUsage({ gemini: 100 })), account('g2', agyUsage({ gemini: 100 }))] });
  env.state.modelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, []);
  assert.equal(env.waiting().length, 1);
});

test('Antigravity, on: the same conversation goes on with Opus 5.5 on its own login, when that has room for it', async () => {
  const env = agyEnv({ entries: [onGemini('s_1')], stops: { s_1: agyStop(1) }, accounts: [account('g1', agyUsage({ gemini: 100, claude: 40 })), account('g2', agyUsage({ gemini: 100, claude: 0 }))] });
  env.state.agyModelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, [['s_1', 'claude-opus-5-5-high', null]], 'in place: its own login first');
  assert.deepEqual(env.calls.moves, []);
  assert.match(env.calls.continues[0][1], /no account has Gemini usage left, so this session now runs on claude-opus-5-5-high until one does/);
  const b = JSON.parse(JSON.stringify(env.state.bridged.s_1));
  assert.deepEqual([b.agent, b.from, b.flag, b.to], ['antigravity', 'gemini-4-carbon-high', null, 'claude-opus-5-5-high']);
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.agent, a.model, a.to]), [['model', 'antigravity', 'claude-opus-5-5-high', 'g1']]);
});

test('Antigravity, on: its own login has no room for Opus either — the login with the most room, same conversation', async () => {
  const env = agyEnv({ entries: [onGemini('s_1')], stops: { s_1: agyStop(1) },
    accounts: [account('g1', agyUsage({ gemini: 100, claude: 100 })), account('g2', agyUsage({ gemini: 100, claude: 60 })), account('g3', agyUsage({ gemini: 100, claude: 5 }))] });
  env.state.agyModelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, [['s_1', 'claude-opus-5-5-high', 'g3']]);
});

test('Antigravity, on: Gemini usage on another login comes first — an ordinary move, still on Gemini', async () => {
  const env = agyEnv({ entries: [onGemini('s_1')], stops: { s_1: agyStop(1) }, accounts: [account('g1', agyUsage({ gemini: 100 })), account('g2', agyUsage({ gemini: 65 }))] });
  env.state.agyModelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'g2']]);
  assert.deepEqual(env.calls.models, []);
});

test('Antigravity, on: a Gemini limit that resets within two hours is waited for', async () => {
  const env = agyEnv({ entries: [onGemini('s_1')], stops: { s_1: agyStop(1) }, accounts: [account('g1', agyUsage({ gemini: 100 })), account('g2', agyUsage({ gemini: 100, geminiResets: SOON }))] });
  env.state.agyModelFallback = true;
  await env.sweep();
  assert.deepEqual(env.calls.models, []);
  assert.equal(env.waiting().length, 1);
});

test('Antigravity: back on Gemini at its next stop once a login has Gemini usage — the model flag comes off, or the one it had goes back on', async () => {
  // On Opus since yesterday, stopped at the Claude limit; g2's Gemini week has reset.
  const accounts = () => [account('g1', agyUsage({ gemini: 100, claude: 100 })), account('g2', agyUsage({ gemini: 0, claude: 100 }))];
  const env = agyEnv({ entries: [onGemini('s_1', 'g1', { agentModel: 'claude-opus-5-5-high' })], stops: { s_1: agyStop(1) }, accounts: accounts() });
  env.state.agyModelFallback = true;
  env.state.bridged = { s_1: { agent: 'antigravity', from: 'gemini-4-carbon-high', flag: null, to: 'claude-opus-5-5-high', at: Date.now() - 86400_000, seen: true } };
  await env.sweep();
  assert.deepEqual(env.calls.models, [['s_1', null, 'g2']], 'no model named: its folder\'s own, whatever that is by then');
  assert.match(env.calls.continues[0][1], /Gemini has usage left again, so this session is back on it/);
  assert.deepEqual(Object.keys(env.state.bridged), []);
  assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.back, a.model, a.to]), [['model', true, 'gemini-4-carbon-high', 'g2']]);
  // Launched with a model named: that one again.
  const named = agyEnv({ entries: [onGemini('s_1', 'g1', { agentModel: 'claude-opus-5-5-high' })], stops: { s_1: agyStop(1) }, accounts: accounts() });
  named.state.bridged = { s_1: { agent: 'antigravity', from: 'gemini-4-neon-high', flag: 'gemini-4-neon-high', to: 'claude-opus-5-5-high', at: Date.now() - 86400_000, seen: true } };
  await named.sweep();
  assert.deepEqual(named.calls.models, [['s_1', 'gemini-4-neon-high', 'g2']]);
});

test('Antigravity: a turn on Opus that ended in an error is not tried again — it waits as it is, and goes back on Gemini when that has room', async () => {
  const entry = () => onGemini('s_1', 'g1', { agentModel: 'claude-opus-5-5-high' });
  const bridged = () => ({ s_1: { agent: 'antigravity', from: 'gemini-4-carbon-high', flag: null, to: 'claude-opus-5-5-high', at: Date.now() - 3600_000, seen: true } });
  const errors = { s_1: { at: Date.now() - 20 * 60_000, text: 'API error (attempt 1): INVALID_ARGUMENT (code 400): prompt is too long', error: true } };
  // Gemini still full everywhere, Opus with room: nothing is typed, nothing relaunched.
  const env = agyEnv({ entries: [entry()], stops: {}, errors, accounts: [account('g1', agyUsage({ gemini: 100, claude: 10 })), account('g2', agyUsage({ gemini: 100 }))] });
  env.state.agyModelFallback = true;
  env.state.bridged = bridged();
  await env.sweep();
  await env.sweep();
  assert.deepEqual([env.calls.models, env.calls.moves, env.calls.continues], [[], [], []]);
  assert.match(env.waiting()[0].reason, /could not go on with claude-opus-5-5-high \(API error .*prompt is too long\); waiting for Gemini/);
  assert.equal(env.calls.logs.filter((l) => /ended in an error/.test(l)).length, 1, 'said once');
  assert.ok(env.state.bridged.s_1);
  // Gemini has room on its own login again: back on it, and told to continue.
  const back = agyEnv({ entries: [entry()], stops: {}, errors, accounts: [account('g1', agyUsage({ gemini: 0, claude: 10 })), account('g2', agyUsage({ gemini: 100 }))] });
  back.state.agyModelFallback = true;
  back.state.bridged = bridged();
  await back.sweep();
  assert.deepEqual(back.calls.models, [['s_1', null, null]]);
  assert.match(back.calls.continues[0][1], /Gemini has usage left again/);
  assert.deepEqual(Object.keys(back.state.bridged), []);
});

test('the end of an Antigravity step log: an error agy gave up on, but not a lost connection or a quota notice', () => {
  const step = (o) => JSON.stringify({ step_index: 7, source: 'SYSTEM', status: 'DONE', created_at: '2026-12-01T06:00:00Z', ...o });
  const tail = (...rows) => rows.join('\n') + '\n';
  const said = step({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'done' });
  const err = (error) => step({ type: 'ERROR_MESSAGE', error });
  assert.deepEqual(agentUsage.agyErrorStop(tail(said, err('API error (attempt 1): INVALID_ARGUMENT (code 400): prompt is too long'))),
    { at: Date.parse('2026-12-01T06:00:00Z'), text: 'API error (attempt 1): INVALID_ARGUMENT (code 400): prompt is too long' });
  assert.equal(agentUsage.agyErrorStop(tail(err('API error (attempt 1): UNAVAILABLE'), said)), null, 'it carried on after the error');
  assert.equal(agentUsage.agyErrorStop(tail(said, err('API error (attempt 8): request failed: Post "https://x": dial tcp: lookup x: no such host'))), null);
  assert.equal(agentUsage.agyErrorStop(tail(said, err('API error (attempt 3): request failed: stream idle timeout (5m0s): context deadline exceeded'))), null);
  assert.equal(agentUsage.agyErrorStop(tail(said, err('RESOURCE_EXHAUSTED (code 429): Individual quota reached'))), null);
  assert.equal(agentUsage.agyErrorStop(''), null);
  assert.equal(agentUsage.agyErrorStop('{"type":"ERROR_MESSAGE","error":"cut off mid-li'), null);
});

const AGY_REC = { sessionId: 'c0ffee00-1111', launchCmd: 'agy --gemini_dir /h/.gemini_b --conversation c0ffee00-1111 --dangerously-skip-permissions' };

test('an Antigravity relaunch on another model: its own record carries the flag, and a model of null takes it off', async () => {
  const env = modelEnv({ rec: AGY_REC, kind: 'antigravity' });
  const r = await env.switchSessionModel('s_1', 'claude-opus-5-5-high');
  assert.deepEqual([r.status, r.body.ok, r.body.was], [200, true, null]);
  assert.deepEqual(env.calls.restores, ['agy --gemini_dir /h/.gemini_b --conversation c0ffee00-1111 --dangerously-skip-permissions --model claude-opus-5-5-high']);
  const back = await env.switchSessionModel('s_1', null);
  assert.deepEqual([back.status, back.body.was], [200, 'claude-opus-5-5-high']);
  assert.equal(env.record().launchCmd, AGY_REC.launchCmd, 'as it was: the folder\'s own model');
  // In another login: through the move, with the model already on the record.
  const moved = modelEnv({ rec: AGY_REC, kind: 'antigravity' });
  await moved.switchSessionModel('s_1', 'claude-opus-5-5-high', { homeDir: 'b' });
  assert.deepEqual(moved.calls.moves, [['b', AGY_REC.launchCmd + ' --model claude-opus-5-5-high']]);
  // Not relaunched: as it was. A Claude Code session is never left with no model named.
  const stuck = modelEnv({ rec: AGY_REC, kind: 'antigravity', restored: false });
  assert.equal((await stuck.switchSessionModel('s_1', 'claude-opus-5-5-high')).status, 409);
  assert.equal(stuck.record().launchCmd, AGY_REC.launchCmd);
  assert.equal((await modelEnv({ rec: REC }).switchSessionModel('s_1', null)).status, 409);
});

test('the forced model comes off an Antigravity record too, only when it is the one named', () => {
  const env = modelEnv({ rec: { ...AGY_REC, launchCmd: AGY_REC.launchCmd + ' --model claude-opus-5-5-high' }, kind: 'antigravity' });
  assert.equal(env.clearSessionLaunchModel('s_1', 'gemini-4-neon-high'), false);
  assert.equal(env.clearSessionLaunchModel('s_1', 'claude-opus-5-5-high'), true);
  assert.equal(env.record().launchCmd, AGY_REC.launchCmd);
});

// ---- an Antigravity session's model, changed where it runs ---------------------
// agy takes `/model <id>` at its prompt, mid-turn too, and saves it as the
// login's default: hop types it itself, as its own message, for a Gemini model.

function liveModelEnv({ entries, screens = {}, records = {}, bridged = {}, pending = [] }) {
  const calls = { queued: [], tried: [], writes: [], logs: [] };
  const store = { items: [...pending] };
  const re = /^const AGY_LIVE_MODEL_RE = .*$/m.exec(SRC);
  assert.ok(re, 'hop defines AGY_LIVE_MODEL_RE');
  const env = run(`const CYAN = ''; const CLAUDE_SESSIONS_DIR = '/s'; ${re[0]}
    ${fnSource('queueAgyModel')}
    ${fnSource('switchAgySessionsModel')}; ({ switchAgySessionsModel })`, {
    path, agentUsage, checkbacks: require('../lib/checkbacks'), accountMove: require('../lib/account-move'),
    listAllSessionEntriesRuntimeFirst: async () => ({ entries }),
    loadAccountsState: () => ({ bridged }),
    readRoomComposer: async (name) => (screens[name] === null ? null : { screen: ['> ', `? for shortcuts      auto · ${screens[name] || 'Gemini 4 Carbon · high'}`] }),
    loadCheckbacks: () => store, saveCheckbacks: () => {},
    readAgyRecord: (name) => records[name] || null,
    writePrivateFile: (file, data) => calls.writes.push([file, JSON.parse(data).launchCmd]),
    attemptQueuedNow: async (cb) => { calls.tried.push(cb.session); },
    log: (m) => calls.logs.push(m)
  });
  return { ...env, calls, store };
}
const agyLive = (name, more = {}) => live(name, { agent: 'antigravity', agentModel: 'gemini-4-carbon-high', ...more });

test('every running Antigravity session is asked to change model, as hop\'s own message, typed into a turn too', async () => {
  const env = liveModelEnv({
    entries: [agyLive('s_1'), agyLive('s_2'), agyLive('s_3'), agyLive('s_4'), live('s_claude'), agyLive('s_down', { live: false })],
    screens: { s_2: 'Gemini 4 Neon · high', s_4: null },
    bridged: { s_3: { agent: 'antigravity', from: 'gemini-4-carbon-high', to: 'claude-opus-5-5-high', at: 1 } }
  });
  const r = await env.switchAgySessionsModel('gemini-4-neon-high');
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(r.body.switched)), ['s_1', 's_4'], 's_4: its screen could not be read, so it is asked all the same');
  assert.deepEqual(JSON.parse(JSON.stringify(r.body.skipped)), [{ name: 's_2', why: 'already on it' }, { name: 's_3', why: 'on claude-opus-5-5-high until its own model has room' }]);
  const cb = env.store.items[0];
  assert.deepEqual([cb.session, cb.message, cb.from, cb.createdBy, cb.force, cb.queued], ['s_1', '/model gemini-4-neon-high', 'hop', 'system', true, true]);
  assert.equal(require('../lib/messages').typedText(cb), '/model gemini-4-neon-high', 'nothing before the slash: agy must read it as its own command');
  assert.deepEqual(env.calls.tried, ['s_1', 's_4']);
  // Asked again before it was typed: not twice.
  const again = await env.switchAgySessionsModel('gemini-4-neon-high');
  assert.deepEqual(JSON.parse(JSON.stringify(again.body.switched)), []);
  assert.equal(env.store.items.length, 2);
});

test('a session set to the model but still calling another one is not reported as on it', async () => {
  const neon = { screens: { s_1: 'Gemini Neon · xhigh' }, entries: [agyLive('s_1')] };
  const why = async (record) => {
    const env = liveModelEnv({ ...neon, records: record ? { s_1: record } : {} });
    const r = await env.switchAgySessionsModel('gemini-4-neon-xhigh');
    assert.deepEqual([r.body.switched.length, env.store.items.length], [0, 0], 'the setting is right: nothing is typed again');
    return r.body.skipped[0].why;
  };
  assert.match(await why({ ...AGY_REC, model: 'gemini-4-carbon-high' }), /its last turn ran on gemini-4-carbon-high/);
  for (const rec of [{ ...AGY_REC, model: 'gemini-4-neon-xhigh' }, { ...AGY_REC, model: 'auto' }, AGY_REC, null]) assert.equal(await why(rec), 'already on it');
});

test('only a Gemini model: `/model` saves what it is given as the login\'s default', async () => {
  const env = liveModelEnv({ entries: [agyLive('s_1')] });
  for (const bad of ['claude-opus-5-5-high', 'gemini-pro-orchestrator', 'gemini-4-neon-high; rm -rf x', '', 'Gemini 4 Neon (High)']) {
    assert.equal((await env.switchAgySessionsModel(bad)).status, 400, bad);
  }
  assert.equal(env.store.items.length, 0);
  // A name without its version is typed as agy's id; Helium's id has none.
  assert.equal((await env.switchAgySessionsModel('gemini-neon-xhigh')).body.model, 'gemini-4-neon-xhigh');
  assert.equal((await env.switchAgySessionsModel('gemini-helium-xhigh')).body.model, 'gemini-helium-xhigh');
  assert.deepEqual(env.store.items.map((c) => c.message), ['/model gemini-4-neon-xhigh', '/model gemini-helium-xhigh']);
});

test('one session by name; a session launched with a model named has its record follow', async () => {
  const env = liveModelEnv({
    entries: [agyLive('s_1'), agyLive('s_2')],
    records: { s_2: { sessionId: 'abc', launchCmd: 'agy --conversation abc --dangerously-skip-permissions --model gemini-4-hydrogen-low' } }
  });
  const r = await env.switchAgySessionsModel('gemini-4-neon-high', { only: 's_2' });
  assert.deepEqual(JSON.parse(JSON.stringify(r.body.switched)), ['s_2']);
  assert.deepEqual(env.calls.writes, [['/s/s_2.agy', 'agy --conversation abc --dangerously-skip-permissions --model gemini-4-neon-high']]);
});

// ---- back on Gemini where it runs, without waiting for a stop -------------------

const onOpusForGemini = (flag = null) => ({ s_1: { agent: 'antigravity', from: 'gemini-4-carbon-high', flag, to: 'claude-opus-5-5-high', at: Date.now() - 3600_000, seen: true } });
const opusEntry = (dir = 'g1') => onGemini('s_1', dir, { agentModel: 'claude-opus-5-5-high' });

test('Antigravity: its own login has Gemini usage again — `/model` typed where it runs, working or idle, nothing relaunched and nothing else said', async () => {
  for (const working of [[], ['s_1']]) {
    const env = agyEnv({ entries: [opusEntry()], stops: {}, working, agyDefaults: { g1: 'gemini-4-neon-high' },
      accounts: [account('g1', agyUsage({ gemini: 20, claude: 30 })), account('g2', agyUsage({ gemini: 100 }))] });
    env.state.agyModelFallback = true;
    env.state.bridged = onOpusForGemini();
    await env.sweep();
    assert.deepEqual(env.calls.typed, [['s_1', '/model gemini-4-neon-high']], "the login's default by now, not the model it left");
    assert.deepEqual([env.calls.models, env.calls.moves, env.calls.continues], [[], [], []]);
    assert.deepEqual(env.calls.cleared, [['s_1', 'claude-opus-5-5-high']], 'a later relaunch no longer brings Opus back');
    assert.deepEqual(Object.keys(env.state.bridged), []);
    assert.deepEqual(env.calls.actions.map((a) => [a.kind, a.back, a.model, a.from, a.to]), [['model', true, 'gemini-4-neon-high', 'g1', 'g1']]);
    await env.sweep();
    assert.equal(env.calls.typed.length, 1);
  }
});

test('Antigravity: stopped on Opus when Gemini comes back on its own login — `/model`, then told to continue', async () => {
  const env = agyEnv({ entries: [opusEntry()], stops: { s_1: agyStop(1) }, agyDefaults: { g1: 'gemini-4-neon-high' },
    accounts: [account('g1', agyUsage({ gemini: 0, claude: 100 }))] });
  env.state.agyModelFallback = true;
  env.state.bridged = onOpusForGemini();
  await env.sweep();
  assert.deepEqual(env.calls.typed, [['s_1', '/model gemini-4-neon-high']]);
  assert.equal(env.calls.continues.length, 1);
  assert.match(env.calls.continues[0][1], /Gemini has usage left again, so this session is back on it/);
  assert.deepEqual(env.calls.models, [], 'not relaunched');
});

test('Antigravity: left on Opus while its own login has no Gemini room, its reading is from before it went over, or it was launched with a model named', async () => {
  const cases = [
    { accounts: [account('g1', agyUsage({ gemini: 100 })), account('g2', agyUsage({ gemini: 0 }))], why: 'room only on another login: a move, at its next stop' },
    { accounts: [account('g1', agyUsage({ gemini: 95 }))], why: 'a few points from full is no room' },
    { accounts: [account('g1', agyUsage({ gemini: 20 }), { usageAt: Date.now() - 2 * 3600_000 })], why: 'read before it went over' },
    { accounts: [account('g1', agyUsage({ gemini: 20 }))], flag: 'gemini-4-carbon-high', why: 'launched with a model named' },
    { accounts: [account('g1', agyUsage({ gemini: 20 }))], defaults: { g1: 'claude-opus-5-5-high' }, why: "the login's default is not a Gemini model" }
  ];
  for (const c of cases) {
    const env = agyEnv({ entries: [opusEntry()], stops: {}, agyDefaults: c.defaults || { g1: 'gemini-4-neon-high' }, accounts: c.accounts });
    env.state.agyModelFallback = true;
    env.state.bridged = onOpusForGemini(c.flag || null);
    await env.sweep();
    assert.deepEqual(env.calls.typed, [], c.why);
    assert.ok(env.state.bridged.s_1, c.why);
  }
});

test('a session whose login signed out under it moves to a login with room, and is told to continue', async () => {
  const out = { at: Date.now() - 60_000, text: 'Login expired · Please run /login' };
  const a = account('a', ROOMY, { login: { loggedIn: false } });
  const env = sweepEnv({ entries: [live('s_1')], stops: {}, signedOut: { s_1: out }, accounts: [a, account('b', ROOMY)] });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.match(env.calls.continues[0][1], /after its login was signed out/);
});

test('signed out with no other login that has room: it waits, and the page says to sign in again', async () => {
  const out = { at: Date.now() - 60_000, text: 'Login expired · Please run /login' };
  const env = sweepEnv({ entries: [live('s_1')], stops: {}, signedOut: { s_1: out }, accounts: [account('a', ROOMY, { login: { loggedIn: false } }), account('b', FULL)] });
  await env.sweep();
  assert.deepEqual(env.calls.moves, []);
  assert.match(env.waiting()[0].reason, /signed out — sign it in again/);
});

// A login's folder can still read as signed in while the service refuses it:
// restarted in place, such a session met the same refusal over and over.
test('refused by a login that still reads as signed in: it moves all the same', async () => {
  const out = { at: Date.now() - 60_000, text: 'Login expired · Please run /login' };
  const env = sweepEnv({ entries: [live('s_1')], stops: {}, signedOut: { s_1: out }, accounts: [account('a', ROOMY), account('b', ROOMY)] });
  await env.sweep();
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.equal(env.calls.continues.length, 1);
});

test('refused, reads as signed in, and no other login has room: told to continue where it is', async () => {
  const out = { at: Date.now() - 60_000, text: 'Login expired · Please run /login' };
  const env = sweepEnv({ entries: [live('s_1')], stops: {}, signedOut: { s_1: out }, accounts: [account('a', ROOMY), account('b', FULL)] });
  await env.sweep();
  assert.deepEqual(env.calls.moves, []);
  assert.equal(env.calls.continues.length, 1);
});

test('a stopped Codex with a draft in its box moves once the draft has sat still, and gets it back', async () => {
  const draft = (text, more = {}) => ({ state: { found: true, isEmpty: false }, working: false, full: { found: true, text, ...more } });
  const setup = (box, more = {}) => sweepEnv({ entries: [{ ...live('s_1'), agent: 'codex', agentHome: { dir: 'a' } }], stops: { s_1: stopAt(5) }, byAgent: { codex: [account('a', FULL), account('b', ROOMY)] }, boxes: { s_1: box }, ...more });
  const env = setup(draft('do we have'));
  await env.sweep();
  assert.deepEqual(env.calls.moves, [], 'someone may be typing it');
  assert.equal(env.waiting()[0].reason, 'waiting for Codex to be idle at an empty prompt');
  env.stillFor(61_000);
  await env.sweep();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(env.calls.moves, [['s_1', 'b']]);
  assert.equal(env.calls.continues.length, 1);
  assert.deepEqual(env.calls.drafts, ['aside do we have', 'unlock', 'back do we have']);
  // Not moved: the draft still comes back.
  const failed = setup(draft('x y'), { moveResult: { status: 500, body: { error: 'no' } } });
  await failed.sweep(); failed.stillFor(61_000); await failed.sweep();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(failed.calls.drafts, ['aside x y', 'unlock', 'back x y']);
  // A pasted block, a long draft or one hop cannot take out stays, and so does the session.
  for (const env2 of [setup(draft('a', { collapsed: true })), setup(draft('a', { scrolled: true })), setup(draft('a'), { asideFails: true })]) {
    await env2.sweep(); env2.stillFor(61_000); await env2.sweep();
    assert.deepEqual(env2.calls.moves, []);
    assert.equal(env2.waiting().length, 1);
  }
  // With no room anywhere the draft is not touched.
  const none = sweepEnv({ entries: [{ ...live('s_1'), agent: 'codex', agentHome: { dir: 'a' } }], stops: { s_1: stopAt(5) }, byAgent: { codex: [account('a', FULL)] }, boxes: { s_1: draft('a') } });
  await none.sweep(); none.stillFor(61_000); await none.sweep();
  assert.deepEqual(none.calls.drafts, []);
});
