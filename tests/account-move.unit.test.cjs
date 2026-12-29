'use strict';
// Moving a conversation to another account folder (lib/account-move.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const m = require('../lib/account-move');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hop-acctmove-'));
const meta = (id, extra = {}) => JSON.stringify({ type: 'session_meta', payload: { id, ...extra } }) + '\n';

test('the most complete copy is the one moved; a live .jsonl beats a put-away .zst', () => {
  const d = tmp();
  const a = path.join(d, 'a.jsonl'), b = path.join(d, 'b.jsonl'), z = path.join(d, 'c.jsonl.zst');
  fs.writeFileSync(a, 'x'.repeat(10));
  fs.writeFileSync(b, 'x'.repeat(30));
  fs.writeFileSync(z, 'x'.repeat(99));
  assert.equal(m.newestCopy([a, b, z, path.join(d, 'gone.jsonl')]), b);
  assert.equal(m.newestCopy([z]), z);
  assert.equal(m.newestCopy([]), null);
});

test('an older copy left in the target is replaced; a copy as complete is kept', () => {
  const d = tmp();
  const src = path.join(d, 'src.jsonl'), dest = path.join(d, 'deep', 'dest.jsonl');
  fs.writeFileSync(src, 'one\ntwo\n');
  assert.equal(m.copyIfNewer(src, dest), 'copied');
  fs.appendFileSync(src, 'three\n');
  assert.equal(m.copyIfNewer(src, dest), 'replaced', 'the session went on writing since the last stay there');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(m.copyIfNewer(src, dest), 'kept');
  assert.equal(m.copyIfNewer(dest, dest), 'kept');
  assert.deepEqual(fs.readdirSync(path.dirname(dest)), ['dest.jsonl'], 'no half-written file left beside it');
});

test('the fork lineage is followed through compressed rollouts, nearest first', async () => {
  const d = tmp();
  const files = {
    c: path.join(d, 'rollout-c.jsonl'),
    b: path.join(d, 'rollout-b.jsonl.zst'),
    a: path.join(d, 'rollout-a.jsonl')
  };
  fs.writeFileSync(files.c, meta('c', { forked_from_id: 'b' }) + '{"type":"event_msg"}\n');
  fs.writeFileSync(files.b, zlib.zstdCompressSync(Buffer.from(meta('b', { forked_from_id: 'a' }) + 'more\n'.repeat(1000))));
  fs.writeFileSync(files.a, meta('a'));
  assert.deepEqual(await m.readRolloutMeta(files.b), { id: 'b', forked_from_id: 'a' });
  const lineage = await m.codexForkLineage(files.c, (id) => (files[id] ? [files[id]] : []));
  assert.deepEqual(lineage, [{ id: 'b', file: files.b }, { id: 'a', file: files.a }]);
});

test('a lineage that reaches a conversation no longer on the host says which', async () => {
  const d = tmp();
  const c = path.join(d, 'rollout-c.jsonl');
  fs.writeFileSync(c, meta('c', { forked_from_id: 'gone' }));
  assert.deepEqual(await m.codexForkLineage(c, () => []), [{ id: 'gone', file: null }]);
  const loop = path.join(d, 'rollout-l.jsonl');
  fs.writeFileSync(loop, meta('l', { forked_from_id: 'l' }));
  assert.deepEqual(await m.codexForkLineage(loop, () => [loop]), [], 'a thread naming itself is no lineage');
});

test("the default folder's trust of hop's hook is carried to an account folder with the same hooks", () => {
  const home = tmp();
  const def = path.join(home, '.codex'), acct = path.join(home, '.codex_b');
  for (const dir of [def, acct]) fs.mkdirSync(dir);
  const hooks = '{"hooks":{"PermissionRequest":[]}}';
  fs.writeFileSync(path.join(def, 'hooks.json'), hooks);
  fs.writeFileSync(path.join(acct, 'hooks.json'), hooks);
  const key = `${def}/hooks.json:permission_request:0:0`;
  fs.writeFileSync(path.join(def, 'config.toml'), `model = "x"\n\n[hooks.state]\n\n[hooks.state."${key}"]\ntrusted_hash = "sha256:abc"\n\n[tui]\nx = 1\n`);
  fs.writeFileSync(path.join(acct, 'config.toml'), `model = "x"\n\n[hooks.state]\n\n[hooks.state."${key}"]\ntrusted_hash = "sha256:abc"\n`);
  assert.equal(m.ensureCodexHookTrust(def, acct), 1);
  const trusted = m.trustedHooks(fs.readFileSync(path.join(acct, 'config.toml'), 'utf8'));
  assert.equal(trusted.get(`${acct}/hooks.json:permission_request:0:0`), 'sha256:abc');
  assert.equal(m.ensureCodexHookTrust(def, acct), 0, 'once is enough');
  assert.equal(m.ensureCodexHookTrust(def, def), 0);
});

test('different hooks, or a decision made in the folder itself, are left alone', () => {
  const def = '/h/.codex', dir = '/h/.codex_b';
  const key = (root) => `[hooks.state."${root}/hooks.json:permission_request:0:0"]\ntrusted_hash = `;
  const defaultConfig = `${key(def)}"sha256:abc"\n`;
  assert.equal(m.missingHookTrust({ defaultDir: def, dir, defaultConfig, config: '', defaultHooks: 'A', hooks: 'B' }), '', 'not the same hooks');
  assert.equal(m.missingHookTrust({ defaultDir: def, dir, defaultConfig, config: `${key(dir)}"sha256:other"\n`, defaultHooks: 'A', hooks: 'A' }), '');
  assert.match(m.missingHookTrust({ defaultDir: def, dir, defaultConfig, config: '', defaultHooks: 'A', hooks: 'A' }), /\.codex_b\/hooks\.json:permission_request:0:0/);
});

// ---- the account survives the daemon (hop's withDurableAccountEnv) ------------
const vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
function fnSource(name) {
  const mm = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(SRC);
  assert.ok(mm, `hop defines ${name}`);
  let depth = 0;
  for (let i = SRC.indexOf('{', SRC.indexOf(')', mm.index)); i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) return SRC.slice(mm.index, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

test("a session's account comes back from its durable meta after a daemon restart", () => {
  const metas = { moved: { accountEnv: { CODEX_HOME: '/h/.codex_spare' } }, back: { accountEnv: { CODEX_HOME: null } }, plain: {} };
  const inner = vm.runInNewContext(`${fnSource('withDurableAccountEnv')}; withDurableAccountEnv`, { Object, String, readDurableIdentity: (n) => metas[n] || null });
  // (Made in the sandbox's own realm: brought back as plain data to compare.)
  const apply = (n, c) => { const r = inner(n, c); return r && r !== c ? JSON.parse(JSON.stringify(r)) : r; };
  const envOf = (n, c) => { const r = inner(n, c); return r && r.env ? JSON.parse(JSON.stringify(r.env)) : undefined; };
  assert.deepEqual(envOf('moved', { type: 'terminal' }), { CODEX_HOME: '/h/.codex_spare' }, 'the restarted daemon has no env for it: the meta says spare1');
  assert.deepEqual(envOf('moved', { env: { FOO: '1', CODEX_HOME: '/h/.codex' } }), { FOO: '1', CODEX_HOME: '/h/.codex_spare' });
  assert.equal(envOf('back', { env: { CODEX_HOME: '/h/.codex_spare' } }), undefined, 'moved back to the default');
  const cfg = { env: { FOO: '1' } };
  assert.equal(apply('plain', cfg), cfg);
  assert.equal(apply('plain', null), null);
  const early = vm.runInNewContext(`${fnSource('withDurableAccountEnv')}; withDurableAccountEnv`, { Object, String, readDurableIdentity: () => { throw new ReferenceError('not yet'); } });
  assert.deepEqual(JSON.parse(JSON.stringify(early('moved', { env: { A: 'b' } }))), { env: { A: 'b' } });
});

test("a thread's goal goes along to the new account folder, unless that holds as recent a one", () => {
  const { DatabaseSync } = require('node:sqlite');
  const d = tmp();
  const make = (f) => {
    const db = new DatabaseSync(f);
    db.exec(`CREATE TABLE thread_goals (thread_id TEXT PRIMARY KEY NOT NULL, goal_id TEXT NOT NULL, objective TEXT NOT NULL,
      status TEXT NOT NULL, token_budget INTEGER, tokens_used INTEGER NOT NULL DEFAULT 0, time_used_seconds INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
      CREATE TABLE thread_goal_continuation_deferrals (thread_id TEXT PRIMARY KEY NOT NULL REFERENCES thread_goals(thread_id) ON DELETE CASCADE);`);
    return db;
  };
  const from = path.join(d, 'from.sqlite'), to = path.join(d, 'to.sqlite');
  const a = make(from); make(to).close();
  a.prepare('INSERT INTO thread_goals VALUES (?,?,?,?,?,?,?,?,?)').run('t1', 'g1', 'finish the analysis', 'active', null, 900, 3600, 1, 200);
  a.prepare('INSERT INTO thread_goal_continuation_deferrals VALUES (?)').run('t1');
  a.close();
  assert.equal(m.copyCodexGoal(from, to, 't1'), 'copied');
  const b = new DatabaseSync(to, { readOnly: true });
  const row = b.prepare('SELECT * FROM thread_goals WHERE thread_id = ?').get('t1');
  assert.equal(row.status, 'active');
  assert.equal(row.objective, 'finish the analysis');
  assert.equal(row.time_used_seconds, 3600);
  assert.ok(b.prepare('SELECT 1 FROM thread_goal_continuation_deferrals WHERE thread_id = ?').get('t1'));
  b.close();
  assert.equal(m.copyCodexGoal(from, to, 't1'), 'kept');
  assert.equal(m.copyCodexGoal(from, to, 'other'), 'none');
  assert.equal(m.copyCodexGoal(from, path.join(d, 'missing.sqlite'), 't1'), 'no-target');
});

test("each thread's history segments come along with it", async () => {
  const d = tmp();
  const root = path.join(d, 'rollout-2026-10-20T10-46-22-aaaaaaaa-0000-0000-0000-000000000001.jsonl');
  const parent = path.join(d, 'rollout-2026-09-05T17-43-24-bbbbbbbb-0000-0000-0000-000000000002.jsonl.zst');
  const segment = path.join(d, 'rollout-2026-10-06T11-18-06-bbbbbbbb-0000-0000-0000-000000000002_cccccccc-0000-0000-0000-000000000003.jsonl.zst');
  fs.writeFileSync(root, meta('aaaaaaaa-0000-0000-0000-000000000001', { forked_from_id: 'bbbbbbbb-0000-0000-0000-000000000002' }));
  fs.writeFileSync(parent, zlib.zstdCompressSync(Buffer.from(meta('bbbbbbbb-0000-0000-0000-000000000002'))));
  fs.writeFileSync(segment, zlib.zstdCompressSync(Buffer.from(meta('cccccccc-0000-0000-0000-000000000003'))));
  const copies = { 'bbbbbbbb-0000-0000-0000-000000000002': [parent] };
  const segments = { 'bbbbbbbb-0000-0000-0000-000000000002': [segment] };
  const lineage = await m.codexForkLineage(root, (id) => copies[id] || [], (id) => segments[id] || []);
  assert.deepEqual(lineage.map((x) => x.file), [parent, segment]);
  assert.equal(lineage[1].id, 'bbbbbbbb-0000-0000-0000-000000000002_cccccccc-0000-0000-0000-000000000003');
});

test('every agy hop starts allows everything, whatever its recorded launch said', () => {
  const allow = /^const AGY_ALLOW_ALL = .*$/m.exec(SRC);
  assert.ok(allow, 'hop defines AGY_ALLOW_ALL');
  const flags = (env, cmd) => JSON.parse(JSON.stringify(vm.runInNewContext(`${allow[0]}; ${fnSource('agyResumeFlags')}; agyResumeFlags(cmd)`, { process: { env }, cmd })));
  // hop's own recover started `agy -i …` without it, and every move after kept it so.
  assert.deepEqual(flags({}, 'agy -i Read the ENTIRE file /x/agy-recovery.md first.'), ['--dangerously-skip-permissions']);
  assert.deepEqual(flags({}, 'agy --dangerously-skip-permissions --conversation=abc --dangerously-skip-permissions'), ['--dangerously-skip-permissions']);
  assert.deepEqual(flags({}, 'agy --conversation x --model gemini-4-carbon-high'), ['--dangerously-skip-permissions', '--model gemini-4-carbon-high']);
  assert.deepEqual(flags({}, null), ['--dangerously-skip-permissions']);
  assert.deepEqual(flags({ HOP_AGY_ASK_PERMISSIONS: '1' }, 'agy -i hi'), [], 'left to the recorded launch when asked');
  // A flag named twice: the later one, as agy reads it. A prompt's words are not flags.
  assert.deepEqual(flags({}, 'agy --model gemini-4-carbon-high --conversation x --model claude-opus-5-5-high'), ['--dangerously-skip-permissions', '--model claude-opus-5-5-high']);
  assert.deepEqual(flags({}, 'agy --mode plan -i fix how the --model flag is read'), ['--dangerously-skip-permissions', '--mode plan']);
  // The account folder hop's launcher names is the launcher's to give, not a flag to keep.
  assert.deepEqual(flags({}, 'agy --gemini_dir /h/.gemini_b --conversation x --dangerously-skip-permissions'), ['--dangerously-skip-permissions']);
});

test('an Antigravity launch is given a model, or has it taken off, without touching its prompt', () => {
  const a = 'agy --gemini_dir /h/.gemini_b --conversation abc --dangerously-skip-permissions';
  assert.equal(m.withAgyLaunchModel(a, 'claude-opus-5-5-high'), `${a} --model claude-opus-5-5-high`);
  assert.equal(m.withAgyLaunchModel(`${a} --model claude-opus-5-5-high`, null), a);
  assert.equal(m.withAgyLaunchModel('agy --model=old-1 --conversation abc', 'new-1'), 'agy --conversation abc --model new-1');
  assert.equal(m.withAgyLaunchModel('/Users/j/.local/bin/agy --model old --dangerously-skip-permissions -i fix the --model flag', 'new-1'),
    '/Users/j/.local/bin/agy --dangerously-skip-permissions --model new-1 -i fix the --model flag');
  assert.equal(m.agyLaunchModelOf('agy --conversation abc --model gemini-4-neon-high'), 'gemini-4-neon-high');
  assert.equal(m.agyLaunchModelOf('agy --model=gemini-4-neon-high'), 'gemini-4-neon-high');
  assert.equal(m.agyLaunchModelOf('agy -i use --model x'), null, 'a word of the prompt');
  assert.equal(m.agyLaunchModelOf(a), null);
  // Not agy, or not a model name: left alone.
  assert.equal(m.withAgyLaunchModel('claude --resume abc', 'claude-opus-5-5'), null);
  assert.equal(m.withAgyLaunchModel(a, 'two words'), null);
  assert.equal(m.withAgyLaunchModel('', 'x'), null);
});

test("a moved Codex session is read from the copy it writes, not the one it left behind", () => {
  const home = tmp();
  const day = (root, d) => { const p = path.join(home, root, 'sessions', '2026', '11', d); fs.mkdirSync(p, { recursive: true }); return p; };
  const id = '01a159fe-0000-7000-8000-000000000001';
  // The default folder (searched first) keeps the pre-move copy; the account folder has grown on.
  fs.writeFileSync(path.join(day('.codex', '20'), `rollout-2026-11-20T10-00-00-${id}.jsonl`), meta(id) + 'old\n');
  const live = path.join(day('.codex_b', '20'), `rollout-2026-11-20T10-00-00-${id}.jsonl`);
  fs.writeFileSync(live, meta(id) + 'old\n' + 'turns since the move\n'.repeat(20));
  // A history segment of the thread, newer, is not the thread's file.
  fs.writeFileSync(path.join(day('.codex_b', '22'), `rollout-2026-11-22T10-00-00-${id}_01a2-seg.jsonl`), 'x'.repeat(5000));
  const roots = ['.codex', '.codex_b', '.codex_none'].map((r) => path.join(home, r));
  const find = vm.runInNewContext(`${fnSource('findCodexRolloutById')}; findCodexRolloutById`, {
    fs, path, Date, accountMove: m, codexRolloutRoots: () => roots, codexRolloutFindCache: new Map(), CODEX_ROLLOUT_FIND_TTL_MS: 0,
    // Before the first index: the folder walk.
    codexRolloutIndex: { map: null, at: 0 }, rebuildCodexRolloutIndex: () => {}
  });
  assert.equal(find(id), live);
  assert.equal(find('ffffffff-0000-7000-8000-00000000ffff'), null);
});

test('concurrent session lists share the startup scan and stay available during index refreshes', async () => {
  let ready;
  const sessionListStartup = { pending: new Promise((resolve) => { ready = resolve; }), first: true };
  let builds = 0;
  const list = vm.runInNewContext(`${fnSource('listAllSessionEntriesRuntimeFirst')}; listAllSessionEntriesRuntimeFirst`, {
    sessionListStartup, log() {}, DIM: '', YELLOW: '',
    listActiveSessionsRuntimeFirst: async () => ({ sessions: [], runtimeAvailable: true }),
    buildSessionEntries: () => { builds++; return []; }
  });
  const polls = Promise.all([list(), list()]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(builds, 0);
  sessionListStartup.pending = null;
  ready();
  await polls;
  assert.equal(builds, 2);
  assert.equal(sessionListStartup.first, false);
  await list();
  assert.equal(builds, 3);
});

test("the rollout index finds a moved Codex session's live copy, and one begun since the index was built", async () => {
  const home = tmp();
  const day = (root, d) => { const p = path.join(home, root, 'sessions', '2026', '11', d); fs.mkdirSync(p, { recursive: true }); return p; };
  const id = '01a159fe-0000-7000-8000-000000000002';
  fs.writeFileSync(path.join(day('.codex', '20'), `rollout-2026-11-20T10-00-00-${id}.jsonl`), meta(id) + 'old\n');
  const live = path.join(day('.codex_b', '20'), `rollout-2026-11-20T10-00-00-${id}.jsonl`);
  fs.writeFileSync(live, meta(id) + 'old\n' + 'turns since the move\n'.repeat(20));
  fs.writeFileSync(path.join(day('.codex_b', '22'), `rollout-2026-11-22T10-00-00-${id}_01a2-seg.jsonl`), 'x'.repeat(5000));
  const roots = ['.codex', '.codex_b'].map((r) => path.join(home, r));
  let reads = 0;
  const counted = Object.create(fs);
  counted.readdirSync = (...args) => { reads++; return fs.readdirSync(...args); };
  const ctx = { fs: counted, path, Date, accountMove: m, codexRolloutRoots: () => roots,
    codexRolloutFindCache: new Map(), recentRolloutDirs: new Map(), CODEX_ROLLOUT_FIND_TTL_MS: 0 };
  const api = vm.runInNewContext(`const codexRolloutIndex = { map: null, at: 0, building: false };
    const ROLLOUT_NAME_ID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.jsonl$/;
    ${fnSource('rebuildCodexRolloutIndex')}; ${fnSource('recentRolloutNames')}; ${fnSource('recentCodexRolloutCopies')}; ${fnSource('findCodexRolloutById')};
    ({ rebuildCodexRolloutIndex, findCodexRolloutById, codexRolloutIndex })`, ctx);
  await api.rebuildCodexRolloutIndex();
  assert.ok(api.codexRolloutIndex.map);
  assert.equal(api.findCodexRolloutById(id), live);
  // Started after the index was built: found in the newest day folders.
  const fresh = '01a159fe-0000-7000-8000-000000000003';
  const freshFile = path.join(day('.codex_b', '23'), `rollout-2026-11-23T10-00-00-${fresh}.jsonl`);
  fs.writeFileSync(freshFile, meta(fresh));
  assert.equal(api.findCodexRolloutById(fresh), freshFile);
  const next = 'ffffffff-0000-7000-8000-00000000ffff';
  assert.equal(api.findCodexRolloutById(next), null);
  const before = reads;
  assert.ok(before > 0);
  assert.equal(api.findCodexRolloutById(next), null);
  assert.equal(reads, before);
  const later = path.join(day('.codex_b', '23'), `rollout-2026-11-23T12-00-00-${next}.jsonl`);
  fs.writeFileSync(later, meta(next));
  assert.equal(api.findCodexRolloutById(next), later);
  assert.equal(reads, before + 1, 'only the changed day folder was listed again');
  fs.unlinkSync(later);
  assert.equal(api.findCodexRolloutById(next), null);
  const tomorrow = path.join(day('.codex_b', '24'), path.basename(later));
  fs.writeFileSync(tomorrow, meta(next));
  assert.equal(api.findCodexRolloutById(next), tomorrow);
});

test("a goal stopped at the usage limit is read from the thread's goals file", () => {
  const { DatabaseSync } = require('node:sqlite');
  const f = path.join(tmp(), 'goals_1.sqlite');
  const db = new DatabaseSync(f);
  db.exec(`CREATE TABLE thread_goals (thread_id TEXT PRIMARY KEY NOT NULL, goal_id TEXT NOT NULL, objective TEXT NOT NULL,
    status TEXT NOT NULL, token_budget INTEGER, tokens_used INTEGER NOT NULL DEFAULT 0, time_used_seconds INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL)`);
  db.prepare('INSERT INTO thread_goals VALUES (?,?,?,?,?,?,?,?,?)').run('t1', 'g1', 'close the project', 'usage_limited', null, 0, 0, 1, 2);
  db.close();
  assert.equal(m.codexGoalStatus(f, 't1'), 'usage_limited');
  assert.equal(m.codexGoalStatus(f, 't2'), null);
  assert.equal(m.codexGoalStatus(path.join(tmp(), 'none.sqlite'), 't1'), null);
});

// ---- a Claude launch command's model ----------------------------------------

test('the model on a recorded Claude launch is read, replaced and removed; a prompt’s words are left alone', () => {
  const m = require('../lib/account-move');
  assert.equal(m.launchModelOf('claude --resume abc'), null);
  assert.equal(m.launchModelOf('claude --model sonnet --permission-mode bypassPermissions --resume abc'), 'sonnet');
  assert.equal(m.launchModelOf('claude --model=fable[1m] --resume abc'), 'fable[1m]');
  assert.equal(m.withLaunchModel('claude --resume abc', 'claude-opus-5-5'), 'claude --model claude-opus-5-5 --resume abc');
  assert.equal(m.withLaunchModel('claude --model sonnet --permission-mode bypassPermissions --resume abc', 'claude-opus-5-5'),
    'claude --model claude-opus-5-5 --permission-mode bypassPermissions --resume abc');
  assert.equal(m.withLaunchModel('claude --permission-mode auto --model claude-opus-5-5', null), 'claude --permission-mode auto');
  assert.equal(m.withLaunchModel('node /x/claude.js --resume abc', 'fable[1m]'), 'node /x/claude.js --model fable[1m] --resume abc');
  // A prompt that talks about flags is not a flag.
  assert.equal(m.launchModelOf('claude --dangerously-skip-permissions fix the --model flag'), null);
  assert.equal(m.withLaunchModel('claude --dangerously-skip-permissions fix the --model flag', 'claude-opus-5-5'),
    'claude --model claude-opus-5-5 --dangerously-skip-permissions fix the --model flag');
  // Not a claude launch, or not a model name: nothing is made up.
  assert.equal(m.withLaunchModel('CLAUDE_CONFIG_DIR=/x claude --resume abc', 'claude-opus-5-5'), null);
  assert.equal(m.withLaunchModel('claude --resume abc', 'opus; rm -rf x'), null);
  assert.equal(m.withLaunchModel('', 'claude-opus-5-5'), null);
});

test('the account folder an agy launch ran with, from its recorded command', () => {
  // Started by hand with the folder named: that is its account.
  assert.equal(m.agyLaunchHomeOf('agy --gemini_dir /Users/j/.gemini_b --dangerously-skip-permissions --model gemini-4-neon-xhigh -i Read the brief'), '/Users/j/.gemini_b');
  assert.equal(m.agyLaunchHomeOf('agy --gemini_dir=/Users/j/.gemini_b --conversation abc'), '/Users/j/.gemini_b');
  // None named: the default folder.
  assert.equal(m.agyLaunchHomeOf('agy --conversation abc'), null);
  // A word of the prompt is not a flag; nor is a launch that is not agy.
  assert.equal(m.agyLaunchHomeOf('agy -i use --gemini_dir /x'), null);
  assert.equal(m.agyLaunchHomeOf('claude --gemini_dir /x'), null);
  assert.equal(m.agyLaunchHomeOf(''), null);
});
