'use strict';
// Header scrubbing for local web servers proxied through `hop port` (/s/<port>/).
// Keeps hop's own authentication cookie, Bearer tokens, and internal actor headers
// away from the proxied app, and blocks the app from setting hop's auth cookie or
// registering a root-scoped Service Worker over hop's origin.

const HOP_ONLY_REQ = new Set(['x-hop-actor', 'x-hop-via', 'x-hop-client']);

function stripCookieByName(cookieHeader, dropName) {
    if (typeof cookieHeader !== 'string' || !cookieHeader.trim() || !dropName) return cookieHeader;
    const target = String(dropName).toLowerCase();
    const kept = [];
    for (const part of cookieHeader.split(';')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        const name = (eq >= 0 ? trimmed.slice(0, eq) : trimmed).trim().toLowerCase();
        if (name === target) continue;
        kept.push(trimmed);
    }
    return kept.length ? kept.join('; ') : null;
}

/** Remove hop's auth credentials and internal headers before forwarding to a local port app. */
function scrubPortRequestHeaders(headers, { cookieName = 'tunnel_session', sessionSecret = null } = {}) {
    const out = {};
    for (const [k, v] of Object.entries(headers || {})) {
        const key = k.toLowerCase();
        if (HOP_ONLY_REQ.has(key)) continue;
        if (key === 'cookie') {
            const cleaned = stripCookieByName(String(v || ''), cookieName);
            if (cleaned) out[k] = cleaned;
            continue;
        }
        if (key === 'authorization' && typeof v === 'string') {
            if (/^Bearer\s+hs_/i.test(v)) continue;
            if (sessionSecret && v === `Bearer ${sessionSecret}`) continue;
        }
        out[k] = v;
    }
    return out;
}

function setCookieMatches(headerValue, cookieName) {
    const s = String(headerValue || '').trim();
    const eq = s.indexOf('=');
    if (eq <= 0) return false;
    return s.slice(0, eq).trim().toLowerCase() === String(cookieName || '').toLowerCase();
}

/** Strip headers that let a proxied local app overwrite hop's session cookie or register a root SW. */
function scrubPortResponseHeaders(headers, { cookieName = 'tunnel_session' } = {}) {
    const out = {};
    for (const [k, v] of Object.entries(headers || {})) {
        const key = k.toLowerCase();
        if (key === 'service-worker-allowed') continue;
        if (key === 'set-cookie') {
            const list = Array.isArray(v) ? v : (v == null ? [] : [String(v)]);
            const kept = list.filter((item) => !setCookieMatches(item, cookieName));
            if (kept.length) out[k] = Array.isArray(v) ? kept : kept[0];
            continue;
        }
        out[k] = v;
    }
    return out;
}

module.exports = { scrubPortRequestHeaders, scrubPortResponseHeaders, stripCookieByName };
