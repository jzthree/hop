'use strict';
// Partners: another person's hop whose agents may message the sessions this
// hop's person has shared with them, and the other way round. Not a machine
// link (lib/machines.js), which is one person's own computers with full
// access: a partner can only list the sessions shared with it and send them
// messages. Nothing is shared until its person shares it.
//
// This file is what is remembered; lib/partner-link.js is what is said between
// the two hops, lib/partner-crypto.js how it is sealed.
//
// Pairing takes one code, good once and for a week: this hop's address, a
// one-time secret, and the fingerprint of its public keys. From then on each
// hop has the other's public keys pinned, and nothing it holds would let
// anyone else speak as the other.
//
// Kept in <home>/partners.json (0600):
//   { partners: { <name>: { name, url, keys, inviteHash, inviteUntil, toldUrl, paused, createdAt, pairedAt } },
//     shares: { <internalName>: { <partner>: { about, at, view, known: [senders let in, before one yes was for all: partners[].trusted] } } },   view: may also see it (lib/partner-view.js)
//     held: [ { id, partner, target, from, text, at } ]  first messages waiting for its person
//     seen: { <id>: <at> } }                             sealed requests taken, against repeats
// (Partners from before 0.12 have inHash/outToken, a token each way, until
// their keys are pinned.)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fingerprint, WINDOW_MS } = require('./partner-crypto');

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{32,64}$/;
const MAX_TEXT = 8000;
const MAX_HELD = 20; // per partner
const INVITE_MS = 7 * 86_400_000;

const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const trimUrl = (u) => String(u || '').replace(/\/+$/, '');
/** An https address and nothing after the host: a path or query there would choose what this hop asks for. */
const isHttps = (u) => { try { const x = new URL(trimUrl(u)); return x.protocol === 'https:' && x.origin === trimUrl(u); } catch (e) { return false; } };

function encodeCode(obj) { return 'hopi_' + Buffer.from(JSON.stringify(obj)).toString('base64url'); }
function decodeCode(code) {
    const m = /^hopi_([A-Za-z0-9_-]+)$/.exec(String(code || '').trim());
    if (!m) return null;
    try {
        const o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
        if (o && o.v === 1) return { old: true };
        if (!o || o.v !== 2 || !isHttps(o.url) || !SECRET_RE.test(String(o.secret || '')) || !/^[A-Za-z0-9_-]{43}$/.test(String(o.fp || ''))) return null;
        return { url: trimUrl(o.url), secret: o.secret, fp: o.fp, name: NAME_RE.test(String(o.name || '')) ? o.name : null };
    } catch (e) { return null; }
}

function createPartners({ home, now = () => Date.now() }) {
    const file = path.join(home, 'partners.json');
    const load = () => {
        let d = {};
        try { d = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { if (e.code !== 'ENOENT') throw new Error(`Could not read partners.json: ${e.message}`); }
        return { partners: d.partners || {}, shares: d.shares || {}, held: d.held || [], seen: d.seen || {} };
    };
    const save = (d) => {
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(d, null, 1), { mode: 0o600 });
        fs.renameSync(tmp, file);
    };
    const paired = (p) => !!(p && p.url && (p.keys || p.outToken));
    const need = (d, name) => { const p = d.partners[name]; if (!p) throw new Error(`No partner named ${name}`); return p; };
    const senderKey = (from) => String(from || '');

    return {
        NAME_RE, MAX_TEXT,
        list() {
            const d = load();
            return Object.values(d.partners).map((p) => ({
                name: p.name, url: p.url || null, paired: paired(p), sealed: !!p.keys, paused: p.paused === true,
                fp: p.keys ? fingerprint(p.keys) : null, createdAt: p.createdAt, pairedAt: p.pairedAt || null,
                shared: Object.entries(d.shares).filter(([, s]) => s && s[p.name]).map(([internalName, s]) => ({ internalName, about: s[p.name].about || '', view: s[p.name].view === true }))
            }));
        },
        get(name) { const p = load().partners[name]; return p ? { ...p } : null; },
        byFingerprint(fp) { const p = Object.values(load().partners).find((x) => x.keys && fingerprint(x.keys) === fp); return p ? { ...p } : null; },

        // ---- pairing ----
        /** A new partner (or a new code for one not yet paired): the code to give its person. */
        invite(name, self) {
            if (!NAME_RE.test(String(name || ''))) throw new Error('A partner name is lowercase letters, digits and dashes');
            if (!isHttps(self.url)) throw new Error("This hop has no public https address to give (is its tunnel up?)");
            const d = load();
            const prev = d.partners[name] || {};
            if (paired(prev)) throw new Error(`${name} is already paired. To start over: hop partner rm ${name}`);
            const secret = crypto.randomBytes(32).toString('base64url');
            d.partners[name] = { ...prev, name, inviteHash: sha(secret), inviteUntil: now() + INVITE_MS, toldUrl: trimUrl(self.url), createdAt: prev.createdAt || now() };
            save(d);
            return encodeCode({ v: 2, url: trimUrl(self.url), secret, fp: self.fp, name: NAME_RE.test(String(self.name || '')) ? self.name : undefined });
        },
        /** Whether any invitation is open: with none, a stranger's hello is not even looked at. */
        inviteOpen() { return Object.values(load().partners).some((p) => p.inviteHash && p.inviteUntil > now()); },
        /** Use an invitation's secret: the partner it was for, now paired, or null. It works once. */
        redeem(secret, { url, keys }) {
            if (!SECRET_RE.test(String(secret || '')) || !isHttps(url)) return null;
            const d = load();
            const h = Buffer.from(sha(secret));
            const p = Object.values(d.partners).find((x) => x.inviteHash && x.inviteUntil > now() && crypto.timingSafeEqual(Buffer.from(x.inviteHash), h));
            if (!p) return null;
            const { inviteHash, inviteUntil, ...rest } = p;
            d.partners[p.name] = { ...rest, url: trimUrl(url), keys, pairedAt: now() };
            save(d);
            return p.name;
        },
        /** Read a code this person was given: { name, url, secret, fp }. */
        readInvite(code, name) {
            const c = decodeCode(code);
            if (!c) throw new Error('Not a partner code (hopi_…)');
            if (c.old) throw new Error('This code was made by an older hop. Ask them to update hop and send a new one');
            const n = name || c.name;
            if (!NAME_RE.test(String(n || ''))) throw new Error('Give the partner a name: lowercase letters, digits and dashes');
            if (paired(load().partners[n])) throw new Error(`${n} is already paired. To start over: hop partner rm ${n}`);
            return { ...c, name: n };
        },
        accepted({ name, url, keys, toldUrl }) {
            const d = load();
            const { inviteHash, inviteUntil, ...prev } = d.partners[name] || {};
            d.partners[name] = { ...prev, name, url: trimUrl(url), keys, toldUrl: trimUrl(toldUrl), createdAt: prev.createdAt || now(), pairedAt: now() };
            save(d);
        },
        /** Pin the keys of a partner paired by token: once, and its tokens are forgotten. */
        pin(name, keys) {
            const d = load();
            const { inHash, outToken, ...p } = need(d, name);
            if (p.keys) return false;
            d.partners[name] = { ...p, keys };
            save(d);
            return true;
        },
        moved(name, url) {
            if (!isHttps(url)) throw new Error('A hello needs an https address');
            const d = load();
            need(d, name).url = trimUrl(url);
            save(d);
        },
        /** Paired partners who have not been told this address yet. */
        toTell(selfUrl) {
            const u = trimUrl(selfUrl);
            return isHttps(u) ? Object.values(load().partners).filter((p) => p.url && p.keys && p.toldUrl !== u).map((p) => p.name) : [];
        },
        told(name, selfUrl) {
            const d = load();
            if (!d.partners[name]) return;
            d.partners[name].toldUrl = trimUrl(selfUrl);
            save(d);
        },
        remove(name) {
            const d = load();
            if (!d.partners[name]) return false;
            delete d.partners[name];
            for (const s of Object.values(d.shares)) if (s) delete s[name];
            d.held = d.held.filter((m) => m.partner !== name);
            save(d);
            return true;
        },
        setPaused(name, on) {
            const d = load();
            if (!d.partners[name]) return false;
            d.partners[name].paused = !!on;
            save(d);
            return true;
        },
        /** False when this sealed request was already taken (a repeat). Kept past the clock window, and past a restart. */
        firstTime(id, at) {
            const d = load();
            if (d.seen[id]) return false;
            const keep = now() - 2 * WINDOW_MS;
            d.seen = Object.fromEntries(Object.entries(d.seen).filter(([, t]) => t > keep));
            d.seen[id] = Math.max(Number(at) || 0, now());
            save(d);
            return true;
        },

        // ---- sharing ----
        share(internalName, partner, on, about = '') {
            const d = load();
            const p = need(d, partner);
            const s = d.shares[internalName] || {};
            if (on) {
                if (!p.keys) throw new Error(`${partner}'s hop is not secured yet: it needs an update. Sharing opens once it has one`);
                s[partner] = { about: String(about || '').slice(0, 200), at: now(), known: s[partner]?.known || [], ...(s[partner]?.view === true ? { view: true } : {}) };
            } else {
                delete s[partner];
                d.held = d.held.filter((m) => !(m.partner === partner && m.target === internalName));
            }
            if (Object.keys(s).length) d.shares[internalName] = s; else delete d.shares[internalName];
            save(d);
        },
        sharedWith(internalName, partner) { const s = load().shares[internalName]; return !!(s && s[partner]); },
        sharedFor(partner) {
            return Object.entries(load().shares).filter(([, s]) => s && s[partner]).map(([internalName, s]) => ({ internalName, about: s[partner].about || '', view: s[partner].view === true }));
        },
        /** Let a partner also see sessions shared with it, or no longer. How many of these are shared. */
        setView(internalNames, partner, on) {
            const d = load();
            need(d, partner);
            let n = 0;
            for (const x of internalNames) {
                const s = d.shares[x]?.[partner];
                if (!s) continue;
                n++;
                if (on) s.view = true; else delete s.view;
            }
            save(d);
            return n;
        },

        /** A session is gone for good: a later one of the same id is not shared because this one was. */
        forgetSession(internalName) {
            const d = load();
            if (!d.shares[internalName] && !d.held.some((m) => m.target === internalName)) return false;
            delete d.shares[internalName];
            d.held = d.held.filter((m) => m.target !== internalName);
            save(d);
            return true;
        },
        /** Whether this partner may reach this session now: shared with it, and not paused. */
        open(internalName, partner) { const d = load(); return !!d.shares[internalName]?.[partner] && d.partners[partner]?.paused !== true; },

        // ---- a partner's first message ----
        /** Whether this may go straight in: the partner's messages were approved (once, for every shared session). A yes from when each was for one sender and session counts. */
        knows(target, partner) {
            const d = load();
            return !!d.shares[target]?.[partner]
                && (d.partners[partner]?.trusted === true || Object.values(d.shares).some((s) => s?.[partner]?.known?.length > 0));
        },
        /** Keep a message until its person decides. Null when that partner has too many waiting. */
        hold({ partner, target, from, text }) {
            const d = load();
            if (d.held.filter((m) => m.partner === partner).length >= MAX_HELD) return null;
            const m = { id: 'pm_' + crypto.randomBytes(8).toString('hex'), partner, target, from: from || null, text, at: now() };
            d.held.push(m);
            save(d);
            return m;
        },
        held() { return load().held; },
        /** Approved, but it could not go in now: it waits on, first in line. */
        keep(m) {
            const d = load();
            if (!d.shares[m.target]?.[m.partner] || d.held.some((x) => x.id === m.id)) return;
            d.held.unshift(m);
            save(d);
        },
        /**
         * Its person's answer for one held message. Yes is for the partner:
         * everything it has waiting is now to deliver, and it is not asked
         * about again. No drops what this sender has waiting for this session.
         */
        decide(id, yes) {
            const d = load();
            const m = d.held.find((x) => x.id === id);
            if (!m) return null;
            const same = (x) => x.partner === m.partner && x.target === m.target && senderKey(x.from) === senderKey(m.from);
            const p = d.partners[m.partner];
            const all = yes && p && d.shares[m.target]?.[m.partner];
            const out = all ? d.held.filter((x) => x.partner === m.partner && d.shares[x.target]?.[x.partner]) : [];
            if (all) p.trusted = true;
            d.held = d.held.filter((x) => (all ? x.partner !== m.partner : !same(x)));
            save(d);
            return out;
        }
    };
}

module.exports = { createPartners, encodeCode, decodeCode, NAME_RE, MAX_TEXT };
