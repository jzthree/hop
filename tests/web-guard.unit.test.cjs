'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { inlineJson, fromAnotherSite, callerKey, createLoginLimiter, createOpenBySession } = require('../lib/web-guard');

test('nothing in a page setting can end its script', () => {
    const v = { room: 'x</script><script>1</script>\u2028' };
    assert.ok(!/[<>\u2028]/.test(inlineJson(v)));
    assert.deepEqual(JSON.parse(inlineJson(v)), v);
});

test("only hop's own pages count as hop's", () => {
    const from = (h) => fromAnotherSite({ headers: { host: 'hop.example.org', ...h } }, ['old.example.org']);
    for (const h of [{}, { origin: 'https://hop.example.org' }, { origin: 'https://old.example.org' }, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }]) assert.equal(from(h), false, JSON.stringify(h));
    for (const h of [{ origin: 'null' }, { origin: '' }, { origin: 'https://other.example.org' }, { origin: 'https://hop.example.org.evil.test' }, { origin: 'http://hop.example.org:81' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }]) assert.equal(from(h), true, JSON.stringify(h));
});

test('wrong codes: one IPv6 network is one caller', () => {
    assert.equal(callerKey('2001:db8:0:1::5'), callerKey('2001:db8:0:1:ffff::9'));
    assert.notEqual(callerKey('2001:db8:0:1::5'), callerKey('2001:db8:0:2::5'));
    assert.equal(callerKey('::ffff:10.0.0.1'), '10.0.0.1');
});

test('wrong codes: from everywhere at once they stop, but not for a known place or this computer', () => {
    let t = 0;
    const l = createLoginLimiter({ now: () => t, known: (k) => k === '9.9.9.9', total: 40 });
    let tried = 0;
    for (let i = 0; i < 200; i++) if (l.check(`10.${i}.0.1`).allowed) { tried++; l.failed(`10.${i}.0.1`); }
    assert.equal(tried, 40);
    assert.equal(l.check('9.9.9.9').allowed, true); assert.equal(l.check('127.0.0.1', { local: true }).allowed, true);
    assert.equal(l.check('10.250.0.1', { code: false }).allowed, true, 'a passkey is no guess');
    t += 3_600_001; assert.equal(l.check('10.250.0.1').allowed, true);
    for (let i = 0; i < 5; i++) l.failed('8.8.8.8');
    assert.equal(l.check('8.8.8.8').allowed, false); l.passed('8.8.8.8'); assert.equal(l.check('8.8.8.8').allowed, true);
});

test('signing out closes what that sign-in has open, and nothing else', () => {
    const o = createOpenBySession(), thing = () => Object.assign(new EventEmitter(), { gone: false, destroy() { this.gone = true; this.emit('close'); } });
    const a = thing(), b = thing(), answer = thing();
    o.add('a', a); o.add('b', b); o.add('a', answer); o.add(null, thing());
    assert.equal(o.keepOnly(['b'], answer), 1);
    assert.deepEqual([a.gone, b.gone, answer.gone], [true, false, false]);
});
