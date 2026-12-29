'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');

test('a log nobody reads does not become an error that is logged, forever', () => {
    for (const f of ['pty-keeper.js', 'hay-host.js']) {
        const src = fs.readFileSync(path.join(__dirname, '../scripts', f), 'utf8');
        const guard = src.indexOf("[process.stdout, process.stderr]) s.on('error'");
        assert.ok(guard > 0 && guard < src.indexOf("process.on('uncaughtException'"), f);
    }
});

function outputRing(limit) {
    const src = fs.readFileSync(path.join(__dirname, '../scripts/pty-keeper.js'), 'utf8');
    const code = src.slice(src.indexOf('const appendRing ='), src.indexOf('function spawnTerm('));
    const api = require('node:vm').runInNewContext(code + '\n({ appendRing, replayRing })', { RING_BYTES: limit });
    const t = { chunks: [], head: 0, bytes: 0 };
    return { t, push: data => api.appendRing(t, data), replay: max => api.replayRing(t, max) };
}

test('keeper output stays identical to the original whole-chunk replay across compactions', () => {
    const limit = 4096;
    const { t, push, replay } = outputRing(limit);
    const chunks = [];
    let bytes = 0;
    for (let i = 0; i < 24000; i++) {
        const text = i % 5 ? String(i) : '\x1b[32m語🙂\x1b[0m';
        push(text);
        chunks.push(text);
        bytes += text.length;
        while (chunks.length > 1 && bytes - chunks[0].length >= limit) bytes -= chunks.shift().length;
        assert.equal(t.bytes, bytes);
        if (i % 71 === 0) {
            const all = chunks.join('');
            assert.equal(replay(0), all);
            assert.equal(replay(10000), all);
            assert.equal(replay(73), all.slice(-73));
        }
    }
    assert.ok(t.chunks.length < 2500);
    push('z'.repeat(2 * limit));
    assert.equal(t.bytes, limit);
    assert.equal(replay(0), 'z'.repeat(limit));
    push('end');
    assert.equal(replay(6), 'zzzend');
});

test('a bounded replay never joins the entire scrollback', () => {
    const { t, push, replay } = outputRing(1000);
    assert.equal(replay(20), '');
    push('x'.repeat(900));
    push('first');
    push('second');
    t.chunks.join = () => assert.fail('flattened all chunks');
    assert.equal(replay(8), 'stsecond');
});
