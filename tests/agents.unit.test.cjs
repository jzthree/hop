'use strict';
// lib/agents: what hop needs to know of an agent that has one file here, and
// the hook they share. The Grok samples are shaped as Grok Build 1.0.122 wrote
// and drew them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const agents = require('../lib/agents');
const chat = require('../lib/session-chat');
const { keptFlags } = require('../lib/agents/flags');
const hookScript = require('../scripts/agent-hook');
const { extractConversation } = require('../scripts/trajectory-extract');

const ID = '01a2cf8f-f0b7-7a11-ac49-44a0991156ff';
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-agents-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('every agent file has all that hop asks of one', () => {
    for (const a of agents.all) {
        for (const k of ['id', 'name', 'title', 'command']) assert.equal(typeof a[k], 'string', `${a.id}.${k}`);
        assert.match(a.id, /^[a-z][a-z0-9-]{1,30}$/);
        assert.match(a.color.light, /^#[0-9a-f]{6}$/i); assert.match(a.color.dark, /^#[0-9a-f]{6}$/i);
        assert.ok(['now', 'queue'].includes(a.enter)); assert.equal(typeof a.stopKey, 'string');
        for (const k of ['interactive', 'exists', 'resume', 'fork', 'start', 'transcript', 'parse', 'readScreen']) assert.equal(typeof a[k], 'function', `${a.id}.${k}`);
        for (const k of ['install', 'remove', 'installed', 'path', 'event']) assert.equal(typeof a.hook[k], 'function', `${a.id}.hook.${k}`);
        assert.ok(!agents.BUILT_IN.includes(a.id));
        assert.equal(agents.byLaunch(`X=1 command /usr/local/bin/${a.command} --flag`).id, a.id);
        assert.equal(require('../lib/session-identity').isAgentCommand(`${a.command} --flag`), true);
        assert.equal(a.exists({ agent: a.id, sessionId: 'nothing-of-the-kind', home: '/nowhere' }), false);
        // A first prompt is one argument, whatever is in it.
        assert.ok(a.start("it's $(x)", a.command).endsWith(`'it'\\''s $(x)'`));
    }
    assert.equal(agents.byLaunch('vim grok.txt'), null);
});

test('flags kept for a resume: known ones, once, and never a prompt\'s words', () => {
    const spec = { alone: ['--yes'], valued: ['-m', '--mode'], skip: ['--resume'] };
    assert.deepEqual(keptFlags('x --yes --resume abc -m one --yes -m two --other', spec), ['--yes', '-m two']);
    assert.deepEqual(keptFlags('x --mode=ask do it --yes', spec), ['--mode ask']);
    assert.deepEqual(keptFlags('x -m $(id) --yes', spec), ['--yes']);
});

const grok = agents.get('grok');
const at = (ms, update, meta = {}) => JSON.stringify({ timestamp: ms / 1000, method: 'session/update', params: { sessionId: ID, update, _meta: { agentTimestampMs: ms, ...meta } } });
const T = 1798778647000;
const LINES = [
    at(T, { sessionUpdate: 'hook_execution', event_name: 'session_start' }),
    at(T + 1, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'read the sample' }, _meta: { modelId: 'grok-5', promptIndex: 0 } }),
    at(T + 2, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'A file. ' } }),
    at(T + 3, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Read it.' } }),
    at(T + 4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'I will ' } }),
    at(T + 5, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'read it.' } }),
    at(T + 6, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'run_terminal_command', rawInput: { variant: 'Bash', command: 'cat a.txt' }, _meta: { 'x.ai/tool': { name: 'run_terminal_command' } } }),
    at(T + 7, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: 'Execute `cat a.txt`', content: [] }),
    at(T + 406, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { output_for_prompt: 'exit: 0\nalpha\n', exit_code: 0 } }),
    at(T + 410, { sessionUpdate: 'tool_call', toolCallId: 'c2', rawInput: { file_path: '/w/a.txt', old_string: 'alpha', new_string: 'beta' }, _meta: { 'x.ai/tool': { name: 'search_replace' } } }),
    at(T + 420, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'no such file' } }] }),
    at(T + 430, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It says alpha.' } }),
    at(T + 440, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '[hop] From worker (s_0123456789): all done' } }),
    at(T + 450, { sessionUpdate: 'tool_call', toolCallId: 'c3', rawInput: { target_file: '/w/b/c.txt' }, _meta: { 'x.ai/tool': { name: 'read_file' } } }),
    at(T + 460, { sessionUpdate: 'turn_completed', stop_reason: 'cancelled' })
];

test('a Grok conversation as Chat shows it, and as another agent is handed it', async (t) => {
    const { items, model } = chat.parseTranscriptLines(LINES, { agent: 'grok' });
    assert.equal(model, 'grok-5');
    assert.deepEqual(items.map((i) => [i.kind, i.text || i.markdown || i.label, i.status || i.origin || i.progress]), [
        ['user', 'read the sample', 'you'],
        ['thinking', 'A file. Read it.', undefined],
        ['assistant', 'I will read it.', true],
        ['tool', 'Run cat a.txt', 'done'],
        ['tool', 'Edit w/a.txt', 'error'],
        ['assistant', 'It says alpha.', undefined],
        ['user', items[6].text, 'agent'],
        ['tool', 'Read b/c.txt', 'error']
    ]);
    const [run, edit] = items.filter((i) => i.kind === 'tool');
    assert.equal(run.output, 'alpha\n'); assert.equal(run.durationMs, 400); assert.equal(run.category, 'exec');
    assert.match(edit.diff.patch, /- alpha\n\+ beta/); assert.equal(edit.output, 'no such file');
    assert.ok(items[0].pos > 0, 'a message knows its place in the file');
    const file = path.join(tmp(t), 'updates.jsonl');
    fs.writeFileSync(file, LINES.join('\n') + '\n');
    const doc = await extractConversation(file, { tool: 'grok', cwd: '/w' });
    assert.equal(doc.totalTurns, 2);
    assert.match(doc.text, /read the sample[\s\S]*Run cat a\.txt[\s\S]*It says alpha\./);
});

test('Grok: what is a session, where it is, and how it comes back', (t) => {
    assert.ok(grok.interactive('grok')); assert.ok(grok.interactive('grok --always-approve explain -p'.replace(' -p', '')));
    for (const c of ['grok -p hi', 'grok --single hi', 'grok agent stdio', 'grok login', 'grok --prompt-file x']) assert.equal(grok.interactive(c), false, c);
    const home = tmp(t), dir = path.join(home, 'sessions', '%2Fw', ID);
    const rec = { agent: 'grok', sessionId: ID, home, launchCmd: 'grok --always-approve -m grok-5 --resume old fix the tests' };
    assert.equal(agents.restorePlan(rec, '/w', {}).command, null);
    assert.match(agents.restorePlan(rec, '/w', {}).warning, /no longer on this computer/);
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'updates.jsonl'), '');
    assert.equal(grok.transcript(rec), path.join(dir, 'updates.jsonl'));
    assert.deepEqual(agents.restorePlan(rec, '/w', {}), { command: `GROK_HOME='${home}' grok --resume ${ID} --always-approve -m grok-5`, cwd: '/w', agent: 'grok' });
    assert.match(agents.restorePlan(rec, '/w', { HOP_GROK_BIN: '/t/grok' }).command, / \/t\/grok --resume /);
    assert.match(grok.fork(rec, 'grok'), /--fork-session$/);
    assert.equal(agents.validRecord({ agent: 'grok', sessionId: "x'; rm -rf" }), null);
    assert.equal(agents.validRecord({ agent: 'claude', sessionId: ID }), null);
});

test('Grok\'s screen: its box, a question over it, a turn under way', () => {
    const box = { strategy: 'box', found: true };
    assert.deepEqual(grok.readScreen({ screen: ['  ╭───╮', '  │ ❯ │', '  ╰───╯'], state: box }), { box: true, menu: false, working: false });
    const ask = ['  ┃  ›  Run it', '  ┃  1 (○) Always allow: x', '  ┃  3 (●) Yes, proceed', '  ┃    (○) Yes, and don\'t ask again'];
    assert.deepEqual(grok.readScreen({ screen: ask, state: { strategy: 'none' } }), { box: false, menu: true, working: false });
    assert.equal(grok.readScreen({ screen: ['   ⠦ Waiting for response… 0.7s            1.3s ⇣15 [stop]'], state: box }).working, true);
});

test('a framed box is read whole, without its frame', async () => {
    const { readComposerFromSerialized, loadHeadlessTerminal } = require('../lib/composer');
    assert.ok(loadHeadlessTerminal(), 'a terminal to replay into');
    const w = 60, row = (s) => `  │ ${s.padEnd(w - 8)} │`;
    const shown = [`  ╭${'─'.repeat(w - 6)}╮`, row('❯ first line'), row('    indented second'), row('  third'), `  ╰${'─'.repeat(w - 20)} Model · auto ─╯`];
    const r = await readComposerFromSerialized(shown.join('\r\n') + '\x1b[4;11H', w, 12, {});
    assert.equal(r.state.strategy, 'box');
    assert.equal(r.full.text, 'first line\n  indented second\nthird');
    const pasted = [shown[0], row('❯ [Pasted: 40 lines]'), shown[4]];
    assert.equal((await readComposerFromSerialized(pasted.join('\r\n') + '\x1b[2;25H', w, 12, {})).full.collapsed, true);
});

test('Grok\'s hooks, filed as hop reads them', (t) => {
    const home = tmp(t), dir = path.join(home, 'claude-sessions');
    const env = { HOP_SESSION: 's_0123456789', HOP_HOME: home, GROK_HOME: '/g' };
    const run = (event, payload, above = { cmd: 'grok --always-approve', tty: 'ttys001' }, e = env) =>
        hookScript.main('grok', event, JSON.stringify({ sessionId: ID, cwd: '/w', ...payload }), e, () => above);
    const read = (ext) => { try { return JSON.parse(fs.readFileSync(path.join(dir, `s_0123456789.${ext}`), 'utf8')); } catch { return null; } };
    // Not a session's own conversation: a script's run, a background service, an agent's helper, outside hop.
    run('SessionStart', {}, { cmd: 'grok -p hi', tty: 'ttys001' });
    run('SessionStart', {}, { cmd: 'grok', tty: null });
    run('SessionStart', {}, null);
    run('SessionStart', { subagentType: 'explore' });
    run('SessionStart', {}, undefined, { HOP_HOME: home });
    assert.equal(fs.existsSync(dir), false);

    run('SessionStart', { source: 'new' });
    assert.deepEqual({ ...read('agent'), updatedAt: 0 }, { agent: 'grok', sessionId: ID, cwd: '/w', home: '/g', launchCmd: 'grok --always-approve', transcriptPath: null, model: null, updatedAt: 0 });
    const began = read('agent').updatedAt;
    run('UserPromptSubmit', { prompt: 'what is it?', transcriptPath: '/g/u.jsonl' });
    assert.equal(read('prompt').text, 'what is it?');
    assert.equal(read('agent').transcriptPath, '/g/u.jsonl');
    assert.equal(read('agent').updatedAt, began, 'learning its file does not make it newer than another agent\'s record');
    run('Notification', { notificationType: 'permission_prompt' });
    run('Notification', { notificationType: 'task_complete' });
    assert.equal(read('ask').count, 1); assert.equal(read('ask').type, 'permission_prompt');
    run('Stop', { reason: 'end_turn', lastAssistantMessage: 'It is\nalpha.' });
    assert.deepEqual([read('turn').count, read('turn').lastMessage, read('turn').agent], [1, 'It is alpha.', 'grok']);
    assert.deepEqual([read('answer').text, read('answer').question], ['It is\nalpha.', 'what is it?']);
    run('Stop', { reason: 'shutdown' });
    run('StopCancelled', {});
    assert.equal(read('turn').count, 1, 'closing it, or stopping it, finishes no turn');
    run('StopFailure', { error: 'rate_limit', errorDetails: 'Too many requests' });
    assert.equal(read('turn').count, 2); assert.equal(read('answer').count, 1);
});

test('Grok\'s hook file goes in and out of its own folder only', (t) => {
    const was = process.env.GROK_HOME; process.env.GROK_HOME = tmp(t);
    t.after(() => { if (was === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = was; });
    assert.equal(grok.hook.installed(), false);
    assert.equal(grok.hook.install().already, false); assert.equal(grok.hook.install().already, true);
    const { hooks } = JSON.parse(fs.readFileSync(grok.hook.path(), 'utf8'));
    assert.match(hooks.Stop[0].hooks[0].command, /agent-hook\.js' grok Stop$/);
    assert.equal(grok.hook.remove().already, false); assert.equal(grok.hook.installed(), false);
});

test('hop\'s Claude hook files nothing when it is Grok that runs it', (t) => {
    const home = tmp(t);
    const r = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'claude-session-hook.js')], {
        env: { PATH: process.env.PATH, HOME: home, HOP_HOME: home, HOP_SESSION: 's_0123456789', GROK_SESSION_ID: ID, GROK_HOOK_EVENT: 'session_start' },
        input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: ID, cwd: '/w', source: 'startup' }), encoding: 'utf8'
    });
    assert.equal(r.status, 0);
    assert.equal(fs.existsSync(path.join(home, 'claude-sessions')), false);
});
