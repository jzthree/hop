'use strict';

// The daemon's record (.tunnel-state) is how every CLI and agent finds it.
// A CLI that cannot signal the daemon (an agent's sandboxed shell: signal 0
// fails with EPERM) must not take that for a dead daemon and delete the
// record — that left a running hop unreachable ("Hop is not running") for
// every session until it restarted. A record whose pid is really gone is
// still cleaned up.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const HOP_BIN = path.join(__dirname, '..', 'hop');
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const NO_SIGNALS = '(version 1)(allow default)(deny signal (target others))';

const freePort = () => new Promise((resolve) => {
  const srv = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
});

async function scratchHome(pid) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-record-'));
  const hopHome = path.join(dir, 'hop_home');
  fs.mkdirSync(hopHome, { recursive: true });
  const record = path.join(hopHome, '.tunnel-state');
  fs.writeFileSync(record, JSON.stringify({
    pid, port: await freePort(), url: null, sessionSecret: 'a'.repeat(64), startTime: Date.now()
  }), { mode: 0o600 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HOP_')));
  Object.assign(env, { HOME: dir, HOP_HOME: hopHome, HOP_NO_TUNNEL: '1' });
  return { dir, record, env };
}

const runHop = (env, args, sandboxed) => spawnSync(
  sandboxed ? SANDBOX_EXEC : process.execPath,
  sandboxed ? ['-p', NO_SIGNALS, process.execPath, HOP_BIN, ...args] : [HOP_BIN, ...args],
  { env, encoding: 'utf8', timeout: 30000 }
);

test('a sandboxed CLI that cannot signal the daemon leaves its record alone', {
  skip: process.platform !== 'darwin' || !fs.existsSync(SANDBOX_EXEC) ? 'needs macOS sandbox-exec' : false
}, async () => {
  // A stand-in daemon: alive and, like the real one, detached in its own
  // process group, so the sandboxed CLI's signal 0 to it fails with EPERM.
  const daemon = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
  await delay(200);
  const probe = spawnSync(SANDBOX_EXEC, ['-p', NO_SIGNALS, process.execPath, '-e',
    `try { process.kill(${daemon.pid}, 0); console.log('ok') } catch (e) { console.log(e.code) }`], { encoding: 'utf8' });
  const { dir, record, env } = await scratchHome(daemon.pid);
  try {
    assert.equal(probe.stdout.trim(), 'EPERM', 'the sandbox profile must refuse signal 0');
    const r = runHop(env, ['who'], true);
    assert.ok(fs.existsSync(record), `the live daemon's record was deleted; hop said: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stdout + r.stderr, /Hop is not running/);
  } finally {
    try { daemon.kill(); } catch (e) { /* already gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the agy sandbox cannot start a daemon that loses Claude logins or displace a live one', {
  skip: process.platform !== 'darwin' || !fs.existsSync(SANDBOX_EXEC) ? 'needs macOS sandbox-exec' : false
}, async () => {
  const profile = require('../lib/agy-accounts').sandboxProfile({ keychain: false });
  const daemon = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
  const { dir, record, env } = await scratchHome(daemon.pid);
  env.HOP_NO_UPDATE_CHECK = '1';
  const run = (command) => spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, HOP_BIN, command],
    { env, encoding: 'utf8', timeout: 10000 });
  try {
    const before = fs.readFileSync(record, 'utf8');
    const direct = run('--daemon');
    assert.equal(direct.status, 1);
    assert.match(direct.stdout + direct.stderr, /Keychain tool/);
    assert.equal(fs.readFileSync(record, 'utf8'), before);
    assert.equal(daemon.exitCode, null);
    const restart = run('restart');
    assert.equal(restart.status, 1);
    assert.match(restart.stdout + restart.stderr, /Keychain tool/);
    assert.equal(fs.readFileSync(record, 'utf8'), before);
    assert.equal(daemon.exitCode, null);
    fs.unlinkSync(record);
    const start = run('start');
    assert.equal(start.status, 1);
    assert.match(start.stdout + start.stderr, /Keychain tool/);
    assert.equal(fs.existsSync(record), false);
  } finally {
    daemon.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a record whose daemon is gone is still cleaned up", async () => {
  const gone = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
  const pid = Number(gone.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0);
  const { dir, record, env } = await scratchHome(pid);
  try {
    const r = runHop(env, ['who'], false);
    assert.match(r.stdout + r.stderr, /Hop is not running/);
    assert.ok(!fs.existsSync(record), 'a dead daemon\'s record should be removed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const runCli = require('node:util').promisify(require('node:child_process').execFile);
const cli = (env, ...args) => runCli(process.execPath, [HOP_BIN, ...args], { env, timeout: 30000 });

test('stop waits for the daemon to finish cleanup before a following start can reuse its record', async () => {
  const { dir, record, env } = await scratchHome(0);
  const daemon = spawn(process.execPath, ['-e', `
    process.on('SIGTERM', () => {
      process.stdout.write('stopping');
      setTimeout(() => {
        require('fs').unlinkSync(process.argv[1]);
        process.exit(0);
      }, 900);
    });
    setInterval(() => {}, 1000);
    process.stdout.write('ready');
  `, record], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await require('node:events').once(daemon.stdout, 'data');
    fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record)), pid: daemon.pid }));
    const stopping = require('node:events').once(daemon.stdout, 'data');
    const stopped = cli(env, 'stop');
    await Promise.race([stopping, stopped]);
    const locked = fs.existsSync(path.join(env.HOP_HOME, '.lifecycle.lock'));
    await stopped;
    assert.ok(locked, 'the lock must cover shutdown');
    assert.equal(fs.existsSync(record), false);
  } finally {
    if (daemon.exitCode === null) daemon.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restart returns with a new, answering daemon on the same port and leaves the host and keeper running', async () => {
  const { dir, record, env } = await scratchHome(0);
  fs.unlinkSync(record);
  const stub = path.join(dir, 'stub');
  fs.writeFileSync(stub, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  Object.assign(env, {
    HOP_NO_UPDATE_CHECK: '1', HOP_PTY_KEEPER: '1', HOP_CLAUDE_BIN: stub, HOP_CODEX_BIN: stub, HOP_AGY_BIN: stub,
    CODEX_HOME: path.join(dir, 'codex'), HOP_GEMINI_HOME: path.join(dir, 'gemini')
  });
  const read = (name) => JSON.parse(fs.readFileSync(path.join(env.HOP_HOME, name)));
  try {
    await cli(env, 'start');
    const before = read('.tunnel-state');
    const host = read('.hay-host-state').pid;
    const keeper = read('.pty-keeper-state').pid;
    await cli(env, 'restart');
    const after = read('.tunnel-state');
    assert.notEqual(after.pid, before.pid);
    assert.equal(after.port, before.port);
    assert.equal(read('.hay-host-state').pid, host);
    assert.equal(read('.pty-keeper-state').pid, keeper);
    const response = await fetch(`http://127.0.0.1:${after.port}/api/auth`, { headers: { Authorization: 'Bearer ' + after.sessionSecret } });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(fs.existsSync(path.join(env.HOP_HOME, '.lifecycle.lock')), false);
  } finally {
    await cli(env, 'stop', '--all').catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
