'use strict';
// A list many clients poll, sent as what changed since each last asked.
//
// Every open page asked for the whole session list every five seconds: 981 KB
// with 135 sessions (2026-12-26), rebuilt and redrawn each time, though about
// twenty rows had changed. A client that says which list it has (`have`, the
// `rev` of its last answer) gets those rows alone, and the order of all of
// them when that changed. Anything unknown — an old client, another daemon's
// rev — gets the whole list, as before.
const crypto = require('crypto');

function createListDelta({ keyOf, epoch = crypto.randomBytes(4).toString('hex') }) {
    let rows = new Map(); // key -> { json, at }
    let order = '', orderAt = 0, version = 0;
    /** → { rev, since?, items: '[…]' (JSON text), keys? } */
    return function reply(list, have) {
        const next = new Map();
        const at = version + 1;
        let changed = false;
        for (const item of list) {
            const key = String(keyOf(item));
            const json = JSON.stringify(item);
            const was = rows.get(key);
            if (was && was.json === json) next.set(key, was);
            else { next.set(key, { json, at }); changed = true; }
        }
        rows = next;
        const keys = JSON.stringify([...rows.keys()]);
        if (keys !== order) { order = keys; orderAt = at; changed = true; }
        if (changed) version = at;
        const rev = `${epoch}.${version}`;
        const m = /^([0-9a-f]+)\.(\d+)$/.exec(String(have || ''));
        const since = m && m[1] === epoch && Number(m[2]) <= version && Number(m[2]) > 0 ? Number(m[2]) : null;
        const send = [...rows.values()].filter((r) => since === null || r.at > since).map((r) => r.json);
        return { rev, items: `[${send.join(',')}]`, ...(since !== null ? { since: have, ...(orderAt > since ? { keys: order } : {}) } : {}) };
    };
}

module.exports = { createListDelta };
