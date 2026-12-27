'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { storeFile, load } = require('../lib/store-file');

const writeWhole = (f, text) => fs.writeFileSync(f, text);
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hop-store-'));
const plain = (x) => JSON.parse(JSON.stringify(x));
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { try { if (fn()) return; } catch (e) { /* not yet */ } await new Promise((r) => setTimeout(r, 10)); } assert.fail('waited too long'); };

test('what load() reads is what was last saved, at every step, whatever the worker has written', async () => {
    const d = dir(), file = path.join(d, 'q.json');
    const errors = [];
    const s = storeFile(file, 'items', { writeWhole, minGapMs: 5, onError: (m) => errors.push(m) });
    const store = { version: 1, items: [] };
    let n = 0, rnd = 7;
    const r = (k) => (rnd = (rnd * 48271) % 2147483647) % k;
    for (let step = 0; step < 300; step++) {
        for (let k = r(4); k >= 0; k--) {
            const what = r(10), it = store.items[r(store.items.length || 1)];
            if (what < 4 || !it) store.items.push({ id: `c${n++}`, message: 'x\n"\u2028é', trigger: { at: n } });
            else if (what < 6) it.trigger.at++;
            else if (what < 7) it.status = 'sent';
            else if (what < 8) store.items = store.items.filter((x) => x !== it);
            else if (what < 9) store.version++;
            else if (r(8) === 0) store.items.reverse();
        }
        s.save(store);
        assert.deepEqual(load(file, 'items'), plain(store));
        if (step % 10 === 0) await new Promise((res) => setTimeout(res, 3));
    }
    // The file by itself catches up, and the journal starts over.
    await until(() => fs.statSync(`${file}.journal`).size === 0);
    const { saved, ...alone } = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(saved.seq > 0);
    assert.deepEqual(alone, plain(store));
    assert.deepEqual(errors, []);
    fs.rmSync(d, { recursive: true });
});

test('a process killed right after a save loses nothing', () => {
    const d = dir(), file = path.join(d, 'q.json');
    const r = spawnSync(process.execPath, ['-e', `
        const { storeFile } = require(${JSON.stringify(path.join(__dirname, '../lib/store-file'))});
        const s = storeFile(${JSON.stringify(file)}, 'items', { writeWhole: require('fs').writeFileSync });
        const store = { items: [] };
        for (let i = 0; i < 50; i++) { store.items.push({ id: 'c' + i }); store.items[i >> 1].n = i; s.save(store); }
        process.kill(process.pid, 'SIGKILL');`]);
    assert.equal(r.signal, 'SIGKILL');
    const { items } = load(file, 'items');
    assert.equal(items.length, 50);
    assert.equal(items[24].n, 49);
    fs.rmSync(d, { recursive: true });
});

test('a journal cut short keeps the saves before it; one that is not the file\'s own is left out', () => {
    const d = dir(), file = path.join(d, 'q.json');
    fs.writeFileSync(file, JSON.stringify({ items: [{ id: 'a' }], saved: { epoch: 'e', seq: 1 } }));
    fs.writeFileSync(`${file}.journal`, '{"epoch":"e","seq":1,"del":["a"],"set":[]}\n{"epoch":"e","seq":2,"del":[],"set":[{"id":"b"}]}\n{"epoch":"e","seq":3,"del":["a"');
    assert.deepEqual(load(file, 'items'), { items: [{ id: 'a' }, { id: 'b' }] });
    fs.writeFileSync(file, JSON.stringify({ items: [{ id: 'z' }] })); // an older hop has written it since
    assert.deepEqual(load(file, 'items'), { items: [{ id: 'z' }] });
    assert.throws(() => { fs.writeFileSync(file, '{"items":'); load(file, 'items'); });
    assert.throws(() => load(path.join(d, 'none.json'), 'items'), { code: 'ENOENT' });
    fs.rmSync(d, { recursive: true });
});

test('stopping writes the file whole, and a backup is a whole copy', async () => {
    const d = dir(), file = path.join(d, 'q.json'), bak = `${file}.bak`;
    const s = storeFile(file, 'items', { writeWhole, minGapMs: 60_000 });
    const store = { items: [{ id: 'a' }] };
    s.save(store, { backup: bak });
    assert.equal(JSON.parse(fs.readFileSync(bak, 'utf8')).items.length, 1);
    for (const id of ['b', 'c', 'd']) { store.items.push({ id }); s.save(store); }
    s.flush();
    assert.equal(load(file, 'items').items.length, 4);
    // Items without ids, or with the same one, are saved too.
    store.items.push({ x: 1 }, { id: 'a', again: true });
    s.save(store);
    assert.deepEqual(load(file, 'items'), store);
    store.items.pop();
    s.save(store);
    assert.deepEqual(load(file, 'items'), store);
    await new Promise((r) => setTimeout(r, 50));
    fs.rmSync(d, { recursive: true });
});
