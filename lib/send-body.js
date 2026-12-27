'use strict';
// A response compressed when it crosses the tunnel: the machine's upload is
// the slow part of a phone's page load. On this machine itself bytes are free
// and compressing them is not.
const zlib = require('zlib');
const MIN_BYTES = 2048;
const kept = new Map(); // key -> gzipped body, for files that do not change
let keptBytes = 0;

const wantsGzip = (req) => !!req.headers['cf-connecting-ip'] && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));

/** Write `body` with `headers`; `key` names content that never changes (file + mtime), compressed once. */
function sendBody(req, res, status, headers, body, key = null) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const plain = () => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(status, { ...headers, 'Content-Length': buf.length });
        res.end(buf);
    };
    if (buf.length < MIN_BYTES || !wantsGzip(req)) return plain();
    const send = (gz) => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': gz.length });
        res.end(gz);
    };
    if (key && kept.has(key)) return send(kept.get(key));
    zlib.gzip(buf, { level: key ? 9 : 5 }, (err, gz) => {
        if (err) return plain();
        if (key) {
            if (keptBytes > 32 << 20) { kept.clear(); keptBytes = 0; }
            if (!kept.has(key)) keptBytes += gz.length;
            kept.set(key, gz);
        }
        send(gz);
    });
}

// A bundle file named by its content is the same forever; asked again every
// hour, a phone fetched a megabyte and a half to find nothing new.
const HASHED = /-[A-Za-z0-9_-]{8}\.(?:js|mjs|css|woff2?)$/;
const assetCacheControl = (pathname) => (HASHED.test(pathname) ? 'private, max-age=31536000, immutable' : 'private, max-age=3600');
const TEXT = /javascript|json|css|svg|text\//;

module.exports = { sendBody, assetCacheControl, TEXT };
