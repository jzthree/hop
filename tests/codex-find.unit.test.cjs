// Codex's full-transcript Find line is no input box (hop: codexFindUp).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
const start = src.indexOf('function codexFindUp(');
const end = src.indexOf('\n}\n', start) + 3;
const codexFindUp = new Function(`${src.slice(start, end)}; return codexFindUp;`)();

test("Codex's transcript Find at the bottom of the screen is recognized", () => {
  const screen = [
    '    maintaining the mark remains unproven.',
    ' ',
    ' Find: only. -- H3k9me3',
    ' No matches · full transcript · esc cancel'
  ].join('\n');
  assert.equal(codexFindUp(screen), true);
  assert.equal(codexFindUp('…\n Find: \n Type to find · esc cancel'), true);
});

test('a reply that mentions Find, or the usual box, is not it', () => {
  assert.equal(codexFindUp('Find: the bug was in the parser\n\n› Ask Codex to do anything\n  GPT high · ~/x\n  ? for shortcuts'), false);
  assert.equal(codexFindUp('› Ask Codex to do anything\n  ? for shortcuts'), false);
});

test("Codex's transcript view without Find is recognized too", () => {
  assert.equal(codexFindUp('    persists, the site explains binding\n \n ↑/↓ read · f3 find · Tab link · ⌃x [ select · Esc close'), true);
});

test("Codex's side pane is recognized, an approval prompt is not", () => {
  assert.equal(codexFindUp('| ·PLAN.md  Code/h3k9\n ↓\n enter open · esc back · ↑/↓ move · ⌃x - hide pane'), true);
  assert.equal(codexFindUp('Allow command?\n› 1. Yes\n  2. No\n Press enter to confirm or esc to cancel'), false);
});
