#!/usr/bin/env node
'use strict';
// The link from this machine's hop to another hop's address (lib/machines.js
// on the other side). Run by `hop machine join <url>`; reads its token from
// ~/.hop2/.machine-link (0600: {"url", "token"}).
//
// It dials out and stays connected, reconnecting with backoff. It answers
// the other hop's HTTP calls by making them on this machine's own hop, and
// opens one socket per terminal a viewer there opens. It never listens.

const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const HOME = process.env.HOP_HOME || path.join(os.homedir(), '.hop2');
const CONF = path.join(HOME, '.machine-link');
const log = (m) => process.stdout.write(`[${new Date().toISOString()}] ${m}\n`);

function conf() {
    const c = JSON.parse(fs.readFileSync(CONF, 'utf8'));
    if (!c.url || !c.token) throw new Error(`${CONF} needs url and token`);
    return { url: String(c.url).replace(/\/+$/, ''), token: String(c.token) };
}
/** This machine's own hop: its port and secret, read fresh (a restart can change both). */
function local() {
    const s = JSON.parse(fs.readFileSync(path.join(HOME, '.tunnel-state'), 'utf8'));
    return { base: `http://127.0.0.1:${s.port}`, ws: `ws://127.0.0.1:${s.port}`, secret: s.sessionSecret };
}
const wsBase = (u) => u.replace(/^http/, 'ws');

async function http(msg) {
    const l = local();
    const r = await fetch(l.base + msg.path, {
        method: msg.method || 'GET',
        // An agent's call over there stays an agent's call here: a session
        // closed to agents stays closed to agents on other machines too.
        headers: { authorization: `Bearer ${l.secret}`, 'content-type': 'application/json', 'x-hop-via': 'cli', 'x-hop-machine-link': '1', ...(msg.actor === 'agent' ? { 'x-hop-actor': 'agent' } : {}) },
        body: msg.body === undefined || msg.method === 'GET' ? undefined : JSON.stringify(msg.body)
    });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch (e) { body = text; }
    return { status: r.status, body };
}

function openStream(c, msg) {
    const l = local();
    const here = new WebSocket(l.ws + msg.path, { headers: { authorization: `Bearer ${l.secret}` }, perMessageDeflate: false });
    const there = new WebSocket(`${wsBase(c.url)}/api/machines/stream?stream=${encodeURIComponent(msg.stream)}`, { headers: { authorization: `Bearer ${c.token}` }, perMessageDeflate: false });
    const early = [];
    let closed = false;
    const done = () => { if (closed) return; closed = true; try { here.close(); } catch (e) { } try { there.close(); } catch (e) { } };
    here.on('message', (d, b) => { if (there.readyState === 1) there.send(d, { binary: b }); else early.push([d, b]); });
    there.on('open', () => { for (const [d, b] of early.splice(0)) there.send(d, { binary: b }); });
    there.on('message', (d, b) => { if (here.readyState === 1) here.send(d, { binary: b }); });
    for (const s of [here, there]) { s.on('close', done); s.on('error', done); }
}

let backoff = 1000;
function connect() {
    let c;
    try { c = conf(); } catch (e) { log(e.message); return setTimeout(connect, 30_000); }
    const ws = new WebSocket(`${wsBase(c.url)}/api/machines/link`, { headers: { authorization: `Bearer ${c.token}` }, perMessageDeflate: false });
    let alive = true;
    const beat = setInterval(() => { if (!alive) { ws.terminate(); return; } alive = false; try { ws.ping(); } catch (e) { } }, 25_000);
    ws.on('open', () => { backoff = 1000; log(`linked to ${c.url}`); });
    ws.on('pong', () => { alive = true; });
    ws.on('ping', () => { alive = true; });
    ws.on('message', async (data) => {
        alive = true;
        let m; try { m = JSON.parse(String(data)); } catch (e) { return; }
        if (m.t === 'http') {
            let out;
            try { out = await http(m); } catch (e) { out = { status: 502, body: { error: `this machine's hop did not answer: ${e.message}` } }; }
            try { ws.send(JSON.stringify({ t: 'res', id: m.id, ...out })); } catch (e) { /* gone */ }
        } else if (m.t === 'open') {
            try { openStream(c, m); } catch (e) { log(`stream failed: ${e.message}`); }
        }
    });
    ws.on('unexpected-response', (req, res) => { log(`refused: HTTP ${res.statusCode}${res.statusCode === 401 ? ' (the token is wrong or was removed)' : ''}`); });
    ws.on('close', (code) => {
        clearInterval(beat);
        log(`link closed (${code}); again in ${Math.round(backoff / 1000)} s`);
        setTimeout(connect, backoff);
        backoff = Math.min(60_000, backoff * 2);
    });
    ws.on('error', () => { /* close follows */ });
}

connect();
