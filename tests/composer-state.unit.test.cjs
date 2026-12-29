const test = require('node:test');
const assert = require('node:assert/strict');
const { TerminalStreamManager } = require('../mcp/hop-mcp.js');

// Regression tests for getComposerState's cursor-anchored bare-prompt fallback.
//
// Modern Claude Code draws its composer as a bare `❯ ` line (no box frame) with
// a `⏵⏵ bypass permissions on (shift+tab to cycle)` status line BELOW it. `⏵`
// is itself a recognized prompt glyph, so a naive "first prompt glyph up from
// the bottom" scan reads that status line as the composer and reports it as
// found-but-never-empty. The fix anchors to the CURSOR row first, and the
// bottom-up last resort explicitly skips the bypass-permissions line.

const COLS = 80;
const ROWS = 24;

function writeScreen(term, data) {
  return new Promise((resolve) => term.write(data, resolve));
}

// Build a manager with one seeded stream whose virtual screen shows `lines`
// (top-aligned), then park the cursor at 1-based (cursorRow, cursorCol).
async function makeManager(lines, cursorRow, cursorCol) {
  const manager = new TerminalStreamManager();
  const virtualScreen = manager.createVirtualScreen(COLS, ROWS);
  if (!virtualScreen) return { manager: null, reason: 'xterm-headless unavailable' };
  await writeScreen(virtualScreen, lines.join('\r\n'));
  await writeScreen(virtualScreen, `\x1b[${cursorRow};${cursorCol}H`);
  manager.streams.set('t1', {
    terminalId: 't1',
    cols: COLS,
    rows: ROWS,
    virtualScreen,
    screenRevision: 1,
    alternateScreen: false,
    cursorHidden: false
  });
  return { manager };
}

const CLAUDE_SCREEN = [
  '● Some transcript output from the agent',
  '',
  '❯ ',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
];

test('empty bare-prompt composer with bypass status line below reports found and empty', async (t) => {
  // Cursor parked on the composer line, just after the `❯ ` glyph (row 3, col 3).
  const { manager, reason } = await makeManager(CLAUDE_SCREEN, 3, 3);
  if (!manager) return t.skip(reason);

  const composer = manager.getComposerState('t1');
  assert.equal(composer.available, true);
  assert.equal(composer.found, true, 'composer must be found at the cursor row');
  assert.equal(composer.strategy, 'cursor-prompt');
  assert.equal(composer.isEmpty, true, 'bare `❯ ` composer must read as empty, not as the ⏵⏵ status line');
  assert.equal(composer.text, '');
});

test('cursor-anchored composer reports typed text, not the status line below', async (t) => {
  const screen = CLAUDE_SCREEN.slice();
  screen[2] = '❯ hello world';
  const { manager, reason } = await makeManager(screen, 3, 14);
  if (!manager) return t.skip(reason);

  const composer = manager.getComposerState('t1');
  assert.equal(composer.found, true);
  assert.equal(composer.strategy, 'cursor-prompt');
  assert.equal(composer.isEmpty, false);
  assert.equal(composer.text, 'hello world');
});

test('cursor-anchored composer treats unstyled text starting at the cursor as a ghost suggestion', async (t) => {
  const screen = CLAUDE_SCREEN.slice();
  screen[2] = '❯ git status';
  // Claude leaves the cursor immediately after `❯ ` while painting the
  // suggestion to its right. Snapshot replay can lose the suggestion's dim
  // style, so cursor position is the durable discriminator.
  const { manager, reason } = await makeManager(screen, 3, 3);
  if (!manager) return t.skip(reason);

  const composer = manager.getComposerState('t1');
  assert.equal(composer.found, true);
  assert.equal(composer.strategy, 'cursor-prompt');
  assert.equal(composer.isEmpty, true);
  assert.equal(composer.text, '');
  assert.equal(composer.ghost, 'git status');
});

test('bottom-up fallback skips the bypass-permissions line when the cursor is elsewhere', async (t) => {
  // Cursor parked on the transcript row (no prompt glyph there), so the
  // cursor-prompt strategy cannot fire and the last-resort bottom-up scan runs.
  const { manager, reason } = await makeManager(CLAUDE_SCREEN, 1, 1);
  if (!manager) return t.skip(reason);

  const composer = manager.getComposerState('t1');
  assert.equal(composer.found, true);
  assert.equal(composer.strategy, 'prompt');
  assert.equal(composer.isEmpty, true, 'fallback must land on `❯ `, skipping the ⏵⏵ status line');
  assert.equal(composer.text, '');
});

test("agy's grey box hint is no text typed in it; what was typed still is", async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const rule = '\x1b[90m' + '─'.repeat(60) + '\x1b[0m';
  const screen = (box) => `${rule}\r\n\x1b[94m>\x1b[0m ${box}\r\n${rule}\r\n? for shortcuts\x1b[2;3H`;
  const hint = '\x1b[90mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)\x1b[0m';
  const empty = await composer.readComposerFromSerialized(screen(hint), 100, 10, { cursorGhost: false, greyGhost: true });
  assert.equal(empty.state.found, true);
  assert.equal(empty.state.isEmpty, true, 'the hint is a placeholder');
  assert.equal(empty.full.text, '');
  const claudeRules = await composer.readComposerFromSerialized(screen(hint), 100, 10, { cursorGhost: false });
  assert.equal(claudeRules.state.isEmpty, false, 'only where asked: grey stays text for other agents');
  const typed = await composer.readComposerFromSerialized(screen('continue') + '\x1b[2;11H', 100, 10, { cursorGhost: false, greyGhost: true });
  assert.equal(typed.state.isEmpty, false);
  assert.equal(typed.state.text, 'continue');
  assert.equal(typed.full.text, 'continue');
});

test("a framed card above Claude's input line is not the input box", async (t) => {
  // Claude Code's "Product feedback drafted" panel sits in a ╭╮╰╯ frame above
  // its rule-framed `❯` line; read as the box, the card was typed text and
  // every message for the session waited behind it.
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const w = 70;
  const rule = '─'.repeat(w);
  const card = [
    '╭' + '─'.repeat(w - 2) + '╮',
    '│ ✻ Product feedback drafted: a model named a result by its mechanism │',
    '│ 1 to review · 2 to send · 0 to dismiss' + ' '.repeat(w - 42) + '│',
    '╰' + '─'.repeat(w - 2) + '╯'
  ];
  const screen = (input, cursorCol) => [...card, '', rule, `❯ ${input}`, rule, '  ⏵⏵ auto mode on (shift+tab to cycle) · 1 feedback draft']
    .join('\r\n') + `\x1b[7;${cursorCol}H`;
  // An empty box showing Claude's dim suggestion.
  const empty = await composer.readComposerFromSerialized(screen('\x1b[2msend me the design note\x1b[0m', 3), 80, 12);
  assert.equal(empty.state.found, true);
  assert.notEqual(empty.state.strategy, 'box');
  assert.equal(empty.state.isEmpty, true, 'the card is not typed text, and the suggestion is a ghost');
  assert.equal(empty.full.text, '');
  // What was typed is still read, from the input line.
  const typed = await composer.readComposerFromSerialized(screen('fix the axis labels', 22), 80, 12);
  assert.equal(typed.state.isEmpty, false);
  assert.equal(typed.state.text, 'fix the axis labels');
  assert.equal(typed.full.text, 'fix the axis labels');
  // The cursor elsewhere (a replay can leave it anywhere): the rule above the `❯` line still says so.
  const elsewhere = await composer.readComposerFromSerialized(screen('fix the axis labels', 22) + '\x1b[1;1H', 80, 12, { cursorGhost: false });
  assert.equal(elsewhere.state.text, 'fix the axis labels');
});

test("Claude's input box is found above its subagent list, and a prompt echoed in the transcript is not it", async (t) => {
  // With subagents running, Claude lists them under its status line, which
  // put a tall box out of reach of the bottom-up scan: "the agent's input
  // box isn't on screen", and every message for the session waited.
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const rule = '─'.repeat(70);
  const draft = Array.from({ length: 12 }, (_, i) => (i === 0 ? '❯ ' : '  ') + `line ${i} of a long draft about the base model`);
  const agents = ['  ⏺ main', ...Array.from({ length: 6 }, (_, i) => `  ◯ general-purpose  Reading log ${i}`)];
  const rows = ['❯ [hop message from an agent] an older prompt, echoed in the transcript', '', '⏺ Working on it.', '',
    rule, ...draft, rule, '  ⏵⏵ auto mode on (shift+tab to cycle) · /tasks to see subagents', '', ...agents];
  const lastText = 5 + draft.length - 1; // 1-based row of the draft's last line
  const screen = rows.join('\r\n') + `\x1b[${lastText};${draft[draft.length - 1].length + 1}H`;
  const r = await composer.readComposerFromSerialized(screen, 80, 40);
  assert.equal(r.state.found, true, 'the box above the subagent list');
  assert.match(r.state.text, /^line 0 of a long draft/);
  assert.match(r.full.text, /line 11 of a long draft about the base model$/);
  // No box on screen (a dialog in its place): the echoed prompt is not taken for it.
  const noBox = ['❯ [hop message from an agent] an older prompt, echoed in the transcript', '', ...Array.from({ length: 20 }, (_, i) => `  output ${i}`),
    '  Select a model', '  1. Default', '  2. Opus', ...agents].join('\r\n') + '\x1b[23;3H';
  const n = await composer.readComposerFromSerialized(noBox, 80, 40);
  assert.equal(n.state.found, false);
});

test("a list the agent asks its person to choose from is a question on screen, not a draft", async (t) => {
  // Codex relaunched in another folder asks which one to resume in. Its
  // selected option starts with `›` like its input line, so the options read
  // as typed text: hop pressed its clear-line keys into the menu every few
  // seconds for hours and every message for the session waited behind it.
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const chooser = ['', '  Working directory · resume', '  Session = latest cwd recorded in the resumed session', '  Current = your current working directory', '',
    '› 1. Use session directory (/Users/me/Code/project)', '  2. Use current directory (/Users/me)', '  3. Always use session directory', '  4. Always use current directory', '',
    '  enter continue · esc use session · ⌃c quit'].join('\r\n');
  for (const cursor of ['\x1b[6;1H', '\x1b[24;1H']) {
    const r = await composer.readComposerFromSerialized(chooser + cursor, 146, 24);
    assert.equal(r.state.found, false, 'no input box to type into');
    assert.equal(r.state.menu, true);
    assert.equal(r.full.found, false);
  }
  // Claude's permission prompt, its second option selected.
  const claudeAsk = ['⏺ Bash(rm -rf build)', '', ' Do you want to proceed?', '   1. Yes', ' ❯ 2. Yes, and don\'t ask again for rm commands', '   3. No, and tell Claude what to do differently (esc)', '', ' Esc to cancel · Tab to amend'].join('\r\n');
  const c = await composer.readComposerFromSerialized(claudeAsk, 80, 12);
  assert.equal(c.state.menu, true);
  // A list Codex draws over its transcript (its box still showing below,
  // the cursor hidden): rows come back with index = column, so the list is
  // read whatever else is on its rows — here a wide character before it.
  const over = ['• 模 Interacted with `/root/plots`  Resume paused goal?', '',
    '                                  › 1. Resume goal   Mark it active and continue when idle',
    '• 模型 second run finished a litt   2. Leave paused  Keep it paused; use /goal resume later     ter than the first',
    '  its output matches the first      enter select · esc back', '', '› Ask Codex to do anything'].join('\r\n') + '\x1b[?25l';
  const o = await composer.readComposerFromSerialized(over, 120, 10);
  assert.equal(o.cursorHidden, true);
  assert.equal(o.state.found, true, 'the box below reads as an empty box: the list is what says not to type');
  const standing = require('../lib/standing-answers');
  assert.equal(standing.listOnScreen(o.screen), true);
  assert.equal(o.screen[2].indexOf('›'), 34);
  assert.equal(o.screen[3].indexOf('2.'), 36, 'the same column under a row with wide characters');
  assert.equal(standing.standingStep(o.screen, 'codex', { goalStatus: 'usage_limited' }).ready, true);
  assert.equal((await composer.readComposerFromSerialized(chooser, 146, 24)).cursorHidden, false);
  // A numbered list typed in Codex's own box is still a draft.
  const draft = ['• Done.', '', '› 1. rerun the eval', '  2. then plot the loss', '', '  GPT-6.2-Astra xhigh · ~/Code/project · Main [default]', '  ← for agents · ? for shortcuts'].join('\r\n') + '\x1b[4;25H';
  const d = await composer.readComposerFromSerialized(draft, 100, 12);
  assert.equal(d.state.found, true);
  assert.equal(d.state.menu, undefined);
  assert.equal(d.full.text, '1. rerun the eval\n2. then plot the loss');
});

test("a tall draft in Codex's box, which has no rules round it, is found from the cursor up — blank first row and all", async (t) => {
  // Two of hop's own messages sat unsent in such a box, 23 rows of it: the
  // scan up from the bottom stops short of its `›`, the box read as not on
  // screen, and every message for the session waited behind them.
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const body = Array.from({ length: 22 }, (_, i) => `  row ${i} of a message hop typed and never sent, wrapped by the app at the box width`);
  const rows = ['› an older prompt, echoed in the transcript', '', '• Ran ls results', '  └ a.csv', '', '• Working (20m 04s • esc to interrupt)', '',
    '›', ...body, '', '  GPT-6 high · ~/project', '  tab to queue message'];
  const last = 8 + body.length; // 1-based row of the draft's last line
  const screen = rows.join('\r\n') + `\x1b[${last};${body[body.length - 1].length + 1}H`;
  const r = await composer.readComposerFromSerialized(screen, 120, 50);
  assert.equal(r.state.found, true);
  assert.equal(r.state.isEmpty, false, 'a blank first row is not an empty box');
  assert.match(r.state.text, /^row 0 of a message/);
  assert.equal(r.full.rows, 23);
  assert.match(r.full.text, /row 21 of a message hop typed and never sent, wrapped by the app at the box width$/);
  // The cursor under transcript text, no `›` heading those rows: no box.
  const none = ['› an older prompt, echoed in the transcript', '• Ran ls results', ...body, ''].join('\r\n') + '\x1b[20;5H';
  const n = await composer.readComposerFromSerialized(none, 120, 50);
  assert.equal(n.state.found, false);
  // An ordinary one-line box, and an empty one, read as before.
  const short = ['• Done.', '', '› fix the axis labels', '', '  GPT-6 high · ~/project'].join('\r\n') + '\x1b[3;22H';
  const sh = await composer.readComposerFromSerialized(short, 120, 12, { cursorGhost: false });
  assert.equal(sh.state.text, 'fix the axis labels');
  assert.equal(sh.state.strategy, 'cursor-prompt');
});

// ---- agy: a line break at the start of the box, and a box 18 rows tall -------
// Shapes read off a real agy 1.5.20 screen (2026-11-30). agy shows what is
// typed after a line break on the rows under its `>`, each indented two, and
// echoes every prompt sent under a short rule in its transcript.
const AGY_W = 120;
const agyRule = '─'.repeat(AGY_W);
const agyEcho = ['─'.repeat(60), '> [hop message from session "a" (a Codex agent, not your user).] an earlier message, sent', '  and wrapped under it', '', '  Noted; continuing to drain the queued messages.', ''];
const agyStatus = [' '.repeat(90) + 'auto · Gemini 4 Carbon · high'];
const AGY_OPTS = { cursorGhost: false, greyGhost: true };

test('agy: only the grey scroll marker identifies a hidden start, and vertical bars are text', async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const read = (hint) => composer.readComposerFromSerialized(
    [agyRule, '> ' + hint, '  “one” │ two ┃ three', agyRule, ...agyStatus].join('\r\n') + '\x1b[3;20H', AGY_W, 12, AGY_OPTS);
  const r = await read('\x1b[90m↑ 12 more lines\x1b[0m');
  assert.equal(r.full.scrolled, true);
  assert.equal(r.full.text.trim(), '“one” │ two ┃ three');
  assert.equal((await read('↑ 12 more lines')).full.scrolled, false);
  assert.equal((await read('')).full.scrolled, false);
});

test("agy: text typed after a line break sits under the `>`, and the box is not empty", async (t) => {
  // A line break got into an empty box (two of hop's Enters, read together
  // as a paste). hop's next message went in after it, the box still read as
  // empty ("the message didn't reach the input box"), so no Enter followed.
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const text = ['  [hop message from session "b" (a Codex agent, not your user).] Test 2 producer handoff: please hold the bulk', '  extraction until the scorer supplies its subset map.'];
  const rows = [...agyEcho, agyRule, '>', ...text, agyRule, ...agyStatus];
  const at = `\x1b[${agyEcho.length + 2 + text.length};${text[text.length - 1].length + 1}H`;
  const r = await composer.readComposerFromSerialized(rows.join('\r\n') + at, AGY_W, 30, AGY_OPTS);
  assert.equal(r.state.found, true);
  assert.equal(r.state.isEmpty, false, 'the rows under the `>` are the box too');
  assert.match(r.state.text, /^\[hop message from session "b".*subset map\.$/);
  assert.match(r.full.text, /^\n\[hop message from session "b"/, 'the line break is still there to see');
  assert.equal(r.full.text.replace(/\s+/g, ''), text.join('').replace(/\s+/g, ''));
  // Only the line break in it: nothing typed. (What goes in next is read.)
  const only = [...agyEcho, agyRule, '>', '', agyRule, ...agyStatus].join('\r\n') + `\x1b[${agyEcho.length + 3};3H`;
  const o = await composer.readComposerFromSerialized(only, AGY_W, 30, AGY_OPTS);
  assert.equal(o.state.found, true);
  assert.equal(o.state.isEmpty, true);
  assert.equal(o.full.text, '');
  // An ordinary box reads as before, its text beside the `>`.
  const plain = [...agyEcho, agyRule, '> continue with the next test', '  and report', agyRule, ...agyStatus].join('\r\n') + `\x1b[${agyEcho.length + 3};13H`;
  const p = await composer.readComposerFromSerialized(plain, AGY_W, 30, AGY_OPTS);
  assert.equal(p.state.text, 'continue with the next test and report');
  assert.equal(p.full.text, 'continue with the next test\nand report');
});

test("agy: a box taller than the scan is found by the cursor in it; a prompt echoed in the transcript is not the box", async (t) => {
  // Two of hop's messages, typed one after the other and never sent, made a
  // box 18 rows tall with its `>` 21 rows from the bottom: "the agent's
  // input box isn't on screen", and 17 messages waited behind it.
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const body = Array.from({ length: 17 }, (_, i) => `  row ${i} of two messages hop typed and never sent, wrapped by agy at the width of its box`);
  const swarm = ['  ● Swarm(a board)  auditor: @coordinator · 164 posts · alt+s board · alt+x dismiss', agyRule];
  const rows = [...agyEcho, ...agyEcho, agyRule, '>', ...body, agyRule, ...swarm, ...agyStatus];
  const top = agyEcho.length * 2 + 2; // 1-based row of the `>`
  // agy's cursor was mid-box, not at its end.
  const r = await composer.readComposerFromSerialized(rows.join('\r\n') + `\x1b[${top + 9};51H`, AGY_W, 50, AGY_OPTS);
  assert.equal(r.state.found, true);
  assert.equal(r.state.isEmpty, false);
  assert.equal(r.state.boxTop, top - 1);
  assert.equal(r.full.rows, 18);
  assert.match(r.full.text, /row 0 of two messages[\s\S]*row 16 of two messages hop typed and never sent, wrapped by agy at the width of its box$/);
  assert.doesNotMatch(r.full.text, /Swarm|an earlier message/);
  // The same rows with no cursor in them (the transcript's echoes, each under
  // its rule, with indented rows after it): none of them is the box.
  const echoes = [...agyEcho, ...agyEcho, ...agyEcho, ...Array.from({ length: 24 }, (_, i) => `▸ step ${i}`)];
  const n = await composer.readComposerFromSerialized(echoes.join('\r\n') + '\x1b[40;3H', AGY_W, 50, AGY_OPTS);
  assert.equal(n.state.found, false);
});

test('agy: a tall paste can end in a blank row instead of a bottom rule', async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) return t.skip('xterm-headless unavailable');
  const body = Array.from({ length: 20 }, (_, i) => i === 7 ? '' : '  line ' + i);
  const rows = [...agyEcho, agyRule, '> first line', ...body, '', ...agyStatus];
  const read = (lines, cursor = rows.length - 2) => composer.readComposerFromSerialized(
    lines.join('\r\n') + '\x1b[' + cursor + ';10H', AGY_W, rows.length, AGY_OPTS);
  const box = await read(rows);
  assert.equal(box.state.boxTop, agyEcho.length + 1);
  assert.equal(box.full.text, ['first line', ...body.map(l => l.trim())].join('\n'));
  assert.equal(box.full.scrolled, false);
  assert.equal((await read(rows, rows.length)).state.found, false);
  assert.equal((await read([...rows.slice(0, -1), 'enter Select  esc Close'])).state.found, false);
  assert.equal((await read([...rows.slice(0, -2), '  more text', ...agyStatus])).state.found, false);
});

test('agy: live task rows below the cursor are not part of a draft', async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) return t.skip('xterm-headless unavailable');
  const cron = '  \x1b[33m●\x1b[0m [21:09:04] \x1b[94mcron (every 20 minutes)\x1b[0m \x1b[33mrunning\x1b[0m';
  const footer = '? for shortcuts     auto · Gemini Neon · xhigh · 1 task(s) · /tasks';
  const read = (input, status = cron, last = footer) => composer.readComposerFromSerialized(
    [agyRule, ...input, '', status, agyRule, last].join('\r\n') + '\x1b[' + (input.length + 1) + ';3H', AGY_W, 12, AGY_OPTS);
  const empty = await read(['>']);
  assert.equal(empty.state.isEmpty, true);
  assert.equal(empty.full.text, '');
  const draft = await read(['> my draft', '  continued']);
  assert.equal(draft.full.text, 'my draft\ncontinued');
  assert.equal(draft.state.text, 'my draft continued');
  const tasks = [cron.replace('cron (every 20 minutes)', 'ssh ...'), cron.replace('cron (every 20 minutes)', '1m timer')];
  const busy = await read(['>'], tasks.join('\r\n'), footer.replace('1 task', '2 task'));
  assert.equal(busy.state.isEmpty, true);
  assert.equal(busy.full.text, '');
  assert.match((await read(['>'], cron.replace(/\x1b\[\d+m/g, ''))).full.text, /cron/);
  assert.match((await read(['>'], cron, agyStatus[0])).full.text, /cron/);
});

test('agy: an indented comparison or quote inside a tall input is part of the message', async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) return t.skip('xterm-headless unavailable');
  const body = Array.from({ length: 18 }, (_, i) => '  line ' + i);
  body[7] = '';
  body[10] = '  >0.40 is the threshold';
  body[13] = '  > quoted text';
  const lines = [agyRule, '> first line', ...body, agyRule, '  ● Agent(one)', '  ● Agent(two)', agyRule, ...agyStatus];
  for (const row of [13, 16, 20]) {
    const r = await composer.readComposerFromSerialized(lines.join('\r\n') + `\x1b[${row};6H`, AGY_W, 30, AGY_OPTS);
    assert.equal(r.state.boxTop, 1);
    assert.equal(r.full.rows, 19);
    assert.equal(r.full.text, ['first line', ...body.map(l => l.trim())].join('\n'));
  }
});

test("agy: its unnumbered pickers are a question on screen, not a box with a draft", async (t) => {
  // "> Yes, I trust this folder" read as text typed in the box: a message
  // due would have had that "draft" set aside and Enter pressed on the list.
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const trust = ['Accessing workspace:', '', '/tmp/project', '', 'Do you trust the contents of this project?', '',
    'Antigravity CLI requires permission to read, edit, and execute files here.', '', '> Yes, I trust this folder', '  No, exit', '',
    '  ↑/↓ Navigate · enter Confirm', ...agyStatus];
  const r = await composer.readComposerFromSerialized(trust.join('\r\n') + '\x1b[13;100H', AGY_W, 30, AGY_OPTS);
  assert.equal(r.state.found, false);
  assert.equal(r.state.menu, true);
  assert.equal(r.full.found, false);
});

test("Codex: a line break at the start of its box leaves the `›` alone, and the box is not empty", async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const rows = ['• Done.', '', '›', '  rerun the eval on the held-out set', '  then plot the loss', '', '  GPT-6 high · ~/project'];
  const r = await composer.readComposerFromSerialized(rows.join('\r\n') + '\x1b[5;21H', 100, 12);
  assert.equal(r.state.found, true);
  assert.equal(r.state.isEmpty, false);
  assert.equal(r.state.text, 'rerun the eval on the held-out set then plot the loss');
  // Its status line under an empty box is not text in it.
  const empty = ['• Done.', '', '›', '', '  GPT-6 high · ~/project'].join('\r\n') + '\x1b[3;3H';
  const e = await composer.readComposerFromSerialized(empty, 100, 12);
  assert.equal(e.state.isEmpty, true);
});

// ---- Codex 0.172: its extra-thought list, and a box scrolled past its top ----
// The list's shape is Codex's own (its snapshot of the "safety buffering"
// prompt); the box's is read off a real screen (2026-11-30).
test("Codex's extra-thought list names no keys, and is still a question on screen, not a draft", async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const standing = require('../lib/standing-answers');
  const above = ['  The paired change was +0.00033.', '', '  Worked for 10m 59s • 1:11 AM', ''];
  const withRetry = [...above, '  Giving this request a little extra thought', "  If you'd rather not wait, retry with a faster model. It may be less capable of handling complex requests.", '', '',
    '› 1. Retry with a faster model', '  2. Dismiss and keep waiting', '  3. Learn more', '',
    '  No action is required. Codex will keep waiting, and this menu will close when the response is ready.'];
  const noRetry = [...above, '  Giving this request a little extra thought', '', '', '› 1. Dismiss and keep waiting', '  2. Learn more', '',
    '  No action is required. Codex will keep waiting, and this menu will close when', '  the response is ready.'];
  for (const [rows, glyphRow] of [[withRetry, 9], [noRetry, 8]]) {
    for (const cursor of [`\x1b[${glyphRow};1H`, `\x1b[${glyphRow};3H`, '\x1b[24;1H', '\x1b[?25l']) {
      const r = await composer.readComposerFromSerialized(rows.join('\r\n') + cursor, 120, 24);
      assert.equal(r.state.found, false, 'no input box to type into');
      assert.equal(r.state.menu, true);
      assert.equal(r.full.found, false, 'so nothing reads as a draft to set aside');
    }
  }
  // hop's answer is the one that changes nothing; never the faster model.
  const read = async (rows) => (await composer.readComposerFromSerialized(rows.join('\r\n'), 120, 24)).screen;
  const first = standing.standingStep(await read(withRetry), 'codex', {});
  assert.deepEqual([first.kind, first.selected, first.want, first.keys, first.ready], ['extra-thought', 1, 2, '\x1b[B', false]);
  const moved = withRetry.map((l) => (l.startsWith('› 1.') ? '  1.' + l.slice(4) : l.startsWith('  2.') ? '› 2.' + l.slice(4) : l));
  const second = standing.standingStep(await read(moved), 'codex', {});
  assert.deepEqual([second.keys, second.ready], ['\r', true], 'Enter only once the › is on Dismiss');
  const only = standing.standingStep(await read(noRetry), 'codex', {});
  assert.deepEqual([only.want, only.keys, only.ready], [1, '\r', true]);
  // The same words in the conversation, an input box under them: nothing to answer.
  const quoted = [...moved, '', '› ', '', '  GPT-6 high · ~/project'];
  assert.equal(standing.standingStep(await read(quoted), 'codex', {}), null);
  assert.equal(standing.standingStep(await read(withRetry), 'claude', {}), null);
  // A numbered list typed in Codex's own box, with no such note under it, is still a draft.
  const draft = ['• Done.', '', '› 1. rerun the eval', '  2. then plot the loss', '', '  GPT-6 high · ~/project'].join('\r\n') + '\x1b[4;25H';
  const d = await composer.readComposerFromSerialized(draft, 100, 12);
  assert.equal(d.state.found, true);
  assert.equal(d.full.text, '1. rerun the eval\n2. then plot the loss');
});

test("Codex: a box scrolled past its top says so, by the dim ↑ that ends its first row", async (t) => {
  const composer = require('../lib/composer');
  if (!composer.loadHeadlessTerminal()) { t.skip('xterm-headless unavailable'); return; }
  const W = 100, H = 40;
  const body = Array.from({ length: 26 }, (_, i) => `  row ${i} of a long message hop typed, wrapped by the app at the width of the box`);
  const firstText = '› the first row the box still shows, partway through the message';
  const first = (mark) => firstText + ' '.repeat(W - 1 - firstText.length) + mark;
  // Under the text a blank row with the cursor on it (the line break an early Enter left).
  const screen = (mark) => ['  Worked for 10m 59s • 1:11 AM', '', '⚠ Heads up, you have less than 5% of your weekly limit left.', '', '', first(mark), ...body, '', ''].join('\r\n')
    + `\x1b[${6 + body.length + 1};3H`;
  const r = await composer.readComposerFromSerialized(screen('\x1b[2m↑\x1b[22m'), W, H);
  assert.equal(r.state.found, true);
  assert.equal(r.full.scrolled, true);
  assert.match(r.full.text, /^the first row the box still shows, partway through the message\n?\s*row 0 of a long message/);
  assert.doesNotMatch(r.full.text, /↑/, 'the mark is not text in the box');
  assert.match(r.full.text, /row 25 of a long message hop typed, wrapped by the app at the width of the box$/);
  // No mark: the box shows all it holds. A typed ↑ there (not dim) is text.
  assert.equal((await composer.readComposerFromSerialized(screen(' '), W, H)).full.scrolled, false);
  const typedArrow = await composer.readComposerFromSerialized(screen('↑'), W, H);
  assert.equal(typedArrow.full.scrolled, false);
  const short = ['• Done.', '', '› fix the axis labels', '', '  GPT-6 high · ~/project'].join('\r\n') + '\x1b[3;22H';
  assert.equal((await composer.readComposerFromSerialized(short, 120, 12, { cursorGhost: false })).full.scrolled, false);
});

test("Claude's box scrolled by a tall message (top rule '↑ N more', no ❯ on screen) is read as the box", async () => {
  const composer = require('../lib/composer');
  const rule = '─'.repeat(78);
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(`transcript line ${i}`);
  rows.push('─── ↑ 21 more ' + '─'.repeat(64));
  rows.push('  the third paragraph of the message, wrapped by the app over');
  rows.push('  several rows, each indented under where the prompt glyph was.');
  rows.push('  Signed: lane B.');
  rows.push(rule);
  rows.push('⏵⏵ auto mode on (shift+tab to cycle)');
  const screen = '\x1b[2J\x1b[H' + rows.join('\r\n') + `\x1b[${rows.length - 2};19H`;
  const r = await composer.readComposerFromSerialized(screen, 80, 20);
  assert.equal(r.state.found, true);
  assert.equal(r.state.strategy, 'scrolled');
  assert.equal(r.full.scrolled, true);
  assert.match(r.full.text, /^the third paragraph[\s\S]*Signed: lane B\.$/);
  // No gap after the arrow, as another session drew it.
  const tight = screen.replace('─── ↑ 21 more ', '───↑ 8 more');
  assert.equal((await composer.readComposerFromSerialized(tight, 80, 20)).state.strategy, 'scrolled');
  // A notice of Claude's written into that rule, cut off at the edge (2026-12-26).
  const notice = screen.replace('─── ↑ 21 more ' + '─'.repeat(64), '─── ↑ 22 more  model some-model is not recognized as a known model or cust… ');
  assert.notEqual(notice, screen);
  const n = await composer.readComposerFromSerialized(notice, 80, 20);
  assert.equal(n.state.strategy, 'scrolled');
  assert.match(n.full.text, /^the third paragraph[\s\S]*Signed: lane B\.$/);
});

test("Claude's box under a top rule filled by the conversation's title is read", async () => {
  const composer = require('../lib/composer.js');
  const title = ' a long title that leaves the rule hardly any room at all, cut… ─';
  const draw = (top, cursorRow) => {
    const rows = ['  an earlier answer', '', top, '❯ [hop message from another session] the first line'];
    for (let i = 0; i < 14; i++) rows.push(`  and row ${i} of it`);
    rows.push('─'.repeat(66), '  ⏵⏵ auto mode on (shift+tab to cycle)');
    return '\x1b[2J\x1b[H' + rows.join('\r\n') + `\x1b[${cursorRow};12H`;
  };
  const r = await composer.readComposerFromSerialized(draw(title, 18), 66, 22);
  assert.equal(r.state.found, true);
  assert.equal(r.state.isEmpty, false);
  assert.match(r.full.text, /the first line[\s\S]*and row 13 of it$/);
  // The same rows with the cursor elsewhere, or with no rule above: not a box.
  assert.equal((await composer.readComposerFromSerialized(draw(title, 1), 66, 22)).state.found, false);
  assert.equal((await composer.readComposerFromSerialized(draw('  plain words', 18), 66, 22)).state.found, false);
});
