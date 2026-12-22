'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const delivery = require('../lib/agy-delivery');

test('Antigravity acknowledges only the exact user input after this paste started in this conversation', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rec = { sessionId: 'test-thread', transcriptPath: path.join(dir, 'steps.jsonl') };
  const text = '[hop message from session "a"] “wrapped”\n>0.40';
  const step = { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE',
    content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>\n<ADDITIONAL_METADATA>test</ADDITIONAL_METADATA>' };
  const write = extra => fs.appendFileSync(rec.transcriptPath,
    JSON.stringify({ ...step, created_at: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString(), ...extra }) + '\n');
  write();
  const attempt = JSON.parse(JSON.stringify(delivery.start(rec, dir)));
  const seen = () => delivery.received(attempt, rec, dir, text);
  assert.equal(seen(), false, 'an earlier identical send is not this one');
  write({ type: 'PLANNER_RESPONSE' });
  write({ source: 'MODEL' });
  write({ status: 'ERROR' });
  write({ created_at: new Date(attempt.at - 60000).toISOString() });
  write({ content: step.content.replace('“wrapped”', 'clipped') });
  write({ content: step.content.replace('session "a"', 'session "b"') });
  write({ content: step.content.replace('>0.40', '>0.40 plus a draft') });
  fs.appendFileSync(rec.transcriptPath, '{"type":"USER_INPUT"\n');
  assert.equal(seen(), false);
  write();
  assert.equal(seen(), true);
  assert.equal(delivery.received(attempt, { ...rec, sessionId: 'different-thread' }, dir, text), false);
  assert.equal(delivery.received(delivery.start(rec, dir), rec, dir, text), false, 'a new request gets a new boundary');
});
