'use strict';
// Partners: another person's hop whose agents may message the sessions this
// hop's person has shared with them, and the other way round. Not a machine
// link (lib/machines.js), which is one person's own computers with full
// access: a partner can only list the sessions shared with it and send them
// messages. Nothing is shared until its person shares it.
//
// Pairing takes one code. `hop partner invite <name>` makes a token the other
// hop will use to call this one and prints a code holding it with this hop's
// address. The other person runs `hop partner accept <code>`: their hop keeps
// that token, makes one of its own and sends it back (POST /api/partner/hello),
// so each hop holds the token for calling the other. Tokens are kept hashed
// for the way in, and as they are (0600) for the way out.
//
// Kept in <home>/partners.json:
//   { partners: { <name>: { name, url, inHash, outToken, paused, createdAt, pairedAt } },
//     shares: { <internalName>: { <partner>: { about, at } } } }

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const TOKEN_RE = /^hopp_[A-Za-z0-9_-]{20,}$/;
const MAX_TEXT = 8000;

const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => 'hopp_' + crypto.randomBytes(24).toString('base64url');

function encodeCode(obj) { return 'hopi_' + Buffer.from(JSON.stringify(obj)).toString('base64url'); }
function decodeCode(code) {
    const m = /^hopi_([A-Za-z0-9_-]+)$/.exec(String(code || '').trim());
    if (!m) return null;
    try {
        const o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
        if (!o || !/^https:\/\//.test(String(o.url || '')) || !TOKEN_RE.test(String(o.token || ''))) return null;
        return { url: String(o.url).replace(/\/+$/, ''), token: o.token, name: NAME_RE.test(String(o.name || '')) ? o.name : null };
    } catch (e) { return null; }
}

function createPartners({ home, now = () => Date.now() }) {
    const file = path.join(home, 'partners.json');
    const load = () => {
        try {
            const d = JSON.parse(fs.readFileSync(file, 'utf8'));
            return { partners: d.partners || {}, shares: d.shares || {} };
        } catch (e) { return { partners: {}, shares: {} }; }
    };
    const save = (d) => {
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(d, null, 1), { mode: 0o600 });
        fs.renameSync(tmp, file);
    };
    const publicView = (p) => ({ name: p.name, url: p.url || null, paired: !!(p.url && p.outToken), paused: p.paused === true, createdAt: p.createdAt, pairedAt: p.pairedAt || null });

    return {
        NAME_RE, MAX_TEXT,
        list() {
            const d = load();
            return Object.values(d.partners).map((p) => ({
                ...publicView(p),
                shared: Object.entries(d.shares).filter(([, s]) => s && s[p.name]).map(([internalName, s]) => ({ internalName, about: s[p.name].about || '' }))
            }));
        },
        get(name) { const p = load().partners[name]; return p ? { ...p } : null; },
        /** A new partner (or a new code for one not yet paired): the code to give its person. */
        invite(name, selfUrl, selfName) {
            if (!NAME_RE.test(String(name || ''))) throw new Error('A partner name is lowercase letters, digits and dashes');
            if (!/^https:\/\//.test(String(selfUrl || ''))) throw new Error("This hop has no public https address to give (is its tunnel up?)");
            const d = load();
            const token = newToken();
            const prev = d.partners[name] || {};
            d.partners[name] = { ...prev, name, inHash: sha(token), toldUrl: String(selfUrl).replace(/\/+$/, ''), createdAt: prev.createdAt || now() };
            save(d);
            return encodeCode({ v: 1, url: String(selfUrl).replace(/\/+$/, ''), token, name: NAME_RE.test(String(selfName || '')) ? selfName : undefined });
        },
        /**
         * Accept a code: { name, url, outToken, inToken } — the caller sends
         * inToken in its hello, then calls commitAccept.
         */
        prepareAccept(code, name) {
            const c = decodeCode(code);
            if (!c) throw new Error('Not a partner code (hopi_…)');
            const n = name || c.name;
            if (!NAME_RE.test(String(n || ''))) throw new Error('Give the partner a name: lowercase letters, digits and dashes');
            return { name: n, url: c.url, outToken: c.token, inToken: newToken() };
        },
        commitAccept({ name, url, outToken, inToken, toldUrl }) {
            const d = load();
            const prev = d.partners[name] || {};
            d.partners[name] = { ...prev, name, url, outToken, inHash: sha(inToken), toldUrl: toldUrl || prev.toldUrl || null, createdAt: prev.createdAt || now(), pairedAt: now() };
            save(d);
        },
        /** The partner a request's token belongs to, or null. */
        authenticate(token) {
            if (!TOKEN_RE.test(String(token || ''))) return null;
            const h = sha(token);
            const p = Object.values(load().partners).find((x) => x.inHash && crypto.timingSafeEqual(Buffer.from(x.inHash), Buffer.from(h)));
            return p ? p.name : null;
        },
        /**
         * The other side's hello: its address and the token to call it with.
         * From a partner already paired, an address alone says it has moved.
         */
        hello(name, { url, token }) {
            const d = load();
            const p = d.partners[name];
            if (!p) throw new Error('Unknown partner');
            const moved = token === undefined && !!p.outToken;
            if (!/^https:\/\//.test(String(url || '')) || (!moved && !TOKEN_RE.test(String(token || '')))) throw new Error('A hello needs an https address and a token');
            d.partners[name] = { ...p, url: String(url).replace(/\/+$/, ''), ...(moved ? {} : { outToken: token, pairedAt: now() }) };
            save(d);
            return { moved };
        },
        /** Paired partners who have not been told this address yet. */
        toTell(selfUrl) {
            const u = String(selfUrl || '').replace(/\/+$/, '');
            if (!/^https:\/\//.test(u)) return [];
            return Object.values(load().partners).filter((p) => p.url && p.outToken && p.toldUrl !== u).map((p) => p.name);
        },
        told(name, selfUrl) {
            const d = load();
            if (!d.partners[name]) return;
            d.partners[name].toldUrl = String(selfUrl).replace(/\/+$/, '');
            save(d);
        },
        remove(name) {
            const d = load();
            if (!d.partners[name]) return false;
            delete d.partners[name];
            for (const s of Object.values(d.shares)) if (s) delete s[name];
            save(d);
            return true;
        },
        setPaused(name, paused) {
            const d = load();
            if (!d.partners[name]) return false;
            d.partners[name].paused = !!paused;
            save(d);
            return true;
        },
        share(internalName, partner, on, about = '') {
            const d = load();
            if (!d.partners[partner]) throw new Error(`No partner named ${partner}`);
            const s = d.shares[internalName] || {};
            if (on) s[partner] = { about: String(about || '').slice(0, 200), at: now() };
            else delete s[partner];
            if (Object.keys(s).length) d.shares[internalName] = s; else delete d.shares[internalName];
            save(d);
        },
        sharedWith(internalName, partner) { const s = load().shares[internalName]; return !!(s && s[partner]); },
        sharedFor(partner) {
            return Object.entries(load().shares).filter(([, s]) => s && s[partner]).map(([internalName, s]) => ({ internalName, about: s[partner].about || '' }));
        }
    };
}

module.exports = { createPartners, encodeCode, decodeCode, NAME_RE, TOKEN_RE };
