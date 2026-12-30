'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../lib/send-now');

test('each agent is sent the key that does what was asked', () => {
    const key = (agent, busy, sendNow, agySettings) => s.submitKey({ agent, busy, sendNow, agySettings });
    for (const agent of ['claude', 'codex', 'antigravity', null]) assert.equal(key(agent, false, true), '\r', `${agent}, idle`);
    assert.equal(key('codex', true, false), '\t');
    assert.equal(key('codex', true, true), '\r');
    assert.equal(key('claude', true, true), '\r', 'then its own send-now key');
    assert.equal(key('antigravity', true, false), '\r');
    assert.equal(key('antigravity', true, true), '\x1bm', 'the opposite of its setting');
    assert.equal(key('antigravity', true, true, { queuedMessages: 'send-immediately' }), '\r');
});

test('what Enter does during a turn', () => {
    assert.equal(s.onEnter('codex'), 'now');
    assert.equal(s.onEnter('claude'), 'queue');
    assert.equal(s.onEnter('antigravity', {}), 'queue');
    assert.equal(s.onEnter('antigravity', { queuedMessages: 'send-immediately' }), 'now');
});

test('Claude is sent its send-now key only where it has one', () => {
    for (const v of ['2.1.275', '2.1.358', '2.2.0', '3.0.1']) assert.equal(s.claudeSendsNow(v), true, v);
    for (const v of ['2.1.274', '2.0.900', '1.9.999', '', null]) assert.equal(s.claudeSendsNow(v), false, String(v));
});
