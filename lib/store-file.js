'use strict';
// A JSON file of many items ({ …, [key]: [items] }) that is saved often and
// changes a little each time, saved without holding the event loop.
//
// The check-back queue was 9.6 MB on 2026-12-27 and written whole 23 times in
// 30 seconds: a third of hop's main process, 100–150 ms at a time. Now a save
// appends the items that changed to <file>.journal, there and then, and a
// worker thread (store-file-worker.js) writes the whole file again within a
// couple of seconds: programs that read the file find it as it always was.
//
// What is on disk is always whole: the file says which save it holds
// (saved: { epoch, seq }), and load() puts the journal's later saves on top.
// The epoch is this process's own, so a journal left beside a file some other
// process (an older hop) has written since is never taken for its future.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { itemJson, joinStore } = require('./store-json');

const JOURNAL = '.journal';
const MARK = 'saved';

let worker = null;
const open = new Map(); // file -> the store file being kept
function theWorker() {
    if (worker) return worker;
    const { Worker } = require('worker_threads');
    const w = new Worker(path.join(__dirname, 'store-file-worker.js'));
    w.on('message', (m) => open.get(m.file)?.wrote(m));
    // Gone: what it held is in the journals; the next saves start another.
    const gone = () => { if (worker !== w) return; worker = null; for (const s of open.values()) s.workerGone(); };
    w.on('error', gone);
    w.on('exit', gone);
    w.unref(); // after the listeners: adding one holds the process open again
    return (worker = w);
}

/** The journal's saves after the file's own, put on top of it. */
function replay(data, key, journalText) {
    const mark = data[MARK];
    if (!mark || !mark.epoch) return data;
    let items = null; // id -> item
    const from = (list) => {
        const m = new Map();
        list.forEach((it, i) => m.set(it && typeof it.id === 'string' && !m.has(it.id) ? it.id : `\0${i}`, it));
        return m;
    };
    let rest = null;
    for (const line of journalText.split('\n')) {
        if (!line) continue;
        let e;
        try { e = JSON.parse(line); } catch (err) { break; } // cut short by a crash: the save never finished
        if (e.epoch !== mark.epoch || e.seq <= mark.seq) continue;
        items ??= from(data[key]);
        if (e.all) items = from(e.all);
        for (const id of e.del || []) items.delete(id);
        for (const it of e.set || []) items.set(it.id, it);
        if (e.rest) rest = e.rest;
    }
    return items ? { ...(rest || data), [key]: [...items.values()] } : data;
}

/** Read the file (or `from`, a copy of it) with its journal. Throws as reading and parsing do. */
function load(file, key, from = file) {
    const data = JSON.parse(fs.readFileSync(from, 'utf8'));
    if (!data || !Array.isArray(data[key])) throw new Error(`no ${key} list`);
    let journal = '';
    try { journal = fs.readFileSync(file + JOURNAL, 'utf8'); } catch (e) { /* none */ }
    const out = journal ? replay(data, key, journal) : data;
    delete out[MARK];
    return out;
}

/**
 * Keep `file`. `writeWhole(file, text)`: an atomic write, for the first save.
 * `onError(message)`: a save that did not reach the disk.
 */
function storeFile(file, key, { writeWhole, onError = () => {}, minGapMs = 2000 } = {}) {
    const epoch = crypto.randomBytes(8).toString('hex');
    let seq = 0;
    let texts = null; // id -> text, in the file's order, as last saved
    let restText = '';
    let fd = null;
    let handed = false; // the worker has every item
    let syncing = false, syncAgain = false;
    let latest = null;

    const split = (store) => { const { [key]: items, [MARK]: _m, ...rest } = store; return { items: items || [], rest }; };
    const whole = (rest, list) => joinStore({ ...rest, [MARK]: { epoch, seq } }, key, list);
    // Items without an id of their own are kept by their place, and the list
    // then goes whole each time.
    const read = (items) => {
        const now = new Map();
        let told = true;
        items.forEach((it, i) => {
            const own = it && typeof it.id === 'string' && !now.has(it.id);
            if (!own) told = false;
            now.set(own ? it.id : `\0${i}`, itemJson(it));
        });
        return { now, told };
    };
    // To the disk itself (not just the system's memory) without waiting on it.
    const sync = () => {
        if (syncing) { syncAgain = true; return; }
        syncing = true;
        fs.fsync(fd, () => { syncing = false; if (syncAgain) { syncAgain = false; if (fd !== null) sync(); } });
    };
    const append = (line) => {
        const buf = Buffer.from(line);
        let at = 0;
        while (at < buf.length) at += fs.writeSync(fd, buf, at);
        sync();
    };

    const self = {
        save(store, { backup = null } = {}) {
            latest = store;
            const { items, rest } = split(store);
            const { now, told } = read(items);
            const nowRest = JSON.stringify(rest);
            seq++;
            if (!texts) {
                // The first save: whole, here.
                try {
                    writeWhole(file, whole(rest, [...now.values()]));
                    if (fd === null) fd = fs.openSync(file + JOURNAL, 'a', 0o600);
                    fs.ftruncateSync(fd, 0);
                    texts = now; restText = nowRest; handed = false;
                } catch (e) { texts = null; onError(e.message); }
                if (backup) { try { writeWhole(backup, whole(rest, [...now.values()])); } catch (e) { /* the next one's */ } }
                return;
            }
            const set = [], setIds = [], del = [];
            for (const id of texts.keys()) if (!now.has(id)) del.push(id);
            for (const [id, text] of now) if (texts.get(id) !== text) { set.push(text); setIds.push(id); }
            const restChanged = nowRest !== restText;
            // Kept items first, in their order, then new ones: else say it whole.
            let inOrder = told;
            const next = now.keys();
            for (const id of texts.keys()) {
                if (inOrder && now.has(id) && next.next().value !== id) inOrder = false;
            }
            if (inOrder && !set.length && !del.length && !restChanged && !backup) { seq--; return; }
            const restPart = restChanged ? `,"rest":${nowRest}` : '';
            try {
                append(inOrder
                    ? `{"epoch":"${epoch}","seq":${seq},"del":${JSON.stringify(del)},"set":[${set.join(',')}]${restPart}}\n`
                    : `{"epoch":"${epoch}","seq":${seq},"all":[${[...now.values()].join(',')}]${restPart}}\n`);
            } catch (e) { onError(e.message); }
            texts = now; restText = nowRest;
            try {
                const w = theWorker();
                const all = !handed || !inOrder;
                w.postMessage({ file, key, epoch, seq, rest, minGapMs, backup, ...(all ? { all: [...now] } : { del, set: setIds.map((id, n) => [id, set[n]]) }) });
                handed = true;
            } catch (e) { onError(e.message); }
        },
        wrote(m) {
            if (m.error) { onError(m.error); return; }
            // Everything saved is in the file: the journal starts over.
            if (m.epoch === epoch && m.seq === seq && fd !== null) { try { fs.ftruncateSync(fd, 0); } catch (e) { /* it only grows */ } }
        },
        workerGone() { handed = false; },
        /** Write the file whole now: hop is stopping. (The journal stays: a write of the worker's may still land after this one, and is completed from it.) */
        flush() {
            if (!texts || !latest) return;
            try { writeWhole(file, whole(split(latest).rest, [...texts.values()])); } catch (e) { onError(e.message); }
        }
    };
    open.set(file, self);
    return self;
}

module.exports = { storeFile, load };
