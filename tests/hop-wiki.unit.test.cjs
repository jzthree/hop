'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'hop-wiki');
const SKILL_WIKI = path.join(SKILL_DIR, 'scripts', 'wiki');

function runWiki(bin, args, opts = {}) {
  return spawnSync('python3', [bin, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...(opts.env || {}) },
    cwd: opts.cwd || ROOT
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function httpReq(port, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: {
          ...(payload != null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* non-json */ }
          resolve({ status: res.statusCode, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload != null) req.write(payload);
    req.end();
  });
}

async function waitForServer(port, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await httpReq(port, 'GET', '/api/config');
      if (r.status === 200) return r.json;
    } catch (e) { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`wiki server did not start on port ${port}`);
}

test('hop-wiki skill contains no private or lab-specific identifiers', () => {
  const forbidden = [
    /\bjian\b/i,
    /zhoulab/i,
    /\brandi\b/i,
    /\/gpfs\//i,
    /\bpuffin\b/i,
    /\bangler\b/i,
    /\borca\b/i,
    /tenk10k/i,
    /h3k9me3/i,
    /alphagenome/i,
    /donghong/i,
    /\bruoyu\b/i,
    /promoterai/i,
    /\bkznf\b/i
  ];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        const txt = fs.readFileSync(full, 'utf8');
        for (const rx of forbidden) {
          assert.equal(rx.test(txt), false, `forbidden pattern ${rx} matched in ${path.relative(ROOT, full)}`);
        }
      }
    }
  };
  walk(SKILL_DIR);
});

test('hop-wiki CLI init, authoring, glossary, highlights, archive, merge, and HTTP server round-trip', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-wiki-test-'));
  const wikiDir = path.join(tmp, 'my-wiki');
  let srv = null;

  try {
    // 1. Initialize standalone wiki
    const initRes = runWiki(SKILL_WIKI, [
      'init', wikiDir,
      '--title', 'Demo Wiki',
      '--owner', 'Alice',
      '--librarian', 'lead',
      '--lines', 'core,evals'
    ]);
    assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);

    const localWiki = path.join(wikiDir, 'bin', 'wiki');
    assert.equal(fs.existsSync(localWiki), true);
    assert.equal(fs.existsSync(path.join(wikiDir, 'server', 'server.py')), true);
    assert.equal(fs.existsSync(path.join(wikiDir, 'GUIDE.md')), true);
    assert.match(fs.readFileSync(path.join(wikiDir, 'GUIDE.md'), 'utf8'), /Demo Wiki/);
    assert.match(fs.readFileSync(path.join(wikiDir, 'GUIDE.md'), 'utf8'), /Alice/);

    // 2. Create, edit, check, and save a study page
    const newRes = runWiki(localWiki, [
      '--as', 'worker-a',
      'new', 'core/caching',
      '--title', 'Lookup caching halves p95 latency',
      '--summary', 'An in-memory token lookup cache lowers p95 latency from 420 ms to 180 ms across 10,000 requests.'
    ]);
    assert.equal(newRes.status, 0, newRes.stderr || newRes.stdout);

    const pagePath = path.join(wikiDir, 'pages', 'core', 'caching.md');
    fs.writeFileSync(pagePath, [
      '---',
      'title: Lookup caching halves p95 latency',
      'owner: worker-a',
      'summary: An in-memory token lookup cache lowers p95 latency from 420 ms to 180 ms across 10,000 requests.',
      'status: current',
      '---',
      '',
      'Caching lookup keys in memory lowers p95 response latency from 420 ms to 180 ms on the 10,000-request benchmark (two seeds).',
      '',
      '## Throughput and memory trade-off',
      '',
      'Hit rate reaches 94.2% at a 64 MB cap with no stale reads.',
      '',
      '| Variant | p95 latency (ms) | Hit rate |',
      '|---|---:|---:|',
      '| No cache | 420 | 0% |',
      '| In-memory LRU | 180 | 94.2% |',
      '',
      '## What is not settled',
      '',
      'Multi-process invalidation has not been benchmarked under high write churn.',
      '',
      '<details><summary>Provenance</summary>',
      '',
      'Benchmark run locally with 10,000 synthetic queries.',
      '',
      '</details>',
      ''
    ].join('\n'));

    const checkRes = runWiki(localWiki, ['check', 'core/caching']);
    assert.equal(checkRes.status, 0, checkRes.stderr || checkRes.stdout);
    assert.match(checkRes.stdout, /\bok\b/);

    const saveRes = runWiki(localWiki, [
      '--as', 'worker-a',
      'save', 'In-memory token lookup cache cuts p95 latency from 420 ms to 180 ms across 10k requests.'
    ]);
    assert.equal(saveRes.status, 0, saveRes.stderr || saveRes.stdout);
    assert.match(saveRes.stdout, /saved: core\/caching/);

    // 3. Librarian tools: glossary, highlight, shelves, tree, readability, suggest
    const glRes = runWiki(localWiki, [
      '--as', 'lead',
      'glossary', '--add', 'p95 latency',
      '--kind', 'metric',
      '--line', 'core',
      '--plain', 'The 95th percentile response time across requests.',
      '--page', 'core/caching'
    ]);
    assert.equal(glRes.status, 0, glRes.stderr || glRes.stdout);

    const hlRes = runWiki(localWiki, [
      '--as', 'lead',
      'highlight', '--add', 'core/caching',
      '--headline', 'In-memory lookup cache halves p95 latency (180 ms vs 420 ms baseline).'
    ]);
    assert.equal(hlRes.status, 0, hlRes.stderr || hlRes.stdout);

    assert.equal(runWiki(localWiki, ['tree']).status, 0);
    assert.equal(runWiki(localWiki, ['shelves']).status, 0);
    assert.equal(runWiki(localWiki, ['readability']).status, 0);

    // 4. Archive companion + merge redirect
    const archFrom = runWiki(localWiki, [
      '--as', 'worker-a',
      'archive', '--from', 'core/caching', 'core/archive-caching-pilot',
      '--title', 'Archived caching pilot'
    ]);
    assert.equal(archFrom.status, 0, archFrom.stderr || archFrom.stdout);
    assert.match(runWiki(localWiki, ['archive', '--list']).stdout, /core\/archive-caching-pilot/);

    runWiki(localWiki, ['--as', 'worker-a', 'new', 'core/old-cache', '--title', 'Old cache', '--summary', 'Superseded cache notes.']);
    const mergeRes = runWiki(localWiki, ['--as', 'worker-a', 'merge', 'core/old-cache', 'core/caching', '--moved']);
    assert.equal(mergeRes.status, 0, mergeRes.stderr || mergeRes.stdout);

    // 5. Start HTTP server and verify endpoints + CSRF + comments/reply loop
    const port = await getFreePort();
    srv = spawn('python3', [path.join(wikiDir, 'server', 'server.py'), '--port', String(port), '--root', wikiDir], {
      stdio: 'ignore'
    });
    const cfg = await waitForServer(port);
    assert.equal(cfg.title, 'Demo Wiki');
    assert.equal(cfg.owner, 'Alice');
    assert.equal(cfg.primary_librarian, 'lead');

    const home = await httpReq(port, 'GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.text, /app\.js/);

    const tree = await httpReq(port, 'GET', '/api/tree');
    assert.equal(tree.status, 200);
    assert.ok(tree.json.pages.some((p) => p.path === 'core/caching'));
    assert.equal(tree.json.glossary.length, 1);

    const redir = await httpReq(port, 'GET', '/api/page?path=core/old-cache');
    assert.equal(redir.status, 200);
    assert.equal(redir.json.redirect, 'core/caching');

    const news = await httpReq(port, 'GET', '/api/news');
    assert.equal(news.status, 200);
    assert.equal(news.json.top5.items[0].page, 'core/caching');

    const search = await httpReq(port, 'GET', '/api/search?q=latency');
    assert.equal(search.status, 200);
    assert.ok(search.json.hits.some((h) => h.path === 'core/caching'));
    assert.equal(search.json.glossary.length, 1);

    const route = await httpReq(port, 'GET', '/api/route?q=caching+latency');
    assert.equal(route.status, 200);
    assert.equal(route.json.candidates[0].session, 'worker-a');

    // CSRF guard rejects missing X-Wiki / Sec-Fetch-Site
    const badPost = await httpReq(port, 'POST', '/api/comment', { id: 'c_12345678', page: 'core/caching', text: 'blocked' });
    assert.equal(badPost.status, 403);

    // Valid comment from wiki page
    const okPost = await httpReq(
      port, 'POST', '/api/comment',
      { id: 'c_12345678', page: 'core/caching', heading: 'Throughput', quote: 'Hit rate reaches 94.2%', text: 'Please add p99 too.', to: 'worker-a', delivery: 'sent' },
      { 'Sec-Fetch-Site': 'same-origin', 'X-Wiki': '1' }
    );
    assert.equal(okPost.status, 200, okPost.text);
    assert.equal(okPost.json.ok, true);

    const openComments = runWiki(localWiki, ['--as', 'worker-a', 'comments']);
    assert.equal(openComments.status, 0);
    assert.match(openComments.stdout, /c_12345678/);
    assert.match(openComments.stdout, /Please add p99 too/);

    const repRes = runWiki(localWiki, ['--as', 'worker-a', 'reply', 'c_12345678', 'Added p99 latency (230 ms).']);
    assert.equal(repRes.status, 0, repRes.stderr || repRes.stdout);

    const afterReply = runWiki(localWiki, ['--as', 'worker-a', 'comments']);
    assert.match(afterReply.stdout, /nothing open/);
  } finally {
    if (srv && !srv.killed) srv.kill('SIGTERM');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
