'use strict';
// lib/standing-answers.js: the questions hop answers by itself, read off
// screens as Codex 0.172 and Claude Code 2.1 drew them on 2026-11-28 (folder
// names changed), and the ones it must leave alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readMenus, standingStep, openElsewhere, listOnScreen, codexLimitKey } = require('../lib/standing-answers');

const UP = '\x1b[A', DOWN = '\x1b[B', ENTER = '\r';

test('Codex limit questions: decline only the owner prompts at the bottom, regardless of the highlighted option', () => {
  const choices = ['  1. Yes (y)', '› 2. No (default) (n)', '  enter select · esc back'];
  const owner = ['  Usage limit reached', '  Your workspace is out of credits. Ask your workspace owner to add more. Notify owner?'];
  const increase = ['  Usage limit reached', '  Request a limit increase from your owner to', '  continue using codex. Request increase?'];
  for (const question of [owner, increase]) {
    const screen = [...question, ...choices, ''];
    assert.equal(codexLimitKey(screen), 'n');
    assert.equal(codexLimitKey([...question, '› 1. Yes (y)', '  2. No (default) (n)', choices[2]]), 'n');
    assert.equal(standingStep(screen, 'codex'), null, 'reserved for a verified limit stop');
    assert.equal(codexLimitKey([...screen, '› my draft']), null);
    assert.equal(codexLimitKey([...question, ...choices.slice(0, 2)]), null);
    assert.equal(codexLimitKey([...question, '  1. Yes (y)', '  2. No (default) (n)', choices[2]]), null);
  }
  assert.equal(codexLimitKey(['  Approve this command?', ...choices]), null);
  assert.equal(codexLimitKey([...owner, '  Buy more credits?', ...choices]), null);
  assert.equal(codexLimitKey([...owner, choices[0], '› 2. Buy credits (n)', choices[2]]), null);
});

test('Codex can show the lower-credit model offer after No, with wrapped descriptions', () => {
  const offer = ['  Approaching rate limits', '  Switch to gpt-6-luna for lower credit usage?',
    '› 1. Switch to gpt-6-luna                   Fast and affordable model for easier',
    '                                            tasks.', '  2. Keep current model',
    '  3. Keep current model (never show again)  Hide future rate limit reminders',
    '                                            about switching models', '  enter select · esc back'];
  assert.equal(codexLimitKey(offer), '\x1b');
  assert.equal(codexLimitKey([...offer.slice(0, 2), '› 1. Switch to gpt-6-luna', '  2. Keep current model',
    '  3. Keep current model (never show', '     again)', offer.at(-1)]), '\x1b');
  assert.equal(codexLimitKey(offer.slice(1)), null);
  assert.equal(codexLimitKey([...offer, '› draft']), null);
});

const FOLDER = (sel = 1) => [
  '',
  '  Working directory · resume',
  '  Session = latest cwd recorded in the resumed session',
  '  Current = your current working directory',
  '',
  ...['Use session directory (/Users/x/Code/plotter)', 'Use current directory (/Users/x)', 'Always use session directory', 'Always use current directory']
    .map((o, i) => `${sel === i + 1 ? '›' : ' '} ${i + 1}. ${o}`),
  '',
  '  enter continue · esc use session · ⌃c quit'
];

// Drawn over the transcript: other text on the same rows, the box below.
const GOAL = (sel = 1) => [
  '• Ran rg -n plotter notes.html | cut -c1-240 | head -8',
  '  └   -h, --help  show this help message and exit',
  '      --publish                     Resume paused goal?',
  '    + 10 lines (⌃t to expand)       Goal: Keep the plots up to date and a record of what',
  '                                    changed. Report anything that looks wrong.',
  '• Interacted with `/root/plots`',
  `                                  ${sel === 1 ? '›' : ' '} 1. Resume goal   Mark it active and continue when idle`,
  `• The second run was a little bit ${sel === 2 ? '›' : ' '} 2. Leave paused  Keep it paused; use /goal resume later               faster than the first, and`,
  '  output matches the first run in                                                                         ery column but the last one.',
  '  The summary table is in results   enter select · esc back                                               ld.',
  '',
  '■ You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 5th, 2026 1:15 AM.',
  '',
  '› Ask Codex to do anything',
  '',
  '  GPT-6.2-Astra xhigh · ~ · Main [default]'
];

test('a list is read by column, whatever else is on its rows', () => {
  const [menu] = readMenus(GOAL(2));
  assert.equal(menu.selected, 2);
  assert.deepEqual(menu.options.map((o) => o.n), [1, 2]);
  assert.match(menu.options[0].text, /^Resume goal\b/);
  assert.match(menu.options[1].text, /^Leave paused\b/);
  assert.equal(readMenus(FOLDER())[0].options.length, 4);
  // Not a list: one numbered line, numbers out of order, a number in another column.
  assert.deepEqual(readMenus(['› 1. only one', '  next line']), []);
  assert.deepEqual(readMenus(['› 2. second first', '  1. then first']), []);
  assert.deepEqual(readMenus(['› 1. one', '   2. shifted']), []);
});

test("Codex's which-folder question: the conversation's own folder, Enter only once it is selected", () => {
  assert.deepEqual(standingStep(FOLDER(1), 'codex'), { kind: 'resume-folder', said: "Codex's which-folder question (Use session directory)", selected: 1, want: 1, keys: ENTER, ready: true });
  const moved = standingStep(FOLDER(3), 'codex');
  assert.equal(moved.ready, false);
  assert.equal(moved.keys, UP + UP, 'two arrows up, no Enter yet');
  // Codex's record of the folder is the account folder's own and can be an
  // old one after a move: where the conversation's history says it last
  // worked wins, when that is the folder hop started it in.
  const here = standingStep(FOLDER(1), 'codex', { threadCwd: '/Users/x' });
  assert.equal(here.want, 2);
  assert.equal(here.keys, DOWN);
  assert.match(here.said, /Use current directory/);
  assert.equal(standingStep(FOLDER(2), 'codex', { threadCwd: '/Users/x/' }).keys, ENTER);
  assert.equal(standingStep(FOLDER(1), 'codex', { threadCwd: '/Users/x/Code/plotter' }).want, 1);
  assert.equal(standingStep(FOLDER(1), 'codex', { threadCwd: '/somewhere/else' }).want, 1, "neither: Codex's own default");
  // The same words on a Claude screen are not Codex asking.
  assert.equal(standingStep(FOLDER(1), 'claude'), null);
  assert.equal(standingStep(FOLDER(1), 'antigravity'), null);
});

test("Codex's paused goal: resumed when Codex stopped it at a limit, left as it was when its person paused it", () => {
  const limited = standingStep(GOAL(1), 'codex', { goalStatus: 'usage_limited' });
  assert.equal(limited.kind, 'goal');
  assert.equal(limited.ready, true);
  assert.equal(limited.keys, ENTER);
  assert.match(limited.said, /Resume goal/);
  assert.equal(standingStep(GOAL(2), 'codex', { goalStatus: 'usage_limited' }).keys, UP);
  for (const status of ['paused', 'blocked', 'budget_limited']) {
    const left = standingStep(GOAL(1), 'codex', { goalStatus: status });
    assert.equal(left.want, 2, status);
    assert.equal(left.keys, DOWN, `${status}: down to Leave paused, no Enter yet`);
    assert.match(left.said, /Leave paused/);
  }
  assert.equal(standingStep(GOAL(2), 'codex', { goalStatus: 'paused' }).keys, ENTER);
  // On hold (hop goal hold): left paused whatever Codex's own status says.
  for (const status of ['usage_limited', 'paused', 'active', undefined]) {
    const held = standingStep(GOAL(1), 'codex', { goalStatus: status, goalHeld: true });
    assert.equal(held.want, 2, String(status));
    assert.equal(held.keys, DOWN);
    assert.match(held.said, /Leave paused: this session's goal is on hold/);
  }
  assert.equal(standingStep(GOAL(2), 'codex', { goalStatus: 'usage_limited', goalHeld: true }).keys, ENTER);
  // Its status unknown: nobody's guess.
  assert.equal(standingStep(GOAL(1), 'codex', {}), null);
  assert.equal(standingStep(GOAL(1), 'codex', { goalStatus: 'active' }), null);
});

// As captured (Codex 0.172) from a session moved to the default account
// folder, whose conversation the desktop app had open.
const OPEN_ELSEWHERE = [
  '  follow-up scheduled while work remains.', '', '',
  '■ You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 6th, 2026 9:04 AM.', '', '',
  `  □   This conversation is open in another app${' '.repeat(104)}r to retry`,
  '      Close it there and press R to continue here.', '',
  '   r retry   f fork   ←/esc command center   ⌃c/q exit   ⌃t transcript'
];

test("Codex's conversation open in its desktop app: forked (f), and only when the notice ends the screen", () => {
  const step = standingStep(OPEN_ELSEWHERE, 'codex', {});
  assert.deepEqual({ kind: step.kind, keys: step.keys, ready: step.ready }, { kind: 'open-elsewhere', keys: 'f', ready: true });
  assert.match(step.said, /open in another app \(f: forked here\)/);
  assert.equal(openElsewhere(OPEN_ELSEWHERE), true);
  // (Before anyone pressed r: no "r to retry" at the right.)
  assert.equal(standingStep(OPEN_ELSEWHERE.map((l) => l.replace(/\s+r to retry$/, '')), 'codex', {}).keys, 'f');
  // A conversation about it: the words, then more text and a box.
  const quoted = [...OPEN_ELSEWHERE, '', '• Fork created. You can continue here.', '', '› Ask Codex to do anything', '', '  ← for agents · ? for shortcuts'];
  assert.equal(standingStep(quoted, 'codex', {}), null);
  // The keys alone, or the words with other keys under them.
  assert.equal(standingStep(OPEN_ELSEWHERE.slice(-1), 'codex', {}), null);
  assert.equal(standingStep([...OPEN_ELSEWHERE.slice(0, -1), '   ? for shortcuts'], 'codex', {}), null);
  // Not Codex: nobody's key.
  assert.equal(standingStep(OPEN_ELSEWHERE, 'claude'), null);
  assert.equal(standingStep(OPEN_ELSEWHERE, 'antigravity'), null);
});

test("Codex's offers to update or change models: declined, as things are", () => {
  const update = ['', '  ✨ Update available! 0.172.0 -> 0.173.0', '', '  Release notes: https://github.com/openai/codex/releases/latest', '',
    '› 1. Update now (runs `npm install -g @openai/codex`)', '  2. Skip', '  3. Skip until next version', '', '  Press enter to continue'];
  const u = standingStep(update, 'codex');
  assert.equal(u.kind, 'update');
  assert.equal(u.want, 2);
  assert.equal(u.keys, DOWN);
  assert.equal(u.ready, false);
  const limits = ['  Approaching rate limits', '  Switch to gpt-mini for lower credit usage?', '',
    '› 1. Switch to gpt-mini   Uses fewer credits for upcoming turns', '  2. Keep current model', '  3. Keep current model (never show again)   Hide future rate limit reminders about switching models', '',
    '  Press enter to confirm or esc to go back'];
  const l = standingStep(limits, 'codex');
  assert.equal(l.kind, 'rate-limit-model');
  assert.equal(l.want, 2, 'not "never show again": that changes a setting');
  const model = ['  Codex just got an upgrade.', '', '› 1. Try new model', '  2. Use existing model', '', '  Press enter to continue'];
  assert.equal(standingStep(model, 'codex').want, 2);
});

test('any other question gets no key: a permission, credits, feedback, a question the agent asks', () => {
  const permission = ['  Would you like to run the following command?', '', '  $ rm -rf build', '', '› 1. Yes, proceed', "  2. Yes, and don't ask again for this command", '  3. No, and tell Codex what to do differently', '', '  Press enter to confirm or esc to cancel'];
  assert.equal(standingStep(permission, 'codex'), null);
  assert.equal(listOnScreen(permission), true, 'a list all the same: nothing is typed into it');
  const credits = ["  You've reached your workspace credit limit", '', '› 1. Request increase', '  2. No (default)', '', '  enter confirm · esc cancel'];
  assert.equal(standingStep(credits, 'codex'), null);
  const claudeLimit = ['  ⎿  You’ve hit your Fable limit · resets Dec 4 at 8am', '', '  What do you want to do?', '  ❯ 1. Stop and wait for limit to reset', '    2. Wait here, then continue automatically at Dec 4 at 8am', '    3. Switch to usage credits', '  Enter to confirm · Esc to cancel'];
  assert.equal(standingStep(claudeLimit, 'claude').want, 1, 'Stop and wait, never usage credits');
  assert.equal(standingStep(claudeLimit, 'codex'), null);
  // hop looks for it on every screen, message due or not: the question ends
  // the screen. The same lines quoted in a conversation, a box below, are not it.
  assert.equal(standingStep([...claudeLimit, '', ''], 'claude').want, 1, 'blank rows below it');
  const quoted = [...claudeLimit, '', '⏺ That is the menu hop answers.', '', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏵⏵ bypass permissions on'];
  assert.equal(standingStep(quoted, 'claude'), null);
  // The folder question with its options changed: not the one hop knows.
  const odd = FOLDER(1).map((l) => l.replace('Use session directory (', 'Open session directory ('));
  assert.equal(standingStep(odd, 'codex'), null);
  // A message in the transcript that reads like a list has no keys named under it.
  const echo = ['› 1. run the tests', '  2. then report', '', '• Working on it', '', '› Ask Codex to do anything'];
  assert.equal(listOnScreen(echo), false);
  assert.equal(listOnScreen(GOAL(1)), true);
});

test("Claude Code's copy-to-this-login questions are answered for a session hop moved, and left alone otherwise", () => {
  const owner = (sel) => ['❯ an earlier message', '⏺ ok', '▔'.repeat(40), '  This session belongs to another account', '  Started as    another account', '  Logged in as  someone@example.com',
    ...['Exit Claude Code', 'Change login', 'Copy to someone@example.com and continue'].map((t, i) => `  ${i + 1 === sel ? '❯' : ' '} ${t}`), '  Enter to confirm · Esc to exit'];
  const confirm = (sel) => ['⏺ ok', '▔'.repeat(40), '  Copy this session to someone@example.com?', '  Continuing this conversation in a new account shares its history, including', '  the files that Claude read, with that account.',
    ...['Continue', 'Go Back'].map((t, i) => `  ${i + 1 === sel ? '❯' : ' '} ${t}`), '  Enter to confirm · Esc to cancel'];
  const moved = { accountMoved: true };
  const a = standingStep(owner(1), 'claude', moved);
  assert.deepEqual([a.kind, a.keys, a.ready, a.more], ['account-copy', DOWN + DOWN, false, true]);
  const b = standingStep(owner(3), 'claude', moved);
  assert.deepEqual([b.keys, b.ready, b.more], [ENTER, true, true], 'Enter once it is on Copy; the second question follows');
  const c = standingStep(confirm(2), 'claude', moved);
  assert.deepEqual([c.keys, c.ready, c.more], [UP, false, false]);
  assert.deepEqual([standingStep(confirm(1), 'claude', moved).keys, standingStep(confirm(1), 'claude', moved).ready], [ENTER, true]);
  // A session hop did not move: the question is up (nothing is typed), the answer is its person's.
  for (const screen of [owner(1), owner(3), confirm(2), confirm(1)]) {
    const held = standingStep(screen, 'claude', {});
    assert.equal(held.hold, true);
    assert.equal(held.keys, '');
    assert.equal(held.ready, false);
  }
  // The same words quoted in a conversation, a box below them, are not the question.
  const quoted = [...owner(1), '', '⏺ That is the dialog.', '', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏵⏵ bypass permissions on'];
  assert.equal(standingStep(quoted, 'claude', moved), null);
  // Its options changed: not the question hop knows.
  assert.equal(standingStep(owner(1).map((l) => l.replace('Change login', 'Sign in again')), 'claude', moved), null);
  assert.equal(standingStep(owner(1), 'codex', moved), null);
  // Claude Code 2.1.348 writes its key line in lower case.
  const lower = owner(3).map((l) => l.replace('Enter to confirm · Esc to exit', 'enter to confirm · esc to exit'));
  assert.notDeepEqual(lower, owner(3));
  assert.deepEqual([standingStep(lower, 'claude', moved).keys, standingStep(lower, 'claude', moved).ready], [ENTER, true]);
});

test("Claude Code's offer of an earlier model after its safeguards flagged the session is declined with Esc", () => {
  const paused = (sel = 1) => ['⏺ Working on the analysis.', '  ⎿  2 skills available', '─'.repeat(40), 'Session paused',
    "Opus 5.5's safeguards flagged this session. You may be seeing this for the first time: Opus 5.5 is more capable and has",
    "stronger safeguards as a result, which can sometimes flag biology-research-adjacent work. We're improving these",
    'safeguards to reduce the amount of incorrectly flagged messages. Edit and retry, or continue with Opus 5.',
    'Send feedback with /feedback or learn more: https://support.claude.com/en/articles/8106465', 'Details: `[bio]`', '',
    `${sel === 1 ? '❯' : ' '} 1. Switch to Opus 5`, `${sel === 2 ? '❯' : ' '} 2. Edit prompt and retry with Opus 5.5`, '',
    'enter to confirm · esc to cancel'];
  for (const sel of [1, 2]) {
    const s = standingStep(paused(sel), 'claude', {});
    assert.deepEqual([s.kind, s.keys, s.ready, s.category, s.offered, s.model, s.selected], ['safeguard', '\x1b', true, 'bio', 'Opus 5', 'Opus 5.5', sel]);
    assert.match(s.said, /Esc: declined/);
  }
  // Quoted in a conversation, its box below: not the question.
  assert.equal(standingStep([...paused(), '', '⏺ That was the pause.', '─'.repeat(40), '❯ ', '─'.repeat(40)], 'claude', {}), null);
  // Other options than the two hop knows: left alone.
  assert.equal(standingStep(paused().map((l) => l.replace('Edit prompt and retry', 'Report and retry')), 'claude', {}), null);
  assert.equal(standingStep(paused(), 'codex', {}), null);
});
