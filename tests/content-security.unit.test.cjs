'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { markdownToHtml } = require('../lib/markdown-html');
const vp = require('../lib/view-page');
const nb = require('../lib/notebook-view');
const nr = require('../lib/nebula-relay');
const sf = require('../lib/session-files');
const vs = require('../lib/view-shares');
const pp = require('../lib/port-proxy');

test('markdown links reject control characters, whitespace-split schemes, and protocol-relative URLs', () => {
    for (const md of [
        '[a](\x01javascript:void(0))',
        '[a](<java\tscript:void(0)>)',
        '[a](<java\nscript:void(0)>)',
        '[a](//other.example/path)',
        '![i](\x01javascript:void(0))',
        '![i](//other.example/a.png)',
        '![i](data:image/svg+xml;base64,PHN2Zy8+)'
    ]) {
        const html = markdownToHtml(md);
        assert.doesNotMatch(html, /href=/, `unexpected href for ${JSON.stringify(md)}: ${html}`);
        assert.doesNotMatch(html, /src=/, `unexpected src for ${JSON.stringify(md)}: ${html}`);
    }
    assert.match(markdownToHtml('[ok](report.html)'), /<a href="report\.html">ok<\/a>/);
    assert.match(markdownToHtml('[ok](https://example.com/a)'), /<a href="https:\/\/example\.com\/a">ok<\/a>/);
    assert.match(markdownToHtml('![ok](data:image/png;base64,AA==)'), /<img alt="ok" src="data:image\/png;base64,AA==">/);
});

test('view-page walls off active markup variants and enforces strict CSP policies', () => {
    for (const html of [
        '<svg/onload=x()>',
        '<img/onerror=x()>',
        '<meta http-equiv="refresh" content="0;url=https://example.com">',
        '<base href="https://example.com/">',
        '<form action="/api/x"><button>go</button></form>'
    ]) {
        assert.equal(vp.isActive(html), true, `expected active: ${html}`);
        const res = vp.page(`<!doctype html>${html}`, { session: 's_1', name: 'p.html', url: '/view/s_1/p.html/inline' });
        assert.match(res.headers['Content-Security-Policy'], /^sandbox /);
    }
    assert.match(vp.stillPolicy('abc'), /script-src 'nonce-abc'/);
    assert.match(vp.stillPolicy('abc'), /frame-src 'none'/);
    assert.match(vp.notebookPolicy('xyz'), /script-src 'nonce-xyz'/);
    assert.match(vp.notebookPolicy('xyz'), /frame-src 'none'/);
});

test('view-page client restricts host navigation to same origin and confirms button sends', () => {
    assert.match(vp.script, /u\.origin === location\.origin && \/\^\\\/view\\\//);
    assert.match(vp.script, /confirmTop\(said\)/);
    assert.doesNotMatch(vp.script, /walled \? ask\("send", \{ text: said \}\) : post\("\/api\/views\/reply"/);
});

test('port-proxy scrubs hop credentials and sensitive response headers while preserving app headers', () => {
    const reqH = pp.scrubPortRequestHeaders({
        cookie: 'app_id=42; tunnel_session=hs_secret_val; theme=dark',
        authorization: 'Bearer hs_device_token',
        'x-hop-actor': 'user',
        'x-hop-via': 'web',
        'x-hop-client': 'mac',
        accept: 'text/html'
    }, { cookieName: 'tunnel_session', sessionSecret: 'daemon_sec' });
    assert.equal(reqH.cookie, 'app_id=42; theme=dark');
    assert.equal(reqH.authorization, undefined);
    assert.equal(reqH['x-hop-actor'], undefined);
    assert.equal(reqH['x-hop-via'], undefined);
    assert.equal(reqH['x-hop-client'], undefined);
    assert.equal(reqH.accept, 'text/html');

    const daemonAuth = pp.scrubPortRequestHeaders({ authorization: 'Bearer daemon_sec' }, { sessionSecret: 'daemon_sec' });
    assert.equal(daemonAuth.authorization, undefined);

    const appAuth = pp.scrubPortRequestHeaders({ authorization: 'Bearer app_own_jwt', cookie: 'tunnel_session=only_hop' }, { cookieName: 'tunnel_session', sessionSecret: 'daemon_sec' });
    assert.equal(appAuth.authorization, 'Bearer app_own_jwt');
    assert.equal(appAuth.cookie, undefined);

    const resH = pp.scrubPortResponseHeaders({
        'set-cookie': ['app_sid=1; Path=/', 'tunnel_session=forged; Path=/', 'TUNNEL_SESSION=forged2; Path=/'],
        'service-worker-allowed': '/',
        'content-type': 'text/html'
    }, { cookieName: 'tunnel_session' });
    assert.deepEqual(resH['set-cookie'], ['app_sid=1; Path=/']);
    assert.equal(resH['service-worker-allowed'], undefined);
    assert.equal(resH['content-type'], 'text/html');
});

test('notebook-view validates targets, gates token by configured origin, and supports script nonces', async () => {
    const html = nb.renderNotebook({ nbformat: 4, cells: [] }, 'T', 'f.ipynb', null, { nonce: 'n123' });
    assert.equal((html.match(/nonce="n123"/g) || []).length, 2);

    const missingBad = nb.renderNotebookMissing('T', 'why', 'javascript:void(0)');
    assert.doesNotMatch(missingBad, /href=/);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-nb-test-'));
    try {
        let called = 0;
        const rExt = await nb.refreshSnapshot({
            viewsDir: dir, session: 's1', artifact: 'a.nebula.html',
            target: 'https://untrusted.example/?file=%2Fa.ipynb',
            token: 'secret-tok',
            allowedOrigin: 'http://localhost:3000',
            fetchImpl: async () => { called++; return { status: 200, ok: true, json: async () => ({}) }; }
        });
        assert.equal(rExt.ok, false);
        assert.equal(called, 0, 'must not fetch unconfigured external origin');

        const rBlocked = await nb.refreshSnapshot({
            viewsDir: dir, session: 's1', artifact: 'a.nebula.html',
            target: 'http://localhost:28127/?file=%2Fa.ipynb',
            token: 'secret-tok',
            allowedOrigin: 'http://localhost:3000',
            blockedPorts: new Set([28127]),
            fetchImpl: async () => { called++; return { status: 200, ok: true, json: async () => ({}) }; }
        });
        assert.equal(rBlocked.ok, false);
        assert.equal(called, 0, 'must not fetch blocked internal hop port');

        const seenAuth = [];
        await nb.refreshSnapshot({
            viewsDir: dir, session: 's1', artifact: 'a.nebula.html',
            target: 'http://localhost:3001/?file=%2Fa.ipynb',
            token: 'secret-tok',
            allowedOrigin: 'http://localhost:3000',
            fetchImpl: async (_url, opts) => { seenAuth.push(opts.headers.Authorization || null); return { status: 404, ok: false, json: async () => ({}) }; }
        });
        assert.deepEqual(seenAuth, [null], 'must not send token to mismatched loopback origin');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('nebula-relay blocks internal hop ports and strips service-worker-allowed', () => {
    const ports = nr.allowedPorts('http://localhost:3000', ['http://127.0.0.1:28127/?file=a', 'http://localhost:4000/?file=b'], { blockedPorts: new Set([28127]) });
    assert.deepEqual([...ports].sort(), [3000, 4000]);
    const rh = nr.relayResponseHeaders({ 'service-worker-allowed': '/', 'content-type': 'application/javascript' });
    assert.equal(rh['service-worker-allowed'], undefined);
    assert.equal(rh['content-type'], 'application/javascript');
});

test('session-files and view-shares reject symlink escapes and hidden files', () => {
    const HOME = '/Users/alice';
    assert.equal(sf.allowedRealPath('/Users/alice/Code/proj/report.md', HOME, ['/Users/alice/.hop2']), true);
    assert.equal(sf.allowedRealPath('/Users/alice/.ssh/id_rsa', HOME, ['/Users/alice/.hop2']), false);
    assert.equal(sf.allowedRealPath('/Users/alice/.hop2/config.json', HOME, ['/Users/alice/.hop2']), false);
    assert.equal(sf.allowedRealPath('/etc/passwd', HOME, ['/Users/alice/.hop2']), false);
    assert.equal(sf.allowedRealPath('/private/tmp/hop-home/config.json', HOME, ['/private/tmp/hop-home']), false);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-share-test-'));
    try {
        fs.mkdirSync(path.join(dir, 's_a'));
        const secret = path.join(dir, 'outside.txt');
        fs.writeFileSync(secret, 'private');
        fs.symlinkSync(secret, path.join(dir, 's_a', 'link.md'));
        const meta = vs.setShared({}, 'link.md', true);
        fs.writeFileSync(path.join(dir, 's_a', '.meta.json'), JSON.stringify(meta));
        const idx = vs.createShareIndex({
            viewsDir: dir,
            readMeta: (s) => { try { return JSON.parse(fs.readFileSync(path.join(dir, s, '.meta.json'), 'utf8')); } catch { return {}; } }
        });
        assert.equal(idx.find(meta['link.md'].share.token), null, 'shared view must not follow symlinks');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
