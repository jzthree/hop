'use strict';
// hop's own copy of the Antigravity conversations its sessions run.
//
// agy (1.5.x) keeps only about its 500 newest conversations and deletes the
// rest, open ones included, and every `agy -p` counts as one. On
// 2026-11-20 a batch of `agy -p` judge runs (about ten a minute) deleted the
// conversations of every long-running agy session within an hour of their
// starting: resuming them found nothing ("Conversation … not found,
// ignoring --conversation flag") and started blank. Claude Code and Codex
// keep their transcripts; agy needs keeping for it.
//
// What a conversation is, on disk (agy 1.5.13):
//   conversations/<id>.db   the conversation itself (SQLite, with -wal/-shm)
//   brain/<id>/             its artifacts and transcript logs
// Both are copied to <archive>/<id>/ — the database as SQLite would back it
// up (consistent while agy writes), the folder as files — and put back when
// agy has lost them, before a resume.
//
// Only what changed is copied. Whole copies every five minutes — databases of
// 400-780 MB, one folder of 11,000 files, for every session at work — kept the
// disk busy without a break and slowed the whole Mac (2026-12-26). So a
// database is cloned (APFS: no bytes move), and in the folder only the files
// changed since the last copy go over.

const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SQLITE = '/usr/bin/sqlite3';

const live = (dataDir, id) => ({
    db: path.join(dataDir, 'conversations', `${id}.db`),
    brain: path.join(dataDir, 'brain', id)
});
const kept = (archiveRoot, id) => ({
    dir: path.join(archiveRoot, id),
    db: path.join(archiveRoot, id, `${id}.db`),
    brain: path.join(archiveRoot, id, 'brain'),
    stamp: path.join(archiveRoot, id, 'archived.json')
});

const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch (e) { return 0; } };
/** Newest change to a conversation: its database, its write-ahead log, its transcript. */
function changedAt(dataDir, id) {
    const l = live(dataDir, id);
    return Math.max(mtime(l.db), mtime(`${l.db}-wal`), mtime(path.join(l.brain, '.system_generated', 'logs', 'transcript_full.jsonl')), mtime(l.brain));
}
function readStamp(archiveRoot, id) {
    try { return JSON.parse(fs.readFileSync(kept(archiveRoot, id).stamp, 'utf8')); } catch (e) { return null; }
}

/** Is there anything of this conversation for agy to open? */
function isLive(dataDir, id) {
    const l = live(dataDir, id);
    return fs.existsSync(l.db);
}
/** Does hop hold a copy? */
function hasCopy(archiveRoot, id) {
    return ID_RE.test(id) && fs.existsSync(kept(archiveRoot, id).db);
}

const run = (file, args, timeoutMs) => new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 1 << 20 }, (err) => resolve(!err));
});

const quoted = (p) => `'${String(p).replace(/'/g, "''")}'`;
/** Run SQL (and dot commands) through one sqlite3, stopping at the first error. */
const sql = (sqlite, db, script, timeoutMs) => new Promise((resolve) => {
    const child = execFile(sqlite, ['-bail', db], { timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, out) => resolve({ ok: !err, out: String(out || '') }));
    child.stdin.on('error', () => { /* it ended early: the exit code says so */ });
    child.stdin.end(script);
});
const shellWord = (p) => `'${String(p).replace(/'/g, "'\\''")}'`;

/**
 * A consistent copy of a database agy may be writing. On a Mac: clones of the
 * file and then of its write-ahead log, made while a read is open. An open
 * read keeps SQLite from starting the log over, so whatever a checkpoint moves
 * into the database meanwhile is still in the log cloned after it; a half
 * written last entry fails its checksum and is left out. The log is then
 * folded into the copy. Anywhere else, or if any step fails: SQLite's backup.
 */
async function copyDatabase(sqlite, from, to) {
    if (process.platform === 'darwin') {
        const cloned = await sql(sqlite, from, [
            '.timeout 5000', 'BEGIN;', 'SELECT count(*) FROM sqlite_master;',
            `.shell /bin/cp -c ${shellWord(from)} ${shellWord(to)}`,
            `.shell test ! -s ${shellWord(`${from}-wal`)} || /bin/cp -c ${shellWord(`${from}-wal`)} ${shellWord(`${to}-wal`)}`,
            // The log must not have been started over in between.
            'SELECT count(*) FROM sqlite_master;', 'COMMIT;', ''
        ].join('\n'), 60_000);
        const walThere = () => { try { return fs.statSync(`${from}-wal`).size > 0; } catch (e) { return false; } };
        if (cloned.ok && fs.existsSync(to) && (fs.existsSync(`${to}-wal`) || !walThere())) {
            const folded = await sql(sqlite, to, 'PRAGMA wal_checkpoint(TRUNCATE);\nPRAGMA journal_mode;\nSELECT count(*) FROM sqlite_master;\n', 60_000);
            if (folded.ok && /^0\|/.test(folded.out)) {
                for (const end of ['-wal', '-shm']) await fs.promises.rm(`${to}${end}`, { force: true });
                return true;
            }
        }
        for (const end of ['', '-wal', '-shm']) await fs.promises.rm(`${to}${end}`, { force: true });
    }
    return run(sqlite, [from, `.backup ${quoted(to)}`], 120_000);
}

/**
 * Remove one of hop's copies. Agents make folders read-only and a copy keeps
 * that, so its files could not be removed and piled up: made writable first.
 */
async function removeTree(dir) {
    try { await fs.promises.rm(dir, { recursive: true, force: true }); } catch (e) {
        if (e.code !== 'EACCES' && e.code !== 'EPERM') throw e;
        await run('/usr/bin/find', [dir, '-type', 'd', '!', '-perm', '-u+w', '-exec', '/bin/chmod', 'u+rwx', '{}', '+'], 120_000);
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
}

/** A folder copied whole: cloned on a Mac, else (or where that fails) copied. */
async function copyFolder(from, to) {
    if (process.platform === 'darwin') {
        if (await run('/bin/cp', ['-Rc', from, to], 300_000)) return true;
        await removeTree(to);
    }
    return run('/bin/cp', ['-R', from, to], 300_000);
}

/** Bring a folder's copy up to date: the files changed after `since`'s own time (its mtime). Nothing in the copy is removed. */
async function copyChanged(from, to, since) {
    const names = await new Promise((resolve) => {
        execFile('/usr/bin/find', ['.', '(', '-type', 'f', '-o', '-type', 'l', ')', '-cnewer', since, '-print0'],
            { cwd: from, timeout: 120_000, maxBuffer: 64 << 20 }, (err, out) => resolve(err ? null : String(out).split('\0').filter(Boolean)));
    });
    if (!names) return false;
    for (const name of names) {
        const src = path.join(from, name), dst = path.join(to, name);
        try {
            await fs.promises.mkdir(path.dirname(dst), { recursive: true });
            // A folder its agent made read-only is read-only in the copy too.
            const dir = await fs.promises.stat(path.dirname(dst));
            if (!(dir.mode & 0o200)) await fs.promises.chmod(path.dirname(dst), dir.mode | 0o700);
            // Aside and renamed: one cut short leaves the file's last copy.
            const part = `${dst}.hop-part`;
            await fs.promises.rm(part, { force: true });
            const st = await fs.promises.lstat(src);
            if (st.isSymbolicLink()) await fs.promises.symlink(await fs.promises.readlink(src), part);
            else await fs.promises.copyFile(src, part, fs.constants.COPYFILE_FICLONE);
            await fs.promises.rename(part, dst);
        } catch (e) {
            if (e.code !== 'ENOENT') return false; // agy removed it meanwhile
        }
    }
    return true;
}

/**
 * Copy one conversation into the archive when it changed since the last
 * copy. → 'copied' | 'unchanged' | 'missing' | 'failed'. Asynchronous and
 * written aside first, so a copy cut short never replaces a good one.
 */
async function archiveConversation({ dataDir, archiveRoot, id, now = Date.now(), sqlite = SQLITE }) {
    if (!ID_RE.test(id)) return 'failed';
    const l = live(dataDir, id);
    if (!fs.existsSync(l.db)) return 'missing';
    const k = kept(archiveRoot, id);
    const changed = changedAt(dataDir, id);
    const stamp = readStamp(archiveRoot, id);
    if (stamp && stamp.changedAt >= changed && fs.existsSync(k.db)) return 'unchanged';
    const tmp = `${k.dir}.part-${process.pid}`;
    try {
        // Removals are asynchronous: a conversation's brain folder runs to
        // thousands of files, and removing the last copy synchronously held
        // hop's event loop (every keystroke) for seconds (profiled, 2026-12-12).
        await removeTree(tmp);
        fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
        if (!await copyDatabase(sqlite, l.db, path.join(tmp, `${id}.db`))) throw new Error('copying the database failed');
        fs.writeFileSync(path.join(tmp, 'archived.json'), JSON.stringify({ id, at: now, changedAt: changed }) + '\n', { mode: 0o600 });
        const hasBrain = fs.existsSync(l.brain);
        if (stamp && Number(stamp.at) > 0 && hasBrain && fs.existsSync(k.db) && fs.existsSync(k.brain)) {
            // Since the last copy began (and a little before: files change
            // while one is being made). The stamp goes last, so an update cut
            // short is done again.
            const since = path.join(tmp, 'since');
            fs.writeFileSync(since, '');
            fs.utimesSync(since, new Date(stamp.at - 2000), new Date(stamp.at - 2000));
            if (!await copyChanged(l.brain, k.brain, since)) throw new Error('copying the changed files failed');
            // A log beside the old copy (someone read it) is not the new one's.
            for (const end of ['-wal', '-shm']) await fs.promises.rm(`${k.db}${end}`, { force: true });
            // Not Sync: letting go of the last copy (hundreds of MB) held
            // hop for a quarter of a second (profiled, 2026-12-27).
            await fs.promises.rename(path.join(tmp, `${id}.db`), k.db);
            fs.renameSync(path.join(tmp, 'archived.json'), k.stamp);
            await removeTree(tmp);
            return 'copied';
        }
        if (hasBrain && !await copyFolder(l.brain, path.join(tmp, 'brain'))) throw new Error('copying the brain folder failed');
        fs.mkdirSync(archiveRoot, { recursive: true, mode: 0o700 });
        const old = `${k.dir}.old-${process.pid}`;
        if (fs.existsSync(k.dir)) fs.renameSync(k.dir, old);
        fs.renameSync(tmp, k.dir);
        await removeTree(old);
        return 'copied';
    } catch (e) {
        await removeTree(tmp).catch(() => {});
        return 'failed';
    }
}

/**
 * Put a conversation agy lost back where agy looks, from hop's copy.
 * Synchronous (a resume waits on it). Never overwrites a live conversation.
 * → true when it is there now.
 */
function restoreConversation({ dataDir, archiveRoot, id }) {
    if (isLive(dataDir, id)) return true;
    if (!hasCopy(archiveRoot, id)) return false;
    const l = live(dataDir, id);
    const k = kept(archiveRoot, id);
    try {
        fs.mkdirSync(path.dirname(l.db), { recursive: true });
        // A clone where the disk makes one: a conversation runs to tens of MB,
        // and one deleted again is put back again.
        fs.copyFileSync(k.db, `${l.db}.restoring`, fs.constants.COPYFILE_FICLONE);
        fs.renameSync(`${l.db}.restoring`, l.db);
        if (fs.existsSync(k.brain)) {
            // A folder agy re-created since holds only its own few steps:
            // kept beside the copy, never thrown away.
            if (fs.existsSync(l.brain)) fs.renameSync(l.brain, `${l.brain}.before-restore-${Date.now()}`);
            execFileSync('/bin/cp', ['-R', k.brain, l.brain], { timeout: 120_000 });
        }
        return fs.existsSync(l.db);
    } catch (e) { return false; }
}

/** Copies of conversations no session has named for `keepMs`: the ones to let go. */
async function staleCopies(archiveRoot, wanted, now = Date.now(), keepMs = 30 * 86400_000) {
    let names = [];
    try { names = await fs.promises.readdir(archiveRoot); } catch (e) { return []; }
    const stale = [];
    for (const id of names) {
        if (!ID_RE.test(id) || wanted.has(id)) continue;
        let at = 0;
        try { at = JSON.parse(await fs.promises.readFile(kept(archiveRoot, id).stamp, 'utf8'))?.at || 0; } catch (e) { /* none: never finished */ }
        if (now - at > keepMs) stale.push(id);
    }
    return stale;
}

module.exports = { archiveConversation, restoreConversation, hasCopy, isLive, changedAt, staleCopies, removeTree, ID_RE };
