'use strict';
// What hop's front door checks besides who is signed in.

/** JSON for inside a <script>: nothing in it can end the script. */
const inlineJson = (v) => JSON.stringify(v).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * Whether a browser says this request comes from a page that is not hop's
 * own. A cookie goes along with whatever any page on a sibling address, or
 * another port of this computer, asks for; so what changes something, and
 * every terminal socket, must come from hop's own pages. An app that is no
 * browser says nothing, and is let through on its sign-in alone.
 */
function fromAnotherSite(req, ownHosts = []) {
    const h = req.headers || {};
    const origin = h.origin;
    if (origin !== undefined) {
        let host;
        try { host = new URL(origin).host.toLowerCase(); } catch (e) { return true; } // "null": a page walled off from hop
        const own = [h.host, String(h['x-forwarded-host'] || '').split(',')[0], ...ownHosts].map((x) => String(x || '').trim().toLowerCase());
        return !host || !own.includes(host);
    }
    return ['cross-site', 'same-site'].includes(String(h['sec-fetch-site'] || ''));
}

/** Who a wrong code is counted against: one IPv6 network is one caller, not 2^64. */
function callerKey(ip) {
    const s = String(ip || '').split(',')[0].trim().toLowerCase();
    if (!s.includes(':') || /^::ffff:\d+\./.test(s)) return s.replace(/^::ffff:/, '');
    const [a, b] = s.split('::');
    const head = a ? a.split(':') : [], tail = b ? b.split(':') : [];
    const all = s.includes('::') ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
    return all.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}

const HOUR = 3_600_000;
/**
 * Wrong codes: more and more waiting for one caller, and a limit over all of
 * them together. Past that, codes are taken only from places that signed in
 * before (`known(key)`) and from this computer, so guessing from many
 * addresses stops and its person is not shut out. A passkey is not a guess
 * and is not limited by the total.
 */
function createLoginLimiter({ now = () => Date.now(), known = () => false, total = 40, max = 5000 } = {}) {
    const by = new Map(); // key → { count, at }
    let all = [];
    const tidy = () => {
        const t = now();
        all = all.filter((x) => t - x < HOUR);
        for (const [k, r] of by) if (t - r.at > 24 * HOUR) by.delete(k);
        for (const k of by.keys()) { if (by.size <= max) break; by.delete(k); }
    };
    return {
        check(ip, { code = true, local = false } = {}) {
            tidy();
            const key = callerKey(ip), r = by.get(key), t = now();
            if (r && r.count >= 5) {
                const until = r.at + 30_000 * 2 ** Math.min(r.count - 5, 12);
                if (t < until) return { allowed: false, remaining: Math.ceil((until - t) / 1000) };
            }
            if (code && !local && all.length >= total && !known(key)) return { allowed: false, remaining: Math.ceil((all[0] + HOUR - t) / 1000) };
            return { allowed: true };
        },
        failed(ip) {
            const key = callerKey(ip), r = by.get(key) || { count: 0 };
            by.delete(key);
            by.set(key, { count: r.count + 1, at: now() });
            all.push(now());
            if (all.length > total * 50) all = all.slice(-total * 50);
        },
        passed(ip) { by.delete(callerKey(ip)); }
    };
}

/** What each sign-in has open (terminal sockets, streams), closed when it ends. */
function createOpenBySession() {
    const open = new Map(); // session id → Set of things with destroy()
    return {
        add(id, thing) {
            if (!id || !thing) return;
            if (!open.has(id)) open.set(id, new Set());
            const set = open.get(id);
            set.add(thing);
            thing.once('close', () => { set.delete(thing); if (!set.size && open.get(id) === set) open.delete(id); });
        },
        /** Close what belongs to sign-ins not in `live` (ids), except `spare`: the answer being given. */
        keepOnly(live, spare = null) {
            const ids = new Set(live);
            let n = 0;
            for (const [id, set] of [...open]) if (!ids.has(id)) for (const x of [...set]) if (x !== spare) { n++; try { x.destroy(); } catch (e) { /* gone */ } }
            return n;
        }
    };
}

module.exports = { inlineJson, fromAnotherSite, callerKey, createLoginLimiter, createOpenBySession };
