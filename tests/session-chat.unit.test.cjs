'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const chat = require('../lib/session-chat');

test('a shared-session message is attributed to its hop in Chat and Answers, including a direct sender', () => {
    const messages = require('../lib/messages');
    const answers = require('../lib/answers');
    for (const [fromName, label] of [['studio', 'ada/studio'], [null, 'ada (direct)']]) {
        const content = messages.typedText({ queued: true, fromPartner: 'ada', fromName, createdBy: 'agent', message: 'Check the layout' });
        assert.ok(content.includes("ada's hop"));
        assert.equal(content.includes('hop send'), !!fromName);
        const item = chat.parseTranscriptLines([JSON.stringify({ type: 'USER_INPUT', content })]).items[0];
        assert.deepEqual([item.origin, item.by, item.text], ['agent', label, 'Check the layout']);
        const d = answers.describe(content);
        assert.deepEqual([d.from, d.by], ['agents', label]);
    }
});

test('chat distinguishes a live decision from the last notification without reading unrelated screens', async () => {
    const now = Date.now();
    const ask = { type: 'question', at: now - 2000, message: 'Which build?' };
    const activity = { turnAt: now - 10_000, promptAt: now - 5000 };
    const noRead = () => assert.fail('unrelated screen read');
    for (const skip of [null, { ...ask, type: 'notify' }, { ...ask, type: 'notification' },
        { ...ask, at: null }, { ...ask, at: now - 6000 }]) {
        assert.equal(await chat.pendingChatAsk(skip, activity, noRead, now), null);
    }
    assert.equal(await chat.pendingChatAsk(ask, { turnAt: now }, noRead, now), null);
    const read = (state, working) => () => ({ state, working });
    assert.equal(await chat.pendingChatAsk(ask, activity, read({ found: true }), now), null);
    assert.equal(await chat.pendingChatAsk(ask, activity, read({}, true), now), null);
    for (const type of ['permission', 'question', 'permission_prompt', 'plan', 'elicitation_dialog']) {
        const pending = await chat.pendingChatAsk({ ...ask, type }, activity, read({ menu: true }), now);
        assert.deepEqual(pending, { type, reason: 'Which build?', at: ask.at });
    }
    assert.equal(await chat.pendingChatAsk(ask, activity, () => null, now + 3600_000), null);
    assert.ok(await chat.pendingChatAsk(ask, activity, read({ menu: true }), now + 3600_000));
});

test('parses Claude Code transcript: user, thinking, tool_use + tool_result diff, assistant, views, origins', () => {
    const lines = [
        JSON.stringify({
            type: 'user',
            uuid: 'u1',
            timestamp: '2026-12-28T01:00:00Z',
            message: { role: 'user', content: 'Fix the bug in app.js' }
        }),
        JSON.stringify({
            type: 'user',
            uuid: 'u-meta',
            isMeta: true,
            message: { role: 'user', content: 'internal meta' }
        }),
        JSON.stringify({
            type: 'assistant',
            timestamp: '2026-12-28T01:00:02Z',
            requestedModel: 'claude-opus-4-6',
            thinkingDurationMs: 1850,
            message: {
                role: 'assistant',
                content: [
                    { type: 'thinking', thinking: 'Let me inspect app.js first.' },
                    { type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: '/repo/src/app.js', old_string: 'const a = 1;', new_string: 'const a = 2;' } }
                ]
            }
        }),
        JSON.stringify({
            type: 'user',
            timestamp: '2026-12-28T01:00:03Z',
            message: {
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Edited /repo/src/app.js' }]
            }
        }),
        JSON.stringify({
            type: 'assistant',
            timestamp: '2026-12-28T01:00:04Z',
            message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'Updated `app.js`.\nView: https://hop.example.com/view/s_abc/report.html/inline' }]
            }
        }),
        JSON.stringify({
            type: 'user',
            uuid: 'u2',
            timestamp: '2026-12-28T01:01:00Z',
            message: { role: 'user', content: '[hop message from session "surf" (a Codex agent, not your user)] Check the new plot' }
        })
    ];

    const res = chat.parseTranscriptLines(lines, { agent: 'claude' });
    assert.equal(res.agent, 'claude');
    assert.equal(res.model, 'claude-opus-4-6');
    assert.equal(res.items.length, 5);

    assert.equal(res.items[0].kind, 'user');
    assert.equal(res.items[0].origin, 'you');
    assert.equal(res.items[0].text, 'Fix the bug in app.js');

    assert.equal(res.items[1].kind, 'thinking');
    assert.equal(res.items[1].durationMs, 1850);

    assert.equal(res.items[2].kind, 'tool');
    assert.equal(res.items[2].status, 'done');
    assert.equal(res.items[2].label, 'Edit src/app.js');
    assert.match(res.items[2].diff.patch, /- const a = 1;/);
    assert.match(res.items[2].diff.patch, /\+ const a = 2;/);

    assert.equal(res.items[3].kind, 'assistant');
    assert.equal(res.items[3].views.length, 1);
    assert.equal(res.items[3].views[0].name, 'report.html');

    assert.equal(res.items[4].kind, 'user');
    assert.equal(res.items[4].origin, 'agent');
    assert.equal(res.items[4].by, 'surf');
    assert.equal(res.items[4].text, 'Check the new plot');
});

test('leaves out Claude Code\'s own summary of a long conversation, and views a tool only quoted', () => {
    const row = (type, message, more) => JSON.stringify({ type, timestamp: '2026-12-28T01:00:00Z', message, ...more });
    const run = (id, content) => [
        row('assistant', { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'x' } }] }),
        row('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] })
    ];
    const res = chat.parseTranscriptLines([
        row('user', { role: 'user', content: 'This session is being continued from a previous conversation.' }, { isCompactSummary: true }),
        row('user', { role: 'user', content: 'Carry on' }, { uuid: 'u' }),
        ...run('t1', 'const v = { href: "/view/review/timing.html" };\nhttps://hop.example.com/view/s_a/old.html'),
        ...run('t2', '\u001b[0m\nView: https://hop.example.com/view/s_a/new.html/inline\nSession: s_a')
    ], { agent: 'claude' });
    assert.deepEqual(res.items.filter((i) => i.kind === 'user').map((i) => i.text), ['Carry on']);
    assert.deepEqual(res.items.filter((i) => i.kind === 'tool').map((i) => (i.views || []).map((v) => v.name)), [[], ['new.html']]);
});

test('parses Codex rollout transcript: skips harness context, links tool calls/outputs, captures reasoning', () => {
    const lines = [
        JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-28T02:00:00Z',
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n<cwd>/tmp</cwd>\n</environment_context>' }] }
        }),
        JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-28T02:00:01Z',
            payload: { type: 'message', id: 'm1', role: 'user', content: [{ type: 'input_text', text: 'Run the test suite' }] }
        }),
        JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-28T02:00:02Z',
            payload: { type: 'reasoning', id: 'r1', summary: [{ type: 'summary_text', text: 'Running npm test now' }] }
        }),
        JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-28T02:00:03Z',
            payload: { type: 'custom_tool_call', call_id: 'call_1', name: 'exec_command', input: JSON.stringify({ cmd: 'npm test' }) }
        }),
        JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-28T02:00:05Z',
            payload: { type: 'custom_tool_call_output', call_id: 'call_1', output: JSON.stringify({ output: 'ok 12 tests', metadata: { exit_code: 0, duration_seconds: 1.4 } }) }
        }),
        JSON.stringify({
            type: 'response_item',
            timestamp: '2026-12-28T02:00:06Z',
            payload: { type: 'message', id: 'm2', role: 'assistant', content: [{ type: 'output_text', text: 'All 12 tests passed.' }] }
        })
    ];

    const res = chat.parseTranscriptLines(lines, { agent: 'codex' });
    assert.equal(res.agent, 'codex');
    assert.equal(res.items.length, 4);
    assert.equal(res.items[0].kind, 'user');
    assert.equal(res.items[0].text, 'Run the test suite');
    assert.equal(res.items[1].kind, 'thinking');
    assert.equal(res.items[1].text, 'Running npm test now');
    assert.equal(res.items[2].kind, 'tool');
    assert.equal(res.items[2].status, 'done');
    assert.equal(res.items[2].output, 'ok 12 tests');
    assert.equal(res.items[2].durationMs, 1400);
    assert.equal(res.items[3].kind, 'assistant');
    assert.equal(res.items[3].markdown, 'All 12 tests passed.');
});

test('parses Antigravity transcript: unwraps USER_REQUEST, pairs PLANNER_RESPONSE tool_calls with GENERIC outputs', () => {
    const lines = [
        JSON.stringify({
            step_index: 0,
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            created_at: '2026-12-28T03:00:00Z',
            content: '<USER_REQUEST>\nSummarize README.md\n</USER_REQUEST>\n<ADDITIONAL_METADATA>now</ADDITIONAL_METADATA>'
        }),
        JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            source: 'MODEL',
            created_at: '2026-12-28T03:00:01Z',
            model: 'gemini-4-neon-xhigh',
            thinking: 'I will read README.md.',
            tool_calls: [{ name: 'read_file', arguments: { Path: '/repo/README.md' } }]
        }),
        JSON.stringify({
            step_index: 2,
            type: 'GENERIC',
            source: 'MODEL',
            status: 'DONE',
            created_at: '2026-12-28T03:00:02Z',
            content: '# hop2\nTerminal sharing for humans and agents.'
        }),
        JSON.stringify({
            step_index: 3,
            type: 'PLANNER_RESPONSE',
            source: 'MODEL',
            created_at: '2026-12-28T03:00:03Z',
            model: 'gemini-4-neon-xhigh',
            content: 'hop2 shares terminals for humans and agents.'
        })
    ];

    const res = chat.parseTranscriptLines(lines, { agent: 'antigravity' });
    assert.equal(res.agent, 'antigravity');
    assert.equal(res.model, 'gemini-4-neon-xhigh');
    assert.equal(res.items.length, 4);
    assert.equal(res.items[0].text, 'Summarize README.md');
    assert.equal(res.items[1].kind, 'thinking');
    assert.equal(res.items[2].kind, 'tool');
    assert.equal(res.items[2].label, 'Read repo/README.md');
    assert.equal(res.items[2].status, 'done');
    assert.match(res.items[2].output, /Terminal sharing/);
    assert.equal(res.items[3].kind, 'assistant');
});

test('only text identified as progress is eligible to fold into Chat activity', () => {
    const progress = (agent, records) => chat.parseTranscriptLines(records.map((x) => JSON.stringify(x)), { agent })
        .items.filter((x) => x.kind === 'assistant').map((x) => !!x.progress);
    const msg = (text, phase) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase, content: [{ text }] } });
    const event = (message) => ({ type: 'event_msg', payload: { type: 'agent_message', phase: 'commentary', message } });
    assert.deepEqual(progress('codex', [
        msg('Looking.', 'commentary'), event('Checking.'), msg('Checking.'),
        event('Different.'), msg('A reply.'), event('Finished.'), msg('Finished.', 'final_answer')
    ]), [true, true, false, false]);

    const claude = (id, ...content) => ({ type: 'assistant', message: { id, content } });
    const text = { type: 'text', text: 'A message.' };
    const tool = { type: 'tool_use', name: 'Read' };
    assert.deepEqual(progress('claude', [
        claude('first', text), claude('second', text), claude('second', tool),
        claude('third', text, tool), claude('fourth', text)
    ]), [false, true, true, false]);
    const agy = (tool_calls) => ({ type: 'PLANNER_RESPONSE', content: 'A message.', tool_calls });
    assert.deepEqual(progress('antigravity', [agy([{ name: 'read_file' }]), agy([]), agy()]), [true, false, false]);
});

test('readSessionChat caches by rev and returns unchanged when file has not moved', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-test-'));
    const f = path.join(tmp, 'transcript.jsonl');
    fs.writeFileSync(f, JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>hello</USER_REQUEST>' }) + '\n');
    try {
        chat.clearCache();
        const first = chat.readSessionChat(f, { agent: 'antigravity' });
        assert.equal(first.transcriptFound, true);
        assert.equal(first.items.length, 1);

        const same = chat.readSessionChat(f, { agent: 'antigravity', sinceRev: first.rev });
        assert.equal(same.unchanged, true);
        assert.equal(same.rev, first.rev);

        fs.appendFileSync(f, JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'hi there' }) + '\n');
        const next = chat.readSessionChat(f, { agent: 'antigravity', sinceRev: first.rev });
        assert.notEqual(next.unchanged, true);
        assert.equal(next.items.length, 2);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('live pages reuse only the matching window and stop before a tool that finished in place', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-page-'));
    const file = path.join(dir, 'rollout-demo.jsonl');
    const append = (payload) => fs.appendFileSync(file, JSON.stringify({ type: 'response_item', payload }) + '\n');
    const prompt = (text) => append({ type: 'message', role: 'user', content: [{ text }] });
    const read = (reuse, limit = 3) => chat.readSessionChat(file, { agent: 'codex', reuse, limit });
    try {
        for (const word of ['one', 'two', 'three']) prompt(word);
        const a = read('1');
        assert.ok(a.page);
        assert.equal(a.shared, undefined);
        append({ type: 'function_call', name: 'exec_command', call_id: 'step', arguments: '{"cmd":"echo ok"}' });
        const b = read(a.page);
        assert.deepEqual(b.shared, { start: 1, count: 2 });
        assert.equal(b.items.length, 1);
        assert.equal(b.items[0].status, 'running');
        const before = read();
        assert.equal(before.page, undefined);
        assert.deepEqual([...a.items.slice(1), ...b.items], before.items);
        append({ type: 'function_call_output', call_id: 'step', output: 'ok' });
        const c = read(b.page);
        assert.deepEqual(c.shared, { start: 0, count: 2 });
        assert.equal(c.items[0].id, b.items[0].id);
        assert.equal(c.items[0].status, 'done');
        assert.equal(b.items[0].status, 'running');
        assert.deepEqual([...before.items.slice(0, 2), ...c.items], read().items);
        assert.deepEqual(read(c.page).shared, { start: 0, count: 3 });
        assert.equal(read(c.page).items.length, 0);
        assert.equal(read(a.page).items.length, 3);
        assert.equal(read(c.page, 2).items.length, 2);
        assert.equal(chat.readSessionChat(file, { before: c.older, reuse: c.page, limit: 3 }).items[0].text, 'one');
        chat.clearCache();
        assert.equal(read(c.page).items.length, 3);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('warm chat reads match a fresh parse through partial lines, rewrites, and a sliding byte boundary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-append-'));
    const file = path.join(dir, 'transcript.jsonl');
    const line = (i, text) => JSON.stringify({ step_index: i, type: 'USER_INPUT', content: text }) + '\r\n';
    const maxBytes = 250;
    let page;
    const check = () => {
        const data = chat.readSessionChat(file, { agent: 'antigravity', maxBytes, reuse: page?.page || '1' });
        const { start, count } = data.shared || { start: 0, count: 0 };
        const items = [...(count ? page.items.slice(start, start + count) : []), ...data.items];
        const bytes = fs.readFileSync(file);
        const offset = bytes.length > maxBytes ? bytes.indexOf(10, bytes.length - maxBytes - 1) + 1 : 0;
        const cold = chat.parseTranscriptLines(bytes.subarray(offset).toString().split('\n'), { agent: 'antigravity', start: offset });
        assert.deepEqual(items, cold.items);
        page = { ...data, items };
    };
    try {
        const split = Buffer.from(line(1, 'a split 文 character'));
        const cut = split.indexOf('文') + 1;
        fs.writeFileSync(file, line(0, 'first'));
        fs.appendFileSync(file, split.subarray(0, cut));
        check();
        fs.appendFileSync(file, split.subarray(cut));
        check();
        fs.writeFileSync(file, line(0, 'other') + split.toString() + line(2, 'no newline yet').trim());
        check();
        assert.equal(page.items[0].text, 'other');
        fs.appendFileSync(file, ' invalid\n');
        check();
        for (let i = 3; i < 22; i++) { fs.appendFileSync(file, line(i, '試験 ' + i)); check(); }
        fs.writeFileSync(file, line(0, 'replaced'));
        check();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('Chat keeps generated message IDs stable as the byte window advances', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-window-'));
    const file = path.join(dir, 'rollout-demo.jsonl');
    const line = (n) => JSON.stringify({ type: 'response_item', payload: {
        type: 'message', role: 'assistant', content: [{ text: '測試 ' + n }]
    } }) + '\r\n\n';
    const read = () => chat.readSessionChat(file, { agent: 'codex', maxBytes: 600 }).items;
    try {
        fs.writeFileSync(file, Array.from({ length: 9 }, (_, i) => line(i)).join(''));
        const before = read();
        fs.appendFileSync(file, line(9));
        const after = read();
        assert.notEqual(before[0].markdown, after[0].markdown);
        const same = after.find((it) => it.markdown === '測試 8');
        assert.equal(same.id, before.at(-1).id);
        assert.ok(!before.some((it) => it.id === after.at(-1).id));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('older pages keep each prompt once across byte boundaries and concurrent appends', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-pages-'));
    const file = path.join(dir, 'rollout-demo.jsonl');
    const line = (text) => JSON.stringify({ type: 'response_item', payload: {
        type: 'message', role: 'user', content: [{ text }]
    } }) + '\r\n';
    const prompts = Array.from({ length: 65 }, (_, i) => 'Check 項目 ' + i);
    try {
        for (const maxBytes of [248, 529, 683, 4850, 20000]) {
            fs.writeFileSync(file, prompts.map(line).join(''));
            const read = (before) => chat.readSessionChat(file, { maxBytes, before, limit: 3 });
            let page = read();
            const seen = page.items;
            const cursor = page.older;
            assert.ok(cursor);
            fs.appendFileSync(file, line('New question'));
            for (let i = 0; page.older && i < 80; i++) {
                page = read(page.older);
                assert.ok(page.items.length <= 3);
                seen.unshift(...page.items);
            }
            assert.equal(page.hasMore, false);
            assert.deepEqual(seen.map((m) => m.text), prompts);
            assert.equal(new Set(seen.map((m) => m.id)).size, seen.length);
            assert.equal(read('invalid').expired, true);
            fs.writeFileSync(file, '');
            assert.equal(read(cursor).expired, true);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a page starting mid-turn carries its origin across item, byte and live update boundaries', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-turn-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'transcript.jsonl');
    const line = (step_index, type, content, extra = {}) => JSON.stringify({ step_index, type, content, ...extra }) + '\n';
    const prompt = line(1, 'USER_INPUT', '[hop check-back] Check the build');
    const reply = line(2, 'PLANNER_RESPONSE', 'Build finished.', { thinking: 'Inspect the log' });
    const read = (opts = {}) => chat.readSessionChat(file, { agent: 'antigravity', limit: 2, ...opts });
    fs.writeFileSync(file, prompt + reply);
    const maxBytes = Buffer.byteLength(reply);
    assert.equal(read({ maxBytes }).turnStart, 'agent');
    assert.equal(read({ maxBytes, from: Buffer.byteLength(prompt) }).turnStart, undefined);

    const page = read({ reuse: '1' });
    assert.deepEqual(page.items.map((x) => x.kind), ['thinking', 'assistant']);
    assert.equal(page.turnStart, 'agent');
    assert.equal(read({ before: page.older }).turnStart, undefined);

    fs.appendFileSync(file, line(3, 'USER_INPUT', 'What changed?'));
    const next = read({ reuse: page.page });
    assert.deepEqual(next.shared, { start: 1, count: 1 });
    assert.equal(next.turnStart, 'agent'); // applies to the reused reply, before the new prompt
    fs.appendFileSync(file, line(4, 'USER_INPUT', '[hop check-back] Check again') +
        line(5, 'PLANNER_RESPONSE', 'One test passed.', { thinking: 'Looking again' }));
    assert.equal(read().turnStart, 'interrupted');
    assert.equal(read({ limit: 3 }).turnStart, 'waiting');
    fs.appendFileSync(file, line(6, 'PLANNER_RESPONSE', 'All tests passed.'));
    assert.equal(read({ limit: 1 }).turnStart, undefined);
});

test('chat attributes tagged check-backs to automation and keeps the original text', () => {
    const text = '[hop check-back] [build-watch] Read the test results';
    const message = chat.parseTranscriptLines([JSON.stringify({ type: 'USER_INPUT', content: text })]).items[0];
    assert.equal(message.origin, 'checkback');
    assert.equal(message.text, text);
});

test('Codex file change maps show each edited path, including moves, additions and deletions', () => {
    const patch = '@@ -2 +2 @@\n-slow\n+fast\n';
    const event = { type: 'event_msg', payload: {
        type: 'item_completed', started_at_ms: 10, completed_at_ms: 90,
        item: { type: 'FileChange', id: 'edit1', status: 'completed', changes: {
            '/repo/lib/app.js': { type: 'update', unified_diff: patch, move_path: null },
            'src/a.js': { type: 'update', unified_diff: patch, move_path: 'src/b.js' },
            'notes/a.md': { type: 'add', content: 'One\nTwo\n' },
            'notes/b.md': { type: 'delete', content: 'Old\n' }
        } }
    } };
    const { items } = chat.parseTranscriptLines([event, event], { agent: 'codex' });
    assert.equal(items.length, 4);
    assert.equal(new Set(items.map(it => it.id)).size, 4);
    assert.ok(items.every(it => it.category === 'edit' && it.status === 'done' && it.durationMs === 80));
    assert.equal(items[0].label, 'Edit lib/app.js');
    assert.deepEqual(items[0].diff, { path: '/repo/lib/app.js', patch });
    assert.match(items[1].label, /src\/a.js.*src\/b.js/);
    assert.match(items[1].diff.path, /src\/a.js.*src\/b.js/);
    assert.equal(items[2].label, 'Add notes/a.md');
    assert.match(items[2].diff.patch, /\+ One\n\+ Two$/);
    assert.equal(items[3].label, 'Delete notes/b.md');
    assert.match(items[3].diff.patch, /- Old$/);
});

test('Codex file change lists, tool results and failures keep their identity and context', () => {
    const complete = (item) => ({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'fileChange', ...item } } });
    const { items } = chat.parseTranscriptLines([
        complete({ id: 'first', changes: [{ path: 'test.js', diff: '-x\n+y' }, { path: 'lib/a', diff: '+z' }] }),
        { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'second', input: '*** Begin Patch\n*** Update File: nope.js\n+new\n*** End Patch' } },
        complete({ id: 'second', status: 'failed', stderr: 'Patch failed', changes: { 'nope.js': { type: 'update', unified_diff: '' } } }),
        complete({ id: 'third', changes: {}, status: 'declined' })
    ], { agent: 'codex' });
    assert.equal(items.length, 4);
    assert.deepEqual(items[0].diff, { path: 'test.js', patch: '-x\n+y' });
    assert.deepEqual(items[1].diff, { path: 'lib/a', patch: '+z' });
    assert.equal(items[2].status, 'error');
    assert.equal(items[2].output, 'Patch failed');
    assert.equal(items[3].status, 'error');
    assert.doesNotMatch(items[3].label, /^Edit files$/);
});

test('Codex patch completion replaces the matching proposal and survives generic success output', () => {
    const changes = { 'src/app.js': { type: 'update', unified_diff: '@@ -1 +1 @@\n-before\n+after' } };
    for (const completion of [
        { type: 'patch_apply_end', call_id: 'call', changes, success: false, stderr: 'Not applied' },
        { type: 'item_completed', item: { id: 'item', type: 'FileChange', changes, status: 'failed', stderr: 'Not applied' } }
    ]) {
        const result = chat.parseTranscriptLines([
            { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', id: 'item',
                call_id: 'call', input: '*** Begin Patch\n*** Update File: src/app.js\n+proposed\n*** End Patch' } },
            { type: 'event_msg', payload: completion },
            { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call', output: 'Done' } }
        ], { agent: 'codex' });
        assert.equal(result.items.length, 1);
        const [edit] = result.items;
        assert.equal(edit.id, 'call');
        assert.equal(edit.diff.patch, changes['src/app.js'].unified_diff);
        assert.equal(edit.status, 'error');
        assert.equal(edit.output, 'Not applied');
    }
});

test('Antigravity labels escaped commands before truncation and recognizes edit variants', () => {
    const command = "python3 - <<'PY'\nprint(\"a\")\nPY\ngrep 'x\\|y' a.txt";
    const { items } = chat.parseTranscriptLines([
        { type: 'PLANNER_RESPONSE', tool_calls: [
            { name: 'run_command', args: { CommandLine: JSON.stringify(command) } },
            { name: 'edit_file', args: { Path: 'src/a', Edits: [{ Target: '"old"', Replacement: '"new"' }] } },
            { name: 'replace_file_content', args: { TargetFile: 'src/b', TargetContent: 'old', ReplacementContent: 'new' } },
            { name: 'multi_replace_file_content', arguments: JSON.stringify({ TargetFile: 'src/c', ReplacementChunks: [
                { TargetContent: 'aa', ReplacementContent: 'ab' }, { TargetContent: 'ba', ReplacementContent: 'bb' }
            ] }) },
            { name: 'write_to_file', args: { TargetFile: 'src/d', CodeContent: 'first line\nnext line' } },
            { name: 'write_file', args: { Path: 'src/e', Content: 'a\nb' } }
        ] },
        ...Array.from({ length: 6 }, () => ({ type: 'GENERIC', content: 'Done' }))
    ], { agent: 'antigravity' });
    assert.equal(items[0].label, "Run python3 - <<'PY'");
    assert.equal(items[0].input.CommandLine, command);
    assert.ok(items.slice(1).every(it => it.category === 'edit' && it.status === 'done'));
    assert.deepEqual(items.slice(1).map(it => it.label), ['Edit src/a', 'Edit src/b', 'Edit src/c', 'Write src/d', 'Write src/e']);
    assert.match(items[1].diff.patch, /- "old"\n\+ "new"/);
    assert.match(items[2].diff.patch, /- old\n\+ new/);
    assert.match(items[3].diff.patch, /- aa\n\+ ab\n@@\n- ba\n\+ bb/);
    assert.equal(chat.buildToolLabel('bash', { command: "printf '\\n'" }), "Run printf '\\n'");
    const label = chat.buildToolLabel;
    // What is run, not the shell and settings around it.
    assert.equal(label('shell', { command: ['/bin/zsh', '-lc', 'set -eo pipefail; umask 027; export A=1 B=2\ncd /x && npm test'] }), 'Run npm test');
    assert.equal(label('bash', { command: 'X=1 make' }), 'Run X=1 make');
    assert.equal(label('bash', { command: 'cd /x' }), 'Run cd /x');
    assert.equal(label('bash', { command: 'D=$K/base; N=$(date); ls $D' }), 'Run N=$(date); ls $D');
    // Codex's scripts are named by what they call.
    assert.equal(label('exec', 'const r = await tools.exec_command({cmd: "cd /x; rg \\"a b\\" src", workdir: "/x"}); text(r)'), 'Run rg "a b" src');
    assert.equal(label('exec', 'await eval(load("kg"))(`cat a.txt\ndate`,180)'), 'Run cat a.txt');
    assert.equal(label('exec', "text(await tools.write_stdin({session_id:1,chars:'',max_output_tokens:240}))"), 'Wait for a running command');
    assert.equal(label('exec', 'await tools.web_search({q: "x"})'), 'Web search');
    assert.equal(label('exec', 'text(1)'), 'Run a script');
    // agy's arguments keep their own quotation marks.
    assert.equal(label('run_command', { toolSummary: '"Check the \\"cold\\" build"' }), 'Check the "cold" build');
    assert.equal(label('read_file', { Path: '"/a/src/b.js"' }), 'Read src/b.js');
});

test('Claude multiple edits include all replacements and prefer the returned structured patch', () => {
    const edits = [{ old_string: 'before', new_string: 'after' }, { old_string: 'another', new_string: '' }];
    const call = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'MultiEdit', input: { file_path: 'lib/math', edits } }] } };
    const result = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'Done' }] },
        toolUseResult: { filePath: 'lib/math', structuredPatch: [{ oldStart: 8, newStart: 8, oldLines: 3, newLines: 2,
            lines: [' unchanged', '-before', '+after', '-another'] }] } };
    assert.match(chat.parseTranscriptLines([call], { agent: 'claude' }).items[0].diff.patch, /- before\n\+ after\n@@\n- another/);
    assert.match(chat.parseTranscriptLines([call, result], { agent: 'claude' }).items[0].diff.patch, /@@ -8,3 \+8,2 @@\n unchanged/);
});

test('a message typed while Claude works waits in its queue, then takes its place in the chat', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const row = (o) => JSON.stringify({ timestamp: at, version: '2.1.358', ...o });
    const typed = [
        row({ type: 'user', uuid: 'u1', message: { content: 'Start the build' } }),
        row({ type: 'queue-operation', operation: 'enqueue', content: 'Use the small set' }),
        row({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>b1</task-id>' }),
        row({ type: 'queue-operation', operation: 'enqueue', content: 'And plot it' })
    ];
    const read = [
        row({ type: 'attachment', uuid: 'q1', attachment: { type: 'queued_command', prompt: 'Use the small set', commandMode: 'prompt', origin: { kind: 'human' } } }),
        row({ type: 'queue-operation', operation: 'remove', content: 'Use the small set', reason: 'absorbed_mid_turn' }),
        row({ type: 'attachment', uuid: 'q2', attachment: { type: 'queued_command', prompt: '<task-notification>', commandMode: 'task-notification' } }),
        row({ type: 'queue-operation', operation: 'dequeue' })
    ];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-queue-'));
    try {
        const file = path.join(dir, 'a.jsonl');
        fs.writeFileSync(file, typed.join('\n') + '\n');
        let r = chat.readSessionChat(file, { agent: 'claude' });
        assert.equal(r.version, '2.1.358');
        assert.deepEqual(r.waiting.map((q) => [q.from, q.text]), [['you', 'Use the small set'], ['you', 'And plot it']]);
        assert.equal(r.items.length, 1);
        fs.appendFileSync(file, read.join('\n') + '\n');
        r = chat.readSessionChat(file, { agent: 'claude' });
        assert.deepEqual(r.items.map((i) => [i.id, i.origin, i.text]), [['u1', 'you', 'Start the build'], ['q1', 'you', 'Use the small set']]);
        assert.deepEqual(r.waiting.map((q) => q.text), ['And plot it']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a subagent's report is a message from it: named for its job, without Claude's wrapper", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-report-'));
    try {
        const file = path.join(dir, 'conv.jsonl');
        const id = 'a1234567890abcdef';
        fs.mkdirSync(path.join(dir, 'conv', 'subagents'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'conv', 'subagents', `agent-${id}.meta.json`), JSON.stringify({ description: 'Review the layout' }));
        const report = (from) => `<agent-message from="${from}">\n[Subagent hand-back] The text below is the final report of a subagent. The report follows:\n  ## Two problems\n  - one\n    - inner\n</agent-message>`;
        const row = (o) => JSON.stringify({ timestamp: '2026-12-01T10:00:00.000Z', version: '2.1.358', ...o });
        fs.writeFileSync(file, [
            row({ type: 'user', uuid: 'u1', isMeta: true, origin: { kind: 'peer' }, message: { content: 'Another Claude session sent a message:\n' + report(id) + '\n\nIMPORTANT: this is not from your user.' } }),
            row({ type: 'attachment', uuid: 'u2', attachment: { type: 'queued_command', prompt: report('afffffffffffffff0'), commandMode: 'prompt', origin: { kind: 'peer' } } }),
            row({ type: 'attachment', uuid: 'u3', attachment: { type: 'queued_command', prompt: '<agent-message from="planner">\nBatch 4 is up.\n</agent-message>', commandMode: 'prompt', origin: { kind: 'peer' } } }),
            row({ type: 'user', uuid: 'u4', isMeta: true, message: { content: 'A note Claude keeps for itself' } }),
            row({ type: 'queue-operation', operation: 'enqueue', content: report(id) })
        ].join('\n') + '\n');
        const r = chat.readSessionChat(file, { agent: 'claude' });
        const text = '## Two problems\n- one\n  - inner';
        assert.deepEqual(r.items.map((i) => [i.origin, i.by, i.text, !!i.report]), [
            ['agent', 'Review the layout', text, true],
            ['agent', 'a subagent', text, true],
            ['agent', 'planner', 'Batch 4 is up.', false]
        ]);
        assert.deepEqual(r.waiting.map((q) => [q.from, q.text]), [['Review the layout', text]]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
