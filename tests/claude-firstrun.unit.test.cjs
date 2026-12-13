// Claude Code's first-run screens, as hop reads them off a relaunched session.
const test = require('node:test');
const assert = require('node:assert/strict');
const { firstRunStep, limitMenuStep } = require('../lib/claude-firstrun');

const UP = '\x1b[A', DOWN = '\x1b[B', ENTER = '\r', ESC = '\x1b';

// As captured (2.1.332) from a session hop moved into a new account folder.
const THEME = ` Let's get started.
 Choose the text style that looks best with your terminal
 To change this later, run /theme
 Auto (match terminal)
 Dark mode
 Light mode
 Dark mode (colorblind-friendly)
 ❯ ✔ Light mode (colorblind-friendly)
 Dark mode (ANSI colors only)
 Light mode (ANSI colors only)
 ╌╌╌╌╌╌╌╌╌╌
 1 function greet() {
 Syntax theme: GitHub (ctrl+t to disable)`;

const CHROME = ` Claude in Chrome extension detected
 Claude will use your Chrome browser by default — navigating sites, filling forms, and capturing screenshots in your existing session.
 ❯ No, keep browser tools off
 Yes, use my browser
 Enter to confirm · Esc to keep browser tools off`;

const NOTES = ` Security notes:
 1. Claude can make mistakes.
 You're responsible for Claude's actions and should always
 review them, especially when running code.
 Press Enter to continue…`;

const TERMINAL = ` Use Claude Code's terminal setup?
 Recommended for your terminal:
 ❯ 1. Yes, use recommended settings
 2. No, maybe later with /terminal-setup`;

test('theme picker: the person\'s own theme, chosen by moving the cursor onto it', () => {
  assert.deepEqual(firstRunStep(THEME, { theme: 'dark-daltonized' }), { kind: 'theme', keys: UP + ENTER });
  assert.deepEqual(firstRunStep(THEME, { theme: 'light-ansi' }), { kind: 'theme', keys: DOWN + DOWN + ENTER });
  assert.deepEqual(firstRunStep(THEME, { theme: 'light-daltonized' }), { kind: 'theme', keys: ENTER }, 'already on it');
  assert.deepEqual(firstRunStep(THEME, {}), { kind: 'theme', keys: ENTER }, 'no preference known: keep the picker\'s');
  assert.deepEqual(firstRunStep(THEME, { theme: 'no-such' }), { kind: 'theme', keys: ENTER });
});

test('Chrome prompt: browser tools stay off', () => {
  assert.deepEqual(firstRunStep(CHROME), { kind: 'chrome', keys: ESC });
  // The same question without "Esc to keep browser tools off" named: the ❯ goes to "No", then Enter.
  const picker = CHROME.replace(' ❯ No, keep browser tools off\n Yes, use my browser', ' No, keep browser tools off\n ❯ Yes, use my browser').replace('Esc to keep browser tools off', 'Esc to cancel');
  assert.deepEqual(firstRunStep(picker), { kind: 'chrome', keys: UP + ENTER });
  // The notice Claude Code 2.1.332 shows once in a folder (as captured from a
  // session hop moved to another account: it sat there for a day and a half).
  const notice = `────────────────────────────────────────
  Claude in Chrome

  Claude can use Chrome through its extension: open sites, fill forms, take screenshots, record GIFs, and read console logs and network
  requests.

  Claude Code asks before Claude browses, clicks, or types on a site, unless your permission mode or a rule in /permissions answers for
  you. Sites you approved in the extension don't carry over.

  For more info, use /chrome or visit https://code.claude.com/docs/en/chrome

  Enter to continue · Esc to close`;
  assert.deepEqual(firstRunStep(notice), { kind: 'chrome-notice', keys: ESC });
  // The words in a conversation are not the notice.
  assert.equal(firstRunStep('⏺ Claude in Chrome lets Claude can use Chrome through its extension.\n❯ '), null);
});

test('security notes: Enter; terminal setup: No, never a change to the terminal', () => {
  assert.deepEqual(firstRunStep(NOTES), { kind: 'notes', keys: ENTER });
  assert.deepEqual(firstRunStep(TERMINAL), { kind: 'terminal-setup', keys: DOWN + ENTER });
});

test('anything else is the person\'s to answer', () => {
  assert.equal(firstRunStep(' Quick safety check: Is this a project you created or one you trust?\n ❯ No, exit\n Yes, I trust this folder'), null);
  assert.equal(firstRunStep(' Allow external CLAUDE.md file imports?\n ❯ No, disable external imports'), null);
  assert.equal(firstRunStep('❯ run M2\n⏵⏵ auto mode on'), null);
  assert.equal(firstRunStep(''), null);
});

// As on four sessions' screens (2026-11-28), under the limit notice.
const LIMIT = (sel) => `  ⎿  You've hit your Fable limit · resets Dec 4 at 8am (America/Chicago)
     /usage-credits to finish what you’re working on.
${'▔'.repeat(60)}
  What do you want to do?
  ${sel === 1 ? '❯' : ' '} 1. Stop and wait for limit to reset
  ${sel === 2 ? '❯' : ' '} 2. Wait here, then continue automatically at Dec 4 at 8am
  ${sel === 3 ? '❯' : ' '} 3. Switch to usage credits
  Enter to confirm · Esc to cancel`;

test('usage-limit question: always 1, Stop and wait — Enter once the ❯ is on it, never usage credits', () => {
  assert.deepEqual(limitMenuStep(LIMIT(1)), { kind: 'limit', selected: 1, keys: ENTER });
  assert.deepEqual(limitMenuStep(LIMIT(3)), { kind: 'limit', selected: 3, keys: UP + UP }, 'moved up only; Enter after a fresh read');
  // Not the question: the notice alone, another picker, its first option reworded.
  assert.equal(limitMenuStep(LIMIT(1).split('\n').slice(0, 2).join('\n')), null);
  assert.equal(limitMenuStep(' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel'), null);
  assert.equal(limitMenuStep(LIMIT(1).replace('Stop and wait for limit to reset', 'Switch to usage credits now')), null);
  assert.equal(firstRunStep(LIMIT(1)), null, 'not a first-run screen');
});

test('a conversation resumed under another login is copied to it and continued', () => {
  const { firstRunStep } = require('../lib/claude-firstrun');
  const scr = ['This session belongs to another account', '', 'Started as    another account', 'Logged in as  person@example.org (Lab)', '',
    '❯ Exit Claude Code', '  Change login', '  Copy to person@example.org (Lab) and continue', '', 'enter to confirm · esc to exit'].join('\n');
  assert.deepEqual(firstRunStep(scr), { kind: 'other-account', keys: '\x1b[B\x1b[B\r' });
});
