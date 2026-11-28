#!/usr/bin/env node
'use strict';
// The token index behind hop's usage panel (lib/session-usage.js): every
// Claude Code transcript and Codex rollout of the last 30 days, in every
// account folder on this machine, read on from where the last run stopped.
// The daemon starts this as a child process (when the panel opens, and
// hourly) so a first read of tens of gigabytes never holds up the daemon;
// each run stops after its time budget and the next carries on.
//
//   node scripts/session-usage-index.js [--budget-ms N]
//
// Writes only under HOP_HOME (default ~/.hop2): session-usage.sqlite (the
// index) and session-usage.json (the report the panel reads). Reads the
// agents' files and never changes them; safe while they are being written
// (only complete lines are read; a half-written last line waits).

const fs = require('fs');
const os = require('os');
const path = require('path');
const usage = require('../lib/session-usage');
const agentHomes = require('../lib/agent-homes');

const CHUNK = 16 * 1024 * 1024;
const MAX_LINE = 256 * 1024 * 1024;
// Cheap tests on the raw bytes before any JSON is parsed: most of a
// transcript is tool output that never carries usage.
const MARKERS = {
    claude: [Buffer.from('"output_tokens"')],
    codex: [Buffer.from('"token_count"'), Buffer.from('"session_meta"'), Buffer.from('"turn_context"')]
};

/** Every transcript root: [{ provider, dir (the account folder), root }]. */
function transcriptRoots(homeDir) {
    let entries = [];
    try { entries = fs.readdirSync(homeDir); } catch (e) { return []; }
    const exists = (p) => { try { fs.statSync(p); return true; } catch (e) { return false; } };
    const out = [];
    for (const h of agentHomes.discoverAgentHomes('claude', { homeDir, entries, exists, envDir: null })) {
        out.push({ provider: 'claude', dir: h.dir, root: path.join(h.dir, 'projects') });
    }
    for (const h of agentHomes.discoverAgentHomes('codex', { homeDir, entries, exists, envDir: null })) {
        out.push({ provider: 'codex', dir: h.dir, root: path.join(h.dir, 'sessions') });
        out.push({ provider: 'codex', dir: h.dir, root: path.join(h.dir, 'archived_sessions') });
    }
    return out.filter((r) => exists(r.root));
}

/** The .jsonl files under a root changed since `cutoff` (no symlinks followed; compressed copies skipped). */
function listFiles(root, provider, cutoff) {
    const out = [];
    const walk = (dir) => {
        let list = [];
        try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const d of list) {
            const p = path.join(dir, d.name);
            if (d.isDirectory()) { walk(p); continue; }
            if (!d.isFile() || !d.name.endsWith('.jsonl')) continue;
            if (provider === 'codex' && !d.name.startsWith('rollout-')) continue;
            let st;
            try { st = fs.statSync(p); } catch (e) { continue; }
            if (st.mtimeMs < cutoff) continue;
            out.push({ path: p, st });
        }
    };
    walk(root);
    return out;
}

function openIndex(file) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, ino INTEGER, offset INTEGER, born REAL, dir TEXT, state TEXT);
        CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, provider TEXT, session TEXT, dir TEXT, born REAL, cwd TEXT,
            ts REAL, input INTEGER, output INTEGER, cached INTEGER, written INTEGER, model TEXT, cost REAL);
        CREATE INDEX IF NOT EXISTS event_time ON events(ts);`);
    return db;
}

// The same event from another copy of its file: the largest counts (a
// message's records repeat its usage), and the copy it belongs to
// (usage.betterCopy, here in SQL: SET sees the row as it was).
const UPSERT = `INSERT INTO events(id, provider, session, dir, born, cwd, ts, input, output, cached, written, model, cost)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      input = max(input, excluded.input), output = max(output, excluded.output),
      cached = max(cached, excluded.cached), written = max(written, excluded.written),
      cost = CASE WHEN cost IS NULL THEN excluded.cost WHEN excluded.cost IS NULL THEN cost ELSE max(cost, excluded.cost) END,
      dir = CASE WHEN ${betterSql()} THEN excluded.dir ELSE dir END,
      born = CASE WHEN ${betterSql()} THEN excluded.born ELSE born END,
      session = coalesce(session, excluded.session), cwd = coalesce(cwd, excluded.cwd)`;
function betterSql() {
    return `((excluded.born <= ts AND (born > ts OR excluded.born > born)) OR (excluded.born > ts AND born > ts AND excluded.born < born))`;
}

/**
 * Read one file on from its saved offset until its end or the deadline.
 * Returns { done, bytes, errors }. Only whole lines are read: the offset
 * always sits at a line's start.
 */
function scanFile(db, stmts, f, provider, dir, cutoff, deadline) {
    const saved = stmts.getFile.get(f.path);
    let offset = 0, state = {}, born = f.st.birthtimeMs;
    if (saved && Number(saved.ino) === f.st.ino && Number(saved.offset) <= f.st.size) {
        offset = Number(saved.offset);
        try { state = JSON.parse(saved.state || '{}'); } catch (e) { state = {}; }
        if (Number.isFinite(saved.born)) born = saved.born;
    }
    if (offset >= f.st.size) return { done: true, bytes: 0, errors: 0 };
    const fallback = { session: path.basename(f.path, '.jsonl') };
    // A rollout's name ends in its thread id: the session before its session_meta says.
    if (provider === 'codex' && !state.session) {
        const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(f.path);
        if (m) state.session = m[1];
    }
    let fd;
    let errors = 0, bytes = 0, done = false;
    const markers = MARKERS[provider];
    db.exec('BEGIN');
    try {
        fd = fs.openSync(f.path, 'r');
        let want = CHUNK;
        while (Date.now() < deadline) {
            const left = f.st.size - offset;
            if (left <= 0) { done = true; break; }
            const len = Math.min(want, left);
            const buf = readBuffer(len);
            const got = fs.readSync(fd, buf, 0, len, offset);
            const end = buf.lastIndexOf(10, got - 1);
            if (end < 0) {
                // No whole line in this piece: a long line, or the last one still being written.
                if (len >= left) { done = true; break; }
                if (want < MAX_LINE) { want *= 2; continue; }
                // Longer than any line with usage in it: step past it.
                const skip = skipLine(fd, offset + got, f.st.size);
                if (skip < 0) { done = true; break; }
                bytes += skip - offset; offset = skip; errors++;
                continue;
            }
            want = CHUNK;
            errors += scanLines(buf, end, markers, provider, state, fallback, cutoff, (e) => {
                stmts.upsert.run(e.id, e.provider, e.session, dir, born, e.cwd, e.ts, e.input, e.output, e.cached, e.written, e.model, e.cost);
            });
            offset += end + 1; bytes += end + 1;
        }
        stmts.putFile.run(f.path, f.st.ino, offset, born, dir, JSON.stringify(state));
        db.exec('COMMIT');
    } catch (e) {
        try { db.exec('ROLLBACK'); } catch (e2) { /* none open */ }
        return { done: false, bytes, errors: errors + 1 };
    } finally {
        if (fd !== undefined) try { fs.closeSync(fd); } catch (e) { /* closed */ }
    }
    return { done, bytes, errors };
}

// One buffer for every read, grown for a long line: a fresh 16 MB per
// piece kept a run's memory at hundreds of megabytes.
let shared = null;
function readBuffer(len) {
    if (!shared || shared.length < len) shared = Buffer.allocUnsafe(Math.max(len, CHUNK));
    return shared.subarray(0, len);
}

/** The offset just past the next newline at or after `from`, or -1. */
function skipLine(fd, from, size) {
    const buf = Buffer.allocUnsafe(CHUNK);
    for (let at = from; at < size;) {
        const got = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - at), at);
        if (got <= 0) return -1;
        const nl = buf.indexOf(10);
        if (nl >= 0 && nl < got) return at + nl + 1;
        at += got;
    }
    return -1;
}

/**
 * The whole lines in buf[0..end] that carry a marker, in file order (a
 * Codex file's thread and model come before its token counts). Jumps from
 * one marker to the next instead of walking every line.
 */
function scanLines(buf, end, markers, provider, state, fallback, cutoff, emit) {
    let errors = 0;
    const next = markers.map((m) => buf.indexOf(m, 0));
    let pos = 0;
    while (pos <= end) {
        let at = -1;
        for (let i = 0; i < markers.length; i++) {
            if (next[i] >= 0 && next[i] < pos) next[i] = buf.indexOf(markers[i], pos);
            if (next[i] >= 0 && next[i] <= end && (at < 0 || next[i] < at)) at = next[i];
        }
        if (at < 0) break;
        const start = at === 0 ? 0 : buf.lastIndexOf(10, at - 1) + 1;
        const stop = buf.indexOf(10, at);
        const lineEnd = stop < 0 || stop > end ? end : stop;
        pos = lineEnd + 1;
        let obj;
        try { obj = JSON.parse(buf.toString('utf8', start, lineEnd)); } catch (e) { errors++; continue; }
        const e = provider === 'claude' ? usage.claudeEvent(obj, fallback) : usage.codexEvent(obj, state);
        if (e && e.ts >= cutoff) emit(e);
    }
    return errors;
}

/** Conversation → hop session, from hop's own records: { 'claude:<id>': { internalName, name } }. */
function hopSessions(hopHome) {
    const dir = path.join(hopHome, 'claude-sessions');
    const out = new Map();
    let files = [];
    try { files = fs.readdirSync(dir); } catch (e) { return out; }
    const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { return null; } };
    const names = new Map();
    for (const f of files) {
        const m = /^([A-Za-z0-9_-]+)\.meta$/.exec(f);
        if (!m) continue;
        const meta = read(f);
        if (meta && typeof meta.displayName === 'string' && meta.displayName.trim()) names.set(m[1], meta.displayName.trim());
    }
    const put = (key, internalName) => { if (!out.has(key)) out.set(key, { internalName, name: names.get(internalName) || internalName }); };
    for (const f of files) {
        const m = /^([A-Za-z0-9_-]+)\.(json|turn)$/.exec(f);
        if (!m) continue;
        const rec = read(f);
        if (!rec || typeof rec.sessionId !== 'string') continue;
        // The SessionStart record is Claude's; a turn record names its agent (none: Claude).
        const provider = m[2] === 'turn' && rec.agent === 'codex' ? 'codex' : (m[2] === 'turn' && rec.agent && rec.agent !== 'claude' ? null : 'claude');
        if (provider) put(`${provider}:${rec.sessionId}`, m[1]);
    }
    return out;
}

/** One run. Returns the report written, with `scanned` and how long it took. */
function runIndex({ hopHome, homeDir = os.homedir(), budgetMs = 20_000, now = Date.now() } = {}) {
    const started = Date.now();
    const deadline = started + budgetMs;
    const cutoff = now - usage.WINDOW_DAYS * usage.DAY_MS;
    fs.mkdirSync(hopHome, { recursive: true, mode: 0o700 });
    // The index names every conversation and folder: its person's only
    // (the database and its -wal/-shm files are made under this mask).
    const mask = process.umask(0o077);
    const dbFile = path.join(hopHome, 'session-usage.sqlite');
    const db = openIndex(dbFile);
    for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) try { fs.chmodSync(f, 0o600); } catch (e) { /* not there */ }
    const stmts = {
        getFile: db.prepare('SELECT ino, offset, born, state FROM files WHERE path = ?'),
        putFile: db.prepare('INSERT OR REPLACE INTO files(path, ino, offset, born, dir, state) VALUES (?,?,?,?,?,?)'),
        upsert: db.prepare(UPSERT)
    };
    let pending = 0, errors = 0, files = 0, bytes = 0;
    try {
        for (const r of transcriptRoots(homeDir)) {
            for (const f of listFiles(r.root, r.provider, cutoff)) {
                if (Date.now() >= deadline) {
                    const saved = stmts.getFile.get(f.path);
                    if (!saved || Number(saved.ino) !== f.st.ino || Number(saved.offset) < f.st.size) pending++;
                    continue;
                }
                const res = scanFile(db, stmts, f, r.provider, r.dir, cutoff, deadline);
                files++; bytes += res.bytes; errors += res.errors;
                if (!res.done) pending++;
            }
        }
        db.prepare('DELETE FROM events WHERE ts < ?').run(cutoff);
        // Summed by the hour (a month is some 200k events): the day's window
        // is then right to within an hour. A bucket's cost is null only when
        // none of its events had a price (a model with none).
        const rows = db.prepare(`SELECT provider, session, dir, cwd, model, max(ts) AS ts,
                sum(input) AS input, sum(output) AS output, sum(cached) AS cached, sum(written) AS written,
                CASE WHEN count(cost) = 0 THEN NULL ELSE sum(cost) END AS cost
            FROM events WHERE ts >= ? GROUP BY provider, session, dir, cwd, model, CAST(ts / 3600000 AS INTEGER)`).all(cutoff);
        const out = usage.report(rows, now, { sessions: hopSessions(hopHome), pending, errors, scanned: { files, bytes, ms: Date.now() - started } });
        const target = path.join(hopHome, 'session-usage.json');
        const tmp = `${target}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
        fs.renameSync(tmp, target);
        return out;
    } finally {
        try { db.close(); } catch (e) { /* closed */ }
        process.umask(mask);
    }
}

/** One run at a time: a lock file naming the running pid; a dead one's lock is taken over. */
function withLock(hopHome, fn) {
    const lock = path.join(hopHome, 'session-usage.lock');
    fs.mkdirSync(hopHome, { recursive: true, mode: 0o700 });
    for (let i = 0; i < 2; i++) {
        try {
            const fd = fs.openSync(lock, 'wx', 0o600);
            fs.writeSync(fd, String(process.pid));
            fs.closeSync(fd);
            try { return fn(); } finally { try { fs.unlinkSync(lock); } catch (e) { /* gone */ } }
        } catch (e) {
            if (e.code !== 'EEXIST') throw e;
            const pid = Number(fs.readFileSync(lock, 'utf8'));
            let alive = false;
            try { process.kill(pid, 0); alive = true; } catch (e2) { alive = e2.code === 'EPERM'; }
            if (alive && pid !== process.pid) return null;
            try { fs.unlinkSync(lock); } catch (e2) { /* taken */ }
        }
    }
    return null;
}

if (require.main === module) {
    const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
    const budgetMs = Math.max(1000, Number(arg('--budget-ms')) || 20_000);
    const hopHome = process.env.HOP_HOME || path.join(os.homedir(), '.hop2');
    // Background work: the person's own programs come first.
    try { os.setPriority(0, 10); } catch (e) { /* not allowed: as is */ }
    // node:sqlite says it is experimental on some versions: not news here.
    process.removeAllListeners('warning');
    const out = withLock(hopHome, () => runIndex({ hopHome, budgetMs }));
    if (!out) { console.log('session usage: another run is going'); process.exit(0); }
    const week = out.periods.find((p) => p.days === 7);
    const sum = (week?.totals || []).map((t) => `${t.provider} ${(t.input + t.output).toLocaleString('en-US')} tokens in ${t.sessions} sessions`).join(', ');
    console.log(`session usage: read ${out.scanned.files} files (${(out.scanned.bytes / 1e6).toFixed(1)} MB) in ${out.scanned.ms} ms; ${out.pending} unfinished, ${out.errors} unreadable lines; 7 days: ${sum || 'nothing'}`);
}

module.exports = { runIndex, transcriptRoots, hopSessions, scanLines };
