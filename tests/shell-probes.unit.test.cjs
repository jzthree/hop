'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createShellProbes } = require('../lib/shell-probes');
const checkbacks = require('../lib/checkbacks');
const tick = () => new Promise((r) => setTimeout(r, 5));

test('commands run a few at a time, each once, and one that hangs or throws holds back no other', async () => {
    const open = new Map(), answers = [];
    let most = 0;
    const p = createShellProbes({
        max: 2,
        run: (cb) => { if (cb.id === 'boom') throw new Error('x'); return new Promise((r) => { open.set(cb.id, r); most = Math.max(most, open.size); }).finally(() => open.delete(cb.id)); },
        done: (id, exit) => { answers.push([id, exit]); if (id === 'b') throw new Error('the caller\'s'); }
    });
    for (const id of ['hung', 'b', 'boom', 'c']) assert.equal(p.add({ id }), true);
    assert.equal(p.add({ id: 'hung' }), false);
    assert.equal(p.add({ id: 'c' }), false);
    await tick();
    assert.deepEqual([...open.keys()], ['hung', 'b']);
    open.get('b')(0);
    await tick();
    open.get('c')(3);
    await tick();
    assert.deepEqual(answers, [['b', 0], ['boom', 1], ['c', 3]]);
    assert.equal(most, 2);
    assert.deepEqual(p.size(), { waiting: 0, running: 1 });
    assert.equal(p.add({ id: 'c' }), true, 'asked again later');
});

test('a command is due until it fires, and not on hold; the delivery sweep never waits for one', () => {
    const cb = { status: 'pending', trigger: { kind: 'cmd', command: 'x' } };
    assert.equal(checkbacks.cmdDue(cb, 10), true);
    assert.equal(checkbacks.cmdDue({ ...cb, firedAt: 5 }, 10), false);
    assert.equal(checkbacks.cmdDue({ ...cb, paused: 'x' }, 10), false);
    assert.equal(checkbacks.cmdDue({ ...cb, trigger: { ...cb.trigger, nextCheck: 11 } }, 10), false);
    const src = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
    const i = src.indexOf('async function runCheckbackSweep()');
    assert.doesNotMatch(src.slice(i, src.indexOf('\n}\n', i)), /await runShellProbe/);
});
