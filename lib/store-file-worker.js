'use strict';
// Writes the files lib/store-file.js keeps, whole, off the main thread: at
// once after a quiet spell, else at most every minGapMs.
const fs = require('fs');
const { parentPort } = require('worker_threads');
const { joinStore } = require('./store-json');

const files = new Map();

function writeAtomic(file, text) {
    const tmp = `${file}.tmp-${process.pid}-w`;
    let fd;
    try {
        fd = fs.openSync(tmp, 'w', 0o600);
        fs.writeFileSync(fd, text);
        try { fs.fsyncSync(fd); } catch (e) { /* best effort */ }
        fs.closeSync(fd); fd = undefined;
        fs.renameSync(tmp, file);
    } catch (e) {
        if (fd !== undefined) { try { fs.closeSync(fd); } catch (e2) { /* gone */ } }
        try { fs.unlinkSync(tmp); } catch (e2) { /* none */ }
        throw e;
    }
}

function write(f) {
    f.timer = null;
    f.at = Date.now();
    const { file, epoch, seq } = f;
    try {
        const text = joinStore({ ...f.rest, saved: { epoch, seq } }, f.key, [...f.items.values()]);
        writeAtomic(file, text);
        if (f.backup) { const to = f.backup; f.backup = null; try { writeAtomic(to, text); } catch (e) { /* the next one's */ } }
        parentPort.postMessage({ file, epoch, seq });
    } catch (e) { parentPort.postMessage({ file, epoch, seq, error: e.message }); }
}

parentPort.on('message', (m) => {
    let f = files.get(m.file);
    if (!f) files.set(m.file, f = { file: m.file, items: new Map(), at: 0, timer: null, backup: null });
    Object.assign(f, { key: m.key, epoch: m.epoch, seq: m.seq, rest: m.rest });
    if (m.backup) f.backup = m.backup;
    if (m.all) f.items = new Map(m.all);
    for (const id of m.del || []) f.items.delete(id);
    for (const [id, text] of m.set || []) f.items.set(id, text);
    if (!f.timer) f.timer = setTimeout(write, Math.max(0, f.at + m.minGapMs - Date.now()), f);
});
