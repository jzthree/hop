'use strict';
// storeJson(store, key) — JSON of { …, [key]: [items] }, quickly, for a store
// that is saved often and whose items rarely change.
//
// The check-back queue keeps a day of delivered messages: 7,650 of them,
// 12 MB, on 2026-12-26. Stringifying it whole held hop's event loop (every
// keystroke) 130 ms per save, several times a minute. An item's text is kept
// with the values it was made from and made again when any of them differs;
// objects inside an item are compared by their own text, so a change deep in
// one is never missed.
const kept = new WeakMap(); // item -> { keys, values, text }

function itemJson(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.toJSON === 'function') return JSON.stringify(item) ?? 'null';
    const keys = Object.keys(item);
    const values = keys.map((k) => { const v = item[k]; return v && typeof v === 'object' ? JSON.stringify(v) : v; });
    const was = kept.get(item);
    if (was && was.keys.length === keys.length && keys.every((k, i) => k === was.keys[i] && Object.is(values[i], was.values[i]))) return was.text;
    const text = JSON.stringify(item);
    kept.set(item, { keys, values, text });
    return text;
}

function storeJson(store, key) {
    const { [key]: items, ...rest } = store;
    const head = JSON.stringify(rest);
    return `${head === '{}' ? '{' : `${head.slice(0, -1)},`}${JSON.stringify(key)}:[\n${(items || []).map(itemJson).join(',\n')}\n]}`;
}

module.exports = { storeJson };
