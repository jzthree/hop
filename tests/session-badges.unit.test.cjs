'use strict';
// lib/session-badges.js: the short lines other programs put on a session.
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../lib/session-badges');

const T0 = 1_800_000_000_000;

test('a badge is set, read back, and gone once it expires', () => {
  const s = B.empty();
  const r = B.set(s, 's_a', 'gpu', { text: '6 running · 2 queued', tone: 'ok', ttl: '15m' }, { now: T0, by: 's_mon' });
  assert.equal(r.ok, true);
  assert.deepEqual(B.forSession(s, 's_a', T0 + 1000), [{ key: 'gpu', text: '6 running · 2 queued', tone: 'ok', link: null, by: 's_mon', setAt: T0 }]);
  assert.equal(B.forSession(s, 's_a', T0 + 15 * 60000 + 1), null);
  assert.equal(B.forSession(s, 's_b', T0), null);
});

test('text is one line and capped; tone, link, key and ttl are checked', () => {
  const s = B.empty();
  B.set(s, 's_a', 'ci', 'red\nbuild   failed', { now: T0 });
  assert.equal(B.forSession(s, 's_a', T0)[0].text, 'red build failed');
  B.set(s, 's_a', 'ci', 'x'.repeat(200), { now: T0 });
  assert.equal(B.forSession(s, 's_a', T0)[0].text.length, B.TEXT_MAX);
  assert.match(B.set(s, 's_a', 'ci', { text: 'a', tone: 'purple' }).error, /tone/);
  assert.match(B.set(s, 's_a', 'ci', { text: 'a', link: 'javascript:alert(1)' }).error, /link/);
  assert.match(B.set(s, 's_a', 'Bad Key!', 'a').error, /key/);
  assert.match(B.set(s, 's_a', 'ci', { text: 'a', ttl: 'soon' }).error, /ttl/);
  assert.match(B.set(s, 's_a', 'ci', '   ').error, /text/);
  // A ttl is kept between a minute and a week.
  B.set(s, 's_b', 'ci', { text: 'a', ttl: '1s' }, { now: T0 });
  assert.equal(s.items.s_b.ci.expiresAt, T0 + 60000);
  assert.equal(B.parseTtl('2h'), 7200000);
  assert.equal(B.parseTtl(5000), 5000);
});

test('a session holds at most four badges, and clearing takes one or all', () => {
  const s = B.empty();
  for (const k of ['a', 'b', 'c', 'd']) assert.equal(B.set(s, 's_a', k, k, { now: T0 }).ok, true);
  assert.match(B.set(s, 's_a', 'e', 'e', { now: T0 }).error, /at most 4/);
  assert.equal(B.set(s, 's_a', 'a', 'again', { now: T0 }).ok, true); // replacing one is fine
  assert.equal(B.clear(s, 's_a', 'b'), 1);
  assert.deepEqual(B.forSession(s, 's_a', T0).map((b) => b.key), ['a', 'c', 'd']);
  assert.equal(B.clear(s, 's_a'), 3);
  assert.equal(B.forSession(s, 's_a', T0), null);
});

test('replacing a key sets it on the sessions listed and takes it off every other one', () => {
  const s = B.empty();
  B.set(s, 's_a', 'gpu', 'old', { now: T0 });
  B.set(s, 's_b', 'gpu', 'old', { now: T0 });
  B.set(s, 's_b', 'ci', 'green', { now: T0 });
  const r = B.replaceKey(s, 'gpu', { s_b: '3 running', s_c: { text: '1 failed', tone: 'bad' }, s_d: { text: '' } }, { now: T0 + 1 });
  assert.equal(r.set, 2);
  assert.equal(r.cleared, 1);
  assert.ok(r.errors.s_d);
  assert.equal(B.forSession(s, 's_a', T0 + 2), null);
  assert.deepEqual(B.forSession(s, 's_b', T0 + 2).map((b) => [b.key, b.text]), [['ci', 'green'], ['gpu', '3 running']]);
  assert.equal(B.forSession(s, 's_c', T0 + 2)[0].tone, 'bad');
});

test('a store read from a damaged file keeps only well-formed badges', () => {
  const s = B.normalize({ items: { s_a: { gpu: { text: 'ok', expiresAt: T0 + 1 }, 'BAD KEY': { text: 'x', expiresAt: T0 + 1 }, ci: { text: 3 } }, s_b: 'nope' } });
  assert.deepEqual(Object.keys(s.items), ['s_a']);
  assert.deepEqual(Object.keys(s.items.s_a), ['gpu']);
  assert.deepEqual(B.normalize(null), B.empty());
});
