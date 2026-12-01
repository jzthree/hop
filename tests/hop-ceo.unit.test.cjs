'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'hop-ceo');
const SKILL_CEO = path.join(SKILL_DIR, 'scripts', 'ceo');

function runCeo(bin, args, opts = {}) {
  return spawnSync('python3', [bin, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...(opts.env || {}) },
    cwd: opts.cwd || ROOT
  });
}

test('hop-ceo skill contains no private or lab-specific identifiers', () => {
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

test('hop-ceo CLI init, watch, bridging, wiki rule check, cooldown, rule, and digest work end-to-end', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-ceo-test-'));
  const officeDir = path.join(tmp, 'office-demo');
  const wikiDir = path.join(tmp, 'wiki-demo');

  try {
    // Seed a minimal companion wiki ledger with one unrecorded general rule
    fs.mkdirSync(path.join(wikiDir, 'ledger'), { recursive: true });
    fs.writeFileSync(
      path.join(wikiDir, 'ledger', 'comments.jsonl'),
      JSON.stringify({ id: 'c_aabbccdd', at: '2026-12-01 09:00', page: 'core/caching', kind: 'rule', text: 'Always compare both arms on the same held-out split.' }) + '\n'
    );

    const initRes = runCeo(SKILL_CEO, [
      'init', officeDir,
      '--title', 'Demo Office',
      '--owner', 'Alice',
      '--office', 'director',
      '--sessions', 'worker-a,worker-b,worker-codex,worker-gone',
      '--wiki', wikiDir
    ]);
    assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);

    const localCeo = path.join(officeDir, 'bin', 'ceo');
    assert.equal(fs.existsSync(localCeo), true);
    assert.equal(fs.statSync(path.join(officeDir, 'office.json')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(officeDir, 'ledger.jsonl')).mode & 0o777, 0o600);

    // Put codex in bridging rest window so worker-codex is not flagged NO_WAKE
    fs.writeFileSync(
      path.join(officeDir, 'office', 'bridging.json'),
      JSON.stringify({ rest_until: { codex: '2099-01-01T00:00:00Z' }, lead: { 'worker-codex': 'worker-a' } })
    );

    const mockWho = path.join(tmp, 'who.json');
    fs.writeFileSync(mockWho, JSON.stringify([
      { name: 'director', internalName: 's_dir', presence: 'busy', agent: 'claude', you: true },
      { name: 'worker-a', internalName: 's_a', presence: 'free', agent: 'claude', you: false },
      { name: 'worker-b', internalName: 's_b', presence: 'free', agent: 'antigravity', you: false },
      { name: 'worker-codex', internalName: 's_c', presence: 'free', agent: 'codex', you: false }
    ]));

    const mockCbs = path.join(tmp, 'cbs.txt');
    fs.writeFileSync(mockCbs, [
      'cb_11111111_aaaaaa  worker-b  every 10m, next in 4m  [pending]  "poll aggressively"',
      'cb_22222222_bbbbbb  worker-b  queued from director, sends when the turn ends  [pending]  "queued note"'
    ].join('\n') + '\n');

    const watchRes = runCeo(localCeo, ['watch', '--json'], {
      env: { HOP_CEO_MOCK_WHO: mockWho, HOP_CEO_MOCK_CHECKBACKS: mockCbs }
    });
    assert.equal(watchRes.status, 0, watchRes.stderr || watchRes.stdout);
    const data = JSON.parse(watchRes.stdout);
    assert.equal(data.in_scope, 4);

    const bySession = Object.fromEntries(data.needs.map((n) => [n.session, n.flags.join(' | ')]));
    assert.match(bySession['worker-a'], /NO_WAKE/);
    assert.match(bySession['worker-b'], /POLL_WARN/);
    assert.match(bySession['worker-b'], /QUEUED/);
    assert.match(bySession['worker-gone'], /MISSING/);
    assert.match(bySession['wiki'], /RULE c_aabbccdd/);
    assert.equal(bySession['worker-codex'], undefined, 'resting agent should not trigger NO_WAKE');

    // Verbatim ruling recording
    const rule1 = runCeo(localCeo, ['--as', 'director', 'rule', 'Compare both options empirically before escalating.', '--source', 'wiki c_aabbccdd']);
    assert.equal(rule1.status, 0, rule1.stderr || rule1.stdout);
    assert.match(rule1.stdout, /recorded U1/);
    const rule2 = runCeo(localCeo, ['--as', 'director', 'rule', 'Keep daily escalations under three.']);
    assert.equal(rule2.status, 0, rule2.stderr || rule2.stdout);
    assert.match(rule2.stdout, /recorded U2/);
    const casesTxt = fs.readFileSync(path.join(officeDir, 'rules', 'cases.md'), 'utf8');
    assert.match(casesTxt, /> Compare both options empirically before escalating\./);
    assert.match(casesTxt, /## U2 /);

    // Cooldown guard on nudge
    const logRes = runCeo(localCeo, ['--as', 'director', 'log', '--action', 'nudge', '--to', 'worker-a', '--summary', 'sent earlier']);
    assert.equal(logRes.status, 0, logRes.stderr || logRes.stdout);
    const blocked = runCeo(localCeo, ['--as', 'director', 'nudge', 'worker-a', 'second ping', '--dry-run']);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /already nudged/);
    const forced = runCeo(localCeo, ['--as', 'director', 'nudge', 'worker-a', 'second ping', '--force', '--dry-run']);
    assert.equal(forced.status, 0, forced.stderr || forced.stdout);
    assert.match(forced.stdout, /dry-run/);

    // Digest scaffold & checkbacks helper
    const dgRes = runCeo(localCeo, ['digest', '2026-12-01']);
    assert.equal(dgRes.status, 0, dgRes.stderr || dgRes.stdout);
    const dgHtml = fs.readFileSync(path.join(officeDir, 'digests', '2026-12-01.html'), 'utf8');
    assert.match(dgHtml, /Demo Office/);
    assert.match(dgHtml, /2026-12-01/);
    assert.match(dgHtml, /Alice/);

    const cbRes = runCeo(localCeo, ['--as', 'director', 'checkbacks']);
    assert.equal(cbRes.status, 0, cbRes.stderr || cbRes.stdout);
    assert.match(cbRes.stdout, /hop checkback --every 2h/);
    assert.match(cbRes.stdout, /hop checkback --at 08:00/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
