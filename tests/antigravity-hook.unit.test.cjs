'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'antigravity-hook.js');
const run = (home, event, payload, session = 's_aaaaaaaaaa') => execFileSync(process.execPath, [SCRIPT, event], {
    input: JSON.stringify(payload), encoding: 'utf8',
    env: { ...process.env, HOP_HOME: home, HOP_SESSION: session }
});
const read = (home, ext, session = 's_aaaaaaaaaa') => {
    try { return JSON.parse(fs.readFileSync(path.join(home, 'claude-sessions', `${session}.${ext}`), 'utf8')); } catch { return null; }
};

test('SessionStart files the conversation in <session>.agy — never .json, which hop reads as Claude', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const out = run(home, 'SessionStart', { conversationId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', workspacePaths: ['/w/proj'], transcriptPath: '/t/transcript.jsonl' });
    assert.strictEqual(out, '{}');
    const rec = read(home, 'agy');
    assert.strictEqual(rec.sessionId, 'a1b2c3d4-e5f6-7890-abcd-ef1234567890');
    assert.strictEqual(rec.agent, 'antigravity');
    assert.strictEqual(rec.cwd, '/w/proj');
    assert.strictEqual(read(home, 'json'), null);
});

test('a turn: the first model call marks it begun, Stop when fully idle marks it done (and only then)', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const id = 'b1b2c3d4-e5f6-7890-abcd-ef1234567890';
    run(home, 'PreInvocation', { conversationId: id, invocationNum: 0 });
    assert.strictEqual(read(home, 'prompt').agent, 'antigravity');
    // A resumed conversation with no SessionStart is filed on its first call.
    assert.strictEqual(read(home, 'agy').sessionId, id);
    const before = read(home, 'prompt').at;
    run(home, 'PreInvocation', { conversationId: id, invocationNum: 3 });
    assert.strictEqual(read(home, 'prompt').at, before);
    assert.strictEqual(run(home, 'Stop', { conversationId: id, fullyIdle: false }), '{"decision":"stop"}');
    assert.strictEqual(read(home, 'turn'), null);
    run(home, 'Stop', { conversationId: id, fullyIdle: true });
    run(home, 'Stop', { conversationId: id, fullyIdle: true });
    assert.deepStrictEqual([read(home, 'turn').agent, read(home, 'turn').count, read(home, 'turn').sessionId], ['antigravity', 2, id]);
});

test("a helper's events never take over the session's record, prompt or turn", (t) => {
    let sqlite;
    try { sqlite = require('node:sqlite'); } catch { return t.skip('no node:sqlite'); }
    const { main } = require(SCRIPT);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const was = process.env.HOP_HOME;
    process.env.HOP_HOME = home;
    t.after(() => { if (was === undefined) delete process.env.HOP_HOME; else process.env.HOP_HOME = was; });
    fs.mkdirSync(path.join(home, 'conversations'));
    const [top, helper, other, late] = ['a', 'b', 'c', 'd'].map((c) => `${c}1b2c3d4-e5f6-7890-abcd-ef1234567890`);
    const store = (id, root) => {
        const db = new sqlite.DatabaseSync(path.join(home, 'conversations', `${id}.db`));
        db.exec('create table trajectory_metadata_blob (id text primary key, data blob)');
        // field 1: 200 bytes; 25: 1; 6: the top's id
        db.prepare('insert into trajectory_metadata_blob values (?, ?)').run('main', Buffer.concat([Buffer.from([10, 200, 1]), Buffer.alloc(200, 120), Buffer.from([200, 1, 1, 50, 36]), Buffer.from(root)]));
        db.close();
    };
    store(top, top); store(helper, top); store(other, other);
    const send = (event, id, cmd = 'agy --dangerously-skip-permissions') => main(event, JSON.stringify({ conversationId: id, fullyIdle: true, invocationNum: 0, transcriptPath: path.join(home, 'brain', id, 'logs', 't.jsonl') }), { HOP_SESSION: 's_aaaaaaaaaa' }, () => cmd);
    const all = () => ['agy', 'prompt', 'turn'].map((e) => read(home, e)?.sessionId);
    for (const e of ['SessionStart', 'PreInvocation', 'Stop']) send(e, top);
    assert.deepStrictEqual(all(), [top, top, top]);
    for (const id of [helper, late]) for (const e of ['SessionStart', 'PreInvocation', 'Stop']) send(e, id);
    assert.deepStrictEqual(all(), [top, top, top]);
    assert.strictEqual(read(home, 'turn').count, 1);
    for (const e of ['PreInvocation', 'Stop']) send(e, other);
    assert.deepStrictEqual(all(), [other, other, other], 'another top-level conversation is the session\'s from then on');
    send('PreInvocation', helper, `agy --conversation ${helper}`);
    assert.strictEqual(read(home, 'agy').sessionId, helper, 'opened on the helper itself');
});

test('outside a hop session it records nothing and still answers agy', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const out = execFileSync(process.execPath, [SCRIPT, 'Stop'], { input: '{"conversationId":"x"}', encoding: 'utf8', env: { ...process.env, HOP_HOME: home, HOP_SESSION: '' } });
    assert.strictEqual(out, '{"decision":"stop"}');
    assert.strictEqual(fs.existsSync(path.join(home, 'claude-sessions', '.agy')), false);
    assert.strictEqual(execFileSync(process.execPath, [SCRIPT, 'SessionStart'], { input: 'not json', encoding: 'utf8', env: { ...process.env, HOP_HOME: home, HOP_SESSION: 's_x' } }), '{}');
});

// agy's step log, as it writes it: the model's words are the content of a
// PLANNER_RESPONSE step; GENERIC steps (tool output) come after them.
test('a finished turn carries agy\'s last words, read from its step log', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const id = 'c1b2c3d4-e5f6-7890-abcd-ef1234567890';
    const transcript = path.join(home, 'transcript.jsonl');
    fs.writeFileSync(transcript, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nwhy?\n</USER_REQUEST>' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: '/w/a' } }] },
        { step_index: 2, source: 'MODEL', type: 'GENERIC', content: 'tool output, not words' },
        { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Because the cache   is cold.' }
    ].map((e) => JSON.stringify(e)).join('\n') + '\n');
    run(home, 'Stop', { conversationId: id, fullyIdle: true, transcriptPath: transcript });
    assert.strictEqual(read(home, 'turn').lastMessage, 'Because the cache is cold.');
});

test('the record names the model, and follows a /model switch', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const id = 'd1b2c3d4-e5f6-7890-abcd-ef1234567890';
    run(home, 'SessionStart', { conversationId: id, workspacePaths: ['/w'], modelName: 'gemini-4-carbon' });
    assert.strictEqual(read(home, 'agy').model, 'gemini-4-carbon');
    run(home, 'PreInvocation', { conversationId: id, invocationNum: 0, modelName: 'gemini-4-pro' });
    const rec = read(home, 'agy');
    assert.strictEqual(rec.model, 'gemini-4-pro');
    assert.strictEqual(rec.cwd, '/w', 'the rest of the record is kept');
});

test('an `agy -p` run inside the room never takes over its record or its turns', () => {
    const { main, isPrintMode } = require(SCRIPT);
    assert.ok(isPrintMode('/Users/j/.local/bin/agy -p You are an expert reader of Science'));
    assert.ok(isPrintMode('agy --print=hello'));
    assert.ok(isPrintMode('agy --model m --prompt hi'));
    assert.ok(!isPrintMode('agy --dangerously-skip-permissions --conversation=abc'));
    assert.ok(!isPrintMode('agy -i Read the ENTIRE file'));
    assert.ok(!isPrintMode('agy --prompt-interactive hi --print-timeout 5s'));
    assert.ok(!isPrintMode(null));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const env = { HOP_HOME: home, HOP_SESSION: 's_bbbbbbbbbb' };
    const prev = process.env.HOP_HOME;
    process.env.HOP_HOME = home;
    try {
        main('SessionStart', JSON.stringify({ conversationId: 'c1b2c3d4-e5f6-7890-abcd-ef1234567890' }), env, () => 'agy -p judge this');
        main('Stop', JSON.stringify({ conversationId: 'c1b2c3d4-e5f6-7890-abcd-ef1234567890' }), env, () => 'agy -p judge this');
        assert.strictEqual(read(home, 'agy', 's_bbbbbbbbbb'), null);
        assert.strictEqual(read(home, 'turn', 's_bbbbbbbbbb'), null);
        main('SessionStart', JSON.stringify({ conversationId: 'd1b2c3d4-e5f6-7890-abcd-ef1234567890' }), env, () => 'agy --conversation=x');
        assert.strictEqual(read(home, 'agy', 's_bbbbbbbbbb').sessionId, 'd1b2c3d4-e5f6-7890-abcd-ef1234567890');
    } finally {
        if (prev === undefined) delete process.env.HOP_HOME; else process.env.HOP_HOME = prev;
    }
});

test("a launch hop could not read is not filed, and agy's command is read once", () => {
    const { main } = require(SCRIPT);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const env = { HOP_HOME: home, HOP_SESSION: 's_cccccccccc' };
    const prev = process.env.HOP_HOME;
    process.env.HOP_HOME = home;
    try {
        // `ps` failed the first time under load and answered the second: the
        // check passed and the record named a judge's `agy -p` (2026-11-22).
        let asked = 0;
        const flaky = () => (asked++ ? '/Users/j/.local/bin/agy -p You are an expert reader of Nature' : null);
        main('SessionStart', JSON.stringify({ conversationId: 'e1b2c3d4-e5f6-7890-abcd-ef1234567890' }), env, flaky);
        assert.strictEqual(asked, 1);
        assert.strictEqual(read(home, 'agy', 's_cccccccccc'), null);
        main('PreInvocation', JSON.stringify({ conversationId: 'e1b2c3d4-e5f6-7890-abcd-ef1234567890', invocationNum: 0 }), env, () => null);
        assert.strictEqual(read(home, 'agy', 's_cccccccccc'), null);
        // The room's own agy, read fine on its next call, is filed then.
        main('PreInvocation', JSON.stringify({ conversationId: 'f1b2c3d4-e5f6-7890-abcd-ef1234567890', invocationNum: 0 }), env, () => 'agy --conversation f1b2c3d4');
        const rec = read(home, 'agy', 's_cccccccccc');
        assert.strictEqual(rec.sessionId, 'f1b2c3d4-e5f6-7890-abcd-ef1234567890');
        assert.strictEqual(rec.launchCmd, 'agy --conversation f1b2c3d4');
    } finally {
        if (prev === undefined) delete process.env.HOP_HOME; else process.env.HOP_HOME = prev;
    }
});

test('agy subcommands (an app\'s `agy acp` server) never take over a room\'s record', () => {
    const { main, notInteractive } = require(SCRIPT);
    assert.ok(notInteractive('/Users/j/.local/bin/agy acp'));
    assert.ok(notInteractive('agy models'));
    assert.ok(notInteractive('agy -p hi'));
    assert.ok(!notInteractive('agy --dangerously-skip-permissions --conversation=abc'));
    assert.ok(!notInteractive('agy -i update the docs'), 'a prompt that starts with a subcommand word');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const env = { HOP_HOME: home, HOP_SESSION: 's_cccccccccc' };
    const prev = process.env.HOP_HOME;
    process.env.HOP_HOME = home;
    try {
        main('SessionStart', JSON.stringify({ conversationId: 'd1b2c3d4-e5f6-7890-abcd-ef1234567890' }), env, () => '/Users/j/.local/bin/agy acp');
        assert.ok(!fs.existsSync(path.join(home, 'claude-sessions', 's_cccccccccc.agy')));
    } finally { if (prev === undefined) delete process.env.HOP_HOME; else process.env.HOP_HOME = prev; }
});

test('a command line is read out of pgrep\'s list by its process id', () => {
    const { argsFromPgrep } = require(SCRIPT);
    const out = '412 /bin/zsh -l\n4123 agy --gemini_dir /h/.gemini_b --conversation abc\n41234 agy -p judge this\n';
    assert.strictEqual(argsFromPgrep(out, 4123), 'agy --gemini_dir /h/.gemini_b --conversation abc');
    assert.strictEqual(argsFromPgrep(out, 41), null, 'a shorter id that another one starts with');
    assert.strictEqual(argsFromPgrep(out, 99), null);
    assert.strictEqual(argsFromPgrep('', 1), null);
});

test('a subcommand is still one after the account folder hop\'s launcher names first', () => {
    const { notInteractive } = require(SCRIPT);
    assert.ok(notInteractive('agy --gemini_dir /h/.gemini_b acp'));
    assert.ok(notInteractive('agy --gemini_dir=/h/.gemini_b models'));
    assert.ok(notInteractive('agy --gemini_dir /h/.gemini_b -p judge this'));
    assert.ok(!notInteractive('agy --gemini_dir /h/.gemini_b --conversation abc --dangerously-skip-permissions'));
    assert.ok(!notInteractive('agy --gemini_dir /h/.gemini_b -i update the docs'));
});

// An agy on one of hop's Antigravity accounts runs under scripts/agy-account's
// sandbox, where `ps` (setuid) cannot start. Every hook there filed nothing
// for a day (2026-11-30): no turns, no model, no record of a new conversation.
test('inside a sandbox that refuses `ps` the hook still files its session', {
    skip: process.platform !== 'darwin' || !fs.existsSync('/usr/bin/sandbox-exec') || !fs.existsSync('/usr/bin/pgrep') ? 'needs macOS sandbox-exec and pgrep' : false
}, () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'agybin-'));
    // A stand-in agy: it runs the hook as its child, as agy does.
    const agy = path.join(bin, 'agy');
    fs.writeFileSync(agy, `#!/bin/sh\n"${process.execPath}" "${SCRIPT}" PreInvocation < "$HOOK_PAYLOAD"\n`, { mode: 0o755 });
    const payload = path.join(bin, 'payload.json');
    const id = 'a7b2c3d4-e5f6-7890-abcd-ef1234567890';
    fs.writeFileSync(payload, JSON.stringify({ conversationId: id, invocationNum: 0, modelName: 'gemini-4-carbon-high' }));
    // The rule every agy started before the launcher let `ps` out still runs under.
    const profile = '(version 1)(allow default)(deny process-exec (literal "/usr/bin/security"))';
    // The fault itself: without it this test proves nothing.
    assert.throws(() => execFileSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/ps', '-o', 'pid=', '-p', String(process.pid)], { stdio: 'pipe' }));
    execFileSync('/usr/bin/sandbox-exec', ['-p', profile, agy, '--gemini_dir', '/h/.gemini_b', '--conversation', id, '--dangerously-skip-permissions'], {
        encoding: 'utf8', env: { ...process.env, HOP_HOME: home, HOP_SESSION: 's_dddddddddd', HOOK_PAYLOAD: payload }
    });
    const rec = read(home, 'agy', 's_dddddddddd');
    assert.ok(rec, 'a record was filed');
    assert.strictEqual(rec.sessionId, id);
    assert.strictEqual(rec.model, 'gemini-4-carbon-high');
    assert.match(rec.launchCmd, /agy --gemini_dir \/h\/\.gemini_b --conversation /);
    assert.ok(read(home, 'prompt', 's_dddddddddd'), 'and the turn was marked begun');
});

test('a conversation reopened as another account: the record takes the new launch', () => {
    const { main, launchHomeOf } = require(SCRIPT);
    assert.strictEqual(launchHomeOf('agy --gemini_dir /h/.gemini_b --conversation x'), '/h/.gemini_b');
    assert.strictEqual(launchHomeOf('agy --gemini_dir=/h/.gemini_b'), '/h/.gemini_b');
    assert.strictEqual(launchHomeOf('agy --conversation x'), '');
    assert.strictEqual(launchHomeOf('agy -i use --gemini_dir /x'), '', 'a word of the prompt');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agyhook-'));
    const env = { HOP_HOME: home, HOP_SESSION: 's_dddddddddd' };
    const prev = process.env.HOP_HOME;
    process.env.HOP_HOME = home;
    const id = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
    try {
        main('SessionStart', JSON.stringify({ conversationId: id }), env, () => 'agy --dangerously-skip-permissions');
        assert.strictEqual(read(home, 'agy', 's_dddddddddd').launchCmd, 'agy --dangerously-skip-permissions');
        // Reopened on another account: its first call files the new launch.
        main('PreInvocation', JSON.stringify({ conversationId: id, invocationNum: 0 }), env, () => `agy --gemini_dir /h/.gemini_b --conversation ${id}`);
        assert.strictEqual(read(home, 'agy', 's_dddddddddd').launchCmd, `agy --gemini_dir /h/.gemini_b --conversation ${id}`);
        // Same account, other flags (hop's edit of --model): left alone.
        const rec = read(home, 'agy', 's_dddddddddd');
        fs.writeFileSync(path.join(home, 'claude-sessions', 's_dddddddddd.agy'), JSON.stringify({ ...rec, launchCmd: `${rec.launchCmd} --model gemini-4-neon-xhigh` }));
        main('PreInvocation', JSON.stringify({ conversationId: id, invocationNum: 0 }), env, () => `agy --gemini_dir /h/.gemini_b --conversation ${id}`);
        assert.match(read(home, 'agy', 's_dddddddddd').launchCmd, /--model gemini-4-neon-xhigh$/);
        // Back on the default: no folder named.
        main('PreInvocation', JSON.stringify({ conversationId: id, invocationNum: 0 }), env, () => `agy --conversation ${id}`);
        assert.strictEqual(read(home, 'agy', 's_dddddddddd').launchCmd, `agy --conversation ${id}`);
    } finally {
        if (prev === undefined) delete process.env.HOP_HOME; else process.env.HOP_HOME = prev;
    }
});

test("the question for Answers is the transcript's last USER_INPUT, without agy's metadata", () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { lastUserInput } = require('../scripts/antigravity-hook.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agyq-'));
  const tp = path.join(dir, 'transcript.jsonl');
  const rec = (o) => JSON.stringify(o) + '\n';
  fs.writeFileSync(tp, rec({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nfirst\n</USER_REQUEST>' })
    + rec({ type: 'PLANNER_RESPONSE', content: 'ok' })
    + rec({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nis the run done?\nand the plot\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x\n</ADDITIONAL_METADATA>' })
    + rec({ type: 'PLANNER_RESPONSE', content: 'Yes.' }));
  assert.equal(lastUserInput({ transcriptPath: tp }), 'is the run done?\nand the plot');
  assert.equal(lastUserInput({}), '');
  fs.rmSync(dir, { recursive: true, force: true });
});
