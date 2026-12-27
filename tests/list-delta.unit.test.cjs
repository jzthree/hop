'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createListDelta } = require('../lib/list-delta');
const { assetCacheControl } = require('../lib/send-body');

test('only what changed, and the order when that did', () => {
  const ask = createListDelta({ keyOf: (s) => s.name });
  const list = [{ name: 'a', n: 1 }, { name: 'b', n: 1 }];
  const first = ask(list, '0');
  assert.equal(first.since, undefined);
  assert.deepEqual(JSON.parse(first.items), list);
  const same = ask(list, first.rev);
  assert.deepEqual([same.rev, same.items, same.keys, same.since], [first.rev, '[]', undefined, first.rev]);
  list[1] = { name: 'b', n: 2 };
  const one = ask(list, first.rev);
  assert.deepEqual(JSON.parse(one.items), [{ name: 'b', n: 2 }]);
  assert.equal(one.keys, undefined);
  list.unshift({ name: 'c', n: 0 }); list.pop();
  const moved = ask(list, one.rev);
  assert.deepEqual(JSON.parse(moved.items), [{ name: 'c', n: 0 }]);
  assert.deepEqual(JSON.parse(moved.keys), ['c', 'a']);
  // One further behind gets everything since its own list.
  assert.deepEqual(JSON.parse(ask(list, first.rev).keys), ['c', 'a']);
  // Gone and back again counts as changed.
  list.push({ name: 'b', n: 2 });
  assert.deepEqual(JSON.parse(ask(list, moved.rev).items), [{ name: 'b', n: 2 }]);
  // Not a rev of this daemon's: the whole list.
  for (const have of ['ffffffff.1', 'x', undefined, `${first.rev.split('.')[0]}.999`]) assert.equal(ask(list, have).since, undefined);
});

test('only a file named by its content is kept for good', () => {
  assert.match(assetCacheControl('/assets/index-479gGGBW.js'), /immutable/);
  assert.doesNotMatch(assetCacheControl('/assets/pulse.json'), /immutable/);
  assert.doesNotMatch(assetCacheControl('/assets/hop.js'), /immutable/);
});
