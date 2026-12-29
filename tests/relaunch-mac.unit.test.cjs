'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reopen } = require('../scripts/relaunch-mac');

function desktop() {
  let ms = 0;
  const app = {
    running: { pid: 42, ready: true },
    opens: 0,
    now: () => ms,
    wait: async n => { ms += n; },
    query: quit => {
      if (!quit && app.running?.pid === 42 && ms >= 1500) app.running = null;
      return app.running;
    },
    open: () => {
      assert.equal(app.running, null);
      app.opens++;
      app.running = { pid: 43, ready: true };
    }
  };
  return app;
}

test('Mac relaunch waits for the old window snapshot, retries a lost open and verifies launch', async () => {
  const d = desktop();
  d.open = () => {
    assert.ok(d.now() >= 1500);
    if (++d.opens === 2) d.running = { pid: 43, ready: false };
  };
  const wait = d.wait;
  d.wait = async n => {
    await wait(n);
    if (d.running?.pid === 43 && d.now() > 5200) d.running.ready = true;
  };
  await reopen(d);
  assert.equal(d.opens, 2);
  assert.equal(d.running.ready, true);
});

test('Mac install preserves a closed app and reopens a running app even on copy failure', async () => {
  const d = desktop();
  d.running = null;
  let installed = false;
  await reopen({ ...d, install: () => { installed = true; } });
  assert.ok(installed);
  assert.equal(d.opens, 0);
  d.running = { pid: 42, ready: true };
  await assert.rejects(reopen({ ...d, install() { throw new Error('copy failed'); } }), /copy failed/);
  assert.equal(d.opens, 1);
});

test('a stuck Mac app is never force quit or replaced underneath a running process', async () => {
  const d = desktop();
  await assert.rejects(reopen({ ...d, query: () => d.running, install: () => assert.fail() }), /still quitting/);
  assert.equal(d.opens, 0);
});

test('an open command alone cannot count as a successful relaunch', async () => {
  const d = desktop();
  await assert.rejects(reopen({ ...d, open: () => {} }), /did not finish launching/);
});

test('a signed update that starts without opening a window rolls back, verifies the old window and reports the failed update', async () => {
  const d = desktop();
  const log = [];
  let good = true;
  d.query = quit => {
    const app = d.running;
    if (quit) d.running = null;
    return app;
  };
  d.install = () => { good = false; log.push('install'); };
  d.open = () => {
    d.running = good ? { pid: 44, ready: true } : { pid: 43, ready: false };
    log.push(d.running.pid);
  };
  d.rollback = () => { good = true; log.push('rollback'); };
  await assert.rejects(reopen(d), /Restored the previous version and verified its window/);
  assert.deepEqual(log, ['install', 43, 'rollback', 44]);
  assert.equal(d.running.ready, true);
});

test('a new window that disappears immediately cannot pass verification', async () => {
  const d = desktop();
  const wait = d.wait;
  d.wait = async n => {
    await wait(n);
    if (d.running?.pid === 43) d.running = null;
  };
  await assert.rejects(reopen(d), /did not finish launching/);
  assert.ok(d.opens > 1);
});
