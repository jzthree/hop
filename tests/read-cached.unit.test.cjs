'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readCached } = require('../lib/read-cached');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-cached-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('an unchanged file is opened once', (t) => {
    const f = path.join(dir, 'a.json');
    fs.writeFileSync(f, '{"n":1}');
    const real = fs.readFileSync;
    let opens = 0;
    t.mock.method(fs, 'readFileSync', (...a) => { opens++; return real(...a); });
    for (let i = 0; i < 50; i++) assert.strictEqual(readCached(f), '{"n":1}');
    assert.strictEqual(opens, 1);
});

test('every way a record is written shows at once', () => {
    const f = path.join(dir, 'b.json');
    for (let i = 0; i < 200; i++) {
        const text = JSON.stringify({ n: 1000 + i });       // the same size every time
        if (i % 2) fs.writeFileSync(f, text);
        else { fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f); }
        assert.strictEqual(readCached(f), text);
    }
});

test('a missing file throws ENOENT, before and after it existed', () => {
    const f = path.join(dir, 'c.json');
    assert.throws(() => readCached(f), { code: 'ENOENT' });
    fs.writeFileSync(f, 'x');
    assert.strictEqual(readCached(f), 'x');
    fs.unlinkSync(f);
    assert.throws(() => readCached(f), { code: 'ENOENT' });
});

test('optional records notice creation, removal and replacement immediately', () => {
    const f = path.join(dir, 'optional.json');
    const read = () => readCached(f, { optional: true });
    assert.equal(read(), null);
    fs.writeFileSync(f, 'first');
    assert.equal(read(), 'first');
    fs.unlinkSync(f);
    assert.equal(read(), null);
    assert.throws(() => readCached(f), { code: 'ENOENT' });
    fs.writeFileSync(f, 'second');
    assert.equal(read(), 'second');
});

test('a file set back to an older copy is read again', () => {
    const f = path.join(dir, 'd.json');
    fs.writeFileSync(f, 'new');
    const st = fs.statSync(f);
    readCached(f);
    fs.writeFileSync(f, 'old');
    fs.utimesSync(f, st.atime, st.mtime);
    assert.strictEqual(readCached(f), 'old');
});
