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
