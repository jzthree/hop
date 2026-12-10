// One message typed into a session at a time (hop: takeDeliveryLock).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
const start = src.indexOf('const deliveringInto = new Map();');
const end = src.indexOf('\n}\n', src.indexOf('function releaseDeliveryLock(')) + 3;
const lock = new Function(`${src.slice(start, end)}; return { takeDeliveryLock, releaseDeliveryLock, DELIVERY_LOCK_STALE_MS };`)();

test('a second message into the same session waits while the first is typed', () => {
  assert.equal(lock.takeDeliveryLock('s1', 'a', 1000), true);
  assert.equal(lock.takeDeliveryLock('s1', 'b', 1082), false);
  assert.equal(lock.takeDeliveryLock('s2', 'c', 1082), true, 'another session is not held up');
  assert.equal(lock.takeDeliveryLock('s1', 'a', 1100), true, 'the same message may go on');
  lock.releaseDeliveryLock('s1', 'b');
  assert.equal(lock.takeDeliveryLock('s1', 'b', 1200), false, 'only its holder releases it');
  lock.releaseDeliveryLock('s1', 'a');
  assert.equal(lock.takeDeliveryLock('s1', 'b', 1300), true);
  lock.releaseDeliveryLock('s1', 'b'); lock.releaseDeliveryLock('s2', 'c');
});

test('a delivery that hung does not hold the session for ever', () => {
  assert.equal(lock.takeDeliveryLock('s3', 'x', 0), true);
  assert.equal(lock.takeDeliveryLock('s3', 'y', lock.DELIVERY_LOCK_STALE_MS - 1), false);
  assert.equal(lock.takeDeliveryLock('s3', 'y', lock.DELIVERY_LOCK_STALE_MS + 1), true);
});
