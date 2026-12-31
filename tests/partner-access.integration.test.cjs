'use strict';
// A private hop with one partner: what closing a session to that partner, or
// removing it, does to what was already on its way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { setTimeout: delay } = require('node:timers/promises');
const pc = require('../lib/partner-crypto');

const stop = (pid) => { try { process.kill(pid, 'SIGKILL'); } catch (e) { /* gone */ } };

test('unshared: what waits is dropped; removed: nothing of it stays open; a partner cannot fill the queue', { skip: !pc.supported() && 'this Node has no post-quantum algorithms' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-partner-')), home = path.join(dir, 'home'), bin = path.join(dir, 'bin');
    fs.mkdirSync(home); fs.mkdirSync(bin); fs.mkdirSync(path.join(dir, 'bea'));
    for (const b of ['claude', 'codex', 'agy', 'cloudflared']) fs.writeFileSync(path.join(bin, b), '#!/bin/bash\nsleep 600\n', { mode: 0o755 });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HOP|HAY)_/.test(k)));
    Object.assign(env, { HOME: dir, HOP_HOME: home, HOP_NO_TUNNEL: '1', HOP_NO_UPDATE_CHECK: '1', PATH: `${bin}:${process.env.PATH}`, HOP_CLAUDE_BIN: path.join(bin, 'claude'), HOP_CODEX_BIN: path.join(bin, 'codex'), HOP_AGY_BIN: path.join(bin, 'agy') });
    const daemon = spawn(process.execPath, [path.join(__dirname, '..', 'hop'), '--daemon'], { env, stdio: 'ignore', detached: true });
    try {
        let st = null;
        for (let i = 0; i < 100 && !st; i++) { await delay(200); try { const j = JSON.parse(fs.readFileSync(path.join(home, '.tunnel-state'), 'utf8')); if (j.url) st = j; } catch (e) { /* not yet */ } }
        assert.ok(st, 'the private hop started');
        const api = async (method, p, body, auth = true) => { const r = await fetch(`http://127.0.0.1:${st.port}${p}`, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${st.sessionSecret}`, 'x-hop-via': 'cli', 'x-hop-actor': 'user' } : {}) }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
        const me = pc.loadIdentity(home), bea = pc.loadIdentity(path.join(dir, 'bea'));
        const ask = async (p, body) => { const s = pc.seal(bea, me.bundle, p, body); return s.openAnswer((await api('POST', '/api/partner/sealed', s.sealed, false)).body); };
        await api('POST', '/api/terminals', { name: 'orbit', createdBy: 'user' });
        const id = (await api('GET', '/api/sessions')).body.sessions.find((s) => s.displayName === 'orbit').internalName;
        const file = path.join(home, 'partners.json'), now = Date.now();
        const share = (known = ['x']) => fs.writeFileSync(file, JSON.stringify({ partners: { bea: { name: 'bea', url: 'https://bea.example', keys: bea.bundle, createdAt: now, pairedAt: now, toldUrl: 'https://x.example' } }, shares: { [id]: { bea: { about: '', at: now, view: true, known } } } }));
        const mine = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'checkbacks.json'), 'utf8')).items.filter((c) => c.fromPartner); } catch (e) { return []; } };

        share([]);
        for (let i = 0; i < 100 && !(await ask('/sessions', {})).body.sessions?.[0]?.running; i++) await delay(100);
        // Nothing of this partner's approved yet: a direct message waits too.
        const direct = { to: 'orbit', from: null, text: 'direct note' };
        assert.equal((await ask('/send', direct)).body.status, 'held');
        assert.equal(mine().length, 0);
        share(); // one approved sender lets all of this partner's in
        const got = [(await ask('/send', direct)).status];
        const directMessage = (await api('GET', '/api/messages')).body.messages.find((m) => m.text === direct.text);
        assert.deepEqual([directMessage.from, directMessage.fromName, directMessage.viaMachine], [null, 'bea (direct)', true]);
        for (let i = 1; i < 40; i++) got.push((await ask('/send', { to: 'orbit', from: 'x', text: `m${i}` })).status);
        assert.equal(got.filter((s) => s === 200).length, 30);
        await api('POST', '/api/partners/share', { session: 'orbit', partner: 'bea', on: false });
        for (let i = 0; i < 40 && (!mine().length || mine().some((c) => c.status === 'pending')); i++) await delay(1000);
        assert.deepEqual([...new Set(mine().map((c) => c.status))], ['cancelled'], 'nothing is typed in after that');

        share();
        assert.equal((await ask('/view', { session: 'orbit', what: 'views' })).status, 200);
        // Its window sizes the terminal as one of this hop's own does, until someone types here.
        const look = async (fit) => (await ask('/view', { session: 'orbit', what: 'screen', ...(fit ? { fit } : {}) })).body;
        const sized = async (cols, fit) => { for (let i = 0; i < 40; i++) { const d = await look(i ? undefined : fit); if (d.cols === cols) return d; await delay(200); } return look(); };
        assert.deepEqual([(await sized(123, { cols: 123, rows: 37, open: true })).cols, (await look()).rows], [123, 37]);
        assert.equal((await sized(101, { cols: 101, rows: 37 })).cols, 101, 'its window made narrower');
        const WebSocket = require('ws');
        const typist = new WebSocket(`ws://127.0.0.1:${st.port}/ws?room=${id}&name=me&cols=90&rows=30`, { headers: { authorization: `Bearer ${st.sessionSecret}`, 'x-hop-via': 'cli', 'x-hop-actor': 'user' } });
        await new Promise((ok, no) => { typist.on('open', ok); typist.on('error', no); });
        typist.send(JSON.stringify({ type: 'resize', cols: 90, rows: 30, passive: true }));
        typist.send(JSON.stringify({ type: 'input', data: 'x' }));
        assert.equal((await sized(90)).cols, 90, 'typing takes the size');
        await look({ cols: 140, rows: 37, open: true });
        await delay(1500);
        assert.equal((await look()).cols, 90, 'and keeps it');
        typist.close();
        await api('POST', '/api/partners/pause', { name: 'bea', paused: true });
        assert.equal((await ask('/view', { session: 'orbit', what: 'views' })).status, 403);
        share();
        await api('POST', '/api/sessions/delete', { name: 'orbit', internalName: id });
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).shares[id], undefined);
        assert.equal((await ask('/view', { session: 'orbit', what: 'views' })).status, 403);
    } finally {
        // The daemon, then the processes it started, each by the pid it wrote down.
        try { process.kill(daemon.pid, 'SIGTERM'); } catch (e) { /* gone */ }
        await delay(1500);
        for (const f of fs.readdirSync(home).filter((x) => /state|pid/.test(x))) try { const j = JSON.parse(fs.readFileSync(path.join(home, f), 'utf8')); for (const k of ['pid', 'keeperPid']) if (Number.isInteger(j[k]) && j[k] > 1 && j[k] !== process.pid) stop(j[k]); } catch (e) { /* not one of those */ }
        stop(daemon.pid);
        await delay(300);
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
});
