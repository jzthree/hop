'use strict';
// ---- Other machines under this hop's address ------------------------------
//
// A second computer (Jian's Aurora PC, Dec 12: "connecting multiple client
// machines under the same url") runs an ordinary hop of its own — local only,
// no tunnel — plus `hop machine join`, a small link that dials OUT to this
// hop. Nothing has to reach the second machine: it can sit behind any NAT.
//
//  - The link holds one control socket (/api/machines/link). Over it this hop
//    asks for HTTP calls on the machine's own hop ({t:'http'} → {t:'res'}),
//    which is how its sessions are listed, created and read.
//  - A terminal is one more socket per viewer: this hop asks ({t:'open'}),
//    the link dials /api/machines/stream?stream=<id> and joins it to a socket
//    on its own hop; this hop joins the other end to the viewer's socket.
//    Frames pass through untouched, so the terminal protocol needs no change.
//
// A remote session is named "<machine>~<its own internal name>" here, so it
// can never collide with a local one, and the machine is in every URL.
//
// Machine tokens are kept hashed in ~/.hop2/machines.json (0600). A token
// lets a machine connect its link and nothing else: it is not a sign-in to
// this hop and opens none of its API.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SEP = '~';
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const RPC_TIMEOUT_MS = 15_000;
const STREAM_WAIT_MS = 15_000;
const LIST_TTL_MS = 2_500;

function createMachines({ home, WebSocket, log = () => {} }) {
    const file = path.join(home, 'machines.json');
    const links = new Map();      // name -> { ws, pending: Map, seq, since, sessions, listedAt, listing }
    const streams = new Map();    // stream id -> { resolve, timer }

    const load = () => {
        try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(d.machines) ? d : { machines: [] }; } catch (e) { return { machines: [] }; }
    };
    const save = (d) => {
        const tmp = file + '.tmp-' + process.pid;
        fs.writeFileSync(tmp, JSON.stringify(d, null, 1), { mode: 0o600 });
        fs.renameSync(tmp, file);
    };
    const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

    /** A new machine (or a new token for one): the token, shown once. */
    function add(name) {
        if (!NAME_RE.test(name)) throw new Error('a machine name is lowercase letters, digits and dashes (up to 31)');
        const token = 'hopm_' + name + '_' + crypto.randomBytes(24).toString('base64url');
        const d = load();
        d.machines = d.machines.filter((m) => m.name !== name);
        d.machines.push({ name, tokenHash: hash(token), addedAt: Date.now() });
        save(d);
        return token;
    }
    function remove(name) {
        const d = load();
        const before = d.machines.length;
        d.machines = d.machines.filter((m) => m.name !== name);
        if (d.machines.length === before) return false;
        save(d);
        const l = links.get(name);
        if (l) { try { l.ws.close(4001, 'removed'); } catch (e) { /* gone */ } }
        return true;
    }
    function list() {
        return load().machines.map((m) => {
            const l = links.get(m.name);
            return { name: m.name, addedAt: m.addedAt, connected: !!l, since: l ? l.since : null, sessions: l && l.sessions ? l.sessions.length : null };
        });
    }
    /** The machine a token belongs to, or null. */
    function machineForToken(token) {
        if (typeof token !== 'string' || !token.startsWith('hopm_')) return null;
        const h = hash(token);
        const m = load().machines.find((x) => x.tokenHash.length === h.length && crypto.timingSafeEqual(Buffer.from(x.tokenHash), Buffer.from(h)));
        return m ? m.name : null;
    }
    const bearer = (req) => {
        const a = String(req.headers.authorization || '');
        return a.startsWith('Bearer ') ? a.slice(7).trim() : null;
    };

    /** "<machine>~<name>" → { machine, name }, or null for a local name. */
    function parseRemote(room) {
        if (typeof room !== 'string') return null;
        const i = room.indexOf(SEP);
        if (i <= 0) return null;
        const machine = room.slice(0, i), name = room.slice(i + 1);
        return NAME_RE.test(machine) && name ? { machine, name } : null;
    }
    const remoteName = (machine, name) => machine + SEP + name;

    function rpc(machine, method, p, body, actor) {
        const l = links.get(machine);
        if (!l) return Promise.reject(Object.assign(new Error(`${machine} is not connected`), { status: 503 }));
        const id = ++l.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { l.pending.delete(id); reject(Object.assign(new Error(`${machine} did not answer`), { status: 504 })); }, RPC_TIMEOUT_MS);
            l.pending.set(id, { resolve, reject, timer });
            try { l.ws.send(JSON.stringify({ t: 'http', id, method, path: p, body: body === undefined ? undefined : body, actor: actor === 'agent' ? 'agent' : undefined })); }
            catch (e) { clearTimeout(timer); l.pending.delete(id); reject(e); }
        });
    }

    /** Its sessions as this hop lists them: renamed, labelled with the machine. */
    async function listFrom(machine) {
        const l = links.get(machine);
        if (!l) return [];
        if (l.sessions && Date.now() - l.listedAt < LIST_TTL_MS) return l.sessions;
        if (!l.listing) {
            l.listing = rpc(machine, 'GET', '/api/sessions').then((r) => {
                const body = r && r.status === 200 ? r.body : null;
                const rows = body && Array.isArray(body.sessions) ? body.sessions : [];
                const active = new Set(Array.isArray(body?.active) ? body.active : []);
                l.sessions = rows.filter((s) => s.type !== 'port').map((s) => ({
                    ...s,
                    name: `${s.displayName || s.name} (${machine})`,
                    displayName: `${s.displayName || s.name} (${machine})`,
                    internalName: remoteName(machine, s.internalName || s.name),
                    machine,
                    folderId: null,
                    active: active.has(s.displayName || s.name),
                    // Its own files, links and counts mean nothing on this hop.
                    views: undefined, badges: undefined, checkbacks: undefined, queued: undefined, codexAutomations: undefined,
                }));
                l.listedAt = Date.now();
                return l.sessions;
            }).catch(() => l.sessions || []).finally(() => { l.listing = null; });
        }
        return l.listing;
    }
    /**
     * A name as a sender gives it — "<machine>~<name>", or the name the list
     * shows ("<display> (<machine>)") — to { machine, name } on that machine.
     */
    async function resolve(nameOrDisplay) {
        const direct = parseRemote(nameOrDisplay);
        if (direct) return direct;
        const m = String(nameOrDisplay || '').match(/^(.+) \(([a-z0-9][a-z0-9-]{0,30})\)$/);
        if (!m || !links.has(m[2])) return null;
        const rows = await listFrom(m[2]).catch(() => []);
        const hit = rows.find((s) => s.displayName === nameOrDisplay);
        return hit ? parseRemote(hit.internalName) : null;
    }
    async function remoteSessions() {
        const out = [];
        for (const name of links.keys()) {
            try { out.push(...await listFrom(name)); } catch (e) { /* a machine that does not answer shows nothing */ }
        }
        return out;
    }

    // ---- sockets -----------------------------------------------------------
    /** Handles /api/machines/link and /api/machines/stream; true when it took the request. */
    function handleUpgrade(req, socket, head, pathname, query) {
        if (pathname !== '/api/machines/link' && pathname !== '/api/machines/stream') return false;
        const machine = machineForToken(bearer(req));
        if (!machine) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return true;
        }
        const wss = new WebSocket.Server({ noServer: true, perMessageDeflate: false });
        if (pathname === '/api/machines/link') {
            wss.handleUpgrade(req, socket, head, (ws) => {
                const old = links.get(machine);
                if (old) { try { old.ws.close(4000, 'replaced'); } catch (e) { /* gone */ } }
                const l = { ws, pending: new Map(), seq: 0, since: Date.now(), sessions: null, listedAt: 0, listing: null, alive: true };
                links.set(machine, l);
                log(`[machines] ${machine} connected`);
                const ping = setInterval(() => {
                    if (!l.alive) { try { ws.terminate(); } catch (e) { /* gone */ } return; }
                    l.alive = false;
                    try { ws.ping(); } catch (e) { /* gone */ }
                }, 20_000);
                ws.on('pong', () => { l.alive = true; });
                ws.on('message', (data) => {
                    l.alive = true;
                    let m; try { m = JSON.parse(String(data)); } catch (e) { return; }
                    if (m && m.t === 'res' && l.pending.has(m.id)) {
                        const p = l.pending.get(m.id);
                        l.pending.delete(m.id);
                        clearTimeout(p.timer);
                        p.resolve({ status: m.status, body: m.body });
                    }
                });
                ws.on('close', () => {
                    clearInterval(ping);
                    if (links.get(machine) === l) links.delete(machine);
                    for (const p of l.pending.values()) { clearTimeout(p.timer); p.reject(Object.assign(new Error(`${machine} went away`), { status: 503 })); }
                    log(`[machines] ${machine} disconnected`);
                });
                ws.on('error', () => { /* close follows */ });
            });
            return true;
        }
        const id = typeof query.stream === 'string' ? query.stream : '';
        const waiting = streams.get(id);
        if (!waiting || waiting.machine !== machine) {
            socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
            socket.destroy();
            return true;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
            streams.delete(id);
            clearTimeout(waiting.timer);
            waiting.resolve(ws);
        });
        return true;
    }

    /**
     * A viewer's terminal socket for "<machine>~<name>": the upgrade finished
     * here, its other end on the machine's own hop. `query` is the viewer's
     * own (cols, rows, replay …), passed on with the room renamed back.
     */
    function attach(req, socket, head, remote, query) {
        const l = links.get(remote.machine);
        if (!l) {
            socket.write('HTTP/1.1 503 Machine Offline\r\n\r\n');
            socket.destroy();
            return;
        }
        const wss = new WebSocket.Server({ noServer: true, perMessageDeflate: false });
        wss.handleUpgrade(req, socket, head, (viewer) => {
            const id = crypto.randomBytes(12).toString('hex');
            const q = new URLSearchParams();
            for (const [k, v] of Object.entries(query || {})) {
                if (k === 'token' || k === 'room') continue;
                if (typeof v === 'string') q.set(k, v);
            }
            q.set('room', remote.name);
            const early = [];
            let peer = null, closed = false;
            const done = (code, why) => {
                if (closed) return;
                closed = true;
                try { viewer.close(code || 1000, why || ''); } catch (e) { /* gone */ }
                try { peer && peer.close(1000); } catch (e) { /* gone */ }
            };
            viewer.on('message', (data, isBinary) => {
                if (peer && peer.readyState === 1) peer.send(data, { binary: isBinary });
                else early.push([data, isBinary]);
            });
            viewer.on('close', () => done());
            viewer.on('error', () => done());
            const timer = setTimeout(() => { streams.delete(id); done(1011, `${remote.machine} did not open the terminal`); }, STREAM_WAIT_MS);
            streams.set(id, {
                machine: remote.machine,
                timer,
                resolve: (ws) => {
                    peer = ws;
                    if (closed) { try { ws.close(1000); } catch (e) { /* gone */ } return; }
                    for (const [d, b] of early.splice(0)) ws.send(d, { binary: b });
                    ws.on('message', (data, isBinary) => { if (viewer.readyState === 1) viewer.send(data, { binary: isBinary }); });
                    ws.on('close', (code) => done(code === 1005 || code === 1006 ? 1011 : code));
                    ws.on('error', () => done(1011));
                }
            });
            try { l.ws.send(JSON.stringify({ t: 'open', stream: id, path: '/ws?' + q.toString() })); }
            catch (e) { done(1011, `${remote.machine} went away`); }
        });
    }

    return { add, remove, list, parseRemote, remoteName, rpc, resolve, listFrom, remoteSessions, handleUpgrade, attach, connected: () => [...links.keys()] };
}

module.exports = { createMachines, SEP };
