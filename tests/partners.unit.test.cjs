'use strict';
// lib/partners.js: pairing by one code, tokens, sharing, the hourly limit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { createPartners, decodeCode } = require('../lib/partners');

test('two hops pair with one code; only shared sessions are theirs to message', () => {
  const a = createPartners({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'pa-')) });
  const b = createPartners({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'pb-')) });
  assert.throws(() => a.invite('x', 'http://insecure'), /https/);
  const code = a.invite('bea', 'https://a.example', 'ann');
  assert.equal(decodeCode(code).name, 'ann');
  const acc = b.prepareAccept(code);
  assert.equal(acc.name, 'ann');
  // b's hello reaches a with the code's token: a learns how to call b.
  assert.equal(a.authenticate(acc.outToken), 'bea');
  a.hello('bea', { url: 'https://b.example', token: acc.inToken });
  b.commitAccept(acc);
  assert.equal(b.authenticate(a.get('bea').outToken), 'ann');
  assert.equal(a.authenticate('hopp_' + 'x'.repeat(30)), null);
  assert.deepEqual(a.list().map((p) => [p.name, p.paired]), [['bea', true]]);
  assert.equal(JSON.stringify(a.list()).includes(acc.inToken), false, 'no token in the listing');
  assert.equal(a.sharedWith('s_1', 'bea'), false);
  a.share('s_1', 'bea', true, 'runs the sims');
  assert.deepEqual(a.sharedFor('bea'), [{ internalName: 's_1', about: 'runs the sims' }]);
  a.share('s_1', 'bea', false);
  assert.deepEqual(a.sharedFor('bea'), []);
  assert.throws(() => a.share('s_1', 'nobody', true), /No partner/);
  a.remove('bea');
  assert.equal(a.authenticate(acc.outToken), null, 'removed: its token no longer works');
});

test('at most so many messages an hour per partner', () => {
  let t = 0;
  const a = createPartners({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'pr-')), now: () => t });
  for (let i = 0; i < a.RATE_PER_HOUR; i++) assert.equal(a.take('bea'), true);
  assert.equal(a.take('bea'), false);
  t += 3600_001;
  assert.equal(a.take('bea'), true);
});
