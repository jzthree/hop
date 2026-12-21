'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { registeredEdge, loadEdges, rememberEdge, edgeArgs, tunnelDnsWorks, KEEP } = require('../lib/tunnel-edges');

test('reads the server address from a registered-connection line', () => {
    const line = '2026-12-21T17:16:51Z INF Registered tunnel connection connIndex=0 connection=3598fac8 event=0 ip=198.41.200.43 location=ord08 protocol=http2';
    assert.strictEqual(registeredEdge(line), '198.41.200.43');
    assert.strictEqual(registeredEdge('INF Starting tunnel tunnelID=22a5'), null);
    assert.strictEqual(registeredEdge('WRN Connection terminated ip=198.41.200.43'), null);
});

test('remembers servers newest first, without repeats, at most KEEP', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'edges-')), 'edges.json');
    assert.deepStrictEqual(loadEdges(f), []);
    rememberEdge(f, '198.41.192.1');
    rememberEdge(f, '198.41.192.2');
    assert.deepStrictEqual(rememberEdge(f, '198.41.192.1'), ['198.41.192.1', '198.41.192.2']);
    for (let i = 10; i < 30; i++) rememberEdge(f, `198.41.200.${i}`);
    assert.strictEqual(loadEdges(f).length, KEEP);
    assert.strictEqual(loadEdges(f)[0], '198.41.200.29');
    fs.writeFileSync(f, 'not json');
    assert.deepStrictEqual(loadEdges(f), []);
});

test('turns servers into cloudflared --edge arguments', () => {
    assert.deepStrictEqual(edgeArgs(['198.41.192.107', '198.41.200.43']),
        ['--edge', '198.41.192.107:7844', '--edge', '198.41.200.43:7844']);
    assert.deepStrictEqual(edgeArgs([]), []);
});

test('tells whether DNS finds the tunnel servers', async () => {
    assert.strictEqual(await tunnelDnsWorks(500, async () => [{ name: 'region1.v2.argotunnel.com', port: 7844 }]), true);
    assert.strictEqual(await tunnelDnsWorks(500, async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); }), false);
    assert.strictEqual(await tunnelDnsWorks(500, async () => []), false);
    assert.strictEqual(await tunnelDnsWorks(50, () => new Promise(() => {})), false);
});
