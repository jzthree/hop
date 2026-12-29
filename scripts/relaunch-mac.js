'use strict';

// A detached installer owns the whole handoff. The caller can disconnect
// without leaving the app between quit and open.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const applications = path.join(os.homedir(), 'Applications');
const destination = path.join(applications, 'hop.app');
// A local Mac build already has a private output directory. Keep the
// backup with the build when it can be exchanged on the same volume.
const dist = path.resolve(__dirname, '../macos/.dist');
const storage = dist.startsWith(os.homedir() + path.sep) && fs.existsSync(dist)
    && fs.statSync(dist).dev === fs.statSync(os.homedir()).dev ? dist : applications;
const previous = path.join(storage, '.hop-previous');

function checkInstalled(app = destination) {
    if (process.platform !== 'darwin') throw new Error('The Mac app requires macOS.');
    fs.accessSync(path.join(app, 'Contents/MacOS/hop'), fs.constants.X_OK);
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', app], { timeout: 15000 });
}

function checkAvailable() {
    try { checkInstalled(); }
    catch (e) {
        if (!fs.existsSync(previous)) throw e;
        checkInstalled(previous);
    }
}

function jxa(script, ...args) {
    return execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args],
        { encoding: 'utf8', timeout: 10000 }).trim();
}

// The old process can still receive an "open" while saving its windows.
// Match only the installed bundle. Check for a main window (its minimum
// size is set in WebWindow.swift), including on another Space or asleep.
function inspect(quit = false) {
    return JSON.parse(jxa(`
        ObjC.import('AppKit');
        ObjC.import('CoreGraphics');
        function run(args) {
            const apps = $.NSWorkspace.sharedWorkspace.runningApplications.js;
            const app = apps.find(a => a.bundleURL.path && a.bundleURL.path.js === args[0] && !a.terminated);
            if (!app) return 'null';
            const pid = app.processIdentifier;
            const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0)));
            const ready = app.finishedLaunching && windows.some(w =>
                w.kCGWindowOwnerPID === pid && w.kCGWindowLayer === 0 &&
                w.kCGWindowBounds.Width >= 520 && w.kCGWindowBounds.Height >= 400);
            if (args[1] === 'quit' && !app.terminate) throw Error('hop could not quit');
            return JSON.stringify({ pid, ready });
        }`, destination, quit ? 'quit' : 'check'));
}

// macOS RENAME_SWAP atomically exchanges two bundles on the same volume.
// Even an interrupted install leaves a complete app at the normal path.
function swap(a, b) {
    const result = jxa(`
        ObjC.bindFunction('renamex_np', ['int', ['char *', 'char *', 'unsigned int']]);
        function run(args) { return $.renamex_np(args[0], args[1], 2); }`, a, b);
    if (result !== '0') throw new Error('Could not exchange the app bundles.');
}

async function reopen({ query = inspect, open = () => execFileSync('/usr/bin/open', ['-g', destination], { timeout: 10000 }),
    install, rollback, openWhenClosed = false, wait = sleep, now = Date.now } = {}) {
    async function quitAndWait() {
        const old = query(true);
        if (!old) return null;
        const deadline = now() + 15000;
        while (query()?.pid === old.pid) {
            if (now() >= deadline) throw new Error('hop is still quitting. Left the app in place.');
            await wait(200);
        }
        return old;
    }
    async function launch() {
        const deadline = now() + 30000;
        let nextAttempt = 0, attempts = 0, stable = null;
        while (now() < deadline) {
            const app = query();
            if (!app?.ready) stable = null;
            else if (stable?.pid !== app.pid) stable = { pid: app.pid, since: now() };
            else if (now() - stable.since >= 2000) return;
            if (!app && now() >= nextAttempt) {
                if (++attempts > 3) break;
                try { open(); } catch (e) { /* Launch Services can still be unregistering the old app */ }
                nextAttempt = now() + 3000;
            }
            await wait(350);
        }
        throw new Error('hop did not finish launching a window on this Mac.');
    }

    const old = await quitAndWait();
    if (install) {
        try { install(old); }
        catch (e) {
            if (old) await launch();
            throw e;
        }
        if (!old && !openWhenClosed) return; // Preserve an intentional quit.
    }
    try { await launch(); }
    catch (e) {
        if (!rollback) throw e;
        await quitAndWait();
        rollback();
        await launch();
        throw new Error(e.message + ' Restored the previous version and verified its window.');
    }
}

async function handoff(source) {
    if (!source) {
        const restore = () => {
            // Keep the rescue copy intact if this launch also fails.
            const work = fs.mkdtempSync(path.join(storage, '.hop-repair-'));
            const rescue = path.join(work, 'hop.app');
            try {
                execFileSync('/usr/bin/ditto', [previous, rescue]);
                checkInstalled(rescue);
                if (fs.existsSync(destination)) swap(rescue, destination);
                else fs.renameSync(rescue, destination);
            } finally { fs.rmSync(work, { recursive: true, force: true }); }
        };
        try { checkInstalled(); }
        catch (e) {
            if (!fs.existsSync(previous)) throw e;
            checkInstalled(previous);
            await reopen({ install: restore, openWhenClosed: true });
            console.error('Repaired a missing or invalid Mac installation using the previous version. Its window is open.');
            return;
        }
        await reopen({ rollback: fs.existsSync(previous) ? restore : null });
        return;
    }
    // Copy and verify first, while the running app is still available.
    const work = fs.mkdtempSync(path.join(storage, '.hop-install-'));
    const staged = path.join(work, 'hop.app');
    let keep = false;
    try {
        execFileSync('/usr/bin/ditto', [source, staged]);
        checkInstalled(staged);
        if (!fs.existsSync(destination)) return fs.renameSync(staged, destination);
        await reopen({
            install(old) {
                swap(staged, destination);
                keep = !!old?.ready;
            },
            rollback() {
                swap(staged, destination);
                keep = false;
            }
        });
        // Keep one verified older build for the next relaunch. Never
        // overwrite it with a version that has not opened a window.
        if (keep) {
            if (fs.existsSync(previous)) swap(staged, previous);
            else fs.renameSync(staged, previous);
            keep = false;
        }
    } finally {
        if (!keep) fs.rmSync(work, { recursive: true, force: true });
    }
}

async function main(source) {
    fs.mkdirSync(applications, { recursive: true });
    // An install and another agent's relaunch must never swap the same app.
    const lock = path.join(storage, '.hop-install.lock');
    try { fs.symlinkSync(String(process.pid), lock); }
    catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = Number(fs.readlinkSync(lock));
        if (!Number.isInteger(pid) || pid <= 0) throw error;
        let stale = false;
        try { process.kill(pid, 0); }
        catch (e) { stale = e.code === 'ESRCH'; }
        if (!stale) throw new Error('Another hop app install or restart is in progress.');
        fs.unlinkSync(lock);
        fs.symlinkSync(String(process.pid), lock);
    }
    try { await handoff(source); }
    finally { fs.unlinkSync(lock); }
}

function relaunch(source) {
    return new Promise((resolve, reject) => {
        const args = [__filename, '--worker'];
        if (source) args.push(path.resolve(source));
        const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Mac app handoff failed.')));
    });
}

if (require.main === module) {
    const work = process.argv[2] === '--worker' ? main(process.argv[3]) : relaunch(process.argv[2]);
    work.catch(e => { console.error(e.message); process.exitCode = 1; });
}
module.exports = { checkAvailable, checkInstalled, inspect, relaunch, reopen };
