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

test('a page with no code of its own runs only hop\'s script; one with code is walled off', () => {
    const v = { session: 's', name: 'a.html', to: 'plots', title: 'T', url: '/view/s/a.html/inline' };
    const still = vp.page('<!doctype html><p>on = 3</p>', v, { top: true });
    const nonce = /script-src 'nonce-([^']+)'/.exec(still.headers['Content-Security-Policy'])[1];
    assert.ok(still.body.startsWith('<!doctype html><p>on = 3</p>'));
    assert.ok(still.body.includes(`<script nonce="${nonce}"`));
    assert.notEqual(nonce, /nonce-([^']+)/.exec(vp.page('<p>', v).headers['Content-Security-Policy'])[1]);

    for (const code of ['<script>x</script>', '<SCRIPT src=x></SCRIPT>', '<img src=x\nonerror=x()>', '<a href="JavaScript:x()">', '<iframe src="/">', '<object data=x>', '<svg onload=x>']) {
        assert.equal(vp.isActive(code), true, code);
        const framed = vp.page(`<!doctype html>${code}`, v);
        assert.match(framed.headers['Content-Security-Policy'], /^sandbox /);
        assert.doesNotMatch(framed.headers['Content-Security-Policy'], /same-origin|top-navigation/);
        assert.ok(framed.body.startsWith('<!doctype html><script>'), 'the doctype stays first');
    }
    const top = vp.page('<!doctype html><script>steal()</script>', v, { top: true });
    assert.ok(!top.body.includes('steal()'), 'its code is not in the page around it');
    assert.match(top.body, /<iframe title="T" sandbox="allow-scripts/);
    assert.doesNotMatch(top.body, /allow-same-origin|allow-top/);
    // The phone app loads bytes: the walls are in them.
    assert.match(vp.page('<!doctype html><p>', v, { top: true, bare: true }).body, /^<!doctype html><meta http-equiv="Content-Security-Policy"/);
    const bare = vp.page('<!doctype html><script>steal("x")</script>', v, { top: true, bare: true }).body;
    assert.match(bare, /srcdoc="[^"]*steal\(&quot;x&quot;\)/);
});

test("the phone app takes bytes, whatever its build says; a browser does not", () => {
    const app = 'HopSpike/1 CFNetwork/3860.1 Darwin/25.0.0';
    for (const h of [{ 'x-hop-page': '1' }, { 'x-hop-page': '2' }, { 'user-agent': app }]) assert.equal(vp.takesBytes(h), true);
    for (const h of [{}, { 'user-agent': 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15' }]) assert.equal(vp.takesBytes(h), false);
});

test('a policy in the bytes comes before anything of the page', () => {
    const v = { session: 's', name: 'a.html', to: 's', title: 'T', url: '/u' };
    for (const html of ['<!--><p>first</p>--><!doctype html><p>x', '<!-- a note --><!doctype html><p>x', '<p>x', '\n<!DOCTYPE html PUBLIC "a">\n<p>x']) {
        const { body } = vp.page(html, v, { top: true, bare: true });
        assert.match(body, /^\s*(<!doctype[^>]*>)?<meta http-equiv="Content-Security-Policy"/i, html);
    }
    assert.match(vp.page('<!-- a note --><!doctype html><p>x', v, { bare: true }).body, /^<!doctype html>/, 'still drawn by today\'s rules');
    assert.match(vp.stillPrefix(), /script-src 'none'/);
});

test('a pressed button says so', () => {
    assert.equal(vt.messageFor({ title: 'Pick', name: 'pick.html', text: 'Run it', button: true }), '[Button pressed on view "Pick" (pick.html)]: Run it');
});
