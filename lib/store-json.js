'use strict';
// itemJson(item) — an item's JSON, made again only when the item changed; and
// storeJson(store, key) — JSON of { …, [key]: [items] } from those texts.
//
// The check-back queue keeps a day of delivered messages: 7,650 of them,
// 12 MB, on 2026-12-26. Stringifying it whole held hop's event loop (every
// keystroke) 130 ms per save, several times a minute. An item's text is kept
// with the values it was made from and made again when any of them differs;
// objects inside an item are compared by their own text, so a change deep in
// one is never missed. An unchanged item gives back the very same string.
const kept = new WeakMap(); // item -> { keys, values, text }

function itemJson(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.toJSON === 'function') return JSON.stringify(item) ?? 'null';
    const was = kept.get(item);
    if (was) {
        let i = 0, same = true;
        for (const k in item) {
            const v = item[k];
            if (k !== was.keys[i] || !Object.is(v && typeof v === 'object' ? JSON.stringify(v) : v, was.values[i])) { same = false; break; }
            i++;
        }
        if (same && i === was.keys.length) return was.text;
    }
    const keys = Object.keys(item);
    const values = keys.map((k) => { const v = item[k]; return v && typeof v === 'object' ? JSON.stringify(v) : v; });
    const text = JSON.stringify(item);
    kept.set(item, { keys, values, text });
    return text;
}

/** The file's text, from its other fields and its items' texts. */
function joinStore(rest, key, texts) {
    const head = JSON.stringify(rest);
    return `${head === '{}' ? '{' : `${head.slice(0, -1)},`}${JSON.stringify(key)}:[\n${texts.join(',\n')}\n]}`;
}

function storeJson(store, key) {
    const { [key]: items, ...rest } = store;
    return joinStore(rest, key, (items || []).map(itemJson));
}

module.exports = { storeJson, itemJson, joinStore };
