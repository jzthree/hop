'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { createModeSaves } = require('../lib/room-mode-saves');

const hide = '\x1b[?25l', alt = '\x1b[?1049h', mouse = '\x1b[?1000h';
function fixture() {
    const writes = [];
    const saves = createModeSaves((id, data) => { writes.push([id, data]); return true; }, 5);
    function room(id) {
        const r = new EventEmitter();
        Object.assign(r, { id, modePrefix: () => alt });
        saves.watch(r);
        return r;
    }
    return { writes, saves, room };
}

test('cursor flips cancel each other but a lasting change is persisted', async () => {
    const { writes, room } = fixture();
    const r = room('one');
    for (let i = 0; i < 100; i++) {
        r.emit('modes', alt + hide);
        r.emit('modes', alt);
    }
    await wait(15);
    assert.deepEqual(writes, [['one', alt]]);
    r.emit('modes', alt + hide);
    await wait(15);
    assert.deepEqual(writes[1], ['one', alt + hide]);
});

test('mouse and alternate-screen changes persist immediately and supersede a pending cursor', () => {
    const { writes, saves, room } = fixture();
    const r = room('one');
    r.emit('modes', alt + hide);
    r.emit('modes', alt + mouse + hide);
    r.emit('modes', alt + mouse);
    r.emit('modes', '');
    assert.deepEqual(writes, [['one', alt], ['one', alt + mouse + hide], ['one', '']]);
    saves.flush();
    assert.equal(writes.length, 3);
});

test('host shutdown saves each pending change once and a closed room cannot recreate its file', async () => {
    const { writes, saves, room } = fixture();
    const a = room('first'), b = room('second'), c = room('closed');
    for (const r of [a, b, c]) r.emit('modes', alt + hide);
    c.emit('session_end');
    saves.flush();
    assert.deepEqual(writes.slice(3), [['first', alt + hide], ['second', alt + hide]]);
    await wait(15);
    assert.equal(writes.length, 5);
});

test('a failed write does not suppress a retry', () => {
    const r = Object.assign(new EventEmitter(), { id: 'one', modePrefix: () => alt });
    const writes = [];
    createModeSaves((id, data) => writes.push(data) > 1).watch(r);
    r.emit('modes', alt);
    assert.deepEqual(writes, [alt, alt]);
});
