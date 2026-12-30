'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readDialog, answerDialog } = require('../lib/dialog.js');

const rule = '─'.repeat(110);
const permission = ['❯ Make the folder', '  Creating the folder', rule, ' Bash command', '', ' Create directory out', ' ' + '╌'.repeat(100), ' mkdir out', ' ' + '╌'.repeat(100),
    ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow access to /work from this project', '   3. No', '', ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel', '', ''];
const codex = ['• I’ll ask first.', '', '    ▸ Running mkdir out', '', '  Would you like to run the following command?', '', '  Environment: local', '', '  Reason: May I make it?', '', '  $ mkdir out', '',
    '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for commands that start with `mkdir", '     out` (p)', '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'];
const ticks = (at, on, submit) => [rule, '  Ask · Extras', '', '  Which extras do you want?', '',
    ...['Legend', 'Grid'].flatMap((o, i) => [`  ${at === i + 1 ? '❯' : ' '} ${i + 1}. [${on.includes(i + 1) ? '✔' : ' '}] ${o}`, `           About ${o}`]), `  ${submit ? '❯' : ' '}    Submit`, '', '  ↑/↓ to navigate · space to toggle · esc to cancel'];

test('an open question is read with what it is about and its choices', () => {
    const p = readDialog(permission);
    assert.equal(p.question, 'Do you want to proceed?');
    assert.match(p.detail, /^Bash command\n[^]*mkdir out$/);
    assert.deepEqual(p.options.map((o) => o.label), ['Yes', 'Yes, and always allow access to /work from this project', 'No']);
    assert.equal(p.selected, 1);
    const c = readDialog(codex);
    assert.equal(c.question, 'Would you like to run the following command?');
    assert.match(c.detail, /\$ mkdir out$/);
    assert.doesNotMatch(c.detail, /Running/);
    assert.deepEqual(c.options.map((o) => o.label), ['Yes, proceed', "Yes, and don't ask again for commands that start with `mkdir", 'No, and tell Codex what to do differently']);
    assert.equal(c.options[1].note, 'out` (p)');
    const t = readDialog(ticks(1, [2]));
    assert.equal(t.multi, true);
    assert.deepEqual(t.options.map((o) => [o.label, o.note, o.checked]), [['Legend', 'About Legend', false], ['Grid', 'About Grid', true]]);
    assert.equal(t.sig, readDialog(ticks(2, [])).sig, 'ticks and the highlight do not make it another question');
});

test('a list that is only talked about is not a question', () => {
    assert.equal(readDialog([...permission.slice(0, -2), rule, '❯ ', rule, '  ? for shortcuts']), null);
    assert.equal(readDialog(['1. One', '2. Two', 'esc to cancel']), null);
    assert.equal(readDialog([]), null);
});

test('Enter is pressed only in the question that was shown, with the choice highlighted', async () => {
    const run = (rows, choice, onKey) => {
        const keys = [];
        return answerDialog(choice, { read: async () => rows.now, press: async (k) => { keys.push(k); onKey?.(k); }, wait: async () => {} }).then((r) => ({ ...r, keys }));
    };
    const { sig } = readDialog(permission);
    const moved = await run({ now: codex }, { sig, op: 'choose', n: 1 });
    assert.equal(moved.ok, false);
    assert.deepEqual(moved.keys, []);
    assert.equal(moved.dialog.question, 'Would you like to run the following command?');
    // The arrows do nothing here: no Enter, on whatever is highlighted.
    const stuck = await run({ now: permission }, { sig, op: 'choose', n: 3 });
    assert.equal(stuck.ok, false);
    assert.ok(!stuck.keys.includes('\r'));
    // Another question takes its place as the highlight moves: no Enter.
    const rows = { now: permission };
    const swapped = await run(rows, { sig, op: 'choose', n: 3 }, () => { rows.now = codex; });
    assert.equal(swapped.ok, false);
    assert.ok(!swapped.keys.includes('\r'));
    // A list of ticks: → reaches its Submit row, Enter hands it in.
    const list = { now: ticks(1, [2]) };
    const sent = await run(list, { sig: readDialog(list.now).sig, op: 'next' }, (k) => { list.now = k === '\r' ? ['done'] : ticks(0, [2], true); });
    assert.equal(sent.ok, true);
    assert.deepEqual(sent.keys, ['\x1b[C', '\r']);
    assert.equal(sent.dialog, null);
});
