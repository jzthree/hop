'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { answer, createReader, mask, maskScreen, pulseFor, calendarFor, CHUNK } = require('../lib/partner-view');

const KEY = 'sk-' + 'abcd1234'.repeat(4);
function hop(over = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pview-'));
    const file = path.join(dir, 'plot.html');
    fs.writeFileSync(file, '<h1>plot</h1>');
    const t = { open: true, out: '', cols: 80, file, dir, asked: [] };
    const src = {
        find: (p, n) => (t.open && p === 'ada' && n === 'orbit' ? 's_1' : null),
        screen: async () => ({ data: `\x1bchello ${KEY}`, offset: 10, cols: t.cols, rows: 24 }),
        output: async (s, since) => ({ data: t.out.slice(Math.max(0, since - 10)), offset: 10 + t.out.length, reset: false, cols: t.cols, rows: 24 }),
        chat: async () => ({ transcriptFound: true, totalItems: 3, turnStart: 'agent', items: [
            { id: 'a', kind: 'user', at: 1, text: `use ${KEY}`, origin: 'you' },
            { id: 'b', kind: 'tool', at: 2, name: 'Bash', label: 'Run env', status: 'done', input: { password: 'hunter2hunter2', command: 'env' }, output: `API_KEY=${KEY}` },
            { id: 'c', kind: 'assistant', at: 3, markdown: 'done', views: [{ session: 's_1', name: 'plot.html', href: '/view/s_1/plot.html' }, { session: 's_2', name: 'private.html', href: 'x' }] }] }),
        views: async () => [{ name: 'plot.html', title: 'Plot', mtime: 5, bytes: 13, file }],
        calendar: async () => [], pulse: async () => [], ...over
    };
    const reader = createReader({ dir: path.join(dir, 'kept'), call: async (p, body) => { t.asked.push(body); return JSON.parse(JSON.stringify(await answer(src, 'ada', JSON.parse(JSON.stringify(body))))); } });
    return { t, src, reader };
}

test('nothing is seen of a session that was not opened, and a taken-back one closes at once', async () => {
    const { t, reader } = hop();
    for (const what of ['screen', 'chat', 'views', 'calendar', 'pulse']) await assert.rejects(reader.read('ada', 'other', what), /not open for you/);
    await assert.rejects(reader.page('ada', 'other', 'plot.html'), /not open for you/);
    const f = await reader.page('ada', 'orbit', 'plot.html');
    const watching = reader.read('ada', 'orbit', 'screen', { since: 10, cols: 80, rows: 24 });
    t.open = false;
    await assert.rejects(watching, /not open for you/);
    await assert.rejects(reader.page('ada', 'orbit', 'plot.html'), /not open for you/);
    assert.equal(fs.existsSync(f), false, 'and the page kept from before is gone');
});

test('the terminal: whole first, then what is printed as it comes, whole again when its size changes', async () => {
    const { t, reader } = hop();
    const a = await reader.read('ada', 'orbit', 'screen');
    assert.equal(a.reset, true); assert.equal(a.offset, 10); assert.ok(!a.data.includes(KEY));
    assert.equal(a.data.length, `\x1bchello ${KEY}`.length, 'every character keeps its place');
    const next = reader.read('ada', 'orbit', 'screen', { since: 10, cols: 80, rows: 24 });
    setTimeout(() => { t.out = 'more'; }, 50);
    assert.deepEqual(await next, { reset: false, data: 'more', offset: 14, cols: 80, rows: 24 });
    t.cols = 120;
    assert.equal((await reader.read('ada', 'orbit', 'screen', { since: 14, cols: 80, rows: 24 })).reset, true);
});

test('the conversation comes as here, with keys hidden and only its own pages linked', async () => {
    const { reader } = hop();
    const d = await reader.read('ada', 'orbit', 'chat', { limit: 100 });
    assert.equal(d.turnStart, 'agent');
    const text = JSON.stringify(d);
    assert.ok(!text.includes(KEY)); assert.ok(!text.includes('hunter2')); assert.ok(!text.includes('private.html'));
    assert.deepEqual(d.items.map((x) => x.kind), ['user', 'tool', 'assistant']);
    assert.deepEqual(d.items[2].views, [{ session: 'ada/orbit', name: 'plot.html', href: '' }]);
    assert.equal((await reader.read('ada', 'orbit', 'chat', { limit: 100, rev: d.rev })).unchanged, true);
});

test('pages: only published ones, whole, in parts; asked for each time but sent once', async () => {
    const { t, reader } = hop();
    for (const bad of ['../plot.html', '/etc/hosts', '.meta.json', 'gone.html']) await assert.rejects(reader.page('ada', 'orbit', bad), /no longer published/);
    const big = Buffer.alloc(CHUNK * 2 + 7, 'ab');
    fs.writeFileSync(t.file, big);
    const f = await reader.page('ada', 'orbit', 'plot.html');
    assert.ok(fs.readFileSync(f).equals(big)); assert.ok(f.startsWith(path.join(t.dir, 'kept', 'ada')));
    t.asked.length = 0;
    assert.equal(await reader.page('ada', 'orbit', 'plot.html'), f); assert.equal(t.asked.length, 1);
    fs.writeFileSync(t.file, 'new');
    await reader.page('ada', 'orbit', 'plot.html'); assert.equal(fs.readFileSync(f, 'utf8'), 'new');
    reader.forget('ada'); assert.equal(fs.existsSync(f), false);
});

test('keys, tokens and passwords are hidden; ordinary words are not', () => {
    for (const s of [KEY, 'ghp_' + 'a1'.repeat(18), 'AKIA' + 'ABCD1234EFGH5678', 'password: correcthorse', 'API_KEY=abc123def456', 'Authorization: Bearer abc123def456ghi', '"token": "abc123def456"'])
        assert.match(mask(s), /\[hidden\]/, s);
    for (const s of ['the token count is important', 'password required', 'secret: ingredients', 'risk-adjusted results-are-in', 'tokens: 1,234 and 5,678']) assert.equal(mask(s), s);
    const red = maskScreen(`\x1b[31m${KEY}\x1b[0m`);
    assert.ok(!red.includes(KEY)); assert.ok(red.startsWith('\x1b[31m') && red.endsWith('\x1b[0m'));
    const pem = '-----BEGIN PRIVATE KEY-----\r\n\x1b[31m' + 'Ab1+'.repeat(16) + '\x1b[0m\r\n-----END PRIVATE KEY-----';
    assert.ok(!maskScreen(pem).includes('Ab1+')); assert.ok(maskScreen(pem).includes('\x1b[31m')); assert.equal(maskScreen(pem).length, pem.length);
});

test('what another hop says is cut to plain shapes', async () => {
    const reader = createReader({ dir: os.tmpdir(), call: async () => ({ status: 200, body: { items: [null, 5, { kind: 'script', id: 1 }, { kind: 'assistant', id: 'x', markdown: { a: 1 }, views: 'no' }], phase: 'odd', turnStart: 'odd' } }) });
    const d = await reader.read('ada', 'o', 'chat');
    assert.equal(d.turnStart, undefined);
    assert.deepEqual(d.items, [{ id: 'x', at: 0, kind: 'assistant', markdown: '' }]); assert.equal(d.phase, null);
    await assert.rejects(reader.read('ada', 'o', 'constructor'), /Not something/);
});

test('calendar and pulse: only this session, and not the commands it waits on', () => {
    const c = calendarFor([
        { id: '1', session: 's_1', status: 'pending', message: 'check', trigger: { kind: 'cmd', command: 'ssh box', everyMs: 60000 } },
        { id: '2', session: 's_2', status: 'pending', message: 'no', trigger: { kind: 'idle' } },
        { id: '3', session: 's_1', status: 'pending', queued: true, message: 'no', trigger: { kind: 'idle' } }], 's_1');
    assert.equal(c.length, 1); assert.ok(!JSON.stringify(c).includes('ssh'));
    const p = pulseFor({ pulses: [{ date: 'd', sections: [{ id: 'o1', title: 'A', body: 'a' }, { id: 'o2', title: 'B', body: 'b' }, { title: 'intro', body: 'all' }], actions: [{ id: 'o1', target_internal_name: 's_1' }, { id: 'o2', target_internal_name: 's_2' }] }] }, 's_1');
    assert.deepEqual(p, [{ date: 'd', title: 'A', body: 'a' }]);
});

test('sharing does not open a session to view, and unsharing closes it', () => {
    const { createPartners } = require('../lib/partners');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pview-'));
    fs.writeFileSync(path.join(home, 'partners.json'), JSON.stringify({ partners: { ada: { name: 'ada', url: 'https://a.example', keys: {} } } }));
    const p = createPartners({ home });
    assert.equal(p.setView(['s_1'], 'ada', true), 0, 'not shared: nothing to view');
    p.share('s_1', 'ada', true); assert.equal(p.sharedFor('ada')[0].view, false);
    assert.equal(p.setView(['s_1', 's_9'], 'ada', true), 1);
    p.share('s_1', 'ada', true, 'again'); assert.equal(p.sharedFor('ada')[0].view, true);
    p.share('s_1', 'ada', false); p.share('s_1', 'ada', true); assert.equal(p.sharedFor('ada')[0].view, false);
});

test('a key stays hidden wherever the asker says it has read to, and when it comes in pieces', async () => {
    const { t, reader } = hop();
    t.out = `token ${KEY}\r\n`;
    const end = 10 + t.out.length;
    for (let since = 10; since < end; since++) {
        const d = await reader.read('ada', 'orbit', 'screen', { since, cols: 80, rows: 24 });
        assert.ok(!/abcd1234/.test(d.data), `from ${since}`);
        assert.equal(d.data.length, end - since, 'only what is new');
    }
});

test('hiding keys takes time in step with the text, not with its square', () => {
    const at = Date.now();
    mask('secret='.repeat(60_000)); maskScreen('token:'.repeat(60_000));
    assert.ok(Date.now() - at < 2000, `${Date.now() - at} ms`);
});

test('more names and shapes of secrets are hidden', () => {
    for (const s of ['SECRET_KEY=q1w2e3r4t5', 'PRIVATE_KEY: q1w2e3r4t5', 'Cookie: id=q1w2e3r4t5', 'tool --password q1w2e3r4t5', 'postgres://orbit:q1w2e3r4t5@db.example/x', 'ASIA' + 'Q1W2E3R4T5Q1W2E3', 'xapp-1-' + 'q1w2e3r4t5q1w2e3r4t5']) {
        assert.ok(!/q1w2e3r4t5/i.test(mask(s)), s);
        assert.ok(!/q1w2e3r4t5/i.test(maskScreen(s)), s);
    }
    for (const s of ['https://orbit.example:8443/a@b', 'the secret key to good plots', 'mail ada@orbit.example: hello']) assert.equal(mask(s), s);
});

test('a page sent a few bytes at a time is not asked for without end', async () => {
    let n = 0;
    const reader = createReader({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'pview-')), call: async () => {
        if (++n > 50) throw new Error('still asking');
        return { status: 200, body: { ok: true, stamp: '1', size: 40_000_000, from: 0, data: 'QQ==' } };
    } });
    await assert.rejects(reader.page('ada', 'orbit', 'a.html'), /something else than the page/);
    assert.equal(n, 1);
});

test("what fits the watcher's window reaches the session it may view, and no other", async () => {
    const sat = [];
    const { reader } = hop({ sit: async (...a) => { sat.push(a); } });
    await reader.read('ada', 'orbit', 'screen', { fit: { cols: 120, rows: 40, open: true } });
    await reader.read('ada', 'orbit', 'screen');
    await assert.rejects(reader.read('ada', 'other', 'screen', { fit: { cols: 120, rows: 40 } }), /not open for you/);
    assert.deepEqual(sat, [['ada', 's_1', { cols: 120, rows: 40, open: true }]]);
});

test('the terminal: its history as far back as asked, within what is kept, and never at the cost of the screen', async () => {
    const depths = [];
    const { reader } = hop({ screen: async (s, lines) => { depths.push(lines); return { data: '\x1bc' + 'x'.repeat(lines > 500 ? 5 * 1024 * 1024 : 8), offset: 10, cols: 80, rows: 24 }; } });
    await reader.read('ada', 'orbit', 'screen');
    assert.deepEqual(depths, [undefined], 'unasked, it is as it was');
    await reader.read('ada', 'orbit', 'screen', { lines: 300 });
    await reader.read('ada', 'orbit', 'screen', { lines: -4 });
    await reader.read('ada', 'orbit', 'screen', { lines: 'all of it' });
    assert.deepEqual(depths.slice(1), [300, 0, undefined]);
    depths.length = 0;
    const big = await reader.read('ada', 'orbit', 'screen', { lines: 1e9 });
    assert.deepEqual(depths, [1000, undefined], 'no more than is kept, and too much to read is asked again without it');
    assert.equal(big.data.length, 10);
    depths.length = 0;
    assert.equal((await reader.read('ada', 'orbit', 'screen', { since: 3, cols: 100, rows: 24, lines: 300 })).reset, true);
    assert.deepEqual(depths, [300], 'a whole screen sent later carries it too');
});
