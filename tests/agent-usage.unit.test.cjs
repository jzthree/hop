'use strict';
// Each agent's own usage reply becomes one shape; a session that stopped at
// a limit is recognised from the end of its conversation; and the rotation
// decides, per stopped session, to continue it, move it, or wait.
const test = require('node:test');
const assert = require('node:assert/strict');
const u = require('../lib/agent-usage');

const NOW = Date.parse('2026-11-18T12:00:00Z');
const LATER = '2026-11-20T00:00:00Z';

// A `get_usage` reply as Claude Code 2.1.325 sends it (trimmed).
const claudeReply = (rows, extra = {}) => ({
  subscription_type: 'max', rate_limits_available: true,
  rate_limits: { five_hour: null, limits: rows, extra_usage: { is_enabled: false }, ...extra }
});
const row = (kind, percent, model) => ({
  kind, group: kind === 'session' ? 'session' : 'weekly', percent, resets_at: LATER, severity: 'normal', is_active: false,
  scope: model ? { model: { id: null, display_name: model }, surface: null } : null
});

test('Claude: the server rows become meters; no 5-hour row means an unopened window', () => {
  const usage = u.parseClaudeUsage(claudeReply([row('weekly_all', 76), row('weekly_scoped', 100, 'Fable')]));
  assert.equal(usage.plan, 'max');
  assert.deepEqual(usage.meters.map((m) => [m.id, m.label, m.window, m.percent, m.model]), [
    ['session', '5-hour', '5h', 0, null],
    ['week', 'Week', 'week', 76, null],
    ['week:Fable', 'Fable week', 'week', 100, 'Fable']
  ]);
  assert.equal(usage.meters[0].idle, true);
  assert.equal(usage.meters[1].resetsAt, Date.parse(LATER));
});

const usd = (amount_minor) => ({ amount_minor, currency: 'USD', exponent: 2 });
const funded = (used = 13999, balance = null) => u.parseClaudeUsage(claudeReply([row('weekly_all', 100)], {
  extra_usage: { is_enabled: true, credits_can_pay: 'yes' },
  spend: { used: usd(used), limit: usd(2500000), balance }
}));

test('Claude: spend and cap are independent of a hidden, zero or explicit balance', () => {
  const usage = funded();
  assert.deepEqual(usage.spend, { enabled: true, reached: false, canPay: true, empty: false, balance: null,
    used: { value: 139.99, unit: 'USD' }, limit: { value: 25000, unit: 'USD' } });
  assert.equal(u.onPaidUsage(usage, null, NOW), true);
  assert.deepEqual(funded(0, usd(0)).spend.balance, { value: 0, unit: 'USD' });
  assert.deepEqual(funded(123, { money: usd(65) }).spend.balance, { value: 0.65, unit: 'USD' });
  assert.deepEqual(funded(123, { credits: { amount_minor: 505, exponent: 3 } }).spend.balance, { value: 0.505, unit: 'credits' });
  assert.equal(funded(123, usd(null)).spend.balance, null);
  assert.equal(funded(123, { amount_minor: 1, exponent: 2 }).spend.balance, null);
});

test('Claude: an empty balance is different from disabled credit spending', () => {
  const read = (extra) => u.parseClaudeUsage(claudeReply([], { extra_usage: { is_enabled: false, credits_can_pay: 'no', ...extra } }));
  const spent = read({ disabled_reason: 'out_of_credits', used_credits: 1234, monthly_limit: null, decimal_places: 2, currency: 'USD' });
  assert.equal(spent.extra, null);
  assert.equal(spent.spend.empty, true);
  assert.deepEqual(spent.spend.used, { value: 12.34, unit: 'USD' });
  assert.equal(spent.spend.limit, null);
  assert.equal(read({ user_disabled: true }).spend.empty, false);
  assert.equal(read({ used_credits: 50 }).spend.used, null);
});

test('Claude: a user balance tracks new spend for one login, unit and month only', () => {
  const login = { loggedIn: true, email: 'sample@example.org', org: 'one' };
  const a = { login, usage: funded(), usageAt: NOW };
  const ref = u.creditReference(a, 12.31, NOW);
  const estimate = (usage, other = {}, at = NOW) => u.estimatedBalance({ usage, login, usageAt: at, ...other }, ref, at);
  assert.deepEqual(estimate(funded(14022)), { value: 12.08, unit: 'USD', asOf: NOW });
  assert.equal(estimate(funded(14022), { login: { ...login, org: 'two' } }), null);
  assert.equal(estimate(funded(14022), { login: { ...login, email: 'other@example.org' } }), null);
  assert.equal(estimate(funded(14022), {}, NOW + 31 * 86400_000), null);
  assert.equal(estimate(funded(14022), { usageAt: NOW - 1 }), null);
  for (const usage of [funded(0), funded(15230), funded(14022, usd(500)),
    { spend: { ...a.usage.spend, used: { value: 150, unit: 'credits' } } },
    { spend: { ...a.usage.spend, empty: true } }]) assert.equal(estimate(usage), null);
  for (const bad of [null, -1, 0, '7', Infinity]) assert.equal(u.creditReference(a, bad, NOW), null);
  assert.equal(u.creditReference(a, 5, NOW + 3600_000), null);
});

test('Claude: an account with no plan limits reports none', () => {
  const usage = u.parseClaudeUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null });
  assert.equal(usage.available, false);
  assert.deepEqual(usage.meters, []);
  assert.equal(u.blockedFor(usage, 'claude-opus-5-5', NOW).unknown, true);
});

test('Claude: a subscription whose limits did not come back is a failed read', () => {
  for (const available of [true, false]) {
    assert.equal(u.parseClaudeUsage({ subscription_type: 'max', rate_limits_available: available, rate_limits: null }), null);
  }
  // An organization billed by use really has none.
  assert.equal(u.parseClaudeUsage({ subscription_type: 'enterprise', rate_limits_available: false, rate_limits: null }).available, false);
});

test('Claude: an older server without rows is read from its named windows', () => {
  const usage = u.parseClaudeUsage({ subscription_type: 'pro', rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 40, resets_at: LATER }, seven_day: { utilization: 12, resets_at: LATER }, seven_day_opus: { utilization: 90, resets_at: LATER }
  } });
  assert.deepEqual(usage.meters.map((m) => [m.id, m.percent]), [['session', 40], ['week', 12], ['week:Opus', 90]]);
});

test('Codex: windows are named by their length; a model quota is scoped to it', () => {
  const usage = u.parseCodexUsage(
    { account: { type: 'chatgpt', email: 'someone@example.org', planType: 'pro' } },
    { rateLimitsByLimitId: {
      codex: { limitId: 'codex', primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 1795303820 }, secondary: { usedPercent: 14, windowDurationMins: 10080, resetsAt: 1795303820 }, rateLimitReachedType: null },
      astra: { limitId: 'astra', limitName: 'Astra', normalModelSlug: 'gpt-6-astra', primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1795303820 } }
    }, rateLimitResetCredits: { availableCount: 2 } }
  );
  assert.equal(usage.plan, 'pro');
  assert.equal(usage.email, 'someone@example.org');
  assert.equal(usage.resets, 2);
  assert.deepEqual(usage.meters.map((m) => [m.label, m.window, m.percent, m.model]), [
    ['5-hour', '5h', 30, null], ['Week', 'week', 14, null], ['Astra week', 'week', 100, 'gpt-6-astra']
  ]);
  assert.equal(usage.meters[0].resetsAt, 1795303820000);
  assert.equal(u.blockedFor(usage, 'gpt-6-astra', NOW).blocked, true);
  assert.equal(u.blockedFor(usage, 'gpt-6-luna', NOW).blocked, false);
});

test('Codex: an absent credit balance stays unknown, and fractional credits survive', () => {
  const read = (balance) => u.parseCodexUsage(null, { rateLimits: { credits: { hasCredits: true, balance } } }).credits.balance;
  for (const value of [null, '', ' ', false, undefined, 'n/a']) assert.equal(read(value), null);
  assert.equal(read('0'), 0);
  assert.equal(read('0.079'), 0.079);
});

test('Codex: the server saying the limit is reached blocks, whatever the percent', () => {
  const usage = u.parseCodexUsage(null, { rateLimits: { limitId: 'codex', primary: { usedPercent: 97, windowDurationMins: 10080, resetsAt: 1795303820 }, rateLimitReachedType: 'rate_limit_reached' } });
  assert.equal(u.blockedFor(usage, null, NOW).blocked, true);
});

test('Antigravity: what is left becomes what is used, per model group', () => {
  const usage = u.parseAgyQuota({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.976, reset_time: LATER },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 0, reset_time: LATER }] },
    { name: 'Claude and GPT models', description: 'Models within this group: Claude Opus 5.5, GPT-OSS 120B', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: LATER }] }
  ] } } });
  assert.deepEqual(usage.meters.map((m) => [m.label, m.percent]), [['Gemini week', 2.4], ['Gemini 5-hour', 100], ['Claude and GPT week', 0]]);
  assert.equal(u.blockedFor(usage, 'Gemini 4 Carbon', NOW).blocked, true);
  assert.equal(u.blockedFor(usage, 'Claude Opus 5.5', NOW).blocked, false);
  assert.equal(u.parseAgyQuota({ status: 'ERROR' }), null);
});

test('a scoped limit blocks only the model it names; an unknown model counts every meter', () => {
  const usage = u.parseClaudeUsage(claudeReply([row('weekly_all', 76), row('weekly_scoped', 100, 'Fable')]));
  assert.equal(u.blockedFor(usage, 'claude-fable-5-2[1m]', NOW).blocked, true);
  assert.equal(u.blockedFor(usage, 'claude-fable-5-2[1m]', NOW).until, Date.parse(LATER));
  const opus = u.blockedFor(usage, 'claude-opus-5-5', NOW);
  assert.equal(opus.blocked, false);
  assert.equal(opus.headroom, 24);
  assert.equal(u.blockedFor(usage, null, NOW).blocked, true);
});

test('a window whose reset has passed counts as empty', () => {
  const usage = u.parseClaudeUsage(claudeReply([row('session', 100), row('weekly_all', 20)]));
  assert.equal(u.blockedFor(usage, 'claude-opus-5-5', NOW).blocked, true);
  assert.equal(u.blockedFor(usage, 'claude-opus-5-5', Date.parse(LATER) + 1000).blocked, false);
});

// ---- stopped at a limit ----------------------------------------------------

const jsonl = (...recs) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
const limitNotice = (text = "You've hit your 5-hour limit · resets 3pm (America/Chicago)") => ({
  type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', timestamp: '2026-11-18T11:00:00Z',
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }
});

test('Claude: a conversation that ends on the limit notice is stopped', () => {
  const stop = u.claudeLimitStop(jsonl({ type: 'user', message: { content: 'go on' } }, limitNotice(), { type: 'system', subtype: 'turn_duration' }));
  assert.equal(stop.at, Date.parse('2026-11-18T11:00:00Z'));
  assert.match(stop.text, /5-hour limit/);
  // The tail of a file starts mid-line: that line is skipped, not fatal.
  assert.ok(u.claudeLimitStop('th": 3}\n' + jsonl(limitNotice("You've hit your Fable limit · resets Nov 22 at 4pm"))));
});

test('Claude: anything said after the notice means someone has it in hand', () => {
  assert.equal(u.claudeLimitStop(jsonl(limitNotice(), { type: 'user', message: { content: '<command-name>/login</command-name>' } })), null);
  assert.equal(u.claudeLimitStop(jsonl(limitNotice(), { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } })), null);
  // A subagent's records do not speak for the conversation.
  assert.ok(u.claudeLimitStop(jsonl(limitNotice(), { type: 'assistant', isSidechain: true, message: { content: [] } })));
  // Another API error is not a usage limit.
  assert.equal(u.claudeLimitStop(jsonl({ ...limitNotice('API Error: Overloaded'), error: 'overloaded' })), null);
  assert.equal(u.claudeLimitStop(''), null);
});

test('Codex: a last turn that ended on the usage limit is stopped', () => {
  const done = (error) => ({ timestamp: '2026-11-18T11:00:00Z', type: 'event_msg', payload: { type: 'task_complete', error } });
  const limit = { message: 'You’ve hit your usage limit. Visit … or try again at Nov 20th, 2026 6:42 PM.', codex_error_info: 'usage_limit_exceeded' };
  assert.match(u.codexLimitStop(jsonl({ type: 'event_msg', payload: { type: 'task_started' } }, done(limit), { type: 'response_item', payload: {} })).text, /usage limit/);
  assert.equal(u.codexLimitStop(jsonl(done(limit), { type: 'event_msg', payload: { type: 'task_started' } })), null);
  assert.equal(u.codexLimitStop(jsonl(done(limit), { type: 'event_msg', payload: { type: 'user_message' } })), null);
  assert.equal(u.codexLimitStop(jsonl(done(null))), null);
  assert.equal(u.codexLimitStop(jsonl(done({ message: 'stream disconnected', codex_error_info: 'other' }))), null);
});

test('Codex: only the failed turn supplies the running plan, and only a newer reading can suggest reloading it', () => {
  const event = (type, more = {}) => ({ type: 'event_msg', timestamp: new Date(NOW - 5000).toISOString(), payload: { type, ...more } });
  const rates = event('token_count', { rate_limits: { plan_type: 'sci', rate_limit_reached_type: 'workspace_owner_credits_depleted' } });
  const done = event('task_complete', { error: { codex_error_info: 'usage_limit_exceeded', message: 'Your workspace is out of credits.' } });
  const stop = u.codexLimitStop(jsonl(event('task_started'), rates, done));
  assert.equal(stop.codexPlan, 'sci');
  assert.equal(u.codexLimitStop(jsonl(rates, event('task_complete'), done)).codexPlan, undefined);
  assert.equal(u.codexLimitStop(jsonl(rates, event('task_started'), done)).codexPlan, undefined);
  assert.equal(u.codexLimitStop(jsonl(rates, done, event('task_started'))), null);
  const plan = (plan, usageAt = NOW) => u.planForStop({ stop, session: { homeDir: 'a' }, now: NOW, accounts: [
    { dir: 'a', loggedIn: true, usageAt, usage: { plan, meters: [], available: true } }
  ] });
  assert.equal(plan('pro').reload, true);
  assert.equal(plan('pro', NOW - 6000).action, 'none');
  for (const current of ['SCI', 'unknown', null]) {
    assert.equal(plan(current).action, 'resume');
    assert.equal(plan(current).reload, undefined);
  }
});

test('Codex: a last turn that ended on a replaced sign-in is told from a usage limit and from other refusals', () => {
  const done = (error, timestamp = '2026-11-29T22:59:56Z') => ({ timestamp, type: 'event_msg', payload: { type: 'task_complete', last_agent_message: null, error } });
  const replaced = { message: 'Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.', codex_error_info: 'unauthorized' };
  const tail = jsonl({ type: 'event_msg', payload: { type: 'task_started' } }, { type: 'response_item', payload: { type: 'message', role: 'user' } }, done(replaced));
  assert.deepEqual(u.codexSignInStop(tail), { at: Date.parse('2026-11-29T22:59:56Z'), text: replaced.message });
  assert.equal(u.codexLimitStop(tail), null);
  // A turn begun since, by anyone, means it has carried on.
  assert.equal(u.codexSignInStop(jsonl(done(replaced), { type: 'event_msg', payload: { type: 'task_started' } })), null);
  // Other endings are not this one: a usage limit, a refusal with other words, a clean end.
  assert.equal(u.codexSignInStop(jsonl(done({ message: 'You’ve hit your usage limit.', codex_error_info: 'usage_limit_exceeded' }))), null);
  assert.equal(u.codexSignInStop(jsonl(done({ message: 'Your account is not allowed to use this model.', codex_error_info: 'unauthorized' }))), null);
  assert.equal(u.codexSignInStop(jsonl(done(null))), null);
  // Quoted in a message (the keep-working notes quote it), it is not an ending.
  assert.equal(u.codexSignInStop(jsonl({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: replaced.message }] } }, done(null))), null);
});

test('a replaced sign-in: restart once, then only tell it; a refused or signed-out folder is the person’s', () => {
  const now = Date.parse('2026-11-29T23:05:00Z');
  const stop = { at: now - 5 * 60_000, text: 'x' };
  const home = { loggedIn: true, authAt: now - 80 * 60_000 };
  assert.deepEqual(u.planForSignInStop({ stop, home, history: [], now }), { action: 'restart' });
  // Signed out: starting Codex again would only meet the login screen.
  assert.equal(u.planForSignInStop({ stop, home: { loggedIn: false, authAt: 0 }, history: [], now }).action, 'wait');
  assert.equal(u.planForSignInStop({ stop, home: null, history: [], now }).action, 'wait');
  // hop restarted it since that ending: it needs telling, not another restart.
  assert.deepEqual(u.planForSignInStop({ stop, home, history: [{ at: now - 60_000 }], now }), { action: 'continue' });
  // The restarted Codex was refused too, the sign-in unchanged: no loop.
  const again = { at: now - 30_000, text: 'x' };
  const refused = u.planForSignInStop({ stop: again, home, history: [{ at: now - 3 * 60_000 }], now });
  assert.equal(refused.action, 'wait');
  assert.match(refused.reason, /sign in again/);
  // The folder was signed in again after hop's restart: the same thing, anew — after the pause.
  const changed = { loggedIn: true, authAt: now - 60_000 };
  assert.equal(u.planForSignInStop({ stop: again, home: changed, history: [{ at: now - 3 * 60_000 }], now }).action, 'wait');
  assert.deepEqual(u.planForSignInStop({ stop: again, home: changed, history: [{ at: now - 11 * 60_000 }], now: now }), { action: 'restart' });
  // A sign-in that keeps changing is left to the person.
  const many = Array.from({ length: 6 }, (_, i) => ({ at: now - (i + 2) * 3600_000 }));
  assert.equal(u.planForSignInStop({ stop: again, home: changed, history: many, now }).action, 'wait');
});

// ---- the decision ----------------------------------------------------------

const account = (dir, rows, more = {}) => ({
  dir, loggedIn: true, email: `${dir}@example.org`, pooled: true,
  usage: u.parseClaudeUsage(claudeReply(rows)), usageAt: NOW - 60_000, ...more
});
const STOP = { at: NOW - 5 * 60_000, text: 'limit' };
const fable = { model: 'claude-fable-5-2', homeDir: 'a' };

test('weeks that reset together: a stopped session moves to the account with the most room for its model', () => {
  const plan = u.planForStop({ stop: STOP, session: fable, now: NOW, accounts: [
    account('a', [row('weekly_all', 76), row('weekly_scoped', 100, 'Fable')]),
    account('b', [row('weekly_all', 60), row('weekly_scoped', 70, 'Fable')]),
    account('c', [row('weekly_all', 10), row('weekly_scoped', 40, 'Fable')])
  ] });
  assert.equal(plan.action, 'move');
  assert.equal(plan.target.dir, 'c');
});

test('the account whose week resets soonest goes first, even with less room', () => {
  const at = (r, t) => ({ ...r, resets_at: t });
  const full = account('a', [row('weekly_all', 100)]);
  const to = (...others) => u.planForStop({ stop: STOP, session: { model: 'claude-opus-5-5', homeDir: 'a' }, now: NOW, accounts: [full, ...others] });
  const later = account('b', [at(row('weekly_all', 1), '2026-11-22T12:00:00Z')]);
  const sooner = account('c', [at(row('weekly_all', 60), '2026-11-19T12:00:00Z')]);
  assert.equal(to(later, sooner).target.dir, 'c');
  assert.equal(to(sooner, later).target.dir, 'c', 'whatever the order they come in');
  assert.equal(to(later, account('c', [at(row('weekly_all', 95), '2026-11-19T12:00:00Z')])).target.dir, 'b', 'not one a few points from its limit');
  assert.equal(to(account('b', [at(row('weekly_all', 60), '2026-11-19T12:20:00Z')]), account('c', [at(row('weekly_all', 30), '2026-11-19T12:25:00Z')])).target.dir, 'c', 'the same hour: the one with more room');
  // A 5-hour window about to reopen says nothing about the week.
  assert.equal(to(account('b', [at(row('session', 5), '2026-11-18T13:00:00Z'), at(row('weekly_all', 1), '2026-11-22T12:00:00Z')]), sooner).target.dir, 'c');
  assert.equal(to(account('b', [at(row('weekly_all', 0), null)]), sooner).target.dir, 'c', 'a week not started yet loses nothing by waiting');
  assert.equal(to(sooner, account('b', [at(row('weekly_all', 1), '2026-11-22T12:00:00Z')], { spendFirst: true })).target.dir, 'b', 'one marked to be used up still goes before');
});

test('a login whose plan does not run the model: its session moves once, and nothing moves to a free plan', () => {
  const said = "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.";
  const done = (error) => JSON.stringify({ timestamp: '2026-11-18T11:55:00Z', type: 'event_msg', payload: { type: 'task_complete', last_agent_message: null, error } }) + '\n';
  const stop = u.codexLimitStop(done({ message: said, codex_error_info: 'model_not_found' }));
  assert.deepEqual(stop, { at: Date.parse('2026-11-18T11:55:00Z'), text: said, notServed: true });
  assert.equal(u.codexLimitStop(done(null)), null);
  const ended = (dir, more = {}) => { const a = account(dir, [row('weekly_all', 0)], more); a.usage.plan = 'free'; return a; };
  const plan = (accounts, history) => u.planForStop({ stop, session: { model: 'gpt-6.3-astra', homeDir: 'a' }, now: NOW, accounts, history });
  // Its own limits read as empty: it must not just be told to continue there.
  const moved = plan([ended('a'), ended('b', { spendFirst: true }), account('c', [row('weekly_all', 50)])]);
  assert.equal(moved.action, 'move');
  assert.equal(moved.target.dir, 'c', 'not the other ended plan, though marked to be used up first');
  assert.equal(plan([ended('a'), ended('b')]).action, 'wait');
  // Refused on the next login as well: no tour of them all.
  assert.equal(plan([ended('a'), account('c', [row('weekly_all', 50)])], [{ at: NOW - 3600_000, kind: 'move', why: said }]).action, 'wait');
});

test('Antigravity: a quota list that names its models without the version still serves them', () => {
  const quota = (names) => u.parseAgyQuota({ command: { data: { groups: [{ name: 'Gemini Models', description: `Models within this group: ${names}`, buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.4, reset_time: LATER }] }] } } });
  const room = (names, model) => u.blockedFor(quota(names), model, NOW);
  const now161 = 'Gemini Neon, Gemini Carbon, Gemini Helium, Orchestrator (Neon)';
  for (const m of ['gemini-4-neon-xhigh', 'gemini-4-carbon-high', 'gemini-helium-xhigh', 'gemini-pro-orchestrator-neon']) assert.equal(room(now161, m).blocked, false, m);
  assert.equal(Math.round(room(now161, 'gemini-4-neon-xhigh').headroom), 40);
  assert.equal(room('Gemini 4 Neon, Gemini 4 Carbon', 'gemini-4-neon-xhigh').blocked, false, 'as it was');
  // Still strict about the family, and about two versions that differ.
  assert.equal(room('Gemini Hydrogen', 'gemini-4-neon-xhigh').notServed, true);
  assert.equal(room('Gemini 4 Hydrogen', 'gemini-4-neon-xhigh').notServed, true);
  assert.equal(room('Gemini 3 Neon', 'gemini-4-neon-xhigh').notServed, true);
});

test('an account to be used last: after room anywhere else, and after the others\' banked resets', () => {
  const at = (r, t) => ({ ...r, resets_at: t });
  const full = (dir, more) => account(dir, [row('weekly_all', 100)], more);
  const banked = (a, n = 1, expires = NOW + 20 * 86400_000) => { a.usage.resets = n; a.usage.resetsExpire = [expires]; return a; };
  const to = (own, ...others) => u.planForStop({ stop: STOP, session: { model: 'claude-opus-5-5', homeDir: 'a' }, now: NOW, accounts: [own, ...others] });
  // Its week resets first and it has the most room: still last.
  const mine = account('p', [at(row('weekly_all', 5), '2026-11-19T00:00:00Z')], { keepLast: true });
  assert.equal(to(full('a'), mine, account('b', [at(row('weekly_all', 80), '2026-11-24T00:00:00Z')])).target.dir, 'b');
  assert.deepEqual([to(full('a'), mine, banked(full('b'))).action, to(full('a'), mine, banked(full('b'))).target.dir], ['reset', 'b']);
  assert.equal(to(banked(full('a')), mine).action, 'reset', 'its own reset too');
  assert.deepEqual([to(full('a'), mine, full('b')).action, to(full('a'), mine, full('b')).target.dir], ['move', 'p'], 'nothing else: then it is used');
  // Its banked resets are its person's until nothing else is left, about to expire or not.
  const soon = NOW + 3600_000;
  assert.equal(to(full('a'), banked(full('p', { keepLast: true }), 1, soon), account('b', [row('weekly_all', 50)])).target.dir, 'b');
  assert.equal(to(full('a'), banked(full('p', { keepLast: true }), 1, soon), banked(full('b'))).target.dir, 'b');
  assert.equal(to(full('a'), banked(full('p', { keepLast: true }), 1, soon)).target.dir, 'p');
});

test('accounts that cannot take it are passed over', () => {
  const full = [row('session', 100), row('weekly_all', 50)];
  const room = [row('weekly_all', 10)];
  const plan = (others) => u.planForStop({ stop: STOP, session: { model: 'claude-opus-5-5', homeDir: 'a' }, now: NOW, accounts: [account('a', full), ...others] });
  assert.equal(plan([account('b', room, { pooled: false })]).action, 'wait', 'taken out of the rotation');
  assert.equal(plan([account('b', room, { firstRun: true })]).action, 'wait', 'not set up yet: it would stop at the first screens');
  assert.equal(plan([account('b', room, { loggedIn: false })]).action, 'wait', 'logged out');
  assert.equal(plan([account('b', room, { email: 'a@example.org' })]).action, 'wait', 'the same login in another folder');
  // One email, a personal plan and a workspace's: two logins, each with its own limits.
  const planOrg = (own, other) => u.planForStop({ stop: STOP, session: { model: 'claude-opus-5-5', homeDir: 'a' }, now: NOW, accounts: [account('a', full, { email: 'a@example.org', org: own }), account('b', room, { email: 'a@example.org', org: other })] });
  assert.equal(planOrg('personal', 'workspace').action, 'move', 'the same email in another workspace');
  assert.equal(planOrg('personal', 'personal').action, 'wait', 'the same email and workspace');
  assert.equal(planOrg('personal', null).action, 'wait', 'a workspace not known: the same login, as before');
  assert.equal(plan([account('b', room, { usageAt: NOW - 3600_000 })]).action, 'wait', 'a stale reading');
  assert.equal(plan([account('b', [row('weekly_all', 95)])]).action, 'wait', 'a few points from its own limit');
  assert.equal(plan([account('b', room)]).action, 'move');
});

test('with no room anywhere it waits for the first reset', () => {
  const soon = '2026-11-18T15:00:00Z';
  const a = account('a', [row('session', 100)]);
  const b = account('b', [{ ...row('session', 100), resets_at: soon }]);
  const plan = u.planForStop({ stop: STOP, session: { model: 'claude-opus-5-5', homeDir: 'a' }, now: NOW, accounts: [a, b] });
  assert.equal(plan.action, 'wait');
  assert.equal(plan.until, Date.parse(soon));
});

test('when its own account has room again it continues where it is', () => {
  const a = account('a', [row('weekly_all', 30)]);
  assert.equal(u.planForStop({ stop: STOP, session: fable, now: NOW, accounts: [a, account('b', [row('weekly_all', 1)])] }).action, 'resume');
});

test('nothing is decided on a reading older than the stop, or one that failed', () => {
  const stale = account('a', [row('weekly_all', 30)], { usageAt: STOP.at - 1000 });
  assert.equal(u.planForStop({ stop: STOP, session: fable, now: NOW, accounts: [stale] }).action, 'none');
  assert.equal(u.planForStop({ stop: STOP, session: fable, now: NOW, accounts: [{ dir: 'a', loggedIn: true, usage: null }] }).action, 'none');
  assert.equal(u.planForStop({ stop: STOP, session: fable, now: NOW, accounts: [] }).action, 'none');
});

test('a session is left alone after an action, and not passed around all day', () => {
  const accounts = [account('a', [row('session', 100)]), account('b', [row('weekly_all', 5)])];
  const session = { model: 'claude-opus-5-5', homeDir: 'a' };
  const at = (minutesAgo, kind) => ({ at: NOW - minutesAgo * 60_000, kind });
  assert.equal(u.planForStop({ stop: STOP, session, now: NOW, accounts, history: [at(3, 'move')] }).action, 'none');
  assert.equal(u.planForStop({ stop: STOP, session, now: NOW, accounts, history: [at(30, 'move')] }).action, 'move');
  // Kept running as long as any account can: a few moves a day are fine…
  const four = [at(30, 'move'), at(90, 'move'), at(200, 'move'), at(400, 'move')];
  assert.equal(u.planForStop({ stop: STOP, session, now: NOW, accounts, history: four }).action, 'move');
  // …only a move that keeps failing to help is stopped from looping all day.
  const twelve = Array.from({ length: 12 }, (_, i) => at(30 + i * 60, 'move'));
  assert.equal(u.planForStop({ stop: STOP, session, now: NOW, accounts, history: twelve }).action, 'wait');
  // Yesterday's moves no longer count.
  assert.equal(u.planForStop({ stop: STOP, session, now: NOW, accounts, history: twelve.map((h) => ({ ...h, at: h.at - 25 * 3600_000 })) }).action, 'move');
  const roomy = [account('a', [row('weekly_all', 5)])];
  const six = [20, 60, 100, 140, 180, 220].map((m) => at(m, 'resume'));
  assert.equal(u.planForStop({ stop: STOP, session, now: NOW, accounts: roomy, history: six }).action, 'resume');
  const manyResumes = Array.from({ length: 12 }, (_, i) => at(20 + i * 40, 'resume'));
  assert.equal(u.planForStop({ stop: STOP, session, now: NOW, accounts: roomy, history: manyResumes }).action, 'wait');
});

test('Claude: background-task notices a relaunch appends are not a turn — still stopped', () => {
  const notice = (id) => ({ type: 'user', message: { content: `<task-notification>\n<task-id>${id}</task-id>\n<status>killed</status>\n<note>The previous session ended before this task landed.</note>\n</task-notification>` } });
  assert.ok(u.claudeLimitStop(jsonl(limitNotice(), notice('a1'), notice('a2'))));
  // Words of a person or agent after it still mean someone has it in hand.
  assert.equal(u.claudeLimitStop(jsonl(limitNotice(), notice('a1'), { type: 'user', message: { content: 'carry on' } })), null);
});

// ---- banked resets, paced ----------------------------------------------------

const codexFull = (dir, resets, more = {}) => ({
  dir, loggedIn: true, email: `${dir}@example.org`, pooled: true, usageAt: NOW - 60_000,
  usage: { plan: 'pro', available: true, resets, resetsExpire: resets ? [NOW + 20 * 86400_000] : [],
    meters: [{ id: 'week', label: 'Week', window: 'week', percent: 100, resetsAt: NOW + 3 * 86400_000 }] },
  ...more
});
const HOUR = 3600_000;
const paced = { ...u.DEFAULT_RULES, resetMinGapMs: 36 * HOUR };
const codexStop = (accounts, rules) => u.planForStop({ stop: STOP, session: { model: 'gpt-5.5', homeDir: 'a' }, now: NOW, accounts, rules });

test('with no pace set, a banked reset is spent as soon as nothing has room', () => {
  const plan = codexStop([codexFull('a', 1, { lastResetAt: NOW - 2 * HOUR }), codexFull('b', 1)]);
  assert.equal(plan.action, 'reset');
  assert.equal(plan.target.dir, 'a');
});

test('paced: after a reset anywhere, the others are held until the gap has passed', () => {
  // Spent on `b` two hours ago: neither `a`'s own nor `b`'s next goes yet.
  const accounts = [codexFull('a', 1), codexFull('b', 1, { lastResetAt: NOW - 2 * HOUR })];
  const plan = codexStop(accounts, paced);
  assert.equal(plan.action, 'wait');
  assert.equal(plan.until, NOW + 34 * HOUR, 'the hold lifts before the week resets');
  assert.match(plan.reason, /at most one every 36 hours/);
  assert.equal(u.resetsHeldUntil(accounts, NOW, paced), NOW + 34 * HOUR);
  // Once the gap has passed it is spent as before.
  const later = [codexFull('a', 1), codexFull('b', 1, { lastResetAt: NOW - 37 * HOUR })];
  assert.equal(codexStop(later, paced).action, 'reset');
  assert.equal(u.resetsHeldUntil(later, NOW, paced), null);
});

test('paced: free room on another account is still used; only the resets wait', () => {
  const roomy = { ...codexFull('b', 0), usage: { ...codexFull('b', 0).usage, meters: [{ id: 'week', label: 'Week', window: 'week', percent: 20, resetsAt: NOW + 3 * 86400_000 }] } };
  const plan = codexStop([codexFull('a', 1, { lastResetAt: NOW - HOUR }), roomy], paced);
  assert.equal(plan.action, 'move');
  assert.equal(plan.target.dir, 'b');
});

test('paced: a reset that would expire before the hold lifts is spent all the same', () => {
  const expiring = codexFull('a', 1, { lastResetAt: NOW - 2 * HOUR });
  expiring.usage.resetsExpire = [NOW + 10 * HOUR];
  // (Its own 30-minute cooldown has passed; the hold would last 34 more hours.)
  assert.equal(codexStop([expiring], paced).action, 'reset');
});

test('paced: with no reset left the wait names only the limits', () => {
  const plan = codexStop([codexFull('a', 0, { lastResetAt: NOW - HOUR })], paced);
  assert.equal(plan.action, 'wait');
  assert.equal(plan.reason, 'no account in the rotation has room');
});

test('paced: a session on paid credits is not moved onto a held reset either', () => {
  const paying = codexFull('a', 0, { usage: { ...codexFull('a', 0).usage, credits: { has: true, unlimited: false, balance: 5 } } });
  const banked = codexFull('b', 1, { lastResetAt: NOW - 10 * 60_000 });
  const plan = (rules) => u.planForPaid({ session: { model: 'gpt-5.5', homeDir: 'a' }, accounts: [paying, banked], now: NOW, rules });
  assert.equal(plan(u.DEFAULT_RULES).action, 'none', 'its own 30-minute cooldown');
  banked.lastResetAt = NOW - 3 * HOUR;
  assert.equal(plan(u.DEFAULT_RULES).action, 'reset');
  assert.equal(plan(paced).action, 'none');
});

// ---- another model when its own has no room anywhere -------------------------

const withFallback = { ...u.DEFAULT_RULES, modelFallbacks: u.CLAUDE_MODEL_FALLBACKS };
const fableOut = (dir, week, more) => account(dir, [row('weekly_all', week), row('weekly_scoped', 100, 'Fable')], more);

test('fallback: only for a model the rules name, and never onto the model it is on', () => {
  assert.equal(u.fallbackModel('claude-fable-5-2', withFallback), 'claude-opus-5-6');
  assert.equal(u.fallbackModel('claude-fable-5-2[1m]', withFallback), 'claude-opus-5-6');
  assert.equal(u.fallbackModel('claude-opus-5-6', withFallback), null);
  assert.equal(u.fallbackModel('claude-sonnet-5-5', withFallback), null);
  assert.equal(u.fallbackModel(null, withFallback), null);
  assert.equal(u.fallbackModel('claude-fable-5-2'), null, 'no rule, no fallback');
});

test('fallback: its own account first, then the one with the most room; none when the plan’s week is full too', () => {
  const plan = (accounts) => u.planForStop({ stop: STOP, session: fable, now: NOW, accounts, rules: withFallback });
  const here = plan([fableOut('a', 60), fableOut('b', 10)]);
  assert.deepEqual([here.action, here.model, here.target.dir, here.move], ['model', 'claude-opus-5-6', 'a', false]);
  const there = plan([fableOut('a', 95), fableOut('b', 10), fableOut('c', 40)]);
  assert.deepEqual([there.action, there.target.dir, there.move], ['model', 'b', true]);
  assert.equal(plan([fableOut('a', 100), fableOut('b', 95)]).action, 'wait');
  // An account out of the rotation is no target, but a session already on it may stay.
  assert.equal(plan([fableOut('a', 100), fableOut('b', 10, { pooled: false })]).action, 'wait');
  assert.equal(plan([fableOut('a', 60, { pooled: false })]).action, 'model');
});

test('fallback: the newest Opus each agent has shown, never an older one', () => {
  const to = (agent, seen) => u.fallbacksFor(agent, seen)[0].to;
  assert.equal(to('claude'), 'claude-opus-5-6');
  assert.equal(to('claude', { claude: 'claude-opus-5-5' }), 'claude-opus-5-6');
  assert.equal(to('claude', { claude: 'claude-opus-6' }), 'claude-opus-6');
  assert.equal(to('antigravity', { claude: 'claude-opus-6' }), 'claude-opus-5-5-high', 'agy offers its own');
  assert.equal(to('antigravity', { antigravity: 'claude-opus-5-6-high' }), 'claude-opus-5-6-high');
  assert.equal(u.newestOpus('claude', ['claude-opus-5-9', 'claude-opus-5-10[1m]', 'claude-opus-4-20250514', 'claude-sonnet-7', null]), 'claude-opus-5-10');
  assert.equal(u.newestOpus('antigravity', ['claude-opus-5-6-low', 'claude-opus-5-5-high', 'gemini-4-neon-high']), 'claude-opus-5-5-high');
  assert.equal(u.newestOpus('claude', []), null);
  assert.deepEqual(u.fallbacksFor('codex', {}), []);
});

test('fallback: Fable usage anywhere comes first', () => {
  const plan = u.planForStop({ stop: STOP, session: fable, now: NOW, rules: withFallback, accounts: [
    fableOut('a', 60), account('b', [row('weekly_all', 80), row('weekly_scoped', 85, 'Fable')])
  ] });
  assert.deepEqual([plan.action, plan.target.dir], ['move', 'b']);
});

test('fallback: a short wait for its own model is waited out', () => {
  // The 5-hour window reopens in an hour, and Fable has room here after that.
  const soon = new Date(NOW + 3600_000).toISOString();
  const own = account('a', [{ ...row('session', 100), resets_at: soon }, row('weekly_all', 40), row('weekly_scoped', 50, 'Fable')]);
  const plan = (accounts) => u.planForStop({ stop: STOP, session: fable, now: NOW, accounts, rules: withFallback });
  const p = plan([own, fableOut('b', 10)]);
  assert.equal(p.action, 'wait');
  assert.equal(p.until, Date.parse(soon));
  // Three hours off: Opus 5.5 on the account that can run it meanwhile.
  const far = new Date(NOW + 3 * 3600_000).toISOString();
  const later = account('a', [{ ...row('session', 100), resets_at: far }, row('weekly_all', 40), row('weekly_scoped', 50, 'Fable')]);
  assert.deepEqual([plan([later, fableOut('b', 10)]).action, plan([later, fableOut('b', 10)]).target.dir], ['model', 'b']);
});

test('fallback: counted with the moves — not passed around all day', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => ({ at: NOW - (i + 1) * 3600_000, kind: i % 2 ? 'move' : 'model' }));
  const plan = u.planForStop({ stop: STOP, session: fable, now: NOW, rules: withFallback, accounts: [fableOut('a', 60)], history: twelve });
  assert.equal(plan.action, 'wait');
});

test('Antigravity: the model on a screen\'s status line, as agy\'s id for it', () => {
  assert.equal(u.agyShownModel(['  done', '────', '> ', '────', '? for shortcuts                         auto · Gemini 4 Neon · high']), 'gemini-4-neon-high');
  assert.equal(u.agyShownModel('esc to cancel        plan · Claude Opus 5.5 · high\n\n'), 'claude-opus-5-5-high');
  assert.equal(u.agyShownModel(['> a draft · with dots · high hopes']), null);
  // More status after the effort (a background task running).
  assert.equal(u.agyShownModel(['? for shortcuts            auto · Gemini 4 Neon · xhigh · 1 task(s) running']), 'gemini-4-neon-xhigh');
  assert.equal(u.agyShownModel(['$ ls', 'file.txt']), null);
  assert.equal(u.agyShownModel(null), null);
  assert.equal(u.agyModelId('Gemini 4 Neon (High)'), 'gemini-4-neon-high');
  assert.equal(u.agyModelId('Claude Opus 5.5 (High)'), 'claude-opus-5-5-high');
  // agy 1.6.1: the names lost their version, the ids (but Helium's) keep it.
  assert.equal(u.agyModelId('Gemini Neon (XHigh)'), 'gemini-4-neon-xhigh');
  assert.equal(u.agyModelId('Gemini Carbon (High)'), 'gemini-4-carbon-high');
  assert.equal(u.agyModelId('Gemini Hydrogen (Low)'), 'gemini-4-hydrogen-low');
  assert.equal(u.agyModelId('Gemini Helium (XHigh)'), 'gemini-helium-xhigh');
  assert.equal(u.agyModelId('gemini-4-neon-xhigh'), 'gemini-4-neon-xhigh');
  assert.equal(u.agyModelId('Gemini 5 Neon (High)'), 'gemini-5-neon-high');
  assert.equal(u.agyShownModel(['? for shortcuts                         auto · Gemini Neon · xhigh']), 'gemini-4-neon-xhigh');
  assert.equal(u.agyModelId(''), null);
});

test("a Claude Code turn ended on its login signed out is read as a sign-in stop", () => {
  const u = require('../lib/agent-usage');
  const err = { type: 'assistant', timestamp: '2026-12-06T16:58:48.368Z', isApiErrorMessage: true, error: 'authentication_failed', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Login expired · Please run /login' }] } };
  const user = { type: 'user', message: { content: 'go on' } };
  const t = (...recs) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  assert.deepEqual(u.claudeSignInStop(t(user, err)), { at: Date.parse(err.timestamp), text: 'Login expired · Please run /login' });
  assert.equal(u.claudeSignInStop(t(err, user)), null, 'carried on since');
  assert.equal(u.claudeLimitStop(t(user, err)), null, 'not a usage limit');
});

test('an agy quota notice whose countdown names a meter at 99% counts that meter as full', () => {
  const stopAt = NOW - 5 * 60_000;
  const week = (pct, reset) => ({ id: 'gemini-weekly', window: 'week', label: 'Gemini week', percent: pct, resetsAt: reset, model: null, models: ['Gemini 4 Neon'] });
  const five = { id: 'gemini-5h', window: '5h', label: 'Gemini 5-hour', percent: 27, resetsAt: NOW + 3 * 3600_000, model: null, models: ['Gemini 4 Neon'] };
  const acct = (dir, w) => ({ dir, loggedIn: true, email: `${dir}@example.org`, pooled: true, usage: { available: true, meters: [w, five] }, usageAt: NOW - 60_000 });
  const reset = stopAt + (88 * 3600 + 27 * 60 + 54) * 1000 + 40_000;
  const stop = { at: stopAt, text: '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 88h27m54s.' };
  const session = { model: 'gemini-4-neon-high', homeDir: 'a' };
  const plan = u.planForStop({ stop, session, now: NOW, accounts: [acct('a', week(99.1, reset)), acct('b', week(20, NOW + 90 * 3600_000))] });
  assert.equal(plan.action, 'move');
  assert.equal(plan.target.dir, 'b');
  // No countdown: the meters decide as before.
  assert.equal(u.planForStop({ stop: { ...stop, text: 'Individual quota reached.' }, session, now: NOW, accounts: [acct('a', week(99.1, reset)), acct('b', week(20, NOW + 90 * 3600_000))] }).action, 'resume');
  // A countdown that fits no meter is a limit the meters do not show: still
  // no room here until it runs out (RNAS2D was told "it has reset" every ten
  // minutes for days), so it moves.
  const unlisted = u.planForStop({ stop: { ...stop, text: 'Individual quota reached. Resets in 2h0m0s.' }, session, now: NOW, accounts: [acct('a', week(99.1, reset)), acct('b', week(20, NOW + 90 * 3600_000))] });
  assert.equal(unlisted.action, 'move');
  assert.equal(unlisted.target.dir, 'b');
  // Nowhere else to go: it waits for the notice's own reset, not the meters'.
  const alone = u.planForStop({ stop: { ...stop, text: 'Individual quota reached. Resets in 85h13m41s.' }, session, now: NOW, accounts: [acct('a', week(11, NOW + 114 * 3600_000))] });
  assert.notEqual(alone.action, 'resume');
  // A countdown already run out (or about to): its room is back.
  assert.equal(u.planForStop({ stop: { ...stop, text: 'Individual quota reached. Resets in 0h4m0s.' }, session, now: NOW, accounts: [acct('a', week(11, NOW + 114 * 3600_000))] }).action, 'resume');
});

test('an account whose meters cover other models only has no room for this one', () => {
  const au = require('../lib/agent-usage');
  const now = Date.parse('2026-12-11T03:46:00Z');
  const hydrogenOnly = { available: true, meters: [{ id: 'gemini-weekly', window: 'week', percent: 0, resetsAt: now + 7 * 86400_000, model: null, models: ['Gemini 4 Hydrogen'] }] };
  const neon = au.blockedFor(hydrogenOnly, 'gemini-4-neon-xhigh', now);
  assert.equal(neon.blocked, true);
  assert.equal(neon.notServed, true);
  assert.equal(au.blockedFor(hydrogenOnly, 'gemini-4-hydrogen-high', now).blocked, false);
  // A meter for every model (Claude's overall, Codex's) still governs any model.
  const general = { available: true, meters: [{ id: 'week', percent: 20, resetsAt: now + 86400_000, model: null }] };
  assert.equal(au.blockedFor(general, 'claude-opus-5-5', now).blocked, false);
});

test("agy's quota notice wrapped in a narrow pane keeps its countdown", () => {
  const au = require('../lib/agent-usage');
  const screen = [
    'some output',
    '⚠ Individual quota reached. Please upgrade your subscription to increase your',
    'limits. Resets in 41h14m13s. Error ID: 49646191-64e0-4fb5-86d4-537329800591-5365',
    '',
    '> ',
    'auto · Gemini 4 Neon · xhigh'
  ].join('\n');
  assert.equal(au.agyLimitStop(screen).text, '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 41h14m13s.');
  const wide = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h18m34s.\n> ';
  assert.equal(au.agyLimitStop(wide).text, '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h18m34s.');
  assert.equal(au.agyLimitStop('RESOURCE_EXHAUSTED (code 429)\n> ').text, 'RESOURCE_EXHAUSTED (code 429)');
});

test("a Codex limit's own clock ('try again at …') holds the session until then, whatever the meters say", () => {
  const now = new Date(2026, 11, 14, 22, 0).getTime();
  const stop = { at: now - 60_000, text: 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 18th, 2026 10:59 PM.' };
  assert.equal(u.stopResetsAt(stop, now), new Date(2026, 11, 18, 22, 59).getTime());
  assert.equal(u.stopResetsAt({ at: now, text: 'try again at 9:30 PM.' }, now), new Date(2026, 11, 15, 21, 30).getTime());
  assert.equal(u.stopResetsAt({ at: now, text: 'try again at 11:15 PM.' }, now), new Date(2026, 11, 14, 23, 15).getTime());
  const acct = { dir: 'a', loggedIn: true, email: 'a@example.org', pooled: true, usage: { available: true, meters: [{ id: 'week', window: 'week', percent: 30, resetsAt: now + 3 * 86400_000, model: null }] }, usageAt: now - 30_000 };
  assert.notEqual(u.planForStop({ stop, session: { model: 'gpt-6.3-astra', homeDir: 'a' }, accounts: [acct], now }).action, 'resume');
});
