'use strict';
// readCached(file) — a small file's text, read from disk only when it changed.
//
// The daemon's lists are built from a handful of small JSON records per
// session, and each list asked for the same record several times. Opening a
// file costs ~130 µs on a Mac with an endpoint-security agent (it inspects
// every open) against ~5 µs for a stat, so with 300 sessions one list held the
// event loop for 60–260 ms — and every keystroke passes through that loop.
//
// The stat is taken BEFORE the read: a write that lands in between leaves the
// older stamp on the newer text, and the next call simply reads again. Records
// replaced by rename change inode; ones rewritten in place change their
// nanosecond mtime. Returns text, not a parsed object, so a caller may change
// what it parsed. Missing files throw by default. Optional records return
// null on a miss without allocating an exception or caching the absence.
const fs = require('fs');

const MAX_FILES = 4000;
const MAX_BYTES = 256 * 1024;   // larger files are read as before, never kept
const cache = new Map();

function readCached(file, options) {
    const st = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!st) {
        cache.delete(file);
        if (options?.optional) return null;
        throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' });
    }
    const hit = cache.get(file);
    if (hit && hit.mtimeNs === st.mtimeNs && hit.ctimeNs === st.ctimeNs && hit.size === st.size && hit.ino === st.ino) return hit.text;
    const text = fs.readFileSync(file, 'utf8');
    if (st.size <= MAX_BYTES) {
        if (cache.size >= MAX_FILES) cache.clear();
        cache.set(file, { mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, size: st.size, ino: st.ino, text });
    } else cache.delete(file);
    return text;
}

module.exports = { readCached };
