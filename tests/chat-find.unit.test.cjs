'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findInChat, readChatAfter, readSessionChat } = require('../lib/session-chat.js');

test('words are found anywhere in a long conversation, each with its own page and what follows', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-chat-find-'));
    const file = path.join(dir, 'c.jsonl');
    const said = (text, i) => JSON.stringify({ type: 'assistant', timestamp: new Date(1e12 + i * 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n';
    const texts = Array.from({ length: 4000 }, (_, i) => i === 30 ? 'We keep the **north\nsensor** here, a <b> & "c".' : i === 3990 ? 'North sensor again.' : `Entry ${i} ` + 'x'.repeat(200));
    fs.writeFileSync(file, texts.map(said).join(''));
    // Stands in for ripgrep: the same pattern, over the same lines.
    const lines = async (pattern) => {
        const re = new RegExp(pattern, 'i');
        let at = 0;
        return fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => { const start = at; at += Buffer.byteLength(l) + 1; return re.test(l) ? [start] : []; });
    };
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
