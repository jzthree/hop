'use strict';
// A second Antigravity login on one Mac: a folder agy runs with
// (--gemini_dir) in a sandbox that keeps it from the keychain, sharing the
// default folder's conversations so a session can move between accounts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const acc = require('../lib/agy-accounts');

test('an account folder shares conversations, hooks and skills, and keeps its own login', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acc-'));
  const def = path.join(root, '.gemini');
  fs.mkdirSync(path.join(def, 'antigravity-cli', 'brain', 'conv-1'), { recursive: true });
  fs.mkdirSync(path.join(def, 'config'), { recursive: true });
  fs.writeFileSync(path.join(def, 'config', 'hooks.json'), '{"hop":{}}');
  fs.writeFileSync(path.join(def, 'antigravity-cli', 'settings.json'), '{}');
  const dir = path.join(root, '.gemini_work');
  const { links } = acc.setUpAccountDir(dir, def, { now: Date.parse('2026-11-20T12:00:00Z') });
  // Shared: a conversation started on either account lands in one store.
  assert.ok(fs.lstatSync(path.join(dir, 'antigravity-cli', 'brain')).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(dir, 'antigravity-cli', 'brain', 'conv-1')));
  assert.ok(fs.existsSync(path.join(def, 'antigravity-cli', 'conversations')), 'a store the default lacked is made there first');
  assert.equal(fs.readFileSync(path.join(dir, 'config', 'hooks.json'), 'utf8'), '{"hop":{}}');
  assert.ok(links.includes('config/hooks.json') && !links.includes('config/mcp_config.json'), 'files the default lacks are not linked');
  // Its own: the folders agy writes its login and logs into are real.
  assert.ok(!fs.lstatSync(path.join(dir, 'antigravity-cli')).isSymbolicLink());
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, acc.MARKER), 'utf8')).agent, 'antigravity');
  assert.throws(() => acc.setUpAccountDir(dir, def), /already there/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('how agy is started for an account, for a check, and in a terminal', () => {
  const work = { dir: '/Users/j/.gemini_work', isDefault: false };
  const def = { dir: '/Users/j/.gemini', isDefault: true };
  const l = acc.launchFor(work, { bin: '/x/agy' });
  assert.equal(l.file, '/usr/bin/sandbox-exec');
  assert.deepEqual(l.args.slice(2), ['/x/agy', '--gemini_dir', '/Users/j/.gemini_work']);
  assert.match(l.args[1], /deny process-exec \(literal "\/usr\/bin\/security"\)/);
  assert.doesNotMatch(l.args[1], /\/usr\/bin\/open/);
  // A background check never opens a sign-in page — not even for the default account.
  assert.match(acc.launchFor(work, { bin: '/x/agy', browser: false }).args[1], /\/usr\/bin\/open/);
  const check = acc.launchFor(def, { bin: '/x/agy', browser: false, dataDir: '/h/probe' });
  assert.equal(check.file, '/usr/bin/sandbox-exec');
  assert.doesNotMatch(check.args[1], /security/, 'the default keeps its keychain');
  assert.deepEqual(check.args.slice(2), ['/x/agy', '--gemini_dir', '/h/probe']);
  assert.deepEqual(acc.launchFor(def, { bin: '/x/agy' }), { file: '/x/agy', args: [] });
  assert.equal(acc.shellLaunch(def, '/hop/scripts/agy-account'), 'agy');
  assert.equal(acc.shellLaunch({ dir: "/Users/j/.gemini_o'k", isDefault: false }, '/hop/scripts/agy-account'),
    "HOP_AGY_HOME='/Users/j/.gemini_o'\\''k' '/hop/scripts/agy-account'");
  assert.equal(acc.emailFromLog('x\nOAuth: authenticated successfully as a@example.org\n…authenticated successfully as b@example.org\n'), 'b@example.org');
  assert.equal(acc.emailFromLog('nothing'), null);
  assert.ok(acc.SIGNED_OUT_RE.test('Authentication required. Please visit the URL to log in:'));
});

test('a login saved before agy 1.6 is used the older way, a newer one is not, and unfinished first screens are noticed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-login-'));
  const home = path.join(root, '.gemini_work');
  const cli = path.join(home, 'antigravity-cli');
  fs.mkdirSync(path.join(cli, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(home, acc.MARKER), '{}');
  const fake = path.join(root, 'agy');
  fs.writeFileSync(fake, '#!/bin/sh\necho "${AGY_UNIFIED_LOGIN:-unset}"\n', { mode: 0o755 });
  let keychain = '/usr/bin/false';
  const launched = (HOP_AGY_HOME) => execFileSync(path.join(__dirname, '..', 'scripts', 'agy-account'), [], {
    encoding: 'utf8', env: { ...process.env, HOME: root, HOP_AGY_REAL_BIN: fake, HOP_AGY_KEYCHAIN_TOOL: keychain, HOP_AGY_HOME, AGY_UNIFIED_LOGIN: 'inherited' } }).trim();
  const both = () => [acc.loginEnv({ AGY_UNIFIED_LOGIN: 'inherited' }, home).AGY_UNIFIED_LOGIN, process.platform === 'darwin' ? launched(home) : null];
  const expect = (own) => assert.deepEqual(both(), [own, process.platform === 'darwin' ? own || 'unset' : null]);
  expect(undefined);                                                          // nobody signed in
  fs.writeFileSync(path.join(cli, 'antigravity-oauth-token'), 'x');
  expect('false');
  fs.writeFileSync(path.join(cli, 'antigravity-oauth-token-unified'), 'x');
  expect(undefined);
  // The default account goes through the launcher only while its login is an older one.
  const def = path.join(root, '.gemini');
  assert.equal(acc.shellLaunch({ dir: def, isDefault: true }, '/l'), 'agy');
  fs.mkdirSync(path.join(def, 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(def, 'antigravity-cli', 'antigravity-oauth-token'), 'x');
  assert.equal(acc.shellLaunch({ dir: def, isDefault: true }, '/l'), `HOP_AGY_HOME='${def}' '/l'`);
  assert.equal(launched(''), 'false');
  assert.equal(launched(def), 'false');
  // Signed in anew, its login is in the keychain beside the older file: that one counts.
  keychain = '/usr/bin/true';
  assert.equal(launched(def), 'unset');
  assert.equal(launched(''), 'unset');
  assert.equal(acc.olderLogin(def, { inKeychain: () => true }), false);
  assert.equal(acc.olderLogin(def, { inKeychain: () => false }), true);
  assert.equal(acc.newerLoginInKeychain(home, () => ''), false, 'an account folder is never looked up there');
  const saw = (o) => { fs.writeFileSync(path.join(cli, 'cache', 'onboarding.json'), JSON.stringify(o)); return acc.firstRunPending(home); };
  assert.equal(acc.firstRunPending(home), false, 'not known: not held against it');
  assert.equal(saw({ consumerOnboardingComplete: false, enterpriseOnboardingComplete: false, onboardingComplete: false }), true);
  assert.equal(saw({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true }), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the launcher script runs plain agy for the default and refuses a folder hop did not set up', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-launch-'));
  const fake = path.join(root, 'agy');
  fs.writeFileSync(fake, '#!/bin/sh\necho "args:$*"\n', { mode: 0o755 });
  const launcher = path.join(__dirname, '..', 'scripts', 'agy-account');
  const env = { ...process.env, HOP_AGY_REAL_BIN: fake, HOME: root };
  assert.equal(execFileSync(launcher, ['--conversation', 'x'], { env: { ...env, HOP_AGY_HOME: '' }, encoding: 'utf8' }).trim(), 'args:--conversation x');
  assert.equal(execFileSync(launcher, ['-c'], { env: { ...env, HOP_AGY_HOME: path.join(root, '.gemini') }, encoding: 'utf8' }).trim(), 'args:-c');
  assert.throws(() => execFileSync(launcher, [], { env: { ...env, HOP_AGY_HOME: path.join(root, 'elsewhere') }, stdio: 'pipe' }), /Command failed/);
  if (process.platform === 'darwin') {
    const dir = path.join(root, '.gemini_work');
    fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, acc.MARKER), '{}');
    assert.equal(execFileSync(launcher, ['-p', 'hi'], { env: { ...env, HOP_AGY_HOME: dir }, encoding: 'utf8' }).trim(), `args:--gemini_dir ${dir} -p hi`);
    // Inside it an agent can still list processes (ps is setuid, which a
    // sandbox refuses unless let out), and the keychain tool still cannot start.
    fs.writeFileSync(fake, '#!/bin/sh\n/bin/ps -o pid= -p $$ >/dev/null 2>&1; echo "ps:$?"\n/usr/bin/security help >/dev/null 2>&1; echo "keychain:$?"\n', { mode: 0o755 });
    assert.deepEqual(execFileSync(launcher, [], { env: { ...env, HOP_AGY_HOME: dir }, encoding: 'utf8' }).trim().split('\n'), ['ps:0', 'keychain:126']);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("Google's refusal of an account is read from agy's log, with its verify page", () => {
  const { ineligibleFromLog } = require('../lib/agy-accounts');
  const log = [
    'I1210 18:25:13 something',
    '            "validation_url": "https://accounts.google.com/v3/signin/continue?plt=abc",',
    'W1210 18:25:14.046957 server_oauth.go:187] Account ineligible: Your current account is not eligible for Antigravity. Verify your account to continue.',
    'Alternatively, try signing in with another personal Google account.'
  ].join('\n');
  const r = ineligibleFromLog(log);
  assert.equal(r.reason, 'Your current account is not eligible for Antigravity. Verify your account to continue.');
  assert.equal(r.url, 'https://accounts.google.com/v3/signin/continue?plt=abc');
  assert.equal(r.final, true);
  const soft = ineligibleFromLog('E1210 errorreport.go:282] PERMISSION_DENIED (code 403): Verify your account to continue.');
  assert.equal(soft.final, false);
  assert.equal(soft.url, null);
  assert.equal(ineligibleFromLog('I1210 authenticated successfully as a@b.org'), null);
  // agy 1.6: the code is taken first, then the account turns out to have no plan.
  const { codeAccepted, emailFromLog } = require('../lib/agy-accounts');
  const plans = (n, why) => `I1231 unified_oauth.go:314] unifiedOAuth: authenticated successfully (awaiting plan selection)\nI1231 plans.go:360] Plans of the unified session: ${n} listed; personal lookup PLAN_SOURCE_STATUS_OK (err=<nil>, refusal="${why}", shown=true), business lookup X (err=<nil>, shown=false)\n`;
  const why = 'Account verification is required for your personal Antigravity plan. Verify your account to continue.\\n\\nAlternatively, select another available plan.';
  assert.deepEqual(ineligibleFromLog(plans(0, why)), { reason: 'Account verification is required for your personal Antigravity plan. Verify your account to continue.', url: null, final: true });
  assert.equal(ineligibleFromLog(plans(1, why)).final, false, 'another plan can still be chosen');
  assert.equal(ineligibleFromLog(plans(1, '')), null);
  assert.equal(ineligibleFromLog(plans(0, why) + plans(1, '')), null, 'the latest look counts');
  assert.equal(codeAccepted(plans(0, why)), true);
  assert.equal(emailFromLog(plans(0, why)), null);
  const { loginFinished } = require('../lib/agy-accounts');
  assert.equal(loginFinished(plans(1, '')), false);
  assert.equal(loginFinished('Starting experiment refresh after login'), false);
  assert.equal(loginFinished(plans(1, '') + 'I1231 experiment_manager.go:113] Starting experiment refresh after login'), true);
});

test('a sign-in puts the present login aside, and a cancelled one puts it back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aside-'));
  const file = path.join(root, 'antigravity-cli', 'antigravity-oauth-token-unified');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const work = { dir: root, isDefault: false };
  assert.equal(acc.setLoginAside(work), null, 'nobody signed in');
  fs.writeFileSync(file, 'one');
  const first = acc.setLoginAside(work);
  assert.ok(!fs.existsSync(file));
  first.restore();
  assert.equal(fs.readFileSync(file, 'utf8'), 'one');
  const second = acc.setLoginAside(work);
  fs.writeFileSync(file, 'two');
  second.drop();
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  // The default's is in the keychain; the login never goes into arguments.
  fs.rmSync(file);
  let kept = 'se"cret';
  const calls = [];
  const run = (args, input) => {
    calls.push(args.join(' '));
    if (args[0] === 'delete-generic-password') kept = null;
    if (args[0] === '-i') kept = Buffer.from(input.trim().split(' ').pop(), 'hex').toString();
    return args.includes('-w') ? `${kept}\n` : '';
  };
  const third = acc.setLoginAside({ dir: root, isDefault: true }, { run, inKeychain: () => true });
  assert.equal(kept, null);
  third.restore();
  assert.equal(kept, 'se"cret');
  assert.ok(!calls.join('\n').includes('cret'));
  fs.rmSync(root, { recursive: true, force: true });
});
