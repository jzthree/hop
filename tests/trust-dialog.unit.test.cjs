const test = require('node:test');
const assert = require('node:assert/strict');
const { trustDialogAnswer, trustDialogUp } = require('../lib/trust-dialog');

const classic = `
 Quick safety check
 Accessing workspace: /Users/me/proj
 Is this a project you created or one you trust?
 ❯ 1. Yes, proceed
   2. No, exit
`;
const preapproval = `
 ⚠ This folder pre-approves 15 tool permissions in .claude/settings.json:
 mcp__x__read, mcp__y__write, and 7 more
 These will apply without asking. Only proceed if you trust this configuration.
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel
`;

test('classic numbered dialog: type the number of the yes option, only for the session\'s own workspace', () => {
    const ours = trustDialogAnswer(classic, '/Users/me/proj');
    assert.equal(ours.input, '1\r');
    assert.equal(ours.asked, '/Users/me/proj');
    assert.equal(ours.ours, true);
    assert.equal(trustDialogAnswer(classic, '/Users/me/elsewhere').ours, false);
});

test('pre-approval dialog is an arrow selector with "No, exit" highlighted: Down then Enter (the motif regression)', () => {
    const a = trustDialogAnswer(preapproval, '/Users/me');
    assert.equal(a.preapproval, true);
    assert.equal(a.input, '\x1b[B\r');
    assert.equal(a.asked, null);   // names no path: the folder is the launch directory
    assert.equal(a.ours, true);
});

test('a selector already highlighting yes needs only Enter', () => {
    const t = preapproval.replace('❯ No, exit', '  No, exit').replace('  Yes, I trust', '❯ Yes, I trust');
    assert.equal(trustDialogAnswer(t, '/Users/me').input, '\r');
});

test('a numbered pre-approval layout takes its number', () => {
    const t = preapproval.replace('❯ No, exit', '  1. No, exit').replace('  Yes, I trust', '❯ 2. Yes, I trust');
    assert.equal(trustDialogAnswer(t, '/Users/me').input, '2\r');
});

test('a dialog on screen is told by its rows: heading or options that begin a row', () => {
    assert.equal(trustDialogUp(classic), true);
    assert.equal(trustDialogUp(preapproval), true);
    assert.equal(trustDialogUp('│ ❯ 1. Yes, I trust this folder │\n│   2. No, exit │'), true);
    // Half drawn (heading only, or one option) still counts: nothing is typed into it.
    assert.equal(trustDialogUp('  Quick safety check: Is this a project you created or one you trust?'), true);
    assert.equal(trustDialogUp('   Yes, I trust this folder'), true);
    // Layout gaps collapsed by the screen reader.
    assert.equal(trustDialogUp(' ❯1.Yes,Itrustthisfolder'), true);
});

test('the dialog\'s words inside a reply are not a dialog (2026-11-30: a reply quoting the options held all messages to that session)', () => {
    assert.equal(trustDialogUp(' - Antigravity\'s pickers: a list such as "Yes, I trust this folder / No, exit" is now read as a question on screen.'), false);
    assert.equal(trustDialogUp('⏺ Claude Code shows "Quick safety check" before anything else.'), false);
    assert.equal(trustDialogUp("tests/account-continue.unit.test.cjs:52:    '❯ 1. Yes, I trust this folder',"), false);
    assert.equal(trustDialogUp('     60 + * ("Quick safety check…", "❯ 1. Yes, I trust this folder", "  No, exit").'), false);
    assert.equal(trustDialogUp(''), false);
});

// A reply can begin a row with the dialog's words (a numbered list, a quoted
// screen, a line that wraps there). What tells it from the dialog is what is
// under it: a conversation has the app's input line there, a dialog has not.
// hop types the answer into a dialog and takes a session parked at one for
// restartable, so this is what keeps both away from a session at work.
test('the dialog\'s rows with the input line under them are a conversation about it', () => {
    const box = ['', '────────────────────────────────', '❯ ', '────────────────────────────────', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'];
    const list = ['⏺ Claude Code asks, for /Users/me/proj:', '', '  Quick safety check: Is this a project you created or one you trust?', '  1. Yes, I trust this folder', '  2. No, exit'];
    assert.equal(trustDialogUp([...list, ...box].join('\n')), false);
    // A quoted screen, highlight mark and all; and a draft in the box.
    assert.equal(trustDialogUp([' ❯ 1. Yes, I trust this folder', '   2. No, exit', ' Enter to confirm · Esc to cancel', '', '❯ so which did it choose', '  ⏵⏵ bypass permissions on'].join('\n')), false);
    // Above another question of Claude's (a permission prompt): not this dialog either.
    assert.equal(trustDialogUp(['  2. No, exit', '', '⏺ Bash(rm -rf build)', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)'].join('\n')), false);
    // The dialog itself: its own ❯ is on one of its rows, nothing under them but the key hint.
    assert.equal(trustDialogUp(classic), true);
    assert.equal(trustDialogUp(preapproval), true);
    assert.equal(trustDialogUp([' Accessing workspace:', '', ' /Users/me/proj', '', ' Quick safety check: Is this a project you created or one you trust?', '', ' ❯ 1. Yes, I trust this folder', '   2. No, exit', '', ' Enter to confirm · Esc to cancel'].join('\n')), true);
});

test("agy's trust question is told the same way, by its own input line (>)", () => {
    const dialog = ['Accessing workspace:', '', '/work/project-a', '', 'Do you trust the contents of this project?', '', '> Yes, I trust this folder', '  No, exit', '', '  ↑/↓ Navigate · enter Confirm'];
    assert.equal(trustDialogUp(dialog.join('\n'), '>'), true);
    assert.equal(trustDialogUp(dialog.slice(0, 7).join('\n'), '>'), true, 'half drawn');
    const onNo = dialog.map((l) => (l === '> Yes, I trust this folder' ? '  Yes, I trust this folder' : l === '  No, exit' ? '> No, exit' : l));
    assert.equal(trustDialogUp(onNo.join('\n'), '>'), true);
    // A reply that lists the options, agy's box under it.
    const talk = ['  After an account move agy asks "Do you trust the contents of this project?" with:', '  Yes, I trust this folder', '  No, exit', '', '─'.repeat(60), '> ', '─'.repeat(60), '  auto · high'];
    assert.equal(trustDialogUp(talk.join('\n'), '>'), false);
});

// Claude Code 2.1.35x, after hop moved a session launched in the home folder (2026-12-19).
const named = (folder) => `
 Trust this folder?
 ${folder}
 This is your home folder, so Yes lasts for this session only.
 Files here can run code without asking. https://code.claude.com/docs/en/permissions
 ❯ No, exit
   Yes, I trust this folder
 enter to confirm · esc to cancel
`;
test('"Trust this folder?" names the folder on the row under it: yes for the session\'s own folder only', () => {
    const a = trustDialogAnswer(named('/Users/me'), '/Users/me');
    assert.deepEqual([a.asked, a.ours, a.input], ['/Users/me', true, '\x1b[B\r']);
    assert.equal(trustDialogAnswer(named('/Users/me/other'), '/Users/me').ours, false);
    assert.equal(trustDialogAnswer(named('~'), require('os').homedir()).ours, true);
    assert.equal(trustDialogAnswer(named('/Users/me/very/long/pa…'), '/Users/me/very/long/path').ours, false, 'a path cut short names no folder for sure');
    assert.equal(trustDialogUp(named('/Users/me')), true);
});

test('a folder with a space in its name is read whole (2026-12-27: its session sat at the question after every move)', () => {
    const { trustDialogWorkspace } = require('../lib/trust-dialog');
    const own = `${require('os').homedir()}/Code/note book 2`;
    const asks = (row) => ` Trust this folder?\n ${row}\n\n ❯ 1. Yes, I trust this folder\n   2. No, exit`;
    assert.equal(trustDialogAnswer(asks('~/Code/note book 2'), own).ours, true);
    assert.equal(trustDialogAnswer(asks(own), own).ours, true);
    assert.equal(trustDialogAnswer(` │ Accessing workspace: /srv/a b/c   │\n ❯ 1. Yes, proceed\n   2. No, exit`, '/srv/a b/c').ours, true);
    assert.equal(trustDialogWorkspace(' Accessing workspace:\n\n /srv/x y'), '/srv/x y');
    assert.equal(trustDialogWorkspace(' Accessing workspace:\n\n Is this yours? /srv/x'), null);
    // Its first word alone is another folder, and so is a longer name.
    assert.equal(trustDialogAnswer(asks('~/Code/note'), own).ours, false);
    assert.equal(trustDialogAnswer(asks('~/Code/note book 21'), own).ours, false);
    assert.equal(trustDialogAnswer(asks('~/Code/note book…'), own).ours, false);
    // Too long for a narrow screen: the rows together, only when they spell the session's own.
    assert.equal(trustDialogAnswer(asks('~/Code/note bo\n ok 2'), own).ours, true);
    assert.equal(trustDialogAnswer(asks('~/Code/note\n book 2'), own).ours, true);
    assert.equal(trustDialogAnswer(asks('~/Code/note bo\n ok 3'), own).ours, false);
});
