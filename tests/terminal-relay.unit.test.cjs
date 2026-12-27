'use strict';
// The terminals' own process: a connection the daemon let in is carried by it,
// whatever the daemon is doing.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');
const { createRelay, requestHead } = require('../lib/terminal-relay');

const until = async (f, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));

async function rig({ hostPort } = {}) {
  const seen = { typed: [], closed: 0, headers: null, url: null };
  const wss = new WebSocket.Server({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.on('listening', r));
  wss.on('connection', (ws, req) => {
    seen.headers = req.headers; seen.url = req.url;
    ws.send('hello');
    ws.on('message', (d) => { if (String(d) === 'bye') ws.close(4001, 'done'); else ws.send(`echo ${d}`); });
  });
  const relay = createRelay({ onTyping: (tag) => seen.typed.push(tag) });
  const door = http.createServer();
  door.on('upgrade', (req, socket, head) => {
    const ok = relay.hand({ socket, head, port: hostPort || wss.address().port, path: '/ws?room=inner', rawHeaders: req.rawHeaders, extra: { 'x-key': 'ours' }, watch: true, tag: 'sess', closed: () => { seen.closed++; } });
    assert.equal(ok, true);
  });
  const port = await listen(door);
  return { seen, wss, relay, door, port, end: () => { relay.stop(); for (const c of wss.clients) c.terminate(); wss.close(); door.close(); } };
}
const connect = (port, opts) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?room=outer`, opts);
  ws.got = [];
  ws.on('message', (d) => ws.got.push(String(d)));
  ws.on('open', () => resolve(ws)); ws.on('error', reject);
});

test('bytes go both ways, the host sees hop\'s key and path, and the end is reported once', async () => {
  const r = await rig();
  try {
    const ws = await connect(r.port, { headers: { 'X-Key': 'forged' } });
    ws.send(JSON.stringify({ type: 'input', data: 'ls' }));
    ws.send(JSON.stringify({ type: 'input', data: 'x' }));
    assert.ok(await until(() => ws.got.length === 3));
    assert.equal(ws.got[0], 'hello');
    assert.equal(r.seen.headers['x-key'], 'ours');
    assert.equal(r.seen.url, '/ws?room=inner');
    assert.ok(await until(() => r.seen.typed.length === 1), 'typing is told, once for a burst');
    const big = 'a'.repeat(3_000_000);
    ws.send(big);
    assert.ok(await until(() => ws.got.length === 4));
    assert.equal(ws.got[3].length, big.length + 5);
    const code = new Promise((res) => ws.on('close', res));
    ws.send('bye');
    assert.equal(await code, 4001, 'the host\'s close reaches the client');
    assert.ok(await until(() => r.seen.closed === 1));
    assert.equal(r.relay.count(), 0);
  } finally { r.end(); }
});

test('a client that goes away frees the host\'s side; a dead relay ends its terminals and a new one takes the next', async () => {
  const r = await rig();
  try {
    const a = await connect(r.port);
    assert.ok(await until(() => r.wss.clients.size === 1));
    a.terminate();
    assert.ok(await until(() => r.seen.closed === 1 && r.wss.clients.size === 0));
    const b = await connect(r.port);
    const dropped = new Promise((res) => b.on('close', res));
    const old = r.relay.pid();
    process.kill(old, 'SIGKILL');
    await dropped;
    assert.ok(await until(() => r.seen.closed === 2));
    const c = await connect(r.port);
    assert.notEqual(r.relay.pid(), old);
    assert.ok(await until(() => c.got[0] === 'hello'));
    c.terminate();
  } finally { r.end(); }
});

test('no host answering is said as 502, and headers cannot be split', async () => {
  const s = http.createServer(); const dead = await listen(s); await new Promise((r) => s.close(r));
  const r = await rig({ hostPort: dead });
  try {
    await assert.rejects(connect(r.port), /502/);
    assert.ok(await until(() => r.seen.closed === 1));
  } finally { r.end(); }
  assert.throws(() => requestHead({ path: '/ws', rawHeaders: ['a', 'b\r\nc: d'], extra: {} }));
});

test('typing goes on while the daemon is held up', async () => {
  const r = await rig();
  try {
    // The person is another process: this one is about to stand still.
    const ws = `const W=require(${JSON.stringify(require.resolve('ws'))});const w=new W('ws://127.0.0.1:${r.port}/ws');let t,n=0,worst=0;
      w.on('open',()=>{});w.on('message',(d)=>{if(String(d)==='hello'){process.stdout.write('ready');setTimeout(key,300);return}worst=Math.max(worst,Date.now()-t);if(++n===20){process.stdout.write(' '+worst);w.close();process.exit()}setTimeout(key,20)});
      function key(){t=Date.now();w.send('k')}`;
    // Its host, too, runs elsewhere.
    const host = spawn(process.execPath, ['-e', `const W=require(${JSON.stringify(require.resolve('ws'))});const s=new W.Server({port:0,host:'127.0.0.1'},()=>console.log(s.address().port));s.on('connection',(w)=>{w.send('hello');w.on('message',(d)=>w.send('echo '+d))})`]);
    const hostPort = Number(await new Promise((res) => host.stdout.once('data', (d) => res(String(d)))));
    r.door.removeAllListeners('upgrade');
    r.door.on('upgrade', (req, socket, head) => r.relay.hand({ socket, head, port: hostPort, path: '/ws', rawHeaders: req.rawHeaders, extra: {}, tag: 's', closed: () => {} }));
    const person = spawn(process.execPath, ['-e', ws], { cwd: path.join(__dirname, '..') });
    let out = ''; person.stdout.on('data', (d) => { out += d; });
    assert.ok(await until(() => out.startsWith('ready')));
    const stop = Date.now() + 2500; while (Date.now() < stop) { /* held up */ }
    assert.ok(await until(() => /ready \d+/.test(out)));
    host.kill();
    assert.ok(Number(out.split(' ')[1]) < 1000, `slowest echo while the daemon stood still for 2.5 s: ${out.split(' ')[1]} ms`);
  } finally { r.end(); }
});
