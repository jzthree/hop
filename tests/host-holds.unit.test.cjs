'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHostHolds, onlyHost } = require('../lib/host-holds');
const { createShellProbes } = require('../lib/shell-probes');
const checkbacks = require('../lib/checkbacks');
const tick = () => new Promise((r) => setTimeout(r, 5));

test('a command belongs to a host only when it cannot succeed without that host\'s answer', () => {
    for (const c of [
        'ssh big true',
        'ssh -o BatchMode=yes -o ConnectTimeout=8 big \'a; b || c $(date)\'',
        'ssh -n -oBatchMode=yes me@big "test -f \\$Q/x && echo \\"ok\\""',
        'ssh big "state t1" 2>/dev/null | grep -Eq "done|failed"',
        'ssh big "state t1" | awk "{exit !(\\$2==\\"done\\")}"',
        'test ! -e /tmp/stalled && ssh -O check big >/dev/null 2>&1 && ssh -n big "(test -f x) && (test -f y)"'
    ]) assert.equal(onlyHost(c), 'big', c);
    for (const c of [
        'test -f x', '', 'bash watch.sh big', 'echo ssh big',
        'ssh big true || test -f late', 'ssh big true; test -f x', '! ssh big true',
        'test $(date +%s) -gt 5 && ssh big true', 'ssh big true && ssh small true',
        'ssh big "x $(cat local)"', 'n=$(ssh big true)', 'ssh big state | grep -qv running',
        'ssh $H true', 'ssh "$H" true', 'ssh big true & test -f x', 'python3 poll.py | ssh big cat'
    ]) assert.equal(onlyHost(c), null, c);
});

test('while the file is there its host\'s commands wait and others go on; after, one at a time', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-holds-'));
    try {
        const guard = path.join(dir, 'stalled'), file = path.join(dir, 'holds.json');
        const lane = createHostHolds({ file });
        assert.equal(lane('ssh big true'), null, 'no settings: nothing is held');
        fs.writeFileSync(file, JSON.stringify({ big: { file: guard } }));
        fs.writeFileSync(guard, '');
        const open = new Map(), ran = [];
        const p = createShellProbes({ run: (cb) => { ran.push(cb.id); return new Promise((r) => open.set(cb.id, r)); }, done: () => {}, lane: (cb) => lane(cb.trigger.command) });
        const items = ['a', 'b', 'c'].map((id) => ({ id, trigger: { command: 'ssh big ' + id } }));
        const sweep = () => items.forEach((cb) => p.add(cb));
        sweep(); p.add({ id: 'other', trigger: { command: 'ssh small true' } });
        await tick();
        assert.deepEqual(ran, ['other']);
        assert.deepEqual(p.size(), { waiting: 0, running: 1 });
        fs.rmSync(guard); sweep();
        await tick();
        assert.deepEqual(ran, ['other', 'a']);
        open.get('a')(1); await tick();
        assert.deepEqual(ran, ['other', 'a', 'b']);
        // Up again with one still waiting its turn: that one does not start.
        fs.writeFileSync(guard, ''); open.get('b')(1); await tick();
        assert.deepEqual(ran, ['other', 'a', 'b']);
        fs.rmSync(guard); p.add(items[2]); await tick();
        assert.deepEqual(ran, ['other', 'a', 'b', 'c']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the list says a check-back is on hold', () => {
    const cb = checkbacks.normalizeCheckback({ session: 's', message: 'm', cmd: 'ssh big true' }, 1000);
    assert.match(checkbacks.describe(cb), /\[pending\]/);
    cb.trigger.onHold = 'big';
    assert.match(checkbacks.describe(cb), /\[pending, big is on hold\]/);
});
