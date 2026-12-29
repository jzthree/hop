'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const chat = require('../lib/session-chat');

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
