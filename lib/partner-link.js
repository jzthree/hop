'use strict';
// What two partner hops say to each other, all of it sealed
// (lib/partner-crypto.js). Two public addresses on each hop:
//   GET  /api/partner/key     this hop's public keys
//   POST /api/partner/sealed  a request sealed for this hop: /hello, /sessions, /send, /view
//
// And what its own person decides first (`ask`): pairing, sharing, resuming.
// The command line can only ask; the answer comes from someone signed in to
// hop in a browser or the app.

const crypto = require('crypto');
const pc = require('./partner-crypto');

const TIMEOUT_MS = 15_000;
const ASK_MS = 15 * 60_000;
const MAX_LOOK = 32 * 1024 * 1024; // an answer to /view: a page's part, a screen, a conversation
const MAX_ANSWER = 1024 * 1024;     // any other
// What one partner may ask in a minute. Watching asks a few times a second;
// the rest is written to disk each time.
const PER_MINUTE = { looks: 1500, others: 60 };
const fail = (status, message) => Object.assign(new Error(message), { status });

/** Another hop's words, for a line here: no control or invisible characters, and short. */
const words = (v, n = 200) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ').trim().slice(0, n) : '');
/** An answer's JSON, read only as far as `max` bytes (counted unpacked). */
async function readJson(r, max) {
    if (!r.body || typeof r.body.getReader !== 'function') return r.json();
    const reader = r.body.getReader(), parts = [];
    for (let size = 0; ;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) { reader.cancel().catch(() => {}); throw fail(502, 'Their hop sent too much'); }
        parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
/** What their hop answered, as this one may pass it on: a real status, never one that speaks of the sign-in here. */
function theirAnswer(o) {
    const status = Number.isInteger(o?.status) && (o.status === 200 || (o.status >= 400 && o.status < 600)) ? (o.status === 401 ? 403 : o.status) : 502;
    const body = o?.body && typeof o.body === 'object' && !Array.isArray(o.body) ? o.body : {};
    return { status, body: 'error' in body || status !== 200 ? { ...body, error: words(body.error) || 'Their hop did not answer' } : body };
}

function createPartnerLink({ partners, home, self, listShared, deliver, view = null, log = () => {}, now = () => Date.now(), fetch: doFetch = (...a) => fetch(...a) }) {
    let identity = null;
    let lookedAt = 0;
    // Watching asks several times a second and changes nothing, and only the
    // asker can open the answer: remembered here, not on disk.
    const looks = new Map();
    const firstLook = (id) => {
        if (looks.has(id)) return false;
        const old = now() - 2 * pc.WINDOW_MS;
        for (const [k, t] of looks) { if (t > old) break; looks.delete(k); }
        looks.set(id, now());
        return true;
    };
    // partner → { at, looks, others }: asked this minute. Counted once a request
    // is proven theirs, so nobody else can use up a partner's share.
    const rate = new Map();
    const tooMany = (name, kind) => {
        let c = rate.get(name);
        if (!c || now() - c.at >= 60_000) rate.set(name, c = { at: now(), looks: 0, others: 0 });
        return ++c[kind] > PER_MINUTE[kind];
    };
    const me = () => (identity ||= pc.loadIdentity(home));
    const whoami = () => ({ ...self(), fp: me().fp });

    async function theirKeys(url, fp = null) {
        let r;
        // No redirects: the keys are the ones at this address, or none.
        try { r = await doFetch(`${url}/api/partner/key`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch (e) { throw fail(502, `Could not reach ${url}`); }
        const d = r.ok ? await readJson(r, 64 * 1024).catch(() => null) : null;
        const keys = d && pc.readBundle(d.keys);
        if (!keys) throw fail(409, 'Their hop needs an update before the two can connect securely');
        if (fp && pc.fingerprint(keys) !== fp) throw fail(502, 'The keys at that address are not the ones in the code. Nothing was sent');
        return keys;
    }
    async function post(url, keys, path, body, opts) {
        const { sealed, openAnswer } = pc.seal(me(), keys, path, body, { ...opts, now: now() });
        let r;
        try {
            r = await doFetch(`${url}/api/partner/sealed`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sealed), signal: AbortSignal.timeout(TIMEOUT_MS) });
        } catch (e) { throw fail(502, `Could not reach ${url}`); }
        const d = await readJson(r, path === '/view' ? MAX_LOOK : MAX_ANSWER).catch((e) => { if (e.status) throw e; return null; });
        // Only a sealed answer is theirs. Anything else could be from whatever is in between.
        if (!d || typeof d.a !== 'string') throw fail(502, `Their hop did not accept it${d && words(d.error) ? ` (${words(d.error)})` : ` (HTTP ${r.status})`}`);
        try { return theirAnswer(openAnswer(d)); } catch (e) { throw fail(502, 'The answer was not from their hop'); }
    }
    /** Pin the keys of a partner paired before hops had them, from the address it is known at. */
    async function secure(name) {
        const p = partners.get(name);
        if (!p || !p.url || p.keys) return false;
        const keys = await theirKeys(p.url);
        if (!partners.pin(name, keys)) return false;
        log(`[partner] ${name}: secured, keys from ${p.url} pinned`);
        return true;
    }
    async function call(name, path, body) {
        if (!partners.get(name)) throw fail(404, `No partner named ${name}`);
        if (!partners.get(name).url) throw fail(409, `${name} is not paired yet (they run: hop partner accept <code>)`);
        if (!partners.get(name).keys) await secure(name);
        const p = partners.get(name);
        return post(p.url, p.keys, path, body);
    }

    async function handle(p, path, input) {
        const name = p.name;
        if (path === '/hello') {
            partners.moved(name, input.url);
            log(`[partner] ${name} moved to ${partners.get(name).url}`);
            return { status: 200, body: { ok: true } };
        }
        if (p.paused) return { status: 403, body: { error: `${self().name}'s hop has paused messages from you` } };
        if (path === '/sessions') return { status: 200, body: { ok: true, sessions: await listShared(name) } };
        if (path === '/send') return deliver(name, input);
        if (path === '/view' && view) return view(name, input);
        return { status: 404, body: { error: 'Not something a partner can ask' } };
    }

    // ---- questions for its person ----
    const asks = new Map(); // id -> { id, kind, text fields, run, until, state, result }
    const tidy = () => { for (const [id, a] of asks) if (a.until < now()) asks.delete(id); };

    return {
        identity: whoami,
        safetyNumber: (fp) => (fp && pc.supported() ? pc.safetyNumber(me().fp, fp) : null),
        call, secure,

        /** GET /api/partner/key */
        key() { return { ok: true, keys: me().bundle }; },
        /** POST /api/partner/sealed: { status, body } to answer with. */
        async receive(sealed) {
            const h = pc.peek(sealed);
            if (!h) return { status: 400, body: { error: 'Not a sealed request' } };
            let p = partners.byFingerprint(h.from);
            let newKeys = null;
            if (!p && h.keys && h.path === '/pair') {
                if (!partners.inviteOpen()) return { status: 401, body: { error: 'No invitation is open' } };
                newKeys = pc.readBundle(h.keys);
            } else if (!p) {
                // A partner from before, updated ahead of this hop: its keys
                // are taken from its known address, never from the request.
                // (Asked at most once a minute: anyone can send this.)
                if (now() - lookedAt < 60_000) return { status: 401, body: { error: 'Unknown hop' } };
                lookedAt = now();
                for (const old of partners.list().filter((x) => x.paired && !x.sealed)) await secure(old.name).catch(() => {});
                p = partners.byFingerprint(h.from);
            }
            if (!p && !newKeys) return { status: 401, body: { error: 'Unknown hop' } };
            let opened;
            try { opened = pc.open(me(), p ? p.keys : newKeys, sealed, { now: now() }); } catch (e) { return { status: 401, body: { error: e.message } }; }
            // Looking changes nothing, so it writes nothing. A stranger's hello is
            // not written down either: its code works once.
            const look = ['/view', '/sessions'].includes(opened.path);
            if (p && tooMany(p.name, look ? 'looks' : 'others')) return { status: 200, body: opened.sealAnswer({ status: 429, body: { error: 'Too many requests. Try again in a minute' } }) };
            if (p && !(look ? firstLook(opened.id) : partners.firstTime(opened.id, opened.at))) return { status: 409, body: { error: 'Already received' } };
            let out;
            try {
                const input = opened.body || {};
                if (newKeys) {
                    const name = partners.redeem(input.secret, { url: input.url, keys: newKeys });
                    if (name) log(`[partner] ${name} paired (${partners.get(name).url})`);
                    out = name ? { status: 200, body: { ok: true, name: self().name } } : { status: 403, body: { error: 'That code was already used, or has expired' } };
                } else out = await handle(p, opened.path, input);
            } catch (e) { out = { status: e.status || 400, body: { error: e.message || 'Bad request' } }; }
            return { status: 200, body: opened.sealAnswer(out) };
        },

        invite: (name) => partners.invite(name, whoami()),
        /** Accept a code: the keys at its address are checked against it, then this hop introduces itself. */
        async accept(code, name) {
            const inv = partners.readInvite(code, name);
            const { url } = self();
            if (!/^https:\/\//.test(String(url || ''))) throw fail(409, 'This hop has no public https address for the partner to reach');
            const keys = await theirKeys(inv.url, inv.fp);
            const r = await post(inv.url, keys, '/pair', { secret: inv.secret, url }, { introduce: true });
            if (r.status !== 200) throw fail(502, `The other hop said no: ${r.body?.error || r.status}`);
            partners.accepted({ name: inv.name, url: inv.url, keys, toldUrl: url });
            log(`[partner] paired with ${inv.name} (${inv.url})`);
            return { name: inv.name, theirNameForYou: words(r.body.name, 31) || null, safety: pc.safetyNumber(me().fp, inv.fp) };
        },
        /** Secure old pairings, and tell partners when this hop's address changed. */
        async round() {
            if (!pc.supported()) return;
            const { url } = self();
            for (const p of partners.list()) if (p.paired && !p.sealed) await secure(p.name).catch(() => { /* not updated yet */ });
            for (const name of partners.toTell(url)) {
                try {
                    const r = await call(name, '/hello', { url });
                    if (r.status === 200) { partners.told(name, url); log(`[partner] told ${name} this hop is now at ${url}`); }
                } catch (e) { /* not reachable now: the next round tries again */ }
            }
        },

        ask(kind, about, run) {
            tidy();
            if ([...asks.values()].filter((a) => a.state === 'waiting').length >= 20) throw fail(429, 'Too many partner requests are waiting for an answer');
            const id = 'pa_' + crypto.randomBytes(12).toString('hex');
            asks.set(id, { id, kind, ...about, at: now(), until: now() + ASK_MS, state: 'waiting', run });
            return id;
        },
        waiting() { tidy(); return [...asks.values()].filter((a) => a.state === 'waiting').map(({ run, result, state, until, ...a }) => a); },
        askState(id) { tidy(); const a = asks.get(id); return a ? { state: a.state, result: a.result } : { state: 'expired' }; },
        async answer(id, yes) {
            tidy();
            const a = asks.get(id);
            if (!a || a.state !== 'waiting') return null;
            if (!yes) { a.state = 'declined'; return { ok: true }; }
            a.state = 'running';
            try { a.result = { ok: true, ...(await a.run()) }; a.state = 'done'; } catch (e) { a.result = { error: e.message }; a.state = 'failed'; }
            return a.result;
        }
    };
}

module.exports = { createPartnerLink, words };
