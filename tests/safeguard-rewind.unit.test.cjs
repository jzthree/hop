'use strict';
// lib/safeguard-rewind.js: a safeguard flag read off a conversation's end,
// and Claude Code 2.1.352's /rewind screens.
const test = require('node:test');
const assert = require('node:assert/strict');
const { flagStop, promptKey, rewindPicker, rewindConfirmStep, repliedSince, UP, DOWN } = require('../lib/safeguard-rewind');

const rec = (o) => JSON.stringify(o);
const user = (text, ts) => rec({ type: 'user', timestamp: ts, message: { role: 'user', content: text } });
const reply = (text, ts) => rec({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text }] } });
const flag = (ts) => rec({ type: 'assistant', timestamp: ts, isApiErrorMessage: true, error: 'invalid_request', message: { content: [{ type: 'text', text: "API Error: Opus 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). … Details: `[bio]`" }] } });

test('a flag at the end of the conversation, with the message it stopped', () => {
  const tail = [user('hello', '2026-12-18T10:00:00Z'), reply('hi', '2026-12-18T10:00:01Z'), user('Hourly watch: check the run', '2026-12-18T11:00:00Z'), flag('2026-12-18T11:00:02Z'), rec({ type: 'system', subtype: 'x' })].join('\n');
  const f = flagStop(tail);
  assert.equal(f.category, 'bio');
  assert.equal(f.prompt, 'Hourly watch: check the run');
  assert.equal(f.at, Date.parse('2026-12-18T11:00:02Z'));
  assert.equal(flagStop([flag('2026-12-18T11:00:02Z'), reply('done', '2026-12-18T11:05:00Z')].join('\n')), null, 'answered since');
  assert.equal(repliedSince([flag('2026-12-18T11:00:02Z'), reply('done', '2026-12-18T11:05:00Z')].join('\n'), Date.parse('2026-12-18T11:01:00Z')), true);
  assert.equal(repliedSince(tail, Date.parse('2026-12-18T10:30:00Z')), false);
});

test('a message is the same message however it is wrapped', () => {
  assert.equal(promptKey('Hourly watch:\n check  the run'), promptKey('Hourly watch: check the run'));
  assert.notEqual(promptKey('continue'), promptKey('continue please'));
  assert.equal(promptKey('  '), null);
});

const picker = (sel) => ['⏺ gamma', '▔'.repeat(40), '  Rewind', '  Restore the code and/or conversation to the point before…',
  `  ${sel === 0 ? '❯' : ' '} Say just: alpha`, '    No code changes', `  ${sel === 1 ? '❯' : ' '} Say just: beta`, '    No code changes',
  `  ${sel === 2 ? '❯' : ' '} (current)`, '  ↑/↓ to navigate · enter to continue · esc to cancel'];
test('the rewind list', () => {
  assert.deepEqual(rewindPicker(picker(2)), { selected: '(current)', atCurrent: true });
  assert.deepEqual(rewindPicker(picker(1)), { selected: 'Say just: beta', atCurrent: false });
  assert.equal(rewindPicker(['❯ hello']), null);
});

const confirm = (sel) => ['  Rewind', '  Restore to the point before you sent this message:', '  │ Say just: beta', '  The conversation goes back to before this message.',
  ...['Restore code and conversation', 'Restore conversation', 'Restore code', 'Never mind'].map((t, i) => `  ${sel === i ? '❯' : ' '} ${i + 1}. ${t}`),
  '  enter to confirm · esc to go back'];
test('its confirmation: Restore conversation only, never the code', () => {
  assert.deepEqual(rewindConfirmStep(confirm(0)), { keys: DOWN, ready: false, enter: '\r' });
  assert.equal(rewindConfirmStep(confirm(1)).ready, true);
  assert.equal(rewindConfirmStep(confirm(3)).keys, UP + UP);
  assert.equal(rewindConfirmStep(confirm(0).map((l) => l.replace('2. Restore conversation', '2. Something else'))), null);
});
