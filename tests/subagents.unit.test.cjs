'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listSubagents, findSubagent, LOST_MS } = require('../lib/subagents');
const chat = require('../lib/session-chat');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-subagents-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const T = '2026-12-28T01:00:00Z';
const put = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); return file; };
const states = (list) => Object.fromEntries(list.map((a) => [a.name, a.state]));

test("Claude: each agent it sent out, what it is on, and its report as its answer", () => {
    const main = put(path.join(dir, 'claude', 'c1.jsonl'), [
        { type: 'assistant', timestamp: T, message: { content: [{ type: 'tool_use', id: 'call_1', name: 'Agent', input: { description: 'Check the docs', prompt: 'x' } }] } }]);
    assert.equal(chat.readSessionChat(main, { agent: 'claude' }).items[0].sub, 'call_1');
    assert.deepEqual(listSubagents(main, 'claude'), []);
    const sub = (id, name, call, rows) => {
        const base = path.join(dir, 'claude', 'c1', 'subagents', `agent-${id}`);
        fs.mkdirSync(path.dirname(base), { recursive: true });
        fs.writeFileSync(base + '.meta.json', JSON.stringify({ agentType: 'Explore', description: name, toolUseId: call }));
        return put(base + '.jsonl', [{ type: 'user', timestamp: T, message: { role: 'user', content: 'Read them all' } }, ...rows]);
    };
    const use = (id, name, input) => ({ type: 'assistant', timestamp: T, message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
    const result = (id) => ({ type: 'user', timestamp: T, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
    const busy = sub('a1111111', 'Check the docs', 'call_1', [use('t1', 'Read', { file_path: '/x/guide.md' })]);
    sub('a2222222', 'Count words', 'call_2', [use('t1', 'Read', { file_path: '/x/a.md' }), result('t1'), use('t2', 'SubagentHandback', { message: 'There are **12** words' }), result('t2')]);
    sub('a3333333', 'Plain ending', 'call_3', [{ type: 'assistant', timestamp: T, message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'All good' }] } }]);
    sub('a4444444', 'Cut short', 'call_4', [{ type: 'user', timestamp: T, message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }]);
    const list = listSubagents(main, 'claude');
    assert.deepEqual(states(list), { 'Check the docs': 'running', 'Count words': 'done', 'Plain ending': 'done', 'Cut short': 'stopped' });
    assert.equal(list[0].name, 'Check the docs');
    assert.match(list[0].step, /guide\.md/);
    assert.equal(list[0].startedAt, Date.parse(T));
    assert.match(list.find((a) => a.name === 'Count words').step, /12.* words/);
    // Its CLI closed under it: not at work for ever.
    const old = (Date.now() - LOST_MS - 60_000) / 1000;
    fs.utimesSync(busy, old, old);
    assert.equal(states(listSubagents(main, 'claude'))['Check the docs'], 'stopped');
    const found = findSubagent(main, 'claude', 'call_2');
    assert.equal(found.id, 'a2222222');
    const answer = chat.readSessionChat(found.file, { agent: 'claude', from: found.from }).items.pop();
    assert.deepEqual([answer.kind, answer.markdown], ['assistant', 'There are **12** words']);
    assert.equal(findSubagent(main, 'claude', '../../c1'), null);
});

test("Codex: a rollout that names its parent, without the parent's own history", () => {
    const parent = '01a2b950-0000-7000-8000-000000000001', kid = '01a2b950-0000-7000-8000-000000000002', other = '01a2b950-0000-7000-8000-000000000003';
    const d = new Date(), day = path.join(dir, 'codex', 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    const say = (text) => ({ timestamp: T, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });
    const main = put(path.join(day, `rollout-a-${parent}.jsonl`), [
        { timestamp: T, type: 'session_meta', payload: { id: parent, source: 'cli' } },
        { timestamp: T, type: 'response_item', payload: { type: 'function_call', name: 'spawn_agent', call_id: 'c1', arguments: JSON.stringify({ task_name: 'wiki_editor', message: 'gAAAsecret' }) } }]);
    const call = chat.readSessionChat(main, { agent: 'codex' }).items[0];
    assert.deepEqual([call.sub, call.label, JSON.stringify(call.input).includes('secret')], ['task:wiki_editor', 'Agent: wiki editor', false]);
    const meta = (id, from) => ({ timestamp: T, type: 'session_meta', payload: { id, parent_thread_id: from, source: { subagent: { thread_spawn: { parent_thread_id: from, agent_path: '/root/wiki_editor', agent_nickname: 'Ohm' } } } } });
    const file = put(path.join(day, `rollout-b-${kid}.jsonl`), [meta(kid, parent), say("the parent's words"), { timestamp: T, type: 'event_msg', payload: { type: 'task_started' } }, say('Page edited')]);
    put(path.join(day, `rollout-c-${other}.jsonl`), [meta(other, kid)]);
    assert.deepEqual(states(listSubagents(main, 'codex')), { 'wiki editor': 'running' });
    const found = findSubagent(main, 'codex', 'task:wiki_editor');
    assert.equal(found.id, kid);
    const page = chat.readSessionChat(found.file, { agent: 'codex', from: found.from });
    assert.deepEqual([page.items.map((i) => i.markdown), page.hasMore], [['Page edited'], false]);
    fs.appendFileSync(file, JSON.stringify({ timestamp: T, type: 'event_msg', payload: { type: 'task_complete' } }) + '\n');
    assert.deepEqual(states(listSubagents(main, 'codex')), { 'wiki editor': 'done' });
});

test('Antigravity: the conversation named in the call\'s result', () => {
    const at = (id) => path.join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    const kid = '77d6cb44-0000-4000-8000-000000000002';
    const main = put(at('77d6cb44-0000-4000-8000-000000000001'), [
        { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: T, step_index: 1, tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Careful reader"', Prompt: '"Read"' } }] },
        { type: 'GENERIC', status: 'DONE', created_at: T, step_index: 2, content: `Created the following subagent:\n{\n "conversationId": "${kid}"\n}` }]);
    assert.deepEqual(listSubagents(main, 'antigravity'), []);
    const rows = [{ type: 'USER_INPUT', status: 'DONE', created_at: T, content: '<USER_REQUEST>\nRead\n</USER_REQUEST>' }];
    put(at(kid), rows);
    const [a] = listSubagents(main, 'antigravity');
    assert.match(a.name, /Careful reader/);
    assert.equal(a.state, 'running');
    put(at(kid), [...rows, { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: T, content: 'Read it all' }]);
    assert.deepEqual([listSubagents(main, 'antigravity')[0].state, findSubagent(main, 'antigravity', kid).id], ['done', kid]);
});
