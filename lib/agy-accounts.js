'use strict';
// More than one Antigravity login on one Mac.
//
// agy (1.5.x) keeps its login in ONE keychain entry (service "gemini",
// account "antigravity") whatever folder it runs with, and no setting or
// variable changes that. Two things together give it a second login:
//
//   --gemini_dir <folder>   everything agy keeps (settings, conversations,
//                           logs) is read from and written to <folder>;
//   no keychain             agy reaches the keychain through
//                           /usr/bin/security. Run in a sandbox that may not
//                           start that program, it logs "OS credential
//                           manager unavailable … falling back to file-based
//                           secret storage" and keeps the login in a file
//                           in <folder> instead.
//
// Checked on 1.5.13: with the whole home folder walled off except the
// folder given, a sandboxed agy still starts and asks to sign in — nothing
// it needs for its login lives outside that folder. The default account
// (~/.gemini, the keychain) is never run sandboxed and never changes.
//
// An account folder is not a separate world: conversations, hop's hooks,
// skills and MCP servers are shared with the default folder by symbolic
// links, so a conversation can continue on any account (that is how a
// session moves when one account runs out) and hop finds every
// conversation in one place.

const fs = require('fs');
const path = require('path');

/** The file that marks a folder hop set up as an Antigravity account. */
const MARKER = '.hop-agy-account';

const KEYCHAIN_TOOL = '/usr/bin/security';
const BROWSER_TOOL = '/usr/bin/open';

/**
 * The sandbox agy runs in. `keychain: false` (an account folder) keeps it
 * from the keychain; `browser: false` (a background check) keeps it from
 * opening a sign-in page — a signed-out agy opens one by itself.
 */
function sandboxProfile({ keychain = false, browser = true } = {}) {
    let p = '(version 1)(allow default)';
    if (!keychain) p += `(deny process-exec (literal "${KEYCHAIN_TOOL}"))`;
    if (!browser) p += `(deny process-exec (literal "${BROWSER_TOOL}"))`;
    return p;
}

// Shared with the default folder. Folders here are created there first when
// missing, so a conversation started on any account lands in the one store.
const SHARED_DIRS = [
    'antigravity-cli/brain',
    'antigravity-cli/conversations',
    'antigravity-cli/annotations',
    // Which conversations are open right now: shared, so two accounts never
    // write one conversation at once.
    'antigravity-cli/presence',
    'antigravity-cli/implicit',
    'config/skills'
];
// Shared when the default folder has them.
const SHARED_FILES = [
    'antigravity-cli/history.jsonl',
    'antigravity-cli/settings.json',
    'antigravity-cli/bin',
    'config/hooks.json',
    'config/mcp_config.json',
    'config/config.json',
    'config/projects',
    'projects.json'
];

/**
 * Make `dir` an Antigravity account folder beside `defaultDir`. It holds
 * no login until someone signs in to it. → { links: [relative paths] }.
 * Throws when the folder is already there.
 */
function setUpAccountDir(dir, defaultDir, { fsImpl = fs, now = Date.now() } = {}) {
    if (fsImpl.existsSync(dir)) throw new Error(`${dir} is already there`);
    fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const sub of ['antigravity-cli', 'config']) fsImpl.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 });
    const links = [];
    const link = (rel) => {
        const from = path.join(defaultDir, rel);
        const to = path.join(dir, rel);
        fsImpl.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
        fsImpl.symlinkSync(from, to);
        links.push(rel);
    };
    for (const rel of SHARED_DIRS) {
        fsImpl.mkdirSync(path.join(defaultDir, rel), { recursive: true, mode: 0o700 });
        link(rel);
    }
    for (const rel of SHARED_FILES) if (fsImpl.existsSync(path.join(defaultDir, rel))) link(rel);
    fsImpl.writeFileSync(path.join(dir, MARKER), JSON.stringify({ agent: 'antigravity', createdAt: new Date(now).toISOString(), sharedWith: defaultDir }, null, 1) + '\n', { mode: 0o600 });
    return { links };
}

/**
 * How to start agy as an account. `home`: { dir, isDefault }. `bin`: the
 * real agy. → { file, args } to put before agy's own arguments.
 * A background check (`browser: false`) of the default account still runs
 * sandboxed — keychain allowed — so a signed-out default never opens a page.
 */
function launchFor(home, { bin, browser = true, dataDir = null } = {}) {
    const own = home && !home.isDefault ? home.dir : dataDir;
    const tail = own ? ['--gemini_dir', own] : [];
    if (home && !home.isDefault) {
        return { file: '/usr/bin/sandbox-exec', args: ['-p', sandboxProfile({ keychain: false, browser }), bin, ...tail] };
    }
    if (!browser) return { file: '/usr/bin/sandbox-exec', args: ['-p', sandboxProfile({ keychain: true, browser: false }), bin, ...tail] };
    return { file: bin, args: tail };
}

/**
 * Whether the login in `dir` was saved the way agy did it before 1.6. Since
 * 2026-12-31 agy reads such an account as signed out unless it is told to
 * sign in the older way (AGY_UNIFIED_LOGIN=false), and a new one the other
 * way round. scripts/agy-account has the same rule.
 */
function olderLogin(dir, fsImpl = fs) {
    const saved = path.join(dir, 'antigravity-cli', 'antigravity-oauth-token');
    return fsImpl.existsSync(saved) && !fsImpl.existsSync(`${saved}-unified`);
}
/** `env` for running agy on the login in `dir`. */
function loginEnv(env, dir) {
    const out = { ...env };
    delete out.AGY_UNIFIED_LOGIN;
    if (olderLogin(dir)) out.AGY_UNIFIED_LOGIN = 'false';
    return out;
}

/** agy has yet to show this account its first screens (a theme, and so on): a session moved there would stop at them. */
function firstRunPending(dir) {
    try {
        const done = JSON.parse(fs.readFileSync(path.join(dir, 'antigravity-cli', 'cache', 'onboarding.json'), 'utf8'));
        return done.onboardingComplete === false && !done.consumerOnboardingComplete && !done.enterpriseOnboardingComplete;
    } catch (e) { return false; }
}

/** The shell form, for a terminal: `HOP_AGY_HOME='…' '<launcher>'` (the default account: plain agy, unless its login needs the launcher). */
function shellLaunch(home, launcher, agyWord = 'agy') {
    if (!home || (home.isDefault && !olderLogin(home.dir))) return agyWord;
    const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    return `HOP_AGY_HOME=${q(home.dir)} ${q(launcher)}`;
}

/** Who a sandboxed agy signed in as, from its log: the last "authenticated successfully as …". */
function emailFromLog(text) {
    const all = String(text || '').match(/authenticated successfully as (\S+@\S+)/g);
    return all && all.length ? all[all.length - 1].replace(/^.* as /, '') : null;
}

/**
 * Google's refusal of the account, from agy's log: { reason, url } or null.
 * A sign-in can succeed and the account still be refused ("Account
 * ineligible: Your current account is not eligible for Antigravity. Verify
 * your account to continue."), with a Google page to verify it at
 * (validation_url, on accounts.google.com). hop read that as "still signed
 * out" (2026-12-10).
 */
function ineligibleFromLog(text) {
    const t = String(text || '');
    // agy 1.6 signs in first and then looks for the account's plans; with
    // none, its log gives Google's reason, and its screen the link
    // (agent-signin's verifyUrl). A plan listed anyway can still be chosen.
    const looks = [...t.matchAll(/Plans of the unified session: (\d+) listed;[^\n]*?refusal="((?:[^"\\\n]|\\.)*)"/g)];
    const look = looks[looks.length - 1];
    if (look && look[2]) return { reason: look[2].split('\\n')[0].trim().slice(0, 300), url: null, final: look[1] === '0' };
    const m = t.match(/Account ineligible:\s*([^\n]+)/) || t.match(/PERMISSION_DENIED \(code 403\):\s*(Verify your account[^\n]*)/);
    if (!m) return null;
    const urls = t.match(/"validation_url":\s*"(https:\/\/accounts\.google\.com\/[^"\s]+)"/g) || [];
    const last = urls.length ? urls[urls.length - 1].replace(/^.*"(https:[^"]+)"$/, '$1') : null;
    return { reason: m[1].trim().slice(0, 300), url: last, final: /Account ineligible:/.test(m[0]) };
}

/** Google took the code: the sign-in is past its first step, whatever comes of it. */
const codeAccepted = (text) => /OAuth: authenticated successfully/.test(String(text || ''));

/** The plan is settled too, and the login saved: agy goes on to its own screens. */
const loginFinished = (text) => /unifiedOAuth: authenticated successfully[\s\S]*experiment refresh after login/.test(String(text || ''));

/** agy's print mode says this, and waits, when it is not signed in. */
const SIGNED_OUT_RE = /Authentication required|You are not logged into Antigravity|not signed in/i;

module.exports = { MARKER, sandboxProfile, setUpAccountDir, launchFor, shellLaunch, emailFromLog, ineligibleFromLog, codeAccepted, loginFinished, olderLogin, loginEnv, firstRunPending, SIGNED_OUT_RE, SHARED_DIRS, SHARED_FILES };
