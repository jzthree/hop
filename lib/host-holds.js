'use strict';
// Check-back commands that ask a remote host wait while that host is on hold.
// ~/.hop2/host-holds.json names, for each ssh host, a file that is there
// while the host must be left alone:
//   { "cluster": { "file": "~/ops/cluster-stalled", "atOnce": 1 } }
// While it exists no such command starts; the check-back stays pending as it
// was. At all times at most `atOnce` (1) of them run together, so when the
// hold ends they go one after another.
//
// Only a command that CANNOT succeed without that host's answer is held
// (`onlyHost`): one that also has a deadline, another host, an alternative
// (`||`, `;`, `!`) or a script of its own runs as always.

const fs = require('fs');
const os = require('os');
const path = require('path');

const FILTERS = new Set(['test', '[', 'grep', 'egrep', 'awk', 'head', 'tail', 'cut', 'tr', 'wc']);
const SSH_WITH_VALUE = /^-[^\s]*[BbcDEeFIiJLlmOopQRSWw]$/;

/** The one ssh host whose answer this command cannot succeed without, or null. */
function onlyHost(command) {
    let s = String(command || '').replace(/\\\n/g, ' ').trim();
    let local = false; // something run on this machine inside quotes
    s = s.replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, (q) => {
        if (q[0] === '"' && /`|\$\(/.test(q.replace(/\\[\s\S]/g, ''))) local = true;
        return ' Q ';
    });
    if (local) return null;
    s = s.replace(/\d*>>?\s*(?:&\d|[^\s|&;]+)/g, ' ').replace(/\d*<\s*\/dev\/null/g, ' ');
    if (/\|\||[;`\n()<>\\]|\$\(/.test(s)) return null;
    let host = null;
    for (const part of s.split(/&&|\|/)) {
        const words = part.trim().split(/\s+/);
        if (/&/.test(part)) return null;
        if (!/^(?:\/usr\/bin\/)?ssh$/.test(words[0])) {
            if (!FILTERS.has(words[0])) return null;
            // "not there" would turn a silent host into a success.
            if (/^e?grep$/.test(words[0]) && words.some((w) => /^-[a-zA-Z]*[vLc]/.test(w) || w.startsWith('--'))) return null;
            continue;
        }
        let i = 1;
        while (i < words.length && words[i].startsWith('-')) i += SSH_WITH_VALUE.test(words[i]) ? 2 : 1;
        const h = (words[i] || '').replace(/^[^@]*@/, '');
        if (!/^[\w.-]+$/.test(h) || h === 'Q' || (host && host !== h)) return null;
        host = h;
    }
    return host;
}

function createHostHolds({ file, home = os.homedir() }) {
    const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return {}; } };
    /** { key, max, held } for a command that waits on a host named in the file; else null. */
    return function lane(command) {
        const all = read();
        if (!Object.keys(all).length) return null;
        const host = onlyHost(command);
        const rule = host && Object.hasOwn(all, host) ? all[host] : null;
        if (!rule || typeof rule.file !== 'string' || !rule.file) return null;
        const max = Number.isInteger(rule.atOnce) && rule.atOnce > 0 ? rule.atOnce : 1;
        return { key: host, max, held: fs.existsSync(rule.file.replace(/^~(?=\/)/, home)) };
    };
}
module.exports = { createHostHolds, onlyHost };
