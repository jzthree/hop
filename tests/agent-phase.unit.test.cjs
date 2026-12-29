// The wall's three agent colours — working / done / done-and-read — decided
// from the records hop keeps, the same way for the web and the phone.
const test = require('node:test');
const assert = require('node:assert/strict');
const { agentPhase, screenSaysWorking } = require('../lib/agent-phase');

const NOW = 1_800_000_000_000;
const s = (o) => agentPhase({ agent: 'claude', now: NOW, ...o });

test('a plain shell has no phase', () => {
  assert.deepEqual(agentPhase({ agent: null, turnAt: NOW - 1000, lastActivityAt: NOW, now: NOW }), { phase: null, turnSeen: true });
});

test('claude with the prompt hook: a prompt newer than the last turn end is WORKING while the screen moves', () => {
  assert.equal(s({ turnAt: NOW - 60_000, promptAt: NOW - 5_000, lastActivityAt: NOW - 2_000 }).phase, 'working');
  // Thinking for a while with a slow spinner still counts.
  assert.equal(s({ turnAt: NOW - 60_000, promptAt: NOW - 30_000, lastActivityAt: NOW - 20_000 }).phase, 'working');
});

test('an interrupted prompt (dead quiet for long) is not working forever', () => {
  const r = s({ turnAt: NOW - 600_000, promptAt: NOW - 300_000, lastActivityAt: NOW - 120_000, lastUserSeenAt: NOW - 100_000 });
  assert.equal(r.phase, 'done');
  assert.equal(r.turnSeen, true);
});

test('codex (no prompt hook): output flowing after the last turn ended is WORKING', () => {
  assert.equal(agentPhase({ agent: 'codex', turnAt: NOW - 60_000, lastActivityAt: NOW - 3_000, now: NOW }).phase, 'working');
});

test('the final render right after the Stop hook is the turn\'s own output, not a new turn', () => {
  assert.equal(s({ turnAt: NOW - 3_000, lastActivityAt: NOW - 2_200 }).phase, 'done');
});

test('quiet after a turn is DONE; unread until a user client has been on it since', () => {
  assert.deepEqual(s({ turnAt: NOW - 60_000, lastActivityAt: NOW - 61_000, lastUserSeenAt: NOW - 120_000 }), { phase: 'done', turnSeen: false });
  assert.deepEqual(s({ turnAt: NOW - 60_000, lastActivityAt: NOW - 61_000, lastUserSeenAt: NOW - 30_000 }), { phase: 'done', turnSeen: true });
  assert.deepEqual(s({ turnAt: NOW - 60_000, lastActivityAt: NOW - 61_000, lastUserSeenAt: 0 }), { phase: 'done', turnSeen: false });
});

test('a user attached right now has read whatever just finished', () => {
  assert.deepEqual(s({ turnAt: NOW - 1_000, lastActivityAt: NOW - 2_000, lastUserSeenAt: 0, userAttached: true }), { phase: 'done', turnSeen: true });
});

test('an agent session that has never completed a turn and is quiet has no phase', () => {
  assert.equal(s({ turnAt: 0, lastActivityAt: NOW - 60_000 }).phase, null);
  assert.equal(s({ turnAt: 0, lastActivityAt: NOW - 1_000 }).phase, 'working');
});

test('the live screen decides when it was read: an idle composer is DONE however recent the repaint', () => {
  // Codex idle at "› Ask Codex to do anything", tips rotating, user typing: fresh output, no turn.
  const r = agentPhase({ agent: 'codex', turnAt: NOW - 60_000, lastActivityAt: NOW - 1_000, lastUserSeenAt: NOW, screenWorking: false, now: NOW });
  assert.equal(r.phase, 'done');
  // A silent long think still shows "esc to interrupt": working, whatever the timestamps say.
  assert.equal(s({ turnAt: NOW - 60_000, lastActivityAt: NOW - 120_000, screenWorking: true }).phase, 'working');
  // No screen read (null): the timing rules apply as before.
  assert.equal(agentPhase({ agent: 'codex', turnAt: NOW - 60_000, lastActivityAt: NOW - 1_000, screenWorking: null, now: NOW }).phase, 'working');
});

test('screenSaysWorking reads both TUIs\' in-flight line', () => {
  assert.equal(screenSaysWorking('⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt · ← 1 agent'), true);
  assert.equal(screenSaysWorking('• Working (12s • esc to interrupt)'), true);
  assert.equal(screenSaysWorking('› Ask Codex to do anything\n  ? for shortcuts'), false);
  // Antigravity: its spinner line, recorded live; its idle box is not working.
  assert.equal(screenSaysWorking('> Count from 1 to 40\n⣾  Loading...\n▸ Now reply (alt+m to send immediately)'), true);
  assert.equal(screenSaysWorking('  ⣽ Thinking... (4s)'), true);
  assert.equal(screenSaysWorking('> \n────\n? for shortcuts      Gemini 4 Carbon · medium'), false);
  assert.equal(screenSaysWorking('see ⣾ in the docs'), false);
  assert.equal(screenSaysWorking(''), false);
});

test('the preliminary activity check includes every potentially working session, even near both time boundaries', () => {
  const { mayBeWorking, WORKING_RECENT_MS, PROMPT_STALE_MS } = require('../lib/agent-phase');
  assert.equal(mayBeWorking(undefined, NOW), false);
  assert.equal(mayBeWorking(0, NOW), false);
  for (const age of [-1, 0, WORKING_RECENT_MS - 1, WORKING_RECENT_MS, PROMPT_STALE_MS - 1, PROMPT_STALE_MS, PROMPT_STALE_MS + 1]) {
    const lastActivityAt = NOW - age;
    const possible = [0, NOW - 1].some(promptAt =>
      s({ promptAt, lastActivityAt, turnAt: NOW - 100000 }).phase === 'working');
    assert.equal(mayBeWorking(lastActivityAt, NOW), possible);
  }
});
