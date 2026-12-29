'use strict';
// The terminals' own process.
//
// Every keystroke and every byte of output used to pass through the daemon,
// which also does all of hop's bookkeeping on one thread: whatever held it up
// — a `ps`, a 12 MB file saved, a list of 300 sessions — froze typing in every
// session (28 stalls over 200 ms in 40 s, up to 0.9 s, on 2026-12-26). Now the
// daemon only opens the door: it checks who is asking, sees that the session
// is there, and hands the accepted connection itself to this process, which
// carries bytes between it and the terminal host and does nothing else.
//
// The same file is both ends: createRelay() in the daemon, and the child
// (`node lib/terminal-relay.js`) it starts at the first terminal. The child
// ends with the daemon. If it dies, its terminals reconnect as they do after
// any dropped connection, to a new one.
const net = require('net');
const { spawn } = require('child_process');

/** The request the client made, for the host: its headers, with hop's own put in place of any the client sent. */
function requestHead({ path, rawHeaders, extra }) {
    const own = new Set(Object.keys(extra || {}).map((k) => k.toLowerCase()));
    const lines = [`GET ${path} HTTP/1.1`];
    for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
        if (!own.has(rawHeaders[i].toLowerCase())) lines.push(`${rawHeaders[i]}: ${rawHeaders[i + 1]}`);
    }
    for (const [k, v] of Object.entries(extra || {})) lines.push(`${k}: ${v}`);
    if (lines.some((l) => /[\r\n]/.test(l))) throw new Error('bad header');
    return `${lines.join('\r\n')}\r\n\r\n`;
}

/** The daemon's end. onTyping(tag) and the `closed` callback come back over IPC. */
function createRelay({ log = () => {}, onTyping = () => {}, script = __filename } = {}) {
    let child = null;
    let nextId = 1;
    const open = new Map(); // id -> { tag, closed, child, owner }
    const finish = (id) => {
        const c = open.get(id);
        if (!c) return;
        open.delete(id);
        try { c.closed(); } catch (e) { /* its own trouble */ }
    };
    const start = () => {
        if (child && child.connected) return child;
        const c = spawn(process.execPath, [script, '--terminal-relay'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
        child = c;
        const gone = (why) => {
            if (child === c) child = null;
            const mine = [...open].filter(([, x]) => x.child === c).map(([id]) => id);
            if (mine.length) log(`[relay] the terminals' process ended (${why}); ${mine.length} terminal connections will reconnect`);
            mine.forEach(finish);
        };
        c.on('error', (e) => gone(e.message));
        c.on('exit', (code, signal) => gone(signal || code));
        c.on('message', (m) => {
            if (m && m.typed && open.has(m.typed)) onTyping(open.get(m.typed).tag);
            else if (m && m.closed) finish(m.closed);
        });
        return c;
    };
    return {
        start,
        /**
         * Hand over an accepted upgrade. `closed` is called once, when the
         * connection is over (or never got through). → false when the relay
         * cannot take it: the socket is untouched, and the caller carries it.
         */
        hand({ socket, head, port, path, rawHeaders, extra, watch, tag, owner = null, closed }) {
            if (!(socket instanceof net.Socket) || !socket._handle) return false;
            let c, text;
            try { text = requestHead({ path, rawHeaders, extra }); c = start(); } catch (e) { return false; }
            if (!c.connected) return false;
            const id = nextId++;
            open.set(id, { tag, closed, child: c, owner });
            socket.on('error', () => { /* the relay's now */ });
            c.send({ id, port, text, head: head && head.length ? head.toString('base64') : '', watch: !!watch }, socket, (err) => {
                if (!err) return;
                log(`[relay] could not hand a terminal over: ${err.message}`);
                try { socket.destroy(); } catch (e) { /* gone */ }
                finish(id);
            });
            return true;
        },
        /** End the connections of sign-ins (`owner`) that are not in `live` any more. */
        keepOnly(live) {
            const ids = new Set(live);
            for (const [id, x] of open) if (x.owner && !ids.has(x.owner)) try { x.child.send({ end: id }); } catch (e) { /* ending anyway */ }
        },
        count: () => open.size,
        pid: () => (child ? child.pid : null),
        stop() { try { child?.kill('SIGTERM'); } catch (e) { /* gone */ } }
    };
}

function runChild() {
    const { watchTyping } = require('./client-typing');
    const tell = (m) => { if (process.connected) try { process.send(m); } catch (e) { /* the daemon is ending */ } };
    // Nothing one connection does may end the others.
    process.on('uncaughtException', (e) => { console.error(`[relay] ${e && e.stack || e}`); });
    process.on('disconnect', () => process.exit(0));
    const ends = new Map(); // id -> end
    process.on('message', (m, client) => {
        if (m && m.end) { ends.get(m.end)?.(); return; }
        if (!m || !m.id) return;
        if (!client) { tell({ closed: m.id }); return; }
        const host = net.connect({ host: '127.0.0.1', port: m.port });
        let over = false, answered = false;
        const end = () => {
            if (over) return;
            over = true;
            ends.delete(m.id);
            client.destroy();
            host.destroy();
            tell({ closed: m.id });
        };
        ends.set(m.id, end);
        for (const s of [client, host]) { s.setNoDelay(true); s.setKeepAlive(true); s.setTimeout(0); }
        client.on('error', end);
        client.on('close', end);
        host.on('error', () => {
            if (!answered && !over) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n', end); else end();
        });
        // The host's last words go out before the connection closes.
        host.on('end', () => { client.end(); });
        host.on('close', () => { if (answered) client.destroySoon(); });
        host.once('data', () => { answered = true; });
        host.write(m.text);
        if (m.head) host.write(Buffer.from(m.head, 'base64'));
        if (m.watch) {
            // Told at most once a second: the daemon counts moments of use, not keys.
            let last = 0;
            watchTyping(client, () => { const t = Date.now(); if (t - last > 1000) { last = t; tell({ typed: m.id }); } });
        }
        client.pipe(host, { end: true });
        host.pipe(client, { end: false });
    });
}

if (require.main === module && process.argv.includes('--terminal-relay')) runChild();
module.exports = { createRelay, requestHead };
