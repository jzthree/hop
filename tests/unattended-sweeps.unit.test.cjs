'use strict';
// Two ways a session sat held with nobody to notice (2026-11-28/29), and the
// sweeps that now see them:
//  - Claude Code's usage-limit question up with no message due. A background
//    helper met the limit after the turn had ended, so the conversation held
//    no limit notice, hop queued no "continue", and nothing came to answer
//    the question: ten hours, through two resets.
//  - a Codex goal run, whose next turn starts the second the last one ends:
//    "when it is free" never came, and 17 messages waited behind it.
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
  for (let i = SRC.indexOf('{', m.index); i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) return SRC.slice(m.index, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
function constSource(name) {
  const m = new RegExp(`^const ${name} = .*;$`, 'm').exec(SRC);
  assert.ok(m, `hop defines ${name}`);
  return m[0];
}

// ---- the question sweep -----------------------------------------------------
const LIMIT_SCREEN = "  You've hit your 5-hour limit\n  What do you want to do?\n  ❯ 1. Stop and wait for limit to reset\n    2. Wait here\n    3. Switch to usage credits\n  Enter to confirm · Esc to cancel";
function questionSweep({ sessions, screens, kinds, standing, firstRun = {}, flags = {}, metas = {}, boxes = {} }) {
  const clock = { now: 1_000_000 };
  const answered = [], typed = [], read = [], stepped = [], flagged = [];
  const sweep = vm.runInNewContext(`let shuttingDown = false; let resumeSweepBusy = false; const YELLOW = '', CYAN = '';
    const RESUME_PROMPT_RE = /Resume from summary/;
    ${constSource('STANDING_SCREEN_RE')} ${constSource('CLAUDE_LIMIT_SCREEN_RE')} ${constSource('CLAUDE_ACCOUNT_COPY_RE')} ${constSource('AGY_WELCOME_RE')}
    ${constSource('CLAUDE_SAFEGUARD_SCREEN_RE')} ${constSource('CLAUDE_FIRST_RUN_SCREEN_RE')}
    const standingSeen = new Map(), settling = new Map();
    ${fnSource('sweepStuckResumePrompts')}; sweepStuckResumePrompts`, {
    Promise, Map, String,
    Date: { now: () => clock.now },
    log: () => {},
    getResumeMode: () => 'full',
    resumeChoiceKey: () => '2',
    listAllSessionEntriesRuntimeFirst: async () => ({ entries: sessions.map((n) => ({ internalName: n, displayName: n, live: true })) }),
    getRoomGridPreviewShared: async (n) => ({ text: screens[n] || '' }),
    sessionAgentKind: (n) => kinds[n],
    agyFirstRun: require('../lib/agy-firstrun'),
    readRoomComposer: async (n, agent) => { read.push(`${n}:${agent}`); return { standing: standing[n] ? { kind: 'limit' } : null, ...(firstRun[n] || {}), ...(boxes[n] || {}) }; },
    claudeFlagStop: (n) => flags[n] || null,
    readClaudeSessionMeta: (n) => metas[n] || null,
    handleSafeguardFlag: async (n, name, flag) => { flagged.push(n); metas[n] = { ...metas[n], flagHandledAt: flag.at }; },
    stepPastClaudeFirstRun: async (n) => { stepped.push(n); delete firstRun[n]; },
    stepPastAgyFirstRun: async (n) => { stepped.push(n); delete firstRun[n]; return { welcome: 0, terms: true, keys: 4 }; },
    answerStanding: async (n, d, agent) => { answered.push(`${n}:${agent}`); standing[n] = false; return { ok: false, answered: true }; },
    attachTerminalApiClient: async (n) => ({ id: n }),
    sendTerminalInput: (e, text) => typed.push(`${e.id}:${JSON.stringify(text)}`),
    closeTerminalApiEntry: () => {},
    getSessionDisplayName: (n) => n
  });
  return { sweep, clock, answered, typed, read, stepped, flagged };
}

test("Claude Code's usage-limit question with nothing queued is answered after a minute", async () => {
  const standing = { s_held: true };
  const t = questionSweep({ sessions: ['s_held', 's_fine'], screens: { s_held: LIMIT_SCREEN, s_fine: '❯ \n  ⏵⏵ auto mode on' }, kinds: { s_held: 'claude', s_fine: 'claude' }, standing });
  await t.sweep();
  assert.deepEqual(t.answered, [], 'its person gets a minute to answer it themselves');
  t.clock.now += 30_000; await t.sweep();
  assert.deepEqual(t.answered, []);
  t.clock.now += 30_000; await t.sweep();
  assert.deepEqual(t.answered, ['s_held:claude']);
  assert.deepEqual(t.read.filter((r) => r.startsWith('s_fine')), [], 'a screen without the words gets no careful read');
  // Gone now: nothing more, and a later one starts its own minute.
  t.clock.now += 30_000; await t.sweep();
  assert.deepEqual(t.answered, ['s_held:claude']);
  standing.s_held = true;
  t.clock.now += 30_000; await t.sweep();
  assert.deepEqual(t.answered, ['s_held:claude'], 'seen again: a new minute');
  t.clock.now += 60_000; await t.sweep();
  assert.deepEqual(t.answered, ['s_held:claude', 's_held:claude']);
  assert.deepEqual(t.typed, [], 'no key but the standard answer');
});

test('a conversation that only speaks of the question gets no key, and its resume prompt is still answered', async () => {
  const talk = `⏺ hop picks "1. Stop and wait for limit to reset" there.\n❯ \n  ⏵⏵ auto mode on`;
  const t = questionSweep({
    sessions: ['s_talk', 's_resume', 's_codex'],
    screens: { s_talk: talk, s_resume: `${talk}\n ❯ 1. Resume from summary\n   2. Resume full session as-is`, s_codex: 'Stop and wait for limit to reset' },
    kinds: { s_talk: 'claude', s_resume: 'claude', s_codex: 'codex' },
    standing: {}
  });
  await t.sweep();
  t.clock.now += 120_000; await t.sweep();
  assert.deepEqual(t.answered, []);
  assert.deepEqual(t.typed, ['s_resume:"2\\r"', 's_resume:"2\\r"'], 'the resume prompt, as before');
  assert.deepEqual(t.read.filter((r) => r.startsWith('s_codex')), [], "Claude's words on a Codex screen are nothing");
});

test("a Codex question still gets its minute and its answer; Claude's words do not hide it", async () => {
  const standing = { s_cx: true };
  const t = questionSweep({ sessions: ['s_cx'], screens: { s_cx: 'Resume paused goal?\n› 1. Resume goal\n  2. Leave paused' }, kinds: { s_cx: 'codex' }, standing });
  await t.sweep();
  assert.deepEqual(t.answered, []);
  t.clock.now += 60_000; await t.sweep();
  assert.deepEqual(t.answered, ['s_cx:codex']);
});

test("a safeguard flag above an empty box is handled once, when the agent has been idle a minute", async () => {
  const words = "API Error: Opus 5.5's safeguards flagged this session\n❯ ";
  const EMPTY = { state: { found: true, isEmpty: true } };
  const q = questionSweep({
    sessions: ['s_flag', 's_typed', 's_talks'],
    screens: { s_flag: words, s_typed: words, s_talks: words },
    kinds: { s_flag: 'claude', s_typed: 'claude', s_talks: 'claude' }, standing: {},
    flags: { s_flag: { at: 1_000_000 }, s_typed: { at: 1_000_000 } },   // (s_talks only speaks of it)
    boxes: { s_flag: EMPTY, s_typed: { state: { found: true, isEmpty: false } } }
  });
  await q.sweep();
  assert.deepEqual(q.flagged, []);
  q.clock.now += 60_000; await q.sweep();
  assert.deepEqual(q.flagged, ['s_flag'], 'not over something its person has typed');
  q.clock.now += 60_000; await q.sweep();
  assert.deepEqual(q.flagged, ['s_flag']);
});

test("Claude's first-run screens, and the account question in a session hop just moved, are stepped past after a minute", async () => {
  const COPY = 'This session belongs to another account';
  const q = questionSweep({
    sessions: ['c_theme', 'c_moved', 'c_own'],
    screens: { c_theme: 'Choose the text style that looks best with your terminal', c_moved: COPY, c_own: COPY },
    kinds: { c_theme: 'claude', c_moved: 'claude', c_own: 'claude' }, standing: {},
    metas: { c_moved: { accountAt: 999_000 }, c_own: { accountAt: -48 * 3600_000 } },
    firstRun: { c_theme: { claudeFirstRun: { kind: 'theme' } }, c_moved: { claudeFirstRun: { kind: 'other-account' } }, c_own: { claudeFirstRun: { kind: 'other-account' } } }
  });
  await q.sweep();
  assert.deepEqual(q.stepped, []);
  q.clock.now += 60_000; await q.sweep();
  assert.deepEqual(q.stepped, ['c_theme', 'c_moved'], "one its person moved is theirs to answer");
});

// ---- the message sweep ------------------------------------------------------
test("Antigravity's first run with nothing queued: its person's for a minute, then hop's; other agents' screens never", async () => {
  const TERMS = 'Terms of Service & Data Use\n  > [x] Yes, I agree to help improve Antigravity CLI by allowing\n    [Previous]      [Done]\n  ↑/↓ Navigate · enter Toggle';
  const q = questionSweep({
    sessions: ['agy-terms', 'agy-welcome', 'agy-talks', 'claude-talks'],
    screens: { 'agy-terms': TERMS, 'agy-welcome': 'Welcome to Antigravity CLI!\nChoose your color scheme:\n[Next]  ↑/↓ Navigate · enter Confirm', 'agy-talks': `● The screen said: ${TERMS}\n> `, 'claude-talks': TERMS },
    kinds: { 'agy-terms': 'antigravity', 'agy-welcome': 'antigravity', 'agy-talks': 'antigravity', 'claude-talks': 'claude' },
    standing: {},
    firstRun: { 'agy-terms': { agyTermsUp: true, agyTerms: { keys: '\r' } }, 'agy-welcome': { agyWelcome: true } }
  });
  await q.sweep();
  assert.deepEqual(q.stepped, []);
  // (Only agy's screens get the careful read; a Claude one saying the words does not.)
  assert.deepEqual(q.read, ['agy-terms:antigravity', 'agy-welcome:antigravity', 'agy-talks:antigravity']);
  q.clock.now += 30_000;
  await q.sweep();
  assert.deepEqual(q.stepped, []);
  q.clock.now += 30_000;
  await q.sweep();
  assert.deepEqual(q.stepped, ['agy-terms', 'agy-welcome']);
  // Gone from the screen as the sweep reads it next: nothing more.
  q.clock.now += 120_000;
  await q.sweep();
  assert.deepEqual(q.stepped, ['agy-terms', 'agy-welcome']);
  assert.deepEqual(q.typed, []);
});

// ---- a conversation Codex's desktop app has open -----------------------------
function forkAnswer({ goal = null } = {}) {
  const state = { up: true, typed: [], logs: [], closed: 0 };
  const forkedFrom = new Map();
  const step = { kind: 'open-elsewhere', said: "Codex's notice that the conversation is open in another app (f: forked here)", keys: 'f', ready: true };
  const env = vm.runInNewContext(`const CYAN = '', YELLOW = ''; const standingAnswered = new Map();
    ${fnSource('noteCodexFork')}; ${fnSource('answerStanding')}; ({ answerStanding })`, {
    Promise, Map, Date, codexForkedFrom: forkedFrom,
    readRoomComposer: async () => (state.up ? { standing: step } : { standing: null, state: { found: true } }),
    readTurnInfo: () => ({ sessionId: 'thread-before', agent: 'codex' }),
    codexGoalStatusFor: () => goal,
    attachTerminalApiClient: async () => ({ id: 'e', adapter: { ready: Promise.resolve() } }),
    sendTerminalInput: async (e, key) => { state.typed.push(key); if (key === 'f') state.up = false; },
    closeTerminalApiEntry: () => { state.closed++; },
    sleepMs: async () => {},
    log: (line) => state.logs.push(line)
  });
  return { ...env, state, forkedFrom };
}

test("Codex's open-in-another-app notice: one f, and the conversation it was forked from is kept for the continue", async () => {
  const a = forkAnswer();
  const r = await a.answerStanding('x_one', 'codex-one', 'codex');
  assert.deepEqual(a.state.typed, ['f']);
  assert.equal(r.answered, true);
  assert.match(r.reason, /waiting: hop answered Codex's notice that the conversation is open in another app/);
  assert.equal(a.forkedFrom.get('x_one'), 'thread-before');
  assert.equal(a.state.closed, 1);
  assert.deepEqual(a.state.logs, ["[standard-answer] codex-one: answered Codex's notice that the conversation is open in another app (f: forked here)"]);
  // Asked again within 20 s: nothing more is pressed.
  a.state.up = true;
  await a.answerStanding('x_one', 'codex-one', 'codex');
  assert.deepEqual(a.state.typed, ['f']);
});

test('a session with a goal that is forked: the log says the goal stays behind', async () => {
  const a = forkAnswer({ goal: 'usage_limited' });
  await a.answerStanding('x_goal', 'codex-goal', 'codex');
  assert.equal(a.state.logs.length, 2);
  assert.match(a.state.logs[0], /\[goal\] codex-goal: forked — its goal \(usage_limited\) stays with the earlier conversation/);
});

function messageSweep({ items, phase, goalRun }) {
  const delivered = [], logs = [], asked = [];
  const store = { items };
  const now = Date.now();
  const sweep = vm.runInNewContext(`let shuttingDown = false; const YELLOW = '', DIM = '';
    const CHECKBACK_SWEEP_STUCK_MS = 60000; const GOAL_RUN_WAIT_MS = ${checkbacks.GOAL_RUN_WAIT_MS}; const GOAL_RUN_PER_SWEEP = 3; let checkbackSweepBusy = false; let checkbackSweepStartedAt = 0; let checkbackSweepGen = 0;
    ${fnSource('runCheckbackSweep')}; runCheckbackSweep`, {
    fs, Promise, Map, Date, Number, String, Object,
    log: (m) => logs.push(m),
    loadCheckbacks: () => store,
    listAllSessionEntriesRuntimeFirst: async () => ({ entries: [{ internalName: 's_a', displayName: 'worker', live: true, agent: 'codex', lastActivityAt: now }] }),
    agentPhaseFieldsForAll: async () => new Map([['s_a', { agentPhase: phase }]]),
    checkbacks,
    codexInGoalRun: (entry) => { asked.push(entry.internalName); return goalRun; },
    runShellProbe: async () => 1,
    agentScreenReady: async () => ({ ok: true }),
    sessionStillAtLimit: () => true,
    heldAtLimit: () => null, moveBeforeDelivery: () => null,
    deliverIntoAgent: async (cb, entry, ph, opts) => { delivered.push(`${cb.id}:${opts && opts.intoGoalRun === true ? 'goal' : 'free'}`); return { ok: true }; },
    applyDelivery: (cb, r) => { if (r.ok) cb.status = 'delivered'; return true; },
    saveCheckbacks: () => {},
    pruneCheckbacks: () => {}
  });
  return { sweep, delivered, logs, asked, now };
}
const M = 60_000;
const queued = (id, ageMs, extra = {}) => {
  const at = Date.now() - ageMs;
  return { ...checkbacks.normalizeCheckback({ session: 's_a', message: `m ${id}`, idle: true, queued: true, from: 'a sibling' }, at), id, ...extra };
};

test('a Codex goal run: what has waited two minutes goes into its queue, the rest waits', async () => {
  const fired = { ...checkbacks.normalizeCheckback({ session: 's_a', message: 'job done', file: '/nonexistent/hop-test' }, Date.now() - 60 * M), id: 'cb_wake', firedAt: Date.now() - 10 * M };
  const whenIdle = { ...checkbacks.normalizeCheckback({ session: 's_a', message: 'nudge', idle: true, idleFor: '30m' }, Date.now() - 60 * M), id: 'cb_idle' };
  const t = messageSweep({
    items: [queued('cb_old', 17 * 60 * M), queued('cb_new', 30_000), fired, whenIdle, queued('cb_held', 60 * M, { paused: true, pausedAt: Date.now() })],
    phase: 'working', goalRun: true
  });
  await t.sweep();
  assert.deepEqual(t.delivered, ['cb_old:goal', 'cb_wake:goal']);
  assert.equal(t.asked.length, 1, 'the goal is looked up once a sweep');
  assert.match(t.logs.join('\n'), /cb_old → worker: went into Codex's own queue/);
});

test('a long wait\'s worth goes into a goal run three a sweep, oldest first', async () => {
  const t = messageSweep({ items: [1, 2, 3, 4, 5].map((i) => queued(`cb_${i}`, (20 - i) * M)), phase: 'working', goalRun: true });
  await t.sweep();
  assert.deepEqual(t.delivered, ['cb_1:goal', 'cb_2:goal', 'cb_3:goal']);
  await t.sweep();
  assert.deepEqual(t.delivered, ['cb_1:goal', 'cb_2:goal', 'cb_3:goal', 'cb_4:goal', 'cb_5:goal']);
});

test('working without a goal: every message waits for it to be free, as before', async () => {
  const t = messageSweep({ items: [queued('cb_old', 17 * 60 * M)], phase: 'working', goalRun: false });
  await t.sweep();
  assert.deepEqual(t.delivered, []);
});

test('free: delivered the ordinary way, and the goal is never looked up', async () => {
  const t = messageSweep({ items: [queued('cb_old', 17 * 60 * M), queued('cb_new', 1000)], phase: 'idle', goalRun: true });
  await t.sweep();
  assert.deepEqual(t.delivered, ['cb_old:free', 'cb_new:free']);
  assert.deepEqual(t.asked, []);
});

test('a forced check-back keeps its own way into a working session', async () => {
  const forced = { ...checkbacks.normalizeCheckback({ session: 's_a', message: 'now', in: '1m', force: true }, Date.now() - 10 * M), id: 'cb_force' };
  const t = messageSweep({ items: [forced], phase: 'working', goalRun: true });
  await t.sweep();
  assert.deepEqual(t.delivered, ['cb_force:free']);
  assert.deepEqual(t.asked, []);
});

// ---- hop's own text left in a box ---------------------------------------------
test("what may be hop's own unsent text: a message still waiting, or one with its sender line counted as sent in the last day", () => {
  const messages = require('../lib/messages');
  const now = Date.now();
  const from = { fromSession: 's_a', fromName: 'surf', fromAgent: 'codex' };
  const waiting = { ...checkbacks.normalizeCheckback({ session: 's_b', message: 'first handoff, still waiting', idle: true, queued: true, ...from }, now - 3 * 3600_000), id: 'cb_wait' };
  const sent = { ...checkbacks.normalizeCheckback({ session: 's_b', message: 'second handoff, counted as sent', idle: true, queued: true, ...from }, now - 3 * 3600_000), id: 'cb_sent', status: 'delivered', deliveredAt: now - 2 * 3600_000 };
  const old = { ...sent, id: 'cb_old', message: 'a handoff from two days ago', deliveredAt: now - 48 * 3600_000 };
  const theirs = { ...checkbacks.normalizeCheckback({ session: 's_b', message: 'continue with the plan', idle: true, queued: true, from: 'you' }, now - 3600_000), id: 'cb_theirs', status: 'delivered', deliveredAt: now - 1800_000 };
  const other = { ...waiting, id: 'cb_other', session: 's_c', message: 'for another session entirely' };
  const store = { items: [waiting, sent, old, theirs, other] };
  const strandedOwnBox = vm.runInNewContext(`${fnSource('strandedOwnBox')}; strandedOwnBox`, { Date, Number, messages, loadCheckbacks: () => store });
  const box = (text) => ({ found: true, text, collapsed: false });
  const both = strandedOwnBox({ session: 's_b' }, box(messages.typedText(waiting) + messages.typedText(sent)));
  assert.deepEqual(both.parts.map((c) => c.id), ['cb_wait', 'cb_sent']);
  // The person's own words, sent already and in the box again, are a draft of theirs.
  assert.equal(strandedOwnBox({ session: 's_b' }, box(messages.typedText(theirs))), null);
  assert.equal(strandedOwnBox({ session: 's_b' }, box(messages.typedText(old))), null, 'long ago: not taken for hop\'s');
  assert.equal(strandedOwnBox({ session: 's_b' }, box(messages.typedText(other))), null, "another session's message");
  assert.equal(strandedOwnBox({ session: 's_b' }, { found: true, text: '[Pasted text #1 +40 lines]', collapsed: true }), null, 'a pasted block cannot be read');
  assert.equal(strandedOwnBox({ session: 's_b' }, { found: false, text: '', collapsed: false }), null);
});

test('every input check reads a fresh screen without listing rooms on a healthy host', async () => {
  const host = { pid: 200 };
  const calls = [];
  let screen = 'partial';
  const read = vm.runInNewContext(`${fnSource('readComposerScreen')}; readComposerScreen`, {
    isExternalTerminalBackend: () => true, hayHostState: host, isProcessAlive: (pid) => pid === 200,
    fetchHayRoomSerializedScreen: async (name) => { calls.push(name); return screen && { data: screen }; },
    callExternalHayHostApi: async (url) => { calls.push(url); return { data: { data: 'recovered' } }; }
  });
  assert.equal((await read('s_a')).data, 'partial');
  screen = 'complete';
  assert.equal((await read('s_a')).data, 'complete');
  assert.deepEqual(calls, ['s_a', 's_a']);
  screen = null;
  assert.equal((await read('s_a')).data, 'recovered');
  host.pid = 201;
  assert.equal((await read('s_a')).data, 'recovered');
  assert.deepEqual(calls.slice(2), ['s_a', '/rooms/s_a/serialized', '/rooms/s_a/serialized']);
});

// ---- agy: Enter waits for the whole message --------------------------------
// agy takes a long message in slowly and reads keys that arrive together as
// a paste, where Enter is a line break. An Enter sent while part of the
// message was still unread, or pressed again before the first was read,
// left a line break in the box instead of sending (2026-11-29).
test("agy: hop's Enter waits until the whole message shows in the box", async () => {
  const message = '[hop message from session "a" (a Codex agent, not your user).] ' + 'word '.repeat(200) + 'end.';
  const run = async (reads) => {
    const clock = { now: 0, slept: 0, read: 0 };
    const whenAllTypedIn = vm.runInNewContext(`const AGY_TYPED_IN_WAIT_MS = 10000, BOX_POLL_MS = 40;
      const solid = (t) => String(t || '').replace(/\\s+/g, '');
      ${constSource('squash')} ${constSource('SCROLLED_OWN_MIN')}
      ${fnSource('boxShowsEndOf')} ${fnSource('agyPasteMatches')}
      ${fnSource('whenAllTypedIn')}; whenAllTypedIn`, {
      Date: { now: () => clock.now },
      sleepMs: async (ms) => { clock.now += ms; clock.slept += ms; },
      readRoomComposer: async () => { const r = reads[Math.min(clock.read, reads.length - 1)]; clock.read++; return r; }
    });
    const first = reads[0]; clock.read = 1;
    const last = await whenAllTypedIn('s_x', 'antigravity', message, first);
    return { last, clock };
  };
  const box = (text, extra = {}) => ({ state: { found: true, isEmpty: !text }, full: { found: true, text, collapsed: false, ...extra } });
  // Arriving in parts: the read that shows all of it is the one returned.
  const parts = await run([box(message.slice(0, 300)), box(message.slice(0, 700)), box(message.slice(0, 900)), box(message)]);
  assert.equal(parts.last.full.text, message);
  assert.equal(parts.clock.slept, 48, 'three more reads, one frame apart');
  // Already whole (or re-flowed by the app's wrapping): no wait.
  const whole = await run([box(message.replace(/ /g, '\n  '))]);
  assert.equal(whole.clock.slept, 0);
  // A clipped message has the correct tail, even when most of it survived.
  const tail = message.slice(160);
  const clipped = await run([box(tail), box('x' + message.slice(1)), box(tail, { scrolled: true })]);
  assert.equal(clipped.clock.slept, 32);
  assert.equal(clipped.last.full.scrolled, true);
  const collapsed = await run([box('[Pasted text #1 +12 lines]', { collapsed: true }),
    box(`[Pasted text #1 ${message.length} chars]`, { collapsed: true })]);
  assert.equal(collapsed.clock.slept, 16);
  // Never whole (a box that scrolls its text): the wait ends, and the last read is returned.
  const never = await run([box(message.slice(0, 300))]);
  assert.equal(never.last.full.text, message.slice(0, 300));
  assert.ok(never.clock.slept >= 10000 && never.clock.slept <= 10300);
});

test('agy: only a fresh, matching folded paste is evidence of delivery', () => {
  const { agyPasteMatches, boxIsOnly } = vm.runInNewContext(`
    ${constSource('solid')} ${constSource('squash')} ${constSource('SCROLLED_OWN_MIN')} ${constSource('PLACEHOLDER_RE')}
    ${fnSource('boxShowsEndOf')} ${fnSource('boxIsOnly')} ${fnSource('agyPasteMatches')}
    ({ agyPasteMatches, boxIsOnly })`);
  const placeholder = (text) => ({ found: true, collapsed: true, text });
  const text = '😀“”'.repeat(400);
  const chars = placeholder('[Pasted text #1 1200 chars]');
  assert.equal(agyPasteMatches(chars, text), true);
  assert.equal(agyPasteMatches(chars, text.slice(2)), false);
  assert.equal(agyPasteMatches(placeholder('extra ' + chars.text), text), false);
  assert.equal(agyPasteMatches(placeholder('[Pasted text #2 +37 lines]'), 'a\n'.repeat(36) + 'end'), true);
  assert.equal(agyPasteMatches(placeholder('[Image #1]'), text), false);
  assert.equal(boxIsOnly(chars, text, 'antigravity'), false);
});

test("agy: a second Enter waits three seconds for the first to be read alone", () => {
  const body = SRC.slice(SRC.indexOf('async function deliverIntoAgent('), SRC.indexOf('function applyDelivery('));
  assert.match(SRC, /^const AGY_ENTER_GAP_MS = .* : 3000;$/m);
  // Read often after Enter, but Enter again only once the whole gap is over.
  assert.match(body, /const gapEnd = Date\.now\(\) \+ \(agent === 'antigravity' \? AGY_ENTER_GAP_MS : 1500\);/);
  assert.match(body, /if \(!early\) await sleepMs\(Math\.max\(0, gapEnd - Date\.now\(\)\)\);/);
  assert.ok(body.indexOf('if (attempt < 2) sendTerminalInput(e2, submitKey);') > body.indexOf('if (!early) await sleepMs('), 'the next Enter comes after the gap');
  // The first Enter waits for the whole message to show.
  assert.match(body, /let t = await whenAllTypedIn\(cb\.session, agent, typed, await readRoomComposer\(cb\.session, agent\)\);/);
});

// ---- Codex: a long message whose top has scrolled out of the box -----------
// Codex shows a box taller than its room from the cursor up and marks the
// first row shown with a dim "↑" (`full.scrolled`): only the end of what is
// in it can be read. A 3,347-character message, its Enter read by Codex as a
// line break, counted as sent because its start no longer showed, and then
// read as someone's long draft: the session lost two hours (2026-11-30).
const LONG_FROM = { fromSession: 's_a', fromName: 'leader', fromAgent: 'antigravity' };
const longBody = Array.from({ length: 60 }, (_, i) => `step ${i}: fit the model on fold ${i % 5} and write the table`).join('\n') + '\nreply ending DONE-07.';
const boxHelpers = () => vm.runInNewContext(`const squash = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
  ${constSource('solid')} ${constSource('PLACEHOLDER_RE')} ${constSource('SCROLLED_OWN_MIN')}
  ${fnSource('boxShowsEndOf')} ${fnSource('boxIsOnly')} ${fnSource('boxStillHolds')}
  ({ boxShowsEndOf, boxIsOnly, boxStillHolds })`, {});
test("Codex: a message whose top has scrolled out of the box is still in the box", () => {
  const messages = require('../lib/messages');
  const cb = { ...checkbacks.normalizeCheckback({ session: 's_b', message: longBody, idle: true, queued: true, ...LONG_FROM }, Date.now()), id: 'cb_long' };
  const typed = messages.typedText(cb);
  const { boxStillHolds, boxIsOnly, boxShowsEndOf } = boxHelpers();
  const shown = typed.slice(900); // what the box shows: the end
  const box = (text, extra = {}) => ({ found: true, text, rows: 30, collapsed: false, scrolled: false, ...extra });
  assert.equal(boxStillHolds(box(shown, { scrolled: true }), typed), true, 'its end is there: not sent');
  assert.equal(boxStillHolds(box(shown + '\n', { scrolled: true }), typed), true, 'with the line break an early Enter left');
  assert.equal(boxStillHolds(box(shown), typed), true, 'the mark is not needed to press Enter again');
  assert.equal(boxStillHolds(box(typed), typed), true);
  assert.equal(boxStillHolds(box(''), typed), false, 'gone: sent');
  assert.equal(boxStillHolds(box('a draft of my own about step 3'), typed), false);
  assert.equal(boxStillHolds({ found: false, text: '', collapsed: false }, typed), false);
  // "Already typed, unsent": the whole message, or (in a scrolled box) a good length of its end.
  assert.equal(boxIsOnly(box(typed), typed), true);
  assert.equal(boxIsOnly(box(shown, { scrolled: true }), typed), true);
  assert.equal(boxIsOnly(box(shown), typed), false, 'not scrolled: the box is all there is, and it is not the message');
  assert.equal(boxShowsEndOf(box(typed.slice(-40), { scrolled: true }), typed), false, 'too little to tell');
  assert.equal(boxShowsEndOf(box(shown + ' and my own words', { scrolled: true }), typed), false);
  assert.equal(boxShowsEndOf(box(typed.slice(900, 1800), { scrolled: true }), typed), false, 'its middle is not its end');
});

test("Codex: hop's own message, only its end showing in a scrolled box, is sent as it sits", () => {
  const messages = require('../lib/messages');
  const now = Date.now();
  const sent = { ...checkbacks.normalizeCheckback({ session: 's_b', message: longBody, idle: true, queued: true, ...LONG_FROM }, now - 2 * 3600_000), id: 'cb_long', status: 'delivered', deliveredAt: now - 2 * 3600_000 };
  const next = { ...checkbacks.normalizeCheckback({ session: 's_b', message: 'Proceed with the task above and reply when done.', idle: true, queued: true, ...LONG_FROM }, now - 600_000), id: 'cb_next' };
  const store = { items: [sent, next] };
  const strandedOwnBox = vm.runInNewContext(`${fnSource('strandedOwnBox')}; strandedOwnBox`, { Date, Number, messages, loadCheckbacks: () => store });
  const end = messages.typedText(sent).slice(900);
  const box = (text, scrolled) => ({ found: true, text, rows: 30, collapsed: false, scrolled });
  assert.deepEqual(strandedOwnBox({ session: 's_b', id: 'cb_next' }, box(end, true)).parts.map((c) => c.id), ['cb_long']);
  assert.deepEqual(strandedOwnBox({ session: 's_b', id: 'cb_next' }, box(`${end}\n${messages.typedText(next)}`, true)).parts.map((c) => c.id), ['cb_long', 'cb_next'], 'and a whole one typed after it');
  assert.equal(strandedOwnBox({ session: 's_b', id: 'cb_next' }, box(end, false)), null, 'a box that shows all it holds: this is not a message of hop\'s');
  assert.equal(strandedOwnBox({ session: 's_b', id: 'cb_next' }, box(`${end} plus what I am typing`, true)), null);
  assert.equal(strandedOwnBox({ session: 's_b', id: 'cb_next' }, box(end.slice(-60), true)), null, 'a few last words are not enough');
});

test("Codex: hop's Enter waits for the end of a long message to show, then Codex's pause again", async () => {
  const message = '[hop message from session "a" (a Codex agent, not your user).] ' + longBody;
  const clock = { now: 0, slept: 0, read: 1 };
  const box = (text, extra = {}) => ({ state: { found: true, isEmpty: !text }, full: { found: true, text, collapsed: false, ...extra } });
  // Arriving: the first 1,200 characters, then (scrolled) up to 2,400, then its end.
  const reads = [box(message.slice(0, 1200)), box(message.slice(600, 2400), { scrolled: true }), box(message.slice(1500), { scrolled: true })];
  const whenAllTypedIn = vm.runInNewContext(`const AGY_TYPED_IN_WAIT_MS = 10000, BOX_POLL_MS = 40;
    const solid = (t) => String(t || '').replace(/\\s+/g, '');
    ${fnSource('whenAllTypedIn')}; whenAllTypedIn`, {
    Date: { now: () => clock.now },
    sleepMs: async (ms) => { clock.now += ms; clock.slept += ms; },
    readRoomComposer: async () => { const r = reads[Math.min(clock.read, reads.length - 1)]; clock.read++; return r; }
  });
  const last = await whenAllTypedIn('s_x', 'codex', message, reads[0]);
  assert.equal(last, reads[2], 'the read that shows its end');
  assert.equal(clock.slept, 32);
  const body = SRC.slice(SRC.indexOf('async function deliverIntoAgent('), SRC.indexOf('function applyDelivery('));
  // A typed slash command's pause counts from when the end of the text shows.
  assert.match(body, /traceDelivery\(cb, 'shown'\);\s+\/\/[^\n]*\n\s+\/\/[^\n]*\n\s+if \(agent === 'codex' && !termInput\.framed\(agent, typed\)\) \{\s+await sleepMs\(CODEX_KEY_AFTER_TEXT_MS\);/);
});

// ---- agy's folder-trust question after an account move ----------------------
// agy keeps its trusted folders per account folder. A session hop moved to
// another account came up on "Do you trust the contents of this project?",
// and its "continue" waited there (2026-11-30). hop's rule for Claude Code's
// same question applies: yes for the session's own folder, three times at
// most; any other folder is its person's.
const AGY_TRUST_SCREEN = ['Accessing workspace:', '', '/work/project-a', '', 'Do you trust the contents of this project?', '',
  'Antigravity CLI requires permission to read, edit, and execute files here.', '', '> Yes, I trust this folder', '  No, exit', '',
  '  ↑/↓ Navigate · enter Confirm'];
test("agy's trust question: Enter on the highlighted yes for the session's own folder, nothing for another", () => {
  const { trustDialogAnswer } = require('../lib/trust-dialog.js');
  const own = trustDialogAnswer(AGY_TRUST_SCREEN.join('\n'), '/work/project-a');
  assert.equal(own.ours, true);
  assert.equal(own.input, '\r');
  assert.equal(trustDialogAnswer(AGY_TRUST_SCREEN.join('\n'), '/work/project-b').ours, false);
  // The highlight on "No, exit": up to the yes first.
  const onNo = AGY_TRUST_SCREEN.map((l) => (l === '> Yes, I trust this folder' ? '  Yes, I trust this folder' : l === '  No, exit' ? '> No, exit' : l));
  assert.equal(trustDialogAnswer(onNo.join('\n'), '/work/project-a').input, '\x1b[A\r');
});

test("the trust question is answered for the session's own folder only, and three times at most", async () => {
  const clock = { now: 1_000_000 };
  const sent = [], logs = [];
  const answer = vm.runInNewContext(`const CYAN = '';
    const trustAnswers = new Map();
    ${fnSource('answerTrustQuestion')}; answerTrustQuestion`, {
    Map, Promise,
    Date: { now: () => clock.now },
    sleepMs: async () => {},
    attachTerminalApiClient: async () => ({ id: 't', adapter: { ready: Promise.resolve() } }),
    closeTerminalApiEntry: () => {},
    sendTerminalInput: async (e, keys) => { sent.push(keys); },
    log: (m) => logs.push(m)
  });
  const ours = { ours: true, input: '\r', how: 'Enter on the highlighted yes', asked: '/work/project-a' };
  const other = await answer('s_a', 'a', { ours: false, asked: '/work/project-b', input: '\r' }, 'Antigravity');
  assert.match(other.reason, /Antigravity is asking to trust \/work\/project-b — that one is yours to answer/);
  assert.deepEqual(sent, []);
  const first = await answer('s_a', 'a', ours, 'Antigravity');
  assert.deepEqual(sent, ['\r']);
  assert.match(first.reason, /hop answered Antigravity's trust question for this folder/);
  assert.match(logs[0], /a: accepted workspace trust for its own folder/);
  await answer('s_a', 'a', ours, 'Antigravity'); // the same sweep, seconds later: no second key
  assert.equal(sent.length, 1);
  for (let i = 0; i < 4; i++) { clock.now += 30_000; await answer('s_a', 'a', ours, 'Antigravity'); }
  assert.equal(sent.length, 3, 'three answers, then it is the person\'s');
  clock.now += 30_000;
  assert.match((await answer('s_a', 'a', ours, 'Antigravity')).reason, /still up after hop answered it three times — yours to answer/);
});

// ---- a trust dialog, or a conversation about one ----------------------------
// hop answers a trust dialog and takes a session parked at one for
// restartable. A reply that only quoted the dialog's options held every
// message to its session (2026-11-30); by the same reading a named restart
// would have taken that session, mid-turn, for one parked at the dialog.
test("a session at work whose reply quotes the trust dialog is not one parked at it", async () => {
  const { trustDialogUp } = require('../lib/trust-dialog.js');
  const verdictFor = (text, fg) => vm.runInNewContext(`${constSource('TRUST_PROMPT_RE')} ${constSource('RESUME_PROMPT_RE')} ${constSource('CLAUDE_UI_RE')}
    ${constSource('claudeTrustDialogOn')} ${fnSource('roomIsRedoable')}; roomIsRedoable`, {
    trustDialogUp, String,
    getRoomGridPreviewShared: async () => ({ text }),
    screenSaysWorking: (t) => /esc to interrupt/.test(t),
    isShellProcName: (p) => !p || /^-?(zsh|bash)$/.test(p)
  })({ internalName: 's_x', foregroundProcess: fg });
  const working = ['⏺ Its options are:', '  1. Yes, I trust this folder', '  2. No, exit', '', '✻ Working… (2m 10s · esc to interrupt)', '',
    '────────────────────', '❯ ', '────────────────────', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');
  const w = await verdictFor(working, 'claude');
  assert.equal(w.ok, false, 'not restartable');
  assert.equal(w.agentIdle, false, 'and mid-turn');
  assert.match(w.reason, /claude is running/);
  const dialog = [' Accessing workspace:', '', ' /Users/me/proj', '', ' Quick safety check: Is this a project you created or one you trust?', '',
    ' ❯ 1. Yes, I trust this folder', '   2. No, exit', '', ' Enter to confirm · Esc to cancel'].join('\n');
  const d = await verdictFor(dialog, 'claude');
  assert.deepEqual([d.ok, d.reason], [true, 'parked at the workspace-trust dialog']);
});

test("every path that acts on a trust dialog asks for its rows, not its words", () => {
  const uses = SRC.split('\n').filter((l) => /TRUST_PROMPT_RE\.test\(/.test(l));
  // Its one definition, and two places that only ask whether anything of Claude's is on screen.
  assert.equal(uses.length, 3);
  assert.ok(uses.some((l) => /^const claudeTrustDialogOn = \(screen\) => TRUST_PROMPT_RE\.test\(screen\) && trustDialogUp\(screen\);$/.test(l)));
  assert.equal(uses.filter((l) => /CLAUDE_UI_RE\.test\(text\) \|\| TRUST_PROMPT_RE\.test\(text\)/.test(l)).length, 2);
  assert.match(SRC, /AGY_TRUST_RE\.test\(shown\) && \/Yes, I trust this folder\/\.test\(shown\) && trustDialogUp\(shown, '>'\)/);
});
