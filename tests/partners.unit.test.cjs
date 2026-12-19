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

test('a hop that moved tells its partners, with the token it already has', () => {
  const a = createPartners({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'pm-')) });
  const b = createPartners({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'pn-')) });
  const acc = b.prepareAccept(a.invite('bea', 'https://a.example', 'ann'));
  assert.throws(() => a.hello('bea', { url: 'https://b.example' }), /token/, 'not paired yet: an address alone is not enough');
  a.hello('bea', { url: 'https://b.example', token: acc.inToken });
  b.commitAccept({ ...acc, toldUrl: 'https://b.example' });
  assert.deepEqual([a.toTell('https://a.example'), b.toTell('https://b.example/')], [[], []]);
  assert.deepEqual(b.toTell('https://b2.example'), ['ann']);
  assert.deepEqual(a.hello('bea', { url: 'https://b2.example' }), { moved: true });
  b.told('ann', 'https://b2.example');
  assert.deepEqual(b.toTell('https://b2.example'), []);
  assert.equal(a.get('bea').url, 'https://b2.example');
  assert.equal(a.get('bea').outToken, acc.inToken, 'the same token still works');
  assert.throws(() => a.hello('bea', { url: 'http://plain' }), /https/);
});
