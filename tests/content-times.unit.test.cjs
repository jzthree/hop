'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { create } = require('../lib/content-times');

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'content-times-')), 't.json');
const NOW = 1_800_000_000_000;

test('an idle terminal that keeps writing keeps the time of its last change', () => {
    const t = create({ file: file(), now: () => NOW });
    const s = { internalName: 's_1', lastActivityAt: NOW - 1000, contentChangedAt: 0 };
    assert.equal(t.of(s, { turnAt: NOW - 3600_000, promptAt: NOW - 3700_000 }), NOW - 3600_000);
    assert.equal(t.of({ ...s, contentChangedAt: NOW - 60_000 }, null), NOW - 60_000);
});

test('the time outlives a restart of hop and of the session host', () => {
    const f = file();
    create({ file: f, now: () => NOW }).of({ internalName: 's_1', lastActivityAt: NOW, contentChangedAt: NOW - 5000 });
    const later = create({ file: f, now: () => NOW + 1 });
    assert.equal(later.of({ internalName: 's_1', lastActivityAt: NOW, contentChangedAt: 0 }), NOW - 5000);
    // Nothing known of it: the first time there is, and it stays.
    assert.equal(later.of({ internalName: 's_2', lastActivityAt: NOW - 9, contentChangedAt: 0 }), NOW - 9);
    assert.equal(later.of({ internalName: 's_2', lastActivityAt: NOW, contentChangedAt: 0 }), NOW - 9);
});

test('a session host that cannot say leaves the terminal time', () => {
    const t = create({ file: file(), now: () => NOW });
    assert.equal(t.of({ internalName: 's_1', lastActivityAt: NOW - 7 }, { turnAt: NOW - 1 }), NOW - 7);
});
