// Token use per conversation, from the agents' own records (lib/session-usage.js)
// and the index that reads them on from run to run (scripts/session-usage-index.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { claudeEvent, codexEvent, estimateCost, betterCopy, report, DAY_MS } = require('../lib/session-usage');
const { runIndex } = require('../scripts/session-usage-index');

const iso = (ms) => new Date(ms).toISOString();
const claudeLine = (id, ts, u, extra = {}) => ({ type: 'assistant', sessionId: 'conv-1', cwd: '/w/proj', timestamp: iso(ts), message: { id, model: extra.model || 'claude-opus-4-6', usage: u }, ...extra.rec });
const tokenCount = (ts, total, last) => ({ timestamp: iso(ts), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });

test('Claude: an assistant message\'s usage, cache reads and writes inside its input; a message without usage is nothing', () => {
  const T = Date.parse('2026-11-28T10:00:00Z');
  const e = claudeEvent(claudeLine('msg_1', T, { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 50 }));
  assert.deepEqual([e.id, e.session, e.cwd, e.ts, e.input, e.output, e.cached, e.written], ['claude:msg_1', 'conv-1', '/w/proj', T, 1210, 50, 1000, 200]);
  // opus-4-6: $5 in, $0.50 cached, $25 out per million; a 5 min write 1.25x.
  assert.ok(Math.abs(e.cost - (10 * 5 + 1000 * 0.5 + 200 * 5 * 1.25 + 50 * 25) / 1e6) < 1e-12);
  // A model without a listed price is unpriced, not guessed.
  assert.equal(claudeEvent(claudeLine('m2', T, { input_tokens: 1, output_tokens: 1 }, { model: 'claude-fable-5-2' })).cost, null);
  assert.equal(claudeEvent({ type: 'user', timestamp: iso(T), message: { id: 'x', usage: { input_tokens: 5 } } }), null);
  assert.equal(claudeEvent(claudeLine('m3', T, { input_tokens: 0, output_tokens: 0 })), null, 'a synthetic notice with no tokens');
  // A subagent's record is spend too, under the main conversation.
  assert.equal(claudeEvent(claudeLine('m4', T, { input_tokens: 3, output_tokens: 1 }, { rec: { isSidechain: true } })).session, 'conv-1');
});

test('Codex: tokens between cumulative totals; a repeated total is nothing; a total that went back uses the record\'s own', () => {
  const T = Date.parse('2026-11-28T10:00:00Z');
  const st = {};
  assert.equal(codexEvent({ type: 'session_meta', payload: { id: 'thread-9', cwd: '/w/codexproj' } }, st), null);
  assert.equal(codexEvent({ type: 'turn_context', payload: { model: 'gpt-5.5', service_tier: 'fast' } }, st), null);
  const tot = (i, o, c) => ({ input_tokens: i, output_tokens: o, cached_input_tokens: c });
  // The first count in a read: its own last_token_usage.
  const a = codexEvent(tokenCount(T, tot(1000, 100, 400), tot(1000, 100, 400)), st);
  assert.deepEqual([a.session, a.cwd, a.model, a.input, a.output, a.cached], ['thread-9', '/w/codexproj', 'gpt-5.5', 1000, 100, 400]);
  assert.ok(Math.abs(a.cost - ((600 * 125 + 400 * 12.5 + 100 * 750) * 2.5) / 1e6) < 1e-12, 'fast tier');
  // The difference from the last total.
  const b = codexEvent(tokenCount(T + 1000, tot(1500, 160, 600), tot(500, 60, 200)), st);
  assert.deepEqual([b.input, b.output, b.cached], [500, 60, 200]);
  // The same total again (a quota update): no new tokens.
  assert.equal(codexEvent(tokenCount(T + 2000, tot(1500, 160, 600), tot(500, 60, 200)), st), null);
  // Backwards (a new thread state): the record's own last usage.
  const c = codexEvent(tokenCount(T + 3000, tot(300, 30, 0), tot(300, 30, 0)), st);
  assert.deepEqual([c.input, c.output], [300, 30]);
  // The same record in another copy of the rollout is the same event.
  assert.equal(codexEvent(tokenCount(T + 1000, tot(1500, 160, 600), tot(500, 60, 200)), { total: [1000, 100, 400, 0] }).id, b.id);
  assert.equal(estimateCost('codex', 'gpt-6.2-astra', [1, 1, 0, 0]), null, 'not in the price list');
});

test('a copy made by a move: what ran before it stays with the original, what ran after goes to the copy', () => {
  const orig = { born: 1000 }, copy = { born: 5000 };
  assert.equal(betterCopy(orig, copy, 3000), false, 'before the copy existed');
  assert.equal(betterCopy(copy, orig, 3000), true);
  assert.equal(betterCopy(orig, copy, 6000), true, 'after the move');
  assert.equal(betterCopy(copy, orig, 6000), false);
  assert.equal(betterCopy({ born: 9000 }, { born: 8000 }, 100), true, 'neither existed yet: the oldest');
});

test('the report: a day, a week and a month, by agent, by account and by session, with the hop session it ran in', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const ev = (p, s, dir, ago, input, output, cost, model = 'm') => ({ provider: p, session: s, dir, cwd: `/w/${s}`, ts: now - ago, input, output, cached: 0, written: 0, model, cost });
  const events = [
    ev('claude', 'c1', '/h/.claude2', 2 * 3600_000, 100, 10, 1.5),
    ev('claude', 'c1', '/h/.claude', 3 * DAY_MS, 1000, 100, 2),
    ev('claude', 'c2', '/h/.claude', 20 * DAY_MS, 50, 5, null, 'claude-fable-5-2'),
    ev('codex', 'x1', '/h/.codex_gptb', 5 * 3600_000, 400, 40, null),
    ev('codex', 'old', '/h/.codex', 40 * DAY_MS, 9, 9, 9)
  ];
  const r = report(events, now, { sessions: new Map([['claude:c1', { internalName: 's_abc', name: 'plotter' }]]), pending: 2 });
  assert.equal(r.pending, 2);
  const [day, week, month] = r.periods;
  assert.deepEqual(r.periods.map((p) => p.days), [1, 7, 30]);
  assert.deepEqual(day.totals.map((t) => [t.provider, t.input, t.output, t.cost, t.unpriced, t.sessions]), [['claude', 100, 10, 1.5, 0, 1], ['codex', 400, 40, 0, 440, 1]]);
  assert.equal(week.totals.find((t) => t.provider === 'claude').input, 1100);
  assert.equal(month.sessionCount, 3, 'the 40-day-old one is out of every window');
  const c1 = week.sessions.find((s) => s.id === 'c1');
  assert.deepEqual([c1.dir, c1.project, c1.cost, c1.hopSession], ['/h/.claude2', 'c1', 3.5, { internalName: 's_abc', name: 'plotter' }], 'named by where it ran last');
  assert.deepEqual(week.sessions.map((s) => s.id), ['c1', 'x1'], 'most tokens first: an unpriced model is not buried');
  assert.deepEqual(week.accounts.map((a) => [a.provider, a.dir, a.input]), [['claude', '/h/.claude', 1000], ['codex', '/h/.codex_gptb', 400], ['claude', '/h/.claude2', 100]]);
  // Outside hop (x1 here), summed apart; every hop session is listed however small.
  assert.deepEqual([week.outside.sessions, week.outside.input, week.outside.unpriced], [1, 400, 440]);
  const capped = report(events, now, { sessions: new Map([['claude:c1', { internalName: 's_abc', name: 'plotter' }]]), top: 1 }).periods[1];
  assert.deepEqual(capped.sessions.map((s) => s.id), ['c1'], 'the hop session first when the list is cut');
});

test('the index: every account folder, read on from where it stopped, copies counted once, and a half-written line waits', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'su-'));
  try {
    const home = path.join(tmp, 'home'), hopHome = path.join(tmp, 'hop');
    const claudeDir = path.join(home, '.claude', 'projects', '-w-proj');
    const copyDir = path.join(home, '.claude2', 'projects', '-w-proj');
    const codexDir = path.join(home, '.codex', 'sessions', '2026', '11', '28');
    for (const d of [claudeDir, copyDir, codexDir, path.join(hopHome, 'claude-sessions')]) fs.mkdirSync(d, { recursive: true });
    const orig = path.join(claudeDir, 'conv-1.jsonl');
    fs.writeFileSync(orig, '');
    const born0 = fs.statSync(orig).birthtimeMs;
    const wait = Date.now() + 40; while (Date.now() < wait) { /* a later creation time for the copy */ }
    const copy = path.join(copyDir, 'conv-1.jsonl');
    fs.writeFileSync(copy, '');
    const born1 = fs.statSync(copy).birthtimeMs;
    assert.ok(born1 > born0 + 10, 'creation times apart');
    const before = JSON.stringify(claudeLine('msg_a', born0 + 1, { input_tokens: 100, output_tokens: 10 })) + '\n';
    const after = JSON.stringify(claudeLine('msg_b', born1 + 2000, { input_tokens: 200, output_tokens: 20 })) + '\n';
    fs.appendFileSync(orig, before);
    fs.appendFileSync(copy, before + after);
    const rollout = path.join(codexDir, 'rollout-2026-11-28T10-00-00-0000aaaa-bbbb-cccc-dddd-eeeeffff0000.jsonl');
    const T = Date.now() - 60_000;
    const tot = (i, o) => ({ input_tokens: i, output_tokens: o, cached_input_tokens: 0 });
    fs.writeFileSync(rollout, [
      { type: 'session_meta', payload: { id: 'thread-1', cwd: '/w/cx' } },
      { type: 'turn_context', payload: { model: 'gpt-5.5' } },
      { type: 'response_item', payload: { type: 'function_call_output', output: 'x'.repeat(5000) } },
      tokenCount(T, tot(1000, 100), tot(1000, 100))
    ].map((o) => JSON.stringify(o)).join('\n') + '\n');
    fs.writeFileSync(path.join(hopHome, 'claude-sessions', 's_one.json'), JSON.stringify({ sessionId: 'conv-1' }));
    fs.writeFileSync(path.join(hopHome, 'claude-sessions', 's_one.meta'), JSON.stringify({ displayName: 'proj work' }));
    fs.writeFileSync(path.join(hopHome, 'claude-sessions', 's_cx.turn'), JSON.stringify({ sessionId: 'thread-1', agent: 'codex' }));

    const r1 = runIndex({ hopHome, homeDir: home, budgetMs: 10_000 });
    const week = () => JSON.parse(fs.readFileSync(path.join(hopHome, 'session-usage.json'), 'utf8')).periods[1];
    assert.equal(r1.pending, 0);
    const w1 = week();
    const claude = w1.totals.find((t) => t.provider === 'claude');
    assert.deepEqual([claude.input, claude.output, claude.sessions], [300, 30, 1], 'the copied message once');
    assert.deepEqual(w1.accounts.filter((a) => a.provider === 'claude').map((a) => [path.basename(a.dir), a.input]).sort(), [['.claude', 100], ['.claude2', 200]], 'before the move on the original, after it on the copy');
    const s1 = w1.sessions.find((s) => s.id === 'conv-1');
    assert.deepEqual(s1.hopSession, { internalName: 's_one', name: 'proj work' });
    const cx = w1.sessions.find((s) => s.id === 'thread-1');
    assert.deepEqual([cx.input, cx.output, cx.hopSession.internalName, cx.project], [1000, 100, 's_cx', 'cx']);
    assert.equal((fs.statSync(path.join(hopHome, 'session-usage.json')).mode & 0o777), 0o600);
    assert.equal((fs.statSync(path.join(hopHome, 'session-usage.sqlite')).mode & 0o777), 0o600, 'the index is private too');

    // Read on: the new count is a delta against the total the last run saw;
    // a line still being written is left for the next run.
    const half = JSON.stringify(tokenCount(T + 2000, tot(1700, 170), tot(200, 20)));
    fs.appendFileSync(rollout, JSON.stringify(tokenCount(T + 1000, tot(1500, 150), tot(500, 50))) + '\n' + half.slice(0, 40));
    runIndex({ hopHome, homeDir: home, budgetMs: 10_000 });
    assert.deepEqual(week().totals.find((t) => t.provider === 'codex').input, 1500);
    fs.appendFileSync(rollout, half.slice(40) + '\n');
    runIndex({ hopHome, homeDir: home, budgetMs: 10_000 });
    const codex = week().totals.find((t) => t.provider === 'codex');
    assert.deepEqual([codex.input, codex.output], [1700, 170]);
    // Nothing new: nothing changes.
    runIndex({ hopHome, homeDir: home, budgetMs: 10_000 });
    assert.equal(week().totals.find((t) => t.provider === 'codex').input, 1700);
    // The agents' own files are untouched.
    assert.equal(fs.readFileSync(orig, 'utf8'), before);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
