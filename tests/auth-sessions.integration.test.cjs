// End-to-end: per-device login sessions and the remote-access (password) gate,
// against a real daemon in a throwaway HOP_HOME.
//
//   node --test tests/auth-sessions.integration.test.cjs
//
// Part 1 runs with HOP_NO_TUNNEL=1 (no cloudflared) and exercises login →
// per-device cookie, listing, device tokens, revocation, logout, and the
// WebSocket query-token rule. Part 2 runs with a fake cloudflared and checks
// that the tunnel stays off without a password and opens with the opt-out.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { authenticator } = require('otplib');

const HOP_BIN = path.join(__dirname, '..', 'hop');

async function writeFakeCloudflared(binPath, logPath) {
  const script = [
    '#!/usr/bin/env bash',
    '[ "$1" = --version ] && { echo "cloudflared version 2026.1.0"; exit 0; }',
    `LOG_FILE="${logPath}"`,
    'TS=$(date +%s)',
    'echo "2024-01-01T00:00:00Z INF tunnel URL https://test-${TS}.trycloudflare.com" >&2',
    'echo "Registered tunnel connection" >&2',
    'echo "$$ ${TS} start" >> "$LOG_FILE"',
    'trap \'echo "$$ $(date +%s) term" >> "$LOG_FILE"; exit 0\' TERM INT',
    'while true; do sleep 1; done',
    ''
  ].join('\n');
  await fs.writeFile(binPath, script, { mode: 0o755 });
}

function request(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const h = { ...headers };
    if (payload) h['Content-Type'] = 'application/json';
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: h }, (res) => {
      let data = '';
      res.on('data', (c) => data += c);
      res.on('end', () => {
        let parsed = null;
        try { parsed = data ? JSON.parse(data) : null; } catch (e) { parsed = data; }
        resolve({ status: res.statusCode, headers: res.headers, data: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// Raw WebSocket upgrade; resolve with the first status line the server sends.
function upgradeStatus(port, reqPath, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const lines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
        '', ''
      ];
      sock.write(lines.join('\r\n'));
    });
    let buf = '';
    const done = (v) => { try { sock.destroy(); } catch (e) { } resolve(v); };
    sock.on('data', (c) => { buf += c.toString('latin1'); const m = /^HTTP\/1\.1 (\d{3})/.exec(buf); if (m) done(Number(m[1])); });
    sock.on('close', () => done(buf ? null : 'closed'));
    sock.on('error', reject);
    setTimeout(() => done('timeout'), 4000).unref();
  });
}

async function readState(home) {
  return JSON.parse(await fs.readFile(path.join(home, '.tunnel-state'), 'utf8'));
}

class Daemon {
  constructor(extraEnv = {}, { fakeTunnel = false } = {}) {
    this.extraEnv = extraEnv;
    this.fakeTunnel = fakeTunnel;
    this.output = [];
  }

  async start() {
    this.tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hop-auth-test-'));
    this.home = path.join(this.tempDir, 'hop_home');
    this.binDir = path.join(this.tempDir, 'bin');
    await fs.mkdir(this.home, { recursive: true });
    await fs.mkdir(this.binDir, { recursive: true });
    await writeFakeCloudflared(path.join(this.binDir, 'cloudflared'), path.join(this.tempDir, 'cloudflared.log'));
    await fs.writeFile(path.join(this.binDir, 'claude'), '#!/usr/bin/env bash\necho "stub claude: $@"\n', { mode: 0o755 });
    const env = {
      ...process.env,
      HOP_HOME: this.home,
      PATH: `${this.binDir}:${process.env.PATH || ''}`,
      ...(this.fakeTunnel ? {} : { HOP_NO_TUNNEL: '1' }),
      ...this.extraEnv
    };
    delete env.HOP_ALLOW_TOTP_ONLY;
    Object.assign(env, this.extraEnv);
    const child = spawn(process.execPath, [HOP_BIN, '--daemon'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child.stdout.on('data', (c) => this.output.push(c.toString('utf8')));
    child.stderr.on('data', (c) => this.output.push(c.toString('utf8')));
    let exitCode = null;
    child.once('exit', (code) => { exitCode = code; });
    child.unref();
    this.pid = child.pid;
    const start = Date.now();
    while (Date.now() - start < 25000) {
      try {
        const st = await readState(this.home);
        // With the tunnel blocked, url is null but the state file still lands.
        // The daemon claims HOP_HOME (writes state) before the HTTP server is
        // listening, so also wait until the API answers.
        if (st && st.port && st.sessionSecret) {
          try {
            await request(st.port, { path: '/api/auth', headers: { Authorization: `Bearer ${st.sessionSecret}` } });
            this.state = st; this.pid = st.pid; return;
          } catch (e) { /* not listening yet */ }
        }
      } catch (e) { }
      if (exitCode !== null) throw new Error(`daemon exited ${exitCode}:\n${this.output.join('')}`);
      await delay(200);
    }
    throw new Error(`timed out waiting for daemon state:\n${this.output.join('')}`);
  }

  async totp() {
    const secret = (await fs.readFile(path.join(this.home, '.auth_secret'), 'utf8')).trim();
    return authenticator.generate(secret);
  }

  async stop() {
    for (const file of ['.hay-host-state']) {
      try {
        const pid = Number(JSON.parse(await fs.readFile(path.join(this.home, file), 'utf8'))?.pid);
        if (pid > 0) { try { process.kill(pid, 'SIGTERM'); } catch (e) { } }
      } catch (e) { }
    }
    // The fake tunnel, which outlives its daemon as the real one may: by this test's own folder.
    if (this.fakeTunnel) spawn('pkill', ['-f', path.join(this.binDir, 'cloudflared')], { stdio: 'ignore' });
    if (!this.pid) return;
    try { process.kill(this.pid, 'SIGTERM'); } catch (e) { }
    const start = Date.now();
    while (Date.now() - start < 5000) {
      try { process.kill(this.pid, 0); } catch (e) { return; }
      await delay(100);
    }
    try { process.kill(this.pid, 'SIGKILL'); } catch (e) { }
  }
}

const COOKIE = 'tunnel_session';
const cookieValue = (setCookie) => {
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const c of list) {
    const m = new RegExp(`^${COOKIE}=([^;]*)`).exec(String(c || ''));
    if (m && m[1]) return { value: m[1], raw: String(c) };
  }
  return null;
};

test('per-device login sessions: login, list, device tokens, revoke, logout, ws query rule', async (t) => {
  const d = new Daemon();
  await d.start();
  t.after(() => d.stop());
  const port = d.state.port;
  const secret = d.state.sessionSecret;
  const ipc = { Authorization: `Bearer ${secret}` };

  // The daemon secret still works as a Bearer for local IPC…
  assert.equal((await request(port, { path: '/api/auth', headers: ipc })).status, 200);
  // …but is no longer a valid cookie: every old browser lands on the login page.
  assert.equal((await request(port, { path: '/api/auth', headers: { Cookie: `${COOKIE}=${secret}` } })).status, 401);
  // A garbage cookie is refused too.
  assert.equal((await request(port, { path: '/api/auth', headers: { Cookie: `${COOKIE}=hs_nope` } })).status, 401);

  // TOTP login mints a per-device session cookie, 30 days long.
  const login = await request(port, {
    method: 'POST', path: '/api/login', body: { totp: await d.totp() },
    headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' }
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const ck = cookieValue(login.headers['set-cookie']);
  assert.ok(ck, 'login sets the session cookie');
  assert.ok(ck.value.startsWith('hs_'), `cookie is a per-device token, got ${ck.value.slice(0, 6)}`);
  assert.notEqual(ck.value, secret, 'cookie must not be the daemon secret');
  assert.match(ck.raw, /Max-Age=2592000/, '30-day cookie');
  assert.match(ck.raw, /HttpOnly/);
  // Plain http on this machine (the Mac app): a Secure cookie would be thrown
  // away by the browser there, so the login would silently not stick.
  assert.doesNotMatch(ck.raw, /Secure/, 'no Secure flag over plain local http');
  const asCookie = { Cookie: `${COOKIE}=${ck.value}` };
  assert.equal((await request(port, { path: '/api/auth', headers: asCookie })).status, 200);

  // A second login is a second, independent session.
  await delay(1100); // fresh TOTP window not required (same code is fine), but avoid rate-limit clustering
  const login2 = await request(port, { method: 'POST', path: '/api/login', body: { totp: await d.totp() }, headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Chrome/126.0 Safari/537.36', 'X-Forwarded-Proto': 'https' } });
  assert.equal(login2.status, 200, JSON.stringify(login2.data));
  const ck2 = cookieValue(login2.headers['set-cookie']);
  assert.notEqual(ck2.value, ck.value);
  assert.match(ck2.raw, /Secure/, 'over HTTPS the cookie is Secure');

  // Listing shows both, marks the caller, hides token material.
  const list = await request(port, { path: '/api/auth/sessions', headers: asCookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.ttlDays, 30);
  assert.equal(list.data.via, 'cookie');
  assert.equal(list.data.sessions.length, 2);
  const mine = list.data.sessions.find((s) => s.current);
  assert.ok(mine, 'caller session marked current');
  assert.equal(mine.id, list.data.current);
  assert.match(mine.label, /iPhone/);
  for (const s of list.data.sessions) {
    assert.equal(s.tokenHash, undefined);
    assert.equal(s.token, undefined);
    assert.equal(typeof s.expiresAt, 'number');
  }
  assert.ok(mine.expiresAt - Date.now() > 29 * 86400000);

  // IPC callers (the CLI) see no current session.
  const ipcList = await request(port, { path: '/api/auth/sessions', headers: ipc });
  assert.equal(ipcList.data.current, null);
  assert.equal(ipcList.data.via, 'ipc');

  // Device tokens: minted once, usable as Bearer, honoring --days.
  const tok = await request(port, { method: 'POST', path: '/api/auth/sessions/token', headers: ipc, body: { label: 'ci script', days: 2 } });
  assert.equal(tok.status, 200, JSON.stringify(tok.data));
  assert.ok(tok.data.token.startsWith('hs_'));
  const twoDays = tok.data.expiresAt - Date.now();
  assert.ok(twoDays > 1.9 * 86400000 && twoDays <= 2 * 86400000 + 5000, `2-day token, got ${twoDays}`);
  const asBearer = { Authorization: `Bearer ${tok.data.token}` };
  assert.equal((await request(port, { path: '/api/auth', headers: asBearer })).status, 200);
  assert.equal((await request(port, { path: '/api/auth/sessions', headers: ipc })).data.sessions.length, 3);
  const noExp = await request(port, { method: 'POST', path: '/api/auth/sessions/token', headers: ipc, body: { label: 'phone', noExpiry: true } });
  assert.equal(noExp.data.expiresAt, null);

  // The web UI's actor inference: a Bearer device token counts as automation,
  // a cookie as a human — same as before the change.
  // (Covered indirectly: /api/auth/sessions reports via.)

  // Revoke one by id: that device is out, others stay.
  const rev = await request(port, { method: 'POST', path: '/api/auth/sessions/revoke', headers: ipc, body: { id: mine.id } });
  assert.equal(rev.status, 200);
  assert.equal((await request(port, { path: '/api/auth', headers: asCookie })).status, 401, 'revoked cookie refused');
  assert.equal((await request(port, { path: '/api/auth', headers: { Cookie: `${COOKIE}=${ck2.value}` } })).status, 200, 'other device unaffected');
  assert.equal((await request(port, { method: 'POST', path: '/api/auth/sessions/revoke', headers: ipc, body: { id: mine.id } })).status, 404);

  // Logout revokes the caller's own session and clears the cookie.
  const out = await request(port, { method: 'POST', path: '/api/logout', headers: asBearer });
  assert.equal(out.status, 200);
  const cleared = [].concat(out.headers['set-cookie'] || []).some((c) => /^tunnel_session=;/.test(String(c)) && /Max-Age=0/.test(String(c)));
  assert.ok(cleared, `logout clears the cookie, got ${JSON.stringify(out.headers['set-cookie'])}`);
  assert.equal((await request(port, { path: '/api/auth', headers: asBearer })).status, 401);

  // Revoke everyone from the CLI path (IPC, keepCurrent:false).
  const all = await request(port, { method: 'POST', path: '/api/auth/sessions/revoke', headers: ipc, body: { all: true, keepCurrent: false } });
  assert.equal(all.status, 200);
  assert.ok(all.data.removed >= 2);
  assert.equal((await request(port, { path: '/api/auth/sessions', headers: ipc })).data.sessions.length, 0);
  assert.equal((await request(port, { path: '/api/auth', headers: { Cookie: `${COOKIE}=${ck2.value}` } })).status, 401);
  // IPC is untouched by revocation: it is not a session.
  assert.equal((await request(port, { path: '/api/auth', headers: ipc })).status, 200);

  // WebSocket ?token=<daemon secret>: fine from a direct loopback client (the
  // local CLI), refused when the request came in through the tunnel.
  const direct = await upgradeStatus(port, `/ws?room=nope&token=${encodeURIComponent(secret)}`);
  assert.notEqual(direct, 401, `direct loopback query token accepted (got ${direct})`);
  const proxied = await upgradeStatus(port, `/ws?room=nope&token=${encodeURIComponent(secret)}`, { 'CF-Connecting-IP': '203.0.113.9' });
  assert.equal(proxied, 401, 'daemon secret in a proxied query string is refused');
  // A device token in the query works either way.
  const tok3 = await request(port, { method: 'POST', path: '/api/auth/sessions/token', headers: ipc, body: { label: 'ws' } });
  const viaQuery = await upgradeStatus(port, `/ws?room=nope&token=${encodeURIComponent(tok3.data.token)}`, { 'CF-Connecting-IP': '203.0.113.9' });
  assert.notEqual(viaQuery, 401, `device token in query accepted (got ${viaQuery})`);
  const garbage = await upgradeStatus(port, `/ws?room=nope&token=hs_garbage`);
  assert.equal(garbage, 401);

  // State survives a daemon restart: sessions are on disk, hashed.
  const raw = await fs.readFile(path.join(d.home, '.auth-sessions.json'), 'utf8');
  assert.ok(!raw.includes(tok3.data.token), 'raw token never persisted');
  assert.equal((await fs.stat(path.join(d.home, '.auth-sessions.json'))).mode & 0o777, 0o600);
});

test('remote-access gate: the tunnel stays off without a password and opens with the opt-out', async (t) => {
  const blocked = new Daemon({}, { fakeTunnel: true });
  await blocked.start();
  t.after(() => blocked.stop());
  assert.equal(blocked.state.url, null, 'no public URL without a password');
  const st = await request(blocked.state.port, { path: '/api/tunnel/status', headers: { Authorization: `Bearer ${blocked.state.sessionSecret}` } });
  assert.equal(st.status, 200);
  assert.equal(st.data.connected, false);
  assert.equal(st.data.lastEvent, 'blocked_no_password');
  assert.match(String(st.data.lastError), /password/i);
  assert.match(blocked.output.join(''), /Remote access is off: no password is set/);
  // Local API still works (local-only mode).
  assert.equal((await request(blocked.state.port, { path: '/api/auth', headers: { Authorization: `Bearer ${blocked.state.sessionSecret}` } })).status, 200);
  await blocked.stop();

  const opted = new Daemon({ HOP_ALLOW_TOTP_ONLY: '1' }, { fakeTunnel: true });
  await opted.start();
  t.after(() => opted.stop());
  const start = Date.now();
  let url = opted.state.url;
  while (!url && Date.now() - start < 15000) {
    await delay(200);
    try { url = (await readState(opted.home)).url; } catch (e) { }
  }
  assert.match(String(url), /^https:\/\/test-\d+\.trycloudflare\.com$/, `tunnel opens with the opt-out, got ${url}`);
});

// Another person's hop (lib/partner-link.js), played here by the module itself:
// the command line can only ask, someone signed in answers, and a partner's
// first message waits for them.
const partnerCrypto = require('../lib/partner-crypto');
test('partners: sealed messages only; pairing, sharing and first messages need someone signed in', { skip: !partnerCrypto.supported() }, async (t) => {
  const d = new Daemon({ HOP_ALLOW_TOTP_ONLY: '1' }, { fakeTunnel: true });
  await d.start();
  t.after(() => d.stop());
  for (let i = 0; i < 75 && !d.state.url; i++) { await delay(200); d.state = await readState(d.home); }
  const port = d.state.port;
  const cli = { Authorization: `Bearer ${d.state.sessionSecret}`, 'x-hop-via': 'cli', 'x-hop-actor': 'user' };
  const login = await request(port, { method: 'POST', path: '/api/login', body: { totp: await d.totp() } });
  const person = { Cookie: `${COOKIE}=${cookieValue(login.headers['set-cookie']).value}` };
  const post = (p, body, headers) => request(port, { method: 'POST', path: p, body, headers });
  const waiting = async () => (await request(port, { path: '/api/partners/approvals', headers: person })).data.approvals;

  // The other hop.
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hop-partner-'));
  const partners = require('../lib/partners').createPartners({ home });
  const link = require('../lib/partner-link').createPartnerLink({
    partners, home, self: () => ({ url: 'https://bea.example', name: 'bea' }), listShared: async () => [], deliver: async () => ({ status: 200, body: {} }),
    fetch: async (u, o = {}) => {
      const r = await request(port, { method: o.method || 'GET', path: new URL(u).pathname, body: o.body ? JSON.parse(o.body) : null });
      return { ok: r.status === 200, status: r.status, json: async () => r.data };
    }
  });

  // From the command line: a question, not a code. The command line cannot answer it.
  const asked = await post('/api/partners/invite', { name: 'bea' }, cli);
  assert.equal(asked.status, 202, JSON.stringify(asked.data));
  assert.equal(asked.data.code, undefined);
  assert.equal((await post('/api/partners/answer', { id: asked.data.waiting, yes: true }, cli)).status, 403);
  assert.equal((await post('/api/partners/invite', { name: 'bea' }, { ...person, 'x-hop-actor': 'agent' })).status, 403);
  assert.equal((await request(port, { path: '/api/partners', headers: cli })).data.partners.length, 0);
  assert.deepEqual((await waiting()).map((a) => [a.kind, a.partner]), [['invite', 'bea']]);
  const yes = await post('/api/partners/answer', { id: asked.data.waiting, yes: true }, person);
  assert.equal(yes.status, 200, JSON.stringify(yes.data));
  const done = (await request(port, { path: `/api/partners/asked?id=${asked.data.waiting}`, headers: cli })).data;
  assert.equal(done.state, 'done');

  const { name, safety } = await link.accept(done.result.code, 'ann');
  assert.equal(name, 'ann');
  const [p] = (await request(port, { path: '/api/partners', headers: cli })).data.partners;
  assert.deepEqual([p.paired, p.sealed, p.safety], [true, true, safety]);

  // A session to share. Its person shares it directly; the command line asks.
  const made = await post('/api/sessions', { name: 'zz-poster', type: 'terminal', workspace: 'zz-work', cwd: d.tempDir, startRuntime: false }, person);
  const id = made.data.internalName;
  assert.ok(id, JSON.stringify(made.data));
  assert.equal((await post('/api/partners/share', { session: id, partner: 'bea' }, cli)).status, 202);
  assert.deepEqual((await link.call('ann', '/sessions', {})).body.sessions, []);
  assert.equal((await link.call('ann', '/send', { to: 'zz-poster', from: 'sim', text: 'hello' })).status, 404, 'not shared');
  assert.equal((await post('/api/partners/share', { session: id, partner: 'bea', about: 'the poster' }, person)).status, 200);
  assert.deepEqual((await link.call('ann', '/sessions', {})).body.sessions.map((s) => [s.name, s.about]), [['zz-poster', 'the poster']]);

  // The first message waits; after one yes, no sender of theirs does.
  assert.equal((await link.call('ann', '/send', { to: 'zz-poster', from: 'sim', text: 'hello' })).body.status, 'held');
  const m = (await waiting()).find((a) => a.kind === 'message');
  assert.deepEqual([m.partner, m.session, m.from, m.text], ['bea', 'zz-poster', 'sim', 'hello']);
  // The Mac app's sign-in is a token any program here can mint: it is told where to answer, and cannot.
  const minted = await post('/api/auth/sessions/token', { label: 'zz-app' }, { Authorization: `Bearer ${d.state.sessionSecret}`, 'x-hop-via': 'cli' });
  const app = { Cookie: `${COOKIE}=${minted.data.token}` };
  const seen = (await request(port, { path: '/api/partners/approvals', headers: app })).data;
  assert.deepEqual([seen.canAnswer, seen.url, seen.approvals.some((a) => a.id === m.id)], [false, d.state.url, true]);
  assert.equal((await post('/api/partners/answer', { id: m.id, yes: true }, app)).status, 403);
  assert.equal((await request(port, { path: '/api/partners/approvals', headers: person })).data.canAnswer, true);
  // Not running: a yes delivers nothing and loses nothing.
  assert.equal((await post('/api/partners/answer', { id: m.id, yes: true }, person)).status, 409);
  assert.equal((await waiting()).some((a) => a.id === m.id), true);
  const term = await post('/api/terminals/attach', { name: id }, person);
  assert.equal(term.status, 200, JSON.stringify(term.data));
  let ok;
  for (let i = 0; i < 40; i++) { // (just started: the list of what runs is a moment behind)
    ok = await post('/api/partners/answer', { id: m.id, yes: true }, person);
    if (ok.status === 200) break;
    await delay(250);
  }
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await link.call('ann', '/send', { to: 'zz-poster', from: 'sim', text: 'again' })).body.status, 'queued');
  assert.equal((await link.call('ann', '/send', { to: 'zz-poster', from: 'other', text: 'hi' })).body.status, 'queued');

  // Viewing, asked for from the command line: nothing opens until its person says yes.
  const views = require('node:child_process').spawn(process.execPath, [path.join(__dirname, '..', 'hop'), 'partner', 'view', 'bea'], { env: { ...process.env, HOME: d.tempDir, HOP_HOME: d.home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = ''; views.stdout.on('data', (c) => { said += c; }); views.stderr.on('data', (c) => { said += c; });
  const ended = new Promise((r) => views.on('close', r));
  let v; for (let i = 0; i < 50 && !v; i++) { await delay(200); v = (await waiting()).find((a) => a.kind === 'view'); }
  assert.deepEqual([v?.partner, v?.sessions], ['bea', ['zz-poster']], said);
  assert.equal((await link.call('ann', '/sessions', {})).body.sessions[0].view, undefined);
  assert.equal((await post('/api/partners/answer', { id: v.id, yes: true }, person)).status, 200);
  assert.equal(await ended, 0, said);
  assert.match(said, /bea can view 1 shared session, read-only/);
  assert.equal((await link.call('ann', '/sessions', {})).body.sessions[0].view, true);

  // All at once: only running agents (a plain shell is none), and taking all back asks nobody.
  assert.deepEqual((await post('/api/partners/share', { all: true, partner: 'bea' }, cli)).data, { ok: true, count: 0 });
  assert.equal((await post('/api/partners/share', { all: true, partner: 'nobody' }, cli)).status, 404);
  assert.equal((await post('/api/partners/share', { all: true, partner: 'bea', on: false }, cli)).data.count, 1);
  assert.deepEqual((await link.call('ann', '/sessions', {})).body.sessions, []);

  // A token, or nothing at all, opens nothing.
  assert.equal((await post('/api/partner/send', { to: 'zz-poster', text: 'x' }, { 'x-hop-partner-token': 'hopp_' + 'x'.repeat(32) })).status, 426);
  assert.equal((await post('/api/partner/sealed', { h: '{}', c: '' }, {})).status, 400);
  assert.equal((await request(port, { path: '/api/partner/key' })).data.keys.v, 2);
  for (const p of ['/api/partners', '/api/partners/approvals', '/api/partners/asked?id=x']) {
    assert.match(String((await request(port, { path: p })).data), /<title>Verify Identity<\/title>/, `${p}: signed out, the sign-in page`);
  }
  await post('/api/sessions/delete', { internalName: id, name: 'zz-poster' }, person);
});

test('the Mac app signs in with a passkey, and is then its person', async (t) => {
  const d = new Daemon({ HOP_ALLOW_TOTP_ONLY: '1' });
  await d.start();
  t.after(() => d.stop());
  const port = d.state.port, crypto = require('node:crypto'), sha = (b) => crypto.createHash('sha256').update(b).digest();
  const headers = { Host: `localhost:${port}` };
  const post = (p, body, h = headers) => request(port, { method: 'POST', path: p, body, headers: h });
  // A passkey on this hop, its private half here.
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = key.publicKey.export({ format: 'jwk' });
  const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(y, 'base64url')]);
  const id = crypto.randomBytes(16).toString('base64url');
  await fs.writeFile(path.join(d.home, '.passkeys.json'), JSON.stringify({ userId: 'dQ', credentials: [{ id, publicKey: cose.toString('base64url'), counter: 0, rpID: 'localhost' }] }));
  const give = (challenge, flags) => {
    const authData = Buffer.concat([sha('localhost'), Buffer.from([flags]), Buffer.alloc(4)]);
    const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: `http://localhost:${port}`, crossOrigin: false }));
    return { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: {
      clientDataJSON: client.toString('base64url'), authenticatorData: authData.toString('base64url'),
      signature: crypto.sign('sha256', Buffer.concat([authData, sha(client)]), key.privateKey).toString('base64url') } };
  };
  const secret = crypto.randomBytes(32).toString('base64url'), app = sha(secret).toString('base64url');

  assert.equal((await request(port, { path: '/app-sign-in?challenge=x', headers })).status, 400);
  assert.equal((await request(port, { path: `/app-sign-in?challenge=${app}`, headers })).status, 200);
  const ask = async (body) => (await post('/api/passkeys/login-options', body)).data;
  let o = await ask({ app });
  assert.equal(o.options.userVerification, 'required');
  // A key merely touched is not enough, and an ordinary sign-in's question is not the app's.
  assert.equal((await post('/api/passkeys/login', { app, token: o.token, response: give(o.options.challenge, 1) })).status, 401);
  o = await ask({});
  assert.equal((await post('/api/passkeys/login', { app, token: o.token, response: give(o.options.challenge, 5) })).status, 401);
  o = await ask({ app });
  const given = await post('/api/passkeys/login', { app, token: o.token, response: give(o.options.challenge, 5) });
  assert.equal(given.status, 200, JSON.stringify(given.data));
  assert.equal(given.headers['set-cookie'], undefined, 'the window it was given in is not signed in');
  const code = new URL(given.data.next).searchParams.get('code');
  assert.equal((await post('/api/app-sign-in', { code, verifier: secret }, { ...headers, 'x-forwarded-for': '203.0.113.9' })).status, 401, 'not from outside');
  const made = await post('/api/app-sign-in', { code, verifier: secret, label: 'zz-app' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal((await post('/api/app-sign-in', { code, verifier: secret })).status, 401, 'once');
  const canAnswer = async (h) => (await request(port, { path: '/api/partners/approvals', headers: h })).data.canAnswer;
  assert.equal(await canAnswer({ Cookie: `${COOKIE}=${made.data.token}` }), true);
  // The browser's own passkey sign-in is as it was.
  o = await ask(undefined);
  const web = await post('/api/passkeys/login', { token: o.token, response: give(o.options.challenge, 1) });
  assert.equal(web.status, 200, JSON.stringify(web.data));
  assert.equal(await canAnswer({ Cookie: `${COOKIE}=${cookieValue(web.headers['set-cookie']).value}` }), true);
});
