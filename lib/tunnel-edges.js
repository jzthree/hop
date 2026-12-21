'use strict';
/**
 * Cloudflare's tunnel servers, remembered for networks whose DNS hides them.
 *
 * A fresh cloudflared finds the servers it connects to through DNS
 * (_v2-origintunneld._tcp.argotunnel.com). Some networks — a hospital's, for
 * one — answer those names with nothing or not at all, while the servers
 * themselves stay reachable: a cloudflared that was already running keeps
 * reconnecting to the addresses it has, and one restarted there never gets
 * any. So every server a tunnel registers with is kept here, and a restart on
 * a network where that DNS lookup fails passes them to cloudflared directly
 * (`--edge ip:7844`).
 */
const fs = require('fs');
const dns = require('dns');

const EDGE_PORT = 7844;
const KEEP = 8;
const SRV_NAME = '_v2-origintunneld._tcp.argotunnel.com';

/** The server address in a cloudflared "Registered tunnel connection" line, or null. */
function registeredEdge(line) {
    const m = /Registered tunnel connection\b.*?\bip=(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(String(line || ''));
    return m ? m[1] : null;
}

function loadEdges(file) {
    try {
        const d = JSON.parse(fs.readFileSync(file, 'utf8'));
        return Array.isArray(d.ips) ? d.ips.filter((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)).slice(0, KEEP) : [];
    } catch { return []; }
}

/** Newest first, no repeats, at most KEEP. Returns the list written. */
function rememberEdge(file, ip, write) {
    if (!ip) return loadEdges(file);
    const ips = [ip, ...loadEdges(file).filter((x) => x !== ip)].slice(0, KEEP);
    (write || ((f, s) => fs.writeFileSync(f, s, { mode: 0o600 })))(file, JSON.stringify({ ips, at: Date.now() }));
    return ips;
}

function edgeArgs(ips) {
    const out = [];
    for (const ip of ips || []) out.push('--edge', `${ip}:${EDGE_PORT}`);
    return out;
}

/** Whether this network's DNS finds Cloudflare's tunnel servers (resolves false on failure or after timeoutMs). */
function tunnelDnsWorks(timeoutMs = 4000, resolveSrv = (n) => dns.promises.resolveSrv(n)) {
    return new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), timeoutMs);
        Promise.resolve().then(() => resolveSrv(SRV_NAME))
            .then((r) => { clearTimeout(t); resolve(Array.isArray(r) && r.length > 0); },
                () => { clearTimeout(t); resolve(false); });
    });
}

module.exports = { registeredEdge, loadEdges, rememberEdge, edgeArgs, tunnelDnsWorks, EDGE_PORT, KEEP };
