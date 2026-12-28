'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vs = require('../lib/view-saved.js');
const vp = require('../lib/view-page.js');
const vt = require('../lib/view-threads.js');
const V = { session: 's_a', name: 'pick.html' };

test('controls are kept one by one, and null takes one back', () => {
    const s = vs.emptyStore();
    vs.set(s, { ...V, values: { pick: 'B', done: true, stars: 4, tags: ['x', 'y'] } }, 1000);
    vs.set(s, { ...V, values: { pick: 'C', done: null } }, 2000);
    assert.deepEqual(vs.get(s, 's_a', 'pick.html'), { values: { pick: 'C', stars: 4, tags: ['x', 'y'] }, at: 2000 });
    assert.deepEqual(vs.get(s, 's_a', 'other.html'), { values: {}, at: null });
    assert.deepEqual(vs.listFor(s, 's_a').map((x) => x.name), ['pick.html']);
    assert.deepEqual(vs.listFor(s, 's_b'), []);
    assert.deepEqual(vs.get(vs.normalizeStore(JSON.parse(JSON.stringify(s))), 's_a', 'pick.html').values.pick, 'C');
});

test('what cannot be kept changes nothing', () => {
    const s = vs.emptyStore();
    vs.set(s, { ...V, values: { a: '1' } }, 1000);
    for (const values of [null, [], {}, { a: { b: 1 } }, { a: 'ok', '': 'x' }, { [`k${'x'.repeat(200)}`]: 1 }, { a: NaN }, Object.fromEntries(Array.from({ length: vs.KEYS_MAX + 1 }, (_, i) => [`k${i}`, 1]))]) {
        assert.ok(vs.set(s, { ...V, values }).error, JSON.stringify(values)?.slice(0, 60));
    }
    assert.deepEqual(vs.get(s, 's_a', 'pick.html').values, { a: '1' });
    vs.set(s, { ...V, values: JSON.parse('{"__proto__":"x"}') });
    assert.equal(({}).x, undefined);
    assert.equal(Object.keys(vs.get(s, 's_a', 'pick.html').values).length, 2);
});

test('the script goes to a page being opened, named safely; a program gets the file', () => {
    assert.equal(vp.wantsPage({ 'sec-fetch-dest': 'document' }), true);
    assert.equal(vp.wantsPage({ 'sec-fetch-dest': 'iframe' }), true);
    assert.equal(vp.wantsPage({ 'x-hop-page': '1' }), true);
    for (const h of [{}, { 'sec-fetch-dest': 'empty' }, { 'sec-fetch-dest': 'image' }]) assert.equal(vp.wantsPage(h), false);
    const t = vp.tail({ session: 's_a', name: 'a"><img src=x>.html', to: 'plots & co' });
    assert.ok(!t.includes('<img'));
    assert.match(t, /data-hop-view-to="plots &amp; co"/);
});

test('an image or PDF opened by its link gets a page, but not on a phone, nor inside a frame', () => {
    const doc = { 'sec-fetch-dest': 'document', 'user-agent': 'Mozilla/5.0 (Macintosh)' };
    assert.equal(vp.wantsShell(doc, '.pdf'), true);
    assert.equal(vp.wantsShell(doc, '.html'), false);
    assert.equal(vp.wantsShell({ ...doc, 'user-agent': 'Mozilla/5.0 (iPhone)' }, '.pdf'), false);
    assert.equal(vp.wantsShell({ ...doc, 'sec-fetch-dest': 'iframe' }, '.pdf'), false);
    const html = vp.shell({ title: '<b>ROC</b>', url: '/view/s/roc.png/inline', ext: '.png', tail: vp.tail({ session: 's', name: 'roc.png' }) });
    assert.match(html, /&lt;b&gt;ROC/);
    assert.match(html, /<img src="\/view\/s\/roc\.png\/inline\?raw=1"/);
});

test('a reply says where to read what was set on the page', () => {
    assert.equal(vt.messageFor({ title: 'Pick', name: 'pick.html', text: 'go', set: 2 }), '[Reply on view "Pick" (pick.html)]: go\n[They also set 2 controls on it: hop view --saved pick.html]');
});
