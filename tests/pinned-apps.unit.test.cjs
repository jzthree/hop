'use strict';
// lib/pinned-apps.js: which servers shown with hop port are in the sidebar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanLabel, defaultLabel, findPort, pinnedApps } = require('../lib/pinned-apps');

const store = () => ({
  s_term: { type: 'terminal', displayName: 'plotter' },
  s_p1: { type: 'port', port: 8080, displayName: 's_term-team-wiki', attachedTo: 's_term', pin: { label: 'Wiki', at: 200 } },
  s_p2: { type: 'port', port: 8000, displayName: 'dash', pin: { label: 'Dashboard', at: 100 } },
  s_p3: { type: 'port', port: 5173, displayName: 's_term-preview', attachedTo: 's_term' },
  s_p4: { type: 'port', port: 8000, displayName: 'other-dash' }
});

test('the pinned apps, in the order they were pinned, each where the proxy serves it', () => {
  assert.deepEqual(pinnedApps(store()), [
    { name: 's_p2', label: 'Dashboard', port: 8000, target: '/s/dash/' },
    { name: 's_p1', label: 'Wiki', port: 8080, target: '/s/s_term-team-wiki/' }
  ]);
  assert.deepEqual(pinnedApps({}), []);
  assert.deepEqual(pinnedApps({ t: { type: 'terminal', pin: { label: 'x' } }, p: { type: 'port', port: 1, pin: { label: '  ' } } }), [], 'only a port, only with a label');
});

test('a label is one short line', () => {
  assert.equal(cleanLabel('  Lab\n wiki  '), 'Lab wiki');
  assert.equal(cleanLabel('x'.repeat(40)).length, 24);
  assert.equal(cleanLabel('', 'App'), 'App');
  assert.equal(cleanLabel(null), null);
  assert.equal(defaultLabel('s_p1', store().s_p1), 'team-wiki', 'without the session it was shown from');
  assert.equal(defaultLabel('s_p2', store().s_p2), 'dash');
});

test('a server is named by its name, the name it is shown under, its short name, or its port', () => {
  const s = store();
  assert.deepEqual(findPort(s, 's_p1'), { name: 's_p1' });
  assert.deepEqual(findPort(s, 's_term-team-wiki'), { name: 's_p1' });
  assert.deepEqual(findPort(s, 'Team-Wiki'), { name: 's_p1' });
  assert.deepEqual(findPort(s, '8080'), { name: 's_p1' });
  assert.match(findPort(s, '8000').error, /More than one server/);
  assert.match(findPort(s, 'nothing').error, /hop port <port>/);
  assert.match(findPort(s, 'plotter').error, /No server/, 'a terminal session is not a server');
  assert.match(findPort(s, '').error, /Which server/);
});
