'use strict';
// lib/partners.js, partner-link.js, partner-crypto.js: two hops, each with its
// own home, talking through a fake network that can be listened to and tampered with.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { createPartners, decodeCode, encodeCode } = require('../lib/partners');
const { createPartnerLink } = require('../lib/partner-link');
const pc = require('../lib/partner-crypto');

const pq = { skip: pc.supported() ? false : 'this Node has no post-quantum algorithms' };
const A = 'https://a.example', B = 'https://b.example';

function world() {
  const net = { hops: {}, wire: [], change: null, clock: Date.now() };
  const reply = (status, body) => ({ ok: status === 200, status, json: async () => JSON.parse(JSON.stringify(body)) });
  const fetch = async (u, o = {}) => {
    const url = new URL(u), hop = net.hops[url.origin];
    if (!hop) throw new Error('unreachable');
    if (url.pathname === '/api/partner/key') return hop.old ? reply(401, { error: 'login' }) : reply(200, hop.link.key());
    let sent = JSON.parse(o.body);
    net.wire.push({ to: url.origin, text: o.body });
    if (net.change) sent = net.change(sent) || sent;
    const r = await hop.link.receive(sent);
    net.wire.push({ from: url.origin, text: JSON.stringify(r.body) });
    return reply(r.status, r.body);
  };
  net.add = (url, name) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'partner-'));
    const partners = createPartners({ home, now: () => net.clock });
    const hop = { home, partners, got: [], url, old: false };
    hop.link = createPartnerLink({
      partners, home, fetch, now: () => net.clock, self: () => ({ url: hop.url, name }),
      listShared: async (p) => partners.sharedFor(p).map((x) => ({ name: x.internalName, about: x.about })),
      deliver: async (p, input) => { hop.got.push([p, input]); return { status: 200, body: { ok: true, status: 'queued' } }; }
    });
    return (net.hops[url] = hop);
  };
  return net;
}
async function pairedWorld() {
  const net = world(), a = net.add(A, 'ann'), b = net.add(B, 'bea');
  const code = a.link.invite('bea');
  const r = await b.link.accept(code);
  return { net, a, b, code, r };
}

test('two hops pair with one code, good once; both see the same safety number', pq, async () => {
  const { net, a, b, code, r } = await pairedWorld();
  assert.equal(r.name, 'ann');
  assert.deepEqual([a, b].map((h) => h.partners.list().map((p) => [p.name, p.url, p.paired, p.sealed])), [[['bea', B, true, true]], [['ann', A, true, true]]]);
  assert.equal(a.link.safetyNumber(a.partners.list()[0].fp), r.safety);
  assert.match(r.safety, /^\d{5}( \d{5}){3}$/);
  // The code again, from someone else who saw it: refused, and nothing changes.
  const c = net.add('https://thief.example', 'thief');
  await assert.rejects(c.link.accept(code), /No invitation is open/);
  a.link.invite('cal');
  await assert.rejects(c.link.accept(code), /already used/);
  assert.equal(a.partners.get('bea').url, B);
  assert.equal(fs.statSync(path.join(a.home, 'partner-identity.json')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(a.home, 'partners.json')).mode & 0o777, 0o600);
});

test('an invitation expires, and one from an older hop is explained', pq, async () => {
  const net = world(), a = net.add(A, 'ann'), b = net.add(B, 'bea');
  const code = a.link.invite('bea');
  net.clock += 8 * 86_400_000;
  await assert.rejects(b.link.accept(code), /No invitation is open/);
  assert.throws(() => b.partners.readInvite(encodeCode({ v: 1, url: A, token: 'hopp_' + 'x'.repeat(32) })), /older hop/);
  assert.equal(decodeCode('hopi_nonsense'), null);
});

test('a code whose keys are not the ones at its address sends nothing', pq, async () => {
  const net = world(), a = net.add(A, 'ann'), b = net.add(B, 'bea');
  const code = a.link.invite('bea');
  net.add(A, 'impostor'); // another hop now answers at that address
  await assert.rejects(b.link.accept(code), /not the ones in the code/);
  assert.equal(net.wire.length, 0);
});

test('what crosses the network cannot be read, changed, or sent again', pq, async () => {
  const { net, a, b } = await pairedWorld();
  net.wire.length = 0;
  const secret = 'the unpublished result is forty-two';
  assert.equal((await b.link.call('ann', '/send', { to: 's', text: secret })).body.status, 'queued');
  assert.deepEqual(a.got, [['bea', { to: 's', text: secret }]]);
  assert.equal(net.wire.some((m) => /forty-two|queued/.test(m.text)), false, 'neither the message nor the answer is readable');
  const seen = JSON.parse(net.wire[0].text);
  assert.equal((await a.link.receive(seen)).status, 409, 'the same request again');
  const again = createPartnerLink({ partners: createPartners({ home: a.home }), home: a.home, self: () => ({ url: A, name: 'ann' }) });
  assert.equal((await again.receive(seen)).status, 409, 'after a restart too');
  // Each part of it changed on the way.
  const flip = (s) => (s[5] === 'A' ? s.slice(0, 5) + 'B' + s.slice(6) : s.slice(0, 5) + 'A' + s.slice(6));
  for (const change of [
    (m) => ({ ...m, c: flip(m.c) }), (m) => ({ ...m, s1: flip(m.s1) }), (m) => ({ ...m, s2: flip(m.s2) }), (m) => ({ ...m, s2: '' }),
    (m) => ({ ...m, h: m.h.replace('"/send"', '"/hello"') })
  ]) {
    net.change = change;
    await assert.rejects(b.link.call('ann', '/send', { to: 's', text: 'x' }), /Signature does not match/);
  }
  net.change = null;
  assert.equal(a.got.length, 1);
});

test('only the pinned hop can speak as a partner, and only it can answer', pq, async () => {
  const { net, a, b } = await pairedWorld();
  const c = net.add('https://thief.example', 'thief');
  c.partners.accepted({ name: 'ann', url: A, keys: a.link.key().keys, toldUrl: 'https://thief.example' });
  await assert.rejects(c.link.call('ann', '/send', { to: 's', text: 'x' }), /Unknown hop/);
  // Its own keys sent along do not make it a partner.
  const { sealed } = pc.seal(pc.loadIdentity(c.home), a.link.key().keys, '/send', { to: 's', text: 'x' }, { introduce: true, now: net.clock });
  assert.equal((await a.link.receive(sealed)).status, 401);
  assert.equal(a.got.length, 0);
  // An answer made up on the way.
  net.hops[A] = { link: { receive: async () => ({ status: 200, body: { a: Buffer.alloc(64).toString('base64url') } }) } };
  await assert.rejects(b.link.call('ann', '/sessions', {}), /not from their hop/);
  net.hops[A] = { link: { receive: async () => ({ status: 200, body: { status: 200, body: { sessions: [] } } }) } };
  await assert.rejects(b.link.call('ann', '/sessions', {}), /did not accept/);
});

test('an old request, or one from a hop whose clock is far off, is refused', pq, async () => {
  const { net, a, b } = await pairedWorld();
  const { sealed } = pc.seal(pc.loadIdentity(b.home), a.link.key().keys, '/send', { to: 's', text: 'x' }, { now: net.clock - 6 * 60_000 });
  const r = await a.link.receive(sealed);
  assert.equal(r.status, 401);
  assert.match(r.body.error, /clocks/);
});

test('a pairing from before is kept: each hop pins the other from its known address, once', pq, async () => {
  const net = world(), a = net.add(A, 'ann'), b = net.add(B, 'bea');
  const old = (hop, name, url) => fs.writeFileSync(path.join(hop.home, 'partners.json'), JSON.stringify({ partners: { [name]: { name, url, inHash: 'h', outToken: 'hopp_old', toldUrl: hop.url, createdAt: 1, pairedAt: 1 } }, shares: { s_1: {} } }));
  old(a, 'bea', B); old(b, 'ann', A);
  b.old = true; // not updated yet
  await a.link.round();
  assert.deepEqual(a.partners.list().map((p) => [p.paired, p.sealed]), [[true, false]]);
  assert.throws(() => a.partners.share('s_1', 'bea', true), /not secured yet/);
  await assert.rejects(a.link.call('bea', '/sessions', {}), /needs an update/);
  b.old = false;
  // b speaks first: a finds its keys at the address it knows.
  net.clock += 61_000;
  assert.equal((await b.link.call('ann', '/sessions', {})).status, 200);
  assert.deepEqual([a, b].map((h) => h.partners.list()[0].sealed), [true, true]);
  const kept = a.partners.get('bea');
  assert.deepEqual([kept.outToken, kept.inHash], [undefined, undefined], 'the tokens are gone');
  // Other keys at that address later: never taken.
  net.add(B, 'impostor');
  await a.link.round();
  assert.deepEqual(a.partners.get('bea').keys, kept.keys);
  await assert.rejects(a.link.call('bea', '/send', { to: 's', text: 'x' }), /Unknown hop|another hop|not from their hop/);
});

test('a hop that moved tells its partners; paused and removed partners are refused', pq, async () => {
  const { net, a, b } = await pairedWorld();
  const B2 = 'https://b2.example';
  net.hops[B2] = b; b.url = B2;
  await b.link.round();
  assert.equal(a.partners.get('bea').url, B2);
  assert.deepEqual(b.partners.toTell(B2), []);
  a.partners.setPaused('bea', true);
  assert.equal((await b.link.call('ann', '/send', { to: 's', text: 'x' })).status, 403);
  a.partners.remove('bea');
  await assert.rejects(b.link.call('ann', '/send', { to: 's', text: 'x' }), /Unknown hop/);
  assert.equal(a.got.length, 0);
});

test("a partner's first message waits for its person; one yes lets all its messages in", pq, async () => {
  const { a } = await pairedWorld();
  a.partners.share('s_1', 'bea', true, 'runs the sims');
  assert.deepEqual(a.partners.sharedFor('bea'), [{ internalName: 's_1', about: 'runs the sims', view: false }]);
  assert.equal(a.partners.knows('s_1', 'bea', 'sim'), false);
  const m = a.partners.hold({ partner: 'bea', target: 's_1', from: 'sim', text: 'one' });
  a.partners.hold({ partner: 'bea', target: 's_1', from: 'sim', text: 'two' });
  a.partners.hold({ partner: 'bea', target: 's_1', from: 'other', text: 'three' });
  a.partners.share('s_3', 'bea', true);
  a.partners.hold({ partner: 'bea', target: 's_3', from: 'sim', text: 'four' });
  // No drops that sender's, and is not remembered as yes.
  assert.deepEqual(a.partners.decide(a.partners.held().find((x) => x.from === 'other').id, false), []);
  assert.equal(a.partners.knows('s_1', 'bea', 'other'), false);
  const out = a.partners.decide(m.id, true);
  assert.deepEqual(out.map((x) => x.text), ['one', 'two', 'four']);
  assert.deepEqual(a.partners.held(), []);
  for (const [s, from] of [['s_1', 'sim'], ['s_1', 'other'], ['s_3', 'new']]) assert.equal(a.partners.knows(s, 'bea', from), true);
  assert.equal(a.partners.knows('s_2', 'bea', 'sim'), false, 'only sessions shared with it');
  assert.equal(a.partners.knows('s_1', 'cal', 'sim'), false, 'only that partner');
  // One that could not be delivered waits on under its own id, once.
  a.partners.keep(out[0]); a.partners.keep(out[0]);
  assert.deepEqual(a.partners.held().map((x) => x.id), [m.id]);
  assert.deepEqual(a.partners.decide(m.id, true).map((x) => x.text), ['one']);
  for (let i = 0; i < 20; i++) assert.ok(a.partners.hold({ partner: 'bea', target: 's_1', from: `x${i}`, text: 'm' }));
  assert.equal(a.partners.hold({ partner: 'bea', target: 's_1', from: 'y', text: 'm' }), null, 'a limit on what can wait');
});

test('a yes given when each was for one sender and session counts for all of that partner', pq, async () => {
  const { a } = await pairedWorld();
  a.partners.share('s_1', 'bea', true);
  a.partners.share('s_2', 'bea', true);
  const file = path.join(a.home, 'partners.json');
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(a.partners.knows('s_2', 'bea'), false);
  d.shares.s_1.bea.known = ['sim'];
  fs.writeFileSync(file, JSON.stringify(d));
  assert.equal(a.partners.knows('s_2', 'bea'), true);
  assert.equal(a.partners.knows('s_3', 'bea'), false, 'still only what is shared');
});

test('a question for its person runs only on yes, and once', pq, async () => {
  const net = world(), a = net.add(A, 'ann');
  let ran = 0;
  const id = a.link.ask('share', { partner: 'bea' }, async () => { ran++; return { done: 1 }; });
  assert.deepEqual(a.link.waiting().map((x) => [x.id, x.kind, x.partner, x.run]), [[id, 'share', 'bea', undefined]]);
  assert.equal(ran, 0);
  assert.deepEqual(await a.link.answer(id, true), { ok: true, done: 1 });
  assert.equal(await a.link.answer(id, true), null);
  const no = a.link.ask('share', {}, async () => { ran++; });
  await a.link.answer(no, false);
  assert.equal(a.link.askState(no).state, 'declined');
  const late = a.link.ask('share', {}, async () => { ran++; });
  net.clock += 16 * 60_000;
  assert.equal(await a.link.answer(late, true), null);
  assert.equal(ran, 1);
});

test("a partner's file that cannot be read is an error, not a fresh start", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'partner-'));
  fs.writeFileSync(path.join(home, 'partners.json'), '{"partners": {');
  const p = createPartners({ home });
  assert.throws(() => p.list(), /Could not read/);
  assert.equal(fs.readFileSync(path.join(home, 'partners.json'), 'utf8'), '{"partners": {');
});

test('an address is a host and nothing more: no path, query or control characters', pq, async () => {
  const { a, b } = await pairedWorld();
  for (const url of ['https://h.example?q=', 'https://h.example#', 'https://h.example\\x\\y', 'https://h.example/x', 'https://h\x1b]0;x\x07.example', 'http://h.example', 'https://u@h.example']) {
    assert.equal((await b.link.call('ann', '/hello', { url })).status, 400, JSON.stringify(url));
    assert.equal(a.partners.get('bea').url, B);
    assert.equal(decodeCode(encodeCode({ v: 2, url, secret: 'x'.repeat(43), fp: 'x'.repeat(43) })), null);
  }
  assert.equal((await b.link.call('ann', '/hello', { url: 'https://h.example:8443/' })).status, 200);
  assert.equal(a.partners.get('bea').url, 'https://h.example:8443');
});

test("a partner's answer is read only so far, and says nothing about the sign-in here", pq, async () => {
  const { net, a, b } = await pairedWorld();
  const answers = async (out) => { b.link.receive = async (sealed) => { const o = pc.open(pc.loadIdentity(b.home), pc.loadIdentity(a.home).bundle, sealed, { now: net.clock }); return { status: 200, body: o.sealAnswer(out) }; }; return a.link.call('bea', '/sessions', {}); };
  assert.equal((await answers({ status: 401, body: { error: 'x' } })).status, 403);
  for (const status of [101, 302, 204, 9999, 'x', null]) assert.equal((await answers({ status, body: {} })).status, 502, String(status));
  const said = await answers({ status: 500, body: { error: `\x1b]0;x\x07 \u202e${'a'.repeat(5000)}` } });
  assert.ok(said.body.error.length <= 200); assert.doesNotMatch(said.body.error, /[\x00-\x1f\u202e]/);
  assert.deepEqual((await answers(null)).status, 502);

  let sent = 0;
  const big = () => new Response(new ReadableStream({ pull(c) { sent += 65536; if (sent > 64e6) c.close(); else c.enqueue(new Uint8Array(65536).fill(32)); } }));
  const link = createPartnerLink({ partners: a.partners, home: a.home, now: () => net.clock, self: () => ({ url: A, name: 'ann' }), fetch: async () => big() });
  await assert.rejects(link.call('bea', '/sessions', {}), /sent too much/);
  assert.ok(sent < 4e6, `${sent} bytes read`);
});

test('looking, and a stranger, write nothing; a partner asks only so often', pq, async () => {
  const { net, a, b } = await pairedWorld();
  const seen = () => Object.keys(JSON.parse(fs.readFileSync(path.join(a.home, 'partners.json'), 'utf8')).seen || {}).length;
  a.link.invite('cal');
  const was = seen(), c = net.add('https://c.example', 'cal');
  const hello = pc.seal(pc.loadIdentity(c.home), pc.loadIdentity(a.home).bundle, '/pair', { secret: 'x'.repeat(43), url: c.url }, { introduce: true, now: net.clock });
  assert.equal(hello.openAnswer((await a.link.receive(hello.sealed)).body).status, 403);
  await b.link.call('ann', '/sessions', {});
  assert.equal(seen(), was);
  let last;
  for (let i = 0; i < 70; i++) last = await b.link.call('ann', '/send', { to: 'orbit', text: 'hi' });
  assert.equal(last.status, 429); assert.ok(a.got.length <= 60);
  net.clock += 61_000;
  assert.equal((await b.link.call('ann', '/send', { to: 'orbit', text: 'hi' })).status, 200);
});

test('a session that is gone is no longer shared, and a paused partner reaches none', pq, async () => {
  const { a } = await pairedWorld();
  a.partners.share('proj-1', 'bea', true, 'sims'); a.partners.setView(['proj-1'], 'bea', true);
  a.partners.hold({ partner: 'bea', target: 'proj-1', from: 'x', text: 'hi' });
  assert.equal(a.partners.open('proj-1', 'bea'), true);
  a.partners.setPaused('bea', true); assert.equal(a.partners.open('proj-1', 'bea'), false);
  a.partners.setPaused('bea', false); a.partners.forgetSession('proj-1');
  assert.equal(a.partners.open('proj-1', 'bea'), false);
  assert.deepEqual([a.partners.sharedFor('bea'), a.partners.held()], [[], []]);
});
