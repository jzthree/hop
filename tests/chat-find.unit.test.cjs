'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findInChat, readChatAfter, readSessionChat } = require('../lib/session-chat.js');

// Stands in for ripgrep: the same pattern, over the same lines.
const offsetsIn = (file) => async (pattern) => {
    const re = new RegExp(pattern, 'i');
    let at = 0;
    return fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => {
        const start = at;
        at += Buffer.byteLength(l) + 1;
        return re.test(l) ? [start] : [];
    });
};

test('words are found anywhere in a long conversation, each with its own page and what follows', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-find-'));
    const file = path.join(dir, 'c.jsonl');
    const said = (text, i) => JSON.stringify({ type: 'assistant', timestamp: new Date(1e12 + i * 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n';
    const texts = Array.from({ length: 4000 }, (_, i) => i === 30 ? 'We keep the **north\nsensor** here, a <b> & "c".' : i === 3990 ? 'North sensor again.' : `Entry ${i} ` + 'x'.repeat(200));
    fs.writeFileSync(file, texts.map(said).join(''));
    const lines = offsetsIn(file);
    try {
        const { hits, more } = await findInChat(file, 'north  sensor', { agent: 'claude', lines });
        assert.equal(more, false);
        assert.deepEqual(hits.map((h) => h.match), ['North sensor', 'north sensor']);
        const page = readSessionChat(file, { agent: 'claude', before: hits[1].cursor, limit: 10 });
        assert.equal(page.items.at(-1).id, hits[1].id);
        const on = readChatAfter(file, hits[1].cursor.split(':').slice(0, 2).join(':'), { agent: 'claude' });
        assert.match(on.items[0].markdown, /^Entry 31 /);
        assert.ok(on.later);
        // Read on to the end: every entry once.
        let seen = on.items.length, next = on.later;
        while (next) { const p = readChatAfter(file, next, { agent: 'claude' }); seen += p.items.length; next = p.later; }
        assert.equal(seen, 4000 - 31);
        assert.equal((await findInChat(file, 'a <b> & "c"', { agent: 'claude', lines })).hits.length, 1);
        assert.equal((await findInChat(file, 'entry', { agent: 'claude', lines, max: 5 })).more, true);
        assert.deepEqual(readChatAfter(file, '1:0'), { expired: true });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('jumping to my last message skips automated prompts and returns only its location', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-last-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'c.jsonl');
    const formats = {
        claude: (text) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt: text } }),
        codex: (text) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }),
        grok: (text) => ({ params: { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } } }),
        antigravity: (text) => ({ type: 'USER_INPUT', content: text })
    };
    for (const [agent, prompt] of Object.entries(formats)) {
        const lines = offsetsIn(file);
        const write = (prompts) => fs.writeFileSync(file, prompts.map((s) => JSON.stringify(prompt(s)) + '\n').join(''));
        const find = () => findInChat(file, '', { agent, lines, lastPrompt: true });
        const automatic = ['[hop check-back] Review', '[hop message from session "worker"] More work'];
        write(automatic);
        assert.deepEqual((await find()).hits, []);
        write(['Earlier café', 'Where did it finish?', ...automatic]);
        const { hits } = await find();
        assert.equal(hits.length, 1);
        const { id, cursor } = hits[0];
        assert.deepEqual(hits[0], { id, cursor });
        const back = readSessionChat(file, { agent, before: cursor });
        assert.equal(back.items.at(-1).text, 'Where did it finish?');
        assert.equal(back.items.at(-1).id, id);
    }
});

test('a quoted message is found by its place and time, with what was said around it', () => {
    const { messageAt } = require('../lib/session-chat.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-at-'));
    const file = path.join(dir, 'c.jsonl');
    try {
        const at = (i) => 1.7e12 + i * 1000;
        const rows = Array.from({ length: 9 }, (_, i) => JSON.stringify(i % 2
            ? { type: 'assistant', timestamp: new Date(at(i)).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `Answer ${i} é` }] } }
            : { type: 'user', uuid: `u${i}`, timestamp: new Date(at(i)).toISOString(), message: { role: 'user', content: `Question ${i}` } }) + '\n');
        fs.writeFileSync(file, rows.join(''));
        const place = (i) => Buffer.byteLength(rows.slice(0, i).join(''));
        const ref = (i, when = i) => `${place(i).toString(36)}.${at(when).toString(36)}`;
        assert.equal(readSessionChat(file, { agent: 'claude' }).items[5].pos, place(5), 'the place Chat is given');
        const said = (r) => [r.before, r.message, r.after].map((l) => l.map((m) => m.text));
        assert.deepEqual(said(messageAt(file, ref(5), { agent: 'claude' })), [['Question 4'], ['Answer 5 é'], ['Question 6']]);
        assert.deepEqual(said(messageAt(file, ref(0), { agent: 'claude', around: 2 })), [[], ['Question 0'], ['Answer 1 é', 'Question 2']]);
        assert.deepEqual(said(messageAt(file, ref(8), { agent: 'claude', around: 0 })), [[], ['Question 8'], []]);
        // Far apart: long tool output lies between a question and its answer.
        const step = (id) => JSON.stringify({ type: 'user', timestamp: new Date(at(1)).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(400_000) }] } }) + '\n';
        const steps = Array.from({ length: 30 }, (_, i) => step(`t${i}`)).join('');
        const far = path.join(dir, 'far.jsonl');
        fs.writeFileSync(far, rows[0] + steps + rows[1] + steps + rows[2]);
        const farRef = `${Buffer.byteLength(rows[0] + steps).toString(36)}.${at(1).toString(36)}`;
        assert.deepEqual(said(messageAt(far, farRef, { agent: 'claude' })), [['Question 0'], ['Answer 1 é'], ['Question 2']]);
        assert.equal(messageAt(file, ref(5, 4), { agent: 'claude' }), null, 'something else is there: another conversation');
        for (const bad of ['', 'x', '../a.b', '1.1', undefined]) assert.equal(messageAt(file, bad, { agent: 'claude' }), null);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an answer to an earlier message is its person's own", () => {
    const { describe } = require('../lib/answers.js');
    assert.equal(describe('> Replying to the message from night-watch of 2026-12-29 14:10 (in full: `hop message 1k3.mabc123`):\n> [hop] Run 12 stopped.\n\nWhy?', {}).from, 'you');
});
