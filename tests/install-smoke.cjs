'use strict';
// Run against an installed hop2 (its folder is the argument): see install-smoke.sh.
const { spawnSync, spawn } = require('child_process');
const assert = require('assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const root = fs.realpathSync(process.argv[2]);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-smoke-'));
const env = { ...process.env, HOP_HOME: home, SHELL: '/bin/sh' };
const within = (ms, what, p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`no ${what} in ${ms} ms`)), ms).unref())]);

(async () => {
  // Alpine without a compiler: told what to do, not a crash.
  if (fs.existsSync('/etc/alpine-release') && !process.argv.includes('--compiled')) {
    const r = spawnSync('node', [path.join(root, 'hop'), 'help'], { env, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /npm_config_build_from_source=true npm install -g hop2/);
    console.log('installed hop on Alpine: says what it needs');
    process.exit(0);
  }
  // Commands answer at once: nothing is built, and nothing says it is.
  for (let i = 0; i < 2; i++) {
    const at = Date.now();
    const r = spawnSync('node', [path.join(root, 'hop'), 'help'], { env, encoding: 'utf8' });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
    assert.doesNotMatch(out, /Building Hay|Failed to build/);
    assert.ok(Date.now() - at < 5000, `hop help took ${Date.now() - at} ms`);
    console.log(`hop help: ${Date.now() - at} ms`);
  }
  // The terminal server loads and opens a shell that answers.
  const hay = await import(pathToFileURL(path.join(root, 'hay/apps/server/dist/lib.js')));
  const pty = hay.createPty({ cols: 80, rows: 24, cwd: home, shell: '/bin/sh' });
  let seen = '';
  await within(10_000, 'answer from a terminal', new Promise((yes) => {
    pty.onData((d) => { seen += d; if (seen.includes('smoke-42')) yes(); });
    pty.write('echo smoke-$((40+2))\r');
  }));
  pty.kill();
  // So does the process that keeps terminals across restarts.
  const sock = path.join(home, 'k.sock');
  const keeper = spawn('node', [path.join(root, 'scripts/pty-keeper.js')], { env: { ...env, HOP_PTY_KEEPER_SOCK: sock }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  keeper.stdout.on('data', (d) => { said += d; }); keeper.stderr.on('data', (d) => { said += d; });
  try {
    for (let i = 0; i < 100 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(sock), said);
    const c = net.connect(sock);
    let got = '';
    await within(10_000, 'answer from the keeper', new Promise((yes) => {
      c.on('data', (d) => { got += d; if (got.includes('kept-42')) yes(); });
      c.write(JSON.stringify({ op: 'hello', role: 'host' }) + '\n');
      c.write(JSON.stringify({ op: 'spawn', id: 't', file: '/bin/sh', args: ['-c', 'echo kept-$((40+2)); sleep 5'], cwd: home, env: { PATH: process.env.PATH }, cols: 80, rows: 24, req: 1 }) + '\n');
    })).catch((e) => { throw new Error(`${e.message}: ${got}${said}`); });
    c.destroy();
  } finally { keeper.kill(); }
  // What it reads screens with (loaded by hop, which sets the stage first).
  for (const m of ['xterm-headless', 'xterm-addon-serialize', '@xterm/headless']) require.resolve(m, { paths: [root] });
  assert.ok(fs.existsSync(path.join(root, 'hay-web/index.html')));
  console.log('installed hop: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
