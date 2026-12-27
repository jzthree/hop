'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { storeJson } = require('../lib/store-json');

test('reads back the same, and no change to an item is missed', () => {
  const store = { v: 2, items: [{ id: 'a', message: 'x"\n\u2028', trigger: { kind: 'at', at: 5 }, gone: undefined }, { id: 'b', n: NaN }, null, 7] };
  const same = () => assert.deepEqual(JSON.parse(storeJson(store, 'items')), JSON.parse(JSON.stringify(store)));
  same(); same();
  store.items[0].trigger.at = 6; same();
  store.items[0].status = 'sent'; same();
  delete store.items[0].message; same();
  store.items[0].trigger = null; same();
  store.items.push({ id: 'c' }); same();
  store.items.shift(); same();
  assert.deepEqual(JSON.parse(storeJson({ items: [] }, 'items')), { items: [] });
  assert.deepEqual(JSON.parse(storeJson({ a: 1 }, 'items')), { a: 1, items: [] });
});
