'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vt = require('../lib/view-threads.js');

let n = 0;
const newId = () => `x${++n}`;
const reply = (store, over = {}, at = 1000) => {
    const text = over.text || 'why the dip at 3?';
    return vt.addReply(store, { id: newId(), session: 's_a', name: 'plot.png', to: 's_a', message: `cb_${n}`, text, sent: vt.messageFor({ title: 'ROC curve', name: 'plot.png', text }), ...over }, at);
};

test('the message says which view, on one line, whatever the title holds', () => {
    assert.equal(vt.messageFor({ title: 'ROC "best"\ncurve', name: 'plot.png', text: ' why?\n ' }), '[Reply on view "ROC best curve" (plot.png)]: why?');
    assert.equal(vt.messageFor({ title: '', name: 'plot.png', text: 'why?' }), '[Reply on view "plot.png" (plot.png)]: why?');
});

test('the turn a reply started puts its last words under it, once', () => {
    const s = vt.emptyStore();
    const r = reply(s);
    assert.deepEqual(vt.answer(s, { session: 's_a', prompts: ['something else'], text: 'no', at: 2000, newId }), []);
    assert.deepEqual(vt.answer(s, { session: 's_b', prompts: [r.sent], text: 'no', at: 2000, newId }), []);
    // Empty or whitespace-only replies never settle a waiting question.
    assert.deepEqual(vt.answer(s, { session: 's_a', prompts: [r.sent], text: '   ', at: 1500, newId }), []);
    assert.equal(r.answered, undefined);
    // Claude wraps what was pasted, and rewraps its lines.
    const wrapped = `<pasted_content id="ab">\n${r.sent.replace('why ', 'why\n')}\n</pasted_content id="ab">`;
    assert.equal(vt.answer(s, { session: 's_a', prompts: [wrapped], text: 'Batch 3 was small.', agent: 'claude', at: 2000, newId }).length, 1);
    assert.deepEqual(vt.answer(s, { session: 's_a', prompts: [wrapped], text: 'again', at: 3000, newId }), []);
    const t = vt.thread(s, 's_a', 'plot.png');
    assert.deepEqual(t.map((x) => [x.role, x.text, x.status, x.unread]), [['user', 'why the dip at 3?', 'answered', undefined], ['agent', 'Batch 3 was small.', undefined, true]]);
    assert.deepEqual(vt.summary(s, 2000), { 's_a/plot.png': { n: 2, unread: 1, waiting: 0 } });
    assert.equal(vt.markRead(s, 's_a', 'plot.png', 4000), 1);
    assert.equal(vt.markRead(s, 's_a', 'plot.png', 4000), 0);
    assert.equal(vt.summary(s, 4000)['s_a/plot.png'].unread, 0);
});

test('two replies in one turn: one answer on their view, one each on two views', () => {
    const s = vt.emptyStore();
    const a = reply(s), b = reply(s, { text: 'and at 5?' }), c = reply(s, { name: 'b.html', text: 'shorter please', sent: vt.messageFor({ title: '', name: 'b.html', text: 'shorter please' }) });
    assert.equal(vt.answer(s, { session: 's_a', prompts: [`${a.sent}\n\n${b.sent}`, c.sent], text: 'Done.', at: 2000, newId }).length, 2);
    assert.equal(vt.thread(s, 's_a', 'plot.png').length, 3);
    assert.equal(vt.thread(s, 's_a', 'b.html').length, 2);
});

test('its message queued, sent, failed; one gone from the records was sent', () => {
    const s = vt.emptyStore();
    const r = reply(s);
    assert.equal(vt.syncStatus(s, [{ id: r.message, status: 'pending' }], 2000), false);
    assert.equal(vt.syncStatus(s, [{ id: r.message, status: 'delivered' }], 2000), true);
    assert.equal(r.status, 'sent');
    assert.equal(vt.syncStatus(s, [], 2000), false);
    vt.syncStatus(s, [{ id: r.message, status: 'failed' }], 2000);
    assert.equal(r.status, 'failed');
    assert.equal(vt.summary(s, 2000)['s_a/plot.png'].waiting, 0);
    // Tried again and delivered.
    assert.equal(vt.syncStatus(s, [{ id: r.message, status: 'delivered' }], 2000), true);
    assert.equal(vt.summary(s, 2000)['s_a/plot.png'].waiting, 1);
});

test('a damaged file keeps what it can; the oldest go first past the limit', () => {
    assert.deepEqual(vt.normalizeStore(null).items, []);
    const kept = vt.normalizeStore({ items: [null, { id: 'b', session: 's', name: 'f', role: 'agent', at: 2, text: '' }, { id: 'a', session: 's', name: 'f', role: 'user', at: 1, text: 'q' }, { id: 'c', role: 'user', at: 1 }] });
    assert.deepEqual(kept.items.map((x) => x.id), ['a', 'b']);
    const s = vt.emptyStore();
    for (let i = 0; i < vt.KEEP_MAX + 5; i++) reply(s, {}, i);
    assert.equal(s.items.length, vt.KEEP_MAX);
    assert.equal(s.items[0].at, 5);
});
