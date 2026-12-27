'use strict';
// The sealed messages two partner hops exchange (lib/partner-link.js).
//
// Each hop has one identity, made on first use and never sent anywhere: two
// signing keys and two key-agreement keys. Every operation is a hybrid of a
// conventional algorithm and a post-quantum one, both from Node's OpenSSL, so
// a message stays safe unless BOTH are broken:
//   signatures     Ed25519  and ML-DSA-65  (FIPS 204)
//   key agreement  X25519   and ML-KEM-768 (FIPS 203)
//   the message    AES-256-GCM, under a key made for that message alone
// The tunnel between two hops (Cloudflare) ends TLS on its way; it carries
// these messages without being able to read or change them.
//
// A sealed request: { h, c, s1, s2 }. `h` is its header as JSON text (who from,
// who to, which path, when, a random id, the ephemeral keys), signed and bound
// to the ciphertext `c`. The answer is encrypted with a second key from the
// same exchange, which only the hop it was sent to can work out.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEYS = { ed: 'ed25519', dsa: 'ml-dsa-65', x: 'x25519', kem: 'ml-kem-768' };
const WINDOW_MS = 5 * 60_000; // how far apart the two clocks may be
const ZERO_IV = Buffer.alloc(12); // each key encrypts exactly one message
const LABEL = 'hop-partner-v2';

const b64 = (b) => Buffer.from(b).toString('base64url');
const un64 = (s) => Buffer.from(String(s || ''), 'base64url');
const sha256 = (...parts) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };

/** Whether this Node has the post-quantum algorithms (24.7 or later). */
let supportedMemo = null;
function supported() {
    if (supportedMemo === null) {
        try {
            supportedMemo = typeof crypto.encapsulate === 'function';
            if (supportedMemo) for (const t of [KEYS.dsa, KEYS.kem]) crypto.generateKeyPairSync(t);
        } catch (e) { supportedMemo = false; }
    }
    return supportedMemo;
}
function requireSupport() {
    if (supported()) return;
    const e = new Error(`Partner links use post-quantum encryption, which needs Node 24.7 or later (this hop runs ${process.version}). Update Node, then restart hop.`);
    e.status = 501;
    throw e;
}

/** The fingerprint of a hop's public keys: what pairing pins. */
function fingerprint(bundle) {
    const h = crypto.createHash('sha256').update(`${LABEL} identity\0`);
    for (const k of Object.keys(KEYS)) {
        const b = un64(bundle && bundle[k]);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(b.length);
        h.update(len).update(b);
    }
    return b64(h.digest());
}
/** A bundle as this hop will use it, or null: exactly four keys, each of its own type. */
function readBundle(raw) {
    try {
        const out = { v: 2 };
        for (const [k, type] of Object.entries(KEYS)) {
            if (typeof raw[k] !== 'string' || raw[k].length > 4096) return null;
            const key = crypto.createPublicKey({ key: un64(raw[k]), format: 'der', type: 'spki' });
            if (key.asymmetricKeyType !== type) return null;
            out[k] = b64(key.export({ format: 'der', type: 'spki' }));
        }
        return out;
    } catch (e) { return null; }
}
const publicKey = (bundle, k) => crypto.createPublicKey({ key: un64(bundle[k]), format: 'der', type: 'spki' });

/** This hop's identity, made and kept (0600) the first time it is asked for. */
function loadIdentity(home) {
    requireSupport();
    const file = path.join(home, 'partner-identity.json');
    let raw = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (raw === null) {
        const made = { v: 2 };
        for (const [k, type] of Object.entries(KEYS)) made[k] = b64(crypto.generateKeyPairSync(type).privateKey.export({ format: 'der', type: 'pkcs8' }));
        const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
        fs.writeFileSync(tmp, JSON.stringify(made), { mode: 0o600 });
        // linkSync fails when another process made one first: that one stands.
        try { fs.linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { fs.unlinkSync(tmp); }
        raw = fs.readFileSync(file, 'utf8');
    }
    // A damaged file is an error, never a reason for a new identity: partners
    // would refuse it, and its person should know why.
    const d = JSON.parse(raw);
    const secret = {}, bundle = { v: 2 };
    for (const [k, type] of Object.entries(KEYS)) {
        secret[k] = crypto.createPrivateKey({ key: un64(d[k]), format: 'der', type: 'pkcs8' });
        if (secret[k].asymmetricKeyType !== type) throw new Error('partner-identity.json is damaged');
        bundle[k] = b64(crypto.createPublicKey(secret[k]).export({ format: 'der', type: 'spki' }));
    }
    return { secret, bundle, fp: fingerprint(bundle) };
}

/** Twenty digits both people can read to each other: the same on both hops, whichever asks. */
function safetyNumber(fpA, fpB) {
    let n = sha256(`${LABEL} safety\0`, [fpA, fpB].sort().join('\0')).readBigUInt64BE(0) % 10n ** 20n;
    const digits = n.toString().padStart(20, '0');
    return digits.match(/.{5}/g).join(' ');
}

const signedBytes = (h, c) => Buffer.concat([Buffer.from(`${LABEL} request\0`), sha256(h), sha256(c)]);
function exchangeKeys(ssX, ssK, h) {
    const out = Buffer.from(crypto.hkdfSync('sha256', Buffer.concat([ssX, ssK]), sha256(h), `${LABEL} keys`, 64));
    return { req: out.subarray(0, 32), res: out.subarray(32) };
}
function encrypt(key, aad, data) {
    const c = crypto.createCipheriv('aes-256-gcm', key, ZERO_IV).setAAD(aad);
    return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
}
function decrypt(key, aad, data) {
    if (data.length < 16) throw new Error('too short');
    const d = crypto.createDecipheriv('aes-256-gcm', key, ZERO_IV, { authTagLength: 16 }).setAAD(aad);
    d.setAuthTag(data.subarray(data.length - 16));
    return Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
}

/**
 * Seal `body` for the hop whose public keys are `to`. `introduce`: this hop's
 * own public keys go along, for a hop that has not pinned them (pairing).
 * Returns { sealed, openAnswer }.
 */
function seal(me, to, apiPath, body, { now = Date.now(), introduce = false } = {}) {
    const eph = crypto.generateKeyPairSync('x25519');
    const ssX = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: publicKey(to, 'x') });
    const kem = crypto.encapsulate(publicKey(to, 'kem'));
    const h = JSON.stringify({
        v: 2, from: me.fp, to: fingerprint(to), path: apiPath, at: now, id: b64(crypto.randomBytes(16)),
        epk: b64(eph.publicKey.export({ format: 'der', type: 'spki' })), ct: b64(kem.ciphertext),
        ...(introduce ? { keys: me.bundle } : {})
    });
    const keys = exchangeKeys(ssX, kem.sharedKey, h);
    const c = encrypt(keys.req, Buffer.from(h), Buffer.from(JSON.stringify(body ?? {})));
    const signed = signedBytes(h, c);
    return {
        sealed: { h, c: b64(c), s1: b64(crypto.sign(null, signed, me.secret.ed)), s2: b64(crypto.sign(null, signed, me.secret.dsa)) },
        openAnswer: (a) => JSON.parse(decrypt(keys.res, Buffer.from(h), un64(a && a.a)).toString('utf8'))
    };
}

/** A sealed request's header, unproven: enough to look up whose keys to check it with. */
function peek(sealed) {
    try {
        if (!sealed || typeof sealed.h !== 'string' || typeof sealed.c !== 'string') return null;
        const h = JSON.parse(sealed.h);
        return h && h.v === 2 && typeof h.from === 'string' && typeof h.id === 'string' && /^[A-Za-z0-9_-]{22}$/.test(h.id) ? h : null;
    } catch (e) { return null; }
}

/**
 * Prove and open a sealed request from the hop whose public keys are `from`.
 * Throws unless both signatures hold, it was meant for this hop, and it is
 * recent. (That it is not a repeat is the caller's: `id`.)
 * Returns { path, id, at, body, sealAnswer }.
 */
function open(me, from, sealed, { now = Date.now() } = {}) {
    const h = peek(sealed);
    if (!h) throw new Error('Not a sealed request');
    if (h.from !== fingerprint(from) || h.to !== me.fp) throw new Error('Sealed for or by another hop');
    const c = un64(sealed.c);
    const signed = signedBytes(sealed.h, c);
    if (!crypto.verify(null, signed, publicKey(from, 'ed'), un64(sealed.s1)) || !crypto.verify(null, signed, publicKey(from, 'dsa'), un64(sealed.s2))) throw new Error('Signature does not match');
    if (!Number.isFinite(h.at) || Math.abs(now - h.at) > WINDOW_MS) throw new Error('Sent too long ago, or the two computers\' clocks differ by more than five minutes');
    const epk = crypto.createPublicKey({ key: un64(h.epk), format: 'der', type: 'spki' });
    if (epk.asymmetricKeyType !== 'x25519') throw new Error('Wrong key type');
    const ssX = crypto.diffieHellman({ privateKey: me.secret.x, publicKey: epk });
    const ssK = crypto.decapsulate(me.secret.kem, un64(h.ct));
    const keys = exchangeKeys(ssX, ssK, sealed.h);
    const body = JSON.parse(decrypt(keys.req, Buffer.from(sealed.h), c).toString('utf8'));
    return { path: h.path, id: h.id, at: h.at, body, sealAnswer: (answer) => ({ a: b64(encrypt(keys.res, Buffer.from(sealed.h), Buffer.from(JSON.stringify(answer)))) }) };
}

module.exports = { supported, requireSupport, loadIdentity, readBundle, fingerprint, safetyNumber, seal, peek, open, WINDOW_MS };
