'use strict';
// agy's "Terms of Service & Data Use", as hop reads it off a session moved
// to an account folder that had not finished its first run. Jian,
// 2026-11-29: "antigravity restart need to handle googles' term of service
// (choose do not help improve and then done)".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { termsScreen, termsStep, SAID, TERMS_WORDS_RE } = require('../lib/agy-firstrun');

const UP = '\x1b[A', DOWN = '\x1b[B', RIGHT = '\x1b[C', ENTER = '\r';

// As captured (agy 1.5, 162 columns), one screen after each key.
const screen = ({ box, buttons, hint }) => [
  '', '    ▄▀▀▄', '   ▀▀▀▀▀▀', '  ▀▀▀▀▀▀▀▀', ' ▄▀▀    ▀▀▄', '▄▀▀      ▀▀▄', '',
  'Terms of Service & Data Use', '',
  'AI coding agents are known to have certain security risks, including autonomous code execution, data exfiltration, prompt injection and supply chain risks. Ensure',
  'that you monitor and verify all actions taken by the agent.', '',
  '-'.repeat(162), '',
  `${box} Yes, I agree to help improve Antigravity CLI by allowing`,
  '      Google to collect and use my Interactions data,',
  '      subject to the Google Antigravity CLI Terms of Service',
  '      and Google Privacy Policy. I understand I can',
  '      choose to opt out later whenever I want via my',
  '      settings.', '',
  '      Links:',
  '      - Terms of Service: https://antigravity.google/terms',
  '      - Privacy Policy: https://policies.google.com/privacy', '',
  buttons, '', '',
  `  ↑/↓ Navigate · enter ${hint}`,
  `${' '.repeat(133)}auto · Gemini 4 Carbon · high`
];
const AS_IT_COMES = screen({ box: '  > [x]', buttons: '    [Previous]      [Done]', hint: 'Toggle' });
const CLEARED = screen({ box: '  > [ ]', buttons: '    [Previous]      [Done]', hint: 'Toggle' });
const ON_PREVIOUS = screen({ box: '    [ ]', buttons: '  >  Previous       [Done]', hint: 'Confirm' });
const ON_DONE = screen({ box: '    [ ]', buttons: '    [Previous]    >  Done ', hint: 'Confirm' });

test('the terms as they come: the box is cleared, then down, right onto Done, Enter', () => {
  assert.deepEqual(termsScreen(AS_IT_COMES), { ticked: true, focus: 'consent', hint: 'Toggle' });
  assert.deepEqual(termsStep(AS_IT_COMES), { kind: 'terms', keys: ENTER, last: false, said: SAID });
  assert.deepEqual(termsStep(CLEARED), { kind: 'terms', keys: DOWN, last: false, said: SAID });
  assert.deepEqual(termsScreen(ON_PREVIOUS), { ticked: false, focus: 'previous', hint: 'Confirm' });
  assert.deepEqual(termsStep(ON_PREVIOUS), { kind: 'terms', keys: RIGHT, last: false, said: SAID });
  assert.deepEqual(termsStep(ON_DONE), { kind: 'terms', keys: ENTER, last: true, said: SAID });
  assert.match(SAID, /no to helping improve/);
});

test('Enter never goes onto a button while the box is ticked, and never ticks it', () => {
  // (Someone moved down without clearing it: back up to the box first.)
  assert.equal(termsStep(screen({ box: '    [x]', buttons: '    [Previous]    >  Done ', hint: 'Confirm' })).keys, UP);
  assert.equal(termsStep(screen({ box: '    [x]', buttons: '  >  Previous       [Done]', hint: 'Confirm' })).keys, UP);
  for (const s of [AS_IT_COMES, CLEARED, ON_PREVIOUS, ON_DONE]) {
    const step = termsStep(s), now = termsScreen(s);
    if (step.keys === ENTER) assert.ok(now.ticked ? now.focus === 'consent' : now.focus === 'done');
  }
});

test('a state it does not know gets no key, and the screen is still known to be up', () => {
  // No cursor anywhere, two cursors, keys named differently.
  const none = screen({ box: '    [ ]', buttons: '    [Previous]      [Done]', hint: 'Confirm' });
  assert.equal(termsStep(none), null);
  assert.deepEqual(termsScreen(none), { ticked: false, focus: null, hint: 'Confirm' });
  assert.equal(termsStep(screen({ box: '  > [ ]', buttons: '    [Previous]    >  Done ', hint: 'Confirm' })), null);
  assert.equal(termsStep(screen({ box: '  > [x]', buttons: '    [Previous]      [Done]', hint: 'Confirm' })), null);
  assert.equal(termsStep(screen({ box: '    [ ]', buttons: '    [Previous]    >  Done ', hint: 'Toggle' })), null);
});

test('the same words in a conversation, an input box below them, are not the screen', () => {
  const quoted = [...AS_IT_COMES.slice(0, -1), '', '  The screen above is what agy showed.', '─'.repeat(60), '> ', '─'.repeat(60), '? for shortcuts'];
  assert.equal(termsScreen(quoted), null);
  assert.equal(termsStep(quoted), null);
  assert.equal(termsScreen(['> tell me about the Terms of Service & Data Use screen', '', '> ']), null);
  // Half of it (the heading scrolled away, or the buttons not drawn yet).
  assert.equal(termsScreen(AS_IT_COMES.slice(8)), null);
  assert.equal(termsScreen(AS_IT_COMES.slice(0, 24)), null);
  assert.equal(termsScreen([]), null);
  assert.ok(TERMS_WORDS_RE.test(AS_IT_COMES.join('\n')));
});

// ---- the daemon's walk through it -------------------------------------------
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
/** agy as it behaves: each key changes the screen the next read sees. */
function walk({ start, stuck = false }) {
  const WELCOME = { agyWelcome: true };
  const state = { screen: start, typed: [], attached: 0, closed: 0, logs: [] };
  const next = (s, key) => {
    if (s === WELCOME) return key === ENTER ? AS_IT_COMES : s;
    if (s === AS_IT_COMES) return key === ENTER ? CLEARED : s;
    if (s === CLEARED) return key === DOWN ? ON_PREVIOUS : key === ENTER ? AS_IT_COMES : s;
    if (s === ON_PREVIOUS) return key === RIGHT ? ON_DONE : key === UP ? CLEARED : s;
    if (s === ON_DONE) return key === ENTER ? (stuck ? AS_IT_COMES : null) : s;
    return s;
  };
  const clock = { now: 5_000_000 };
  const step = vm.runInNewContext(`const CYAN = ''; const agyTermsDone = new Map();
    ${fnSource('stepPastAgyFirstRun')}; stepPastAgyFirstRun`, {
    Promise, Map, Date: { now: () => clock.now },
    agyFirstRun: require('../lib/agy-firstrun'),
    readRoomComposer: async () => {
      const s = state.screen;
      if (!s) return { state: { found: true } };
      if (s === WELCOME) return s;
      return { state: { found: false }, agyTermsUp: true, agyTerms: termsStep(s) };
    },
    attachTerminalApiClient: async () => { state.attached++; return { id: 'e', adapter: { ready: Promise.resolve() } }; },
    sendTerminalInput: async (e, key) => { state.typed.push(key); state.screen = next(state.screen, key); },
    closeTerminalApiEntry: () => { state.closed++; },
    sleepMs: async () => {},
    log: (line) => state.logs.push(line)
  });
  return { step, state, clock, WELCOME };
}

test('hop walks the terms: Enter, down, right, Enter — four keys, one attach, then the box is back', async () => {
  const { step, state } = walk({ start: AS_IT_COMES });
  const did = await step('s_1', 'agy-one');
  assert.deepEqual(state.typed, [ENTER, DOWN, RIGHT, ENTER]);
  assert.deepEqual({ ...did }, { welcome: 0, terms: true, keys: 4 });
  assert.equal(state.attached, 1);
  assert.equal(state.closed, 1);
  assert.deepEqual(state.logs, [`[agy] agy-one: answered ${SAID}`]);
});

test('the welcome first, then the terms, in one go', async () => {
  const w = walk({ start: null });
  w.state.screen = w.WELCOME;
  const did = await w.step('s_1', 'agy-one');
  assert.deepEqual(w.state.typed, [ENTER, ENTER, DOWN, RIGHT, ENTER]);
  assert.deepEqual({ ...did }, { welcome: 1, terms: true, keys: 5 });
  assert.equal(w.state.logs.length, 2);
});

test('nothing of the first run on screen: no attach, no key', async () => {
  const { step, state } = walk({ start: null });
  const did = await step('s_1', 'agy-one');
  assert.deepEqual({ ...did }, { welcome: 0, terms: false, keys: 0 });
  assert.equal(state.attached, 0);
  assert.deepEqual(state.typed, []);
});

test('terms that come back after Done three times in an hour are left to their person', async () => {
  const { step, state, clock } = walk({ start: AS_IT_COMES, stuck: true });
  for (let i = 0; i < 3; i++) { assert.equal((await step('s_1', 'agy-one')).terms, true); clock.now += 60_000; }
  assert.equal(state.typed.length, 12);
  const did = await step('s_1', 'agy-one');
  assert.deepEqual({ ...did }, { welcome: 0, terms: false, keys: 0 });
  assert.equal(state.typed.length, 12);
  // Another session is its own count; an hour on, this one gets another go.
  const other = await step('s_2', 'agy-two');
  assert.equal(other.terms, true);
  clock.now += 3600_000;
  assert.equal((await step('s_1', 'agy-one')).terms, true);
});
