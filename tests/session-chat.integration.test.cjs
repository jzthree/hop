'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const HOP_BIN = path.join(__dirname, '..', 'hop');

function requestJson(port, secret, method, reqPath, body, extraHeaders = {}) {
    return new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : null;
        const headers = { Authorization: `Bearer ${secret}`, ...extraHeaders };
        if (payload) headers['Content-Type'] = 'application/json';
        const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
            let data = '';
            res.on('data', (c) => data += c);
            res.on('end', () => {
                try { resolve({ status: res.statusCode, data: data ? JSON.parse(data) : null }); }
                catch { resolve({ status: res.statusCode, data }); }
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

async function stopPid(pid, timeoutMs = 5000) {
    if (!Number.isInteger(pid) || pid <= 0) return;
    try { process.kill(pid, 'SIGTERM'); } catch { return; }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try { process.kill(pid, 0); } catch { return; }
        await delay(100);
    }
    try { process.kill(pid, 'SIGKILL'); } catch {}
}

test('GET /api/sessions/chat serves normalized transcript items and supports rev caching', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hop-chat-int-'));
    const hopHome = path.join(tmp, 'hop_home');
    const binDir = path.join(tmp, 'bin');
    const workDir = path.join(tmp, 'work');
    await fs.mkdir(hopHome, { recursive: true });
    await fs.mkdir(binDir, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });
    for (const b of ['claude', 'codex', 'agy']) {
        await fs.writeFile(path.join(binDir, b), `#!/usr/bin/env bash\necho "stub ${b}"\n`, { mode: 0o755 });
    }

    const env = {
        ...process.env,
        HOP_HOME: hopHome,
        HOP_NO_TUNNEL: '1',
        HOP_NO_UPDATE_CHECK: '1',
        CODEX_HOME: path.join(tmp, 'codex_home'),
        HOP_GEMINI_HOME: path.join(tmp, 'gemini_home'),
        HOP_CLAUDE_BIN: path.join(binDir, 'claude'),
        HOP_CODEX_BIN: path.join(binDir, 'codex'),
        HOP_AGY_BIN: path.join(binDir, 'agy'),
        PATH: `${binDir}:${process.env.PATH || ''}`
    };
    delete env.HOP_SESSION;

    const output = [];
    let exitCode = null;
    const child = spawn(process.execPath, [HOP_BIN, '--daemon'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child.stdout.on('data', (c) => output.push(c.toString('utf8')));
    child.stderr.on('data', (c) => output.push(c.toString('utf8')));
    child.once('exit', (code) => { exitCode = code; });
    child.unref();

    let daemonPid = child.pid;
    try {
        let state = null;
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            try {
                const raw = await fs.readFile(path.join(hopHome, '.tunnel-state'), 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed && parsed.url && parsed.port) { state = parsed; daemonPid = parsed.pid || daemonPid; break; }
            } catch { /* wait */ }
            if (exitCode !== null) throw new Error(`Daemon exited (${exitCode}):\n${output.join('')}`);
            await delay(150);
        }
        assert.ok(state, `Timed out waiting for daemon:\n${output.join('')}`);
        const secret = state.sessionSecret;

        const created = await requestJson(state.port, secret, 'POST', '/api/sessions', {
            name: 'chat-demo',
            type: 'terminal',
            cwd: workDir
        });
        assert.equal(created.status, 200);
        const internalName = created.data.internalName;
        assert.ok(internalName);

        const userHeaders = { 'X-Hop-Actor': 'user' };
        // Even a very recent hop notify is a bell, not an open dialog.
        const claudeDir = path.join(hopHome, 'claude-sessions');
        await fs.mkdir(claudeDir, { recursive: true });
        await fs.writeFile(path.join(claudeDir, `${internalName}.ask`), JSON.stringify({
            count: 1, at: new Date().toISOString(), type: 'notify', message: 'Build complete'
        }));
        // Before any transcript exists, chat returns cleanly with transcriptFound: false
        const emptyRes = await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${encodeURIComponent(internalName)}`, null, userHeaders);
        assert.equal(emptyRes.status, 200);
        assert.equal(emptyRes.data.ok, true);
        assert.equal(emptyRes.data.transcriptFound, false);
        assert.equal(emptyRes.data.pendingAsk, null);
        assert.deepEqual(emptyRes.data.items, []);

        // Plant a Claude session record + real project slug transcript under an isolated configDir
        const claudeConfigDir = path.join(tmp, 'claude_cfg');
        const slug = workDir.replace(/[^a-zA-Z0-9-]/g, '-');
        const projDir = path.join(claudeConfigDir, 'projects', slug);
        await fs.mkdir(projDir, { recursive: true });
        const transcriptFile = path.join(projDir, 'sess-chat-1.jsonl');
        await fs.writeFile(transcriptFile, [
            JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-28T05:00:00Z', message: { role: 'user', content: 'Hello from chat test' } }),
            JSON.stringify({ type: 'assistant', timestamp: '2026-12-28T05:00:02Z', requestedModel: 'claude-sonnet-4-6', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi! Ready to help.' }] } })
        ].join('\n') + '\n');

        await fs.writeFile(path.join(claudeDir, `${internalName}.json`), JSON.stringify({
            sessionId: 'sess-chat-1',
            configDir: claudeConfigDir,
            cwd: workDir,
            updatedAt: Date.now()
        }));

        const populated = await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${encodeURIComponent(internalName)}`, null, userHeaders);
        assert.equal(populated.status, 200);
        assert.equal(populated.data.transcriptFound, true);
        assert.equal(populated.data.agent, 'claude');
        assert.equal(populated.data.items.length, 2);
        assert.equal(populated.data.pendingAsk, null);
        assert.equal(populated.data.items[0].text, 'Hello from chat test');
        assert.equal(populated.data.items[1].markdown, 'Hi! Ready to help.');

        // Polling with the same rev returns unchanged: true
        const cached = await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${encodeURIComponent(internalName)}&rev=${encodeURIComponent(populated.data.rev)}`, null, userHeaders);
        assert.equal(cached.status, 200);
        assert.equal(cached.data.unchanged, true);

        const pageUrl = `/api/sessions/chat?name=${encodeURIComponent(internalName)}&limit=1`;
        const latest = await requestJson(state.port, secret, 'GET', pageUrl, null, userHeaders);
        assert.equal(latest.data.items.length, 1);
        assert.equal(latest.data.turnStart, 'waiting');
        assert.ok(latest.data.older);
        const historyUrl = pageUrl + '&before=' + encodeURIComponent(latest.data.older);
        const earlier = await requestJson(state.port, secret, 'GET', historyUrl, null, userHeaders);
        assert.equal(earlier.status, 200);
        assert.equal(earlier.data.items[0].text, 'Hello from chat test');
        assert.equal(earlier.data.older, null);
        assert.equal((await requestJson(state.port, secret, 'GET', pageUrl + '&before=stale', null, userHeaders)).status, 409);
        assert.equal((await requestJson(state.port, secret, 'GET', historyUrl, null, { 'X-Hop-Actor': 'agent' })).status, 403);

        // hop message: the one its person's answer quotes, read by the session's agent.
        const quoted = populated.data.items[1];
        const ref = `${quoted.pos.toString(36)}.${quoted.at.toString(36)}`;
        const cli = (...args) => new Promise((resolve) => require('node:child_process').execFile(process.execPath, [HOP_BIN, 'message', ...args],
            { env: { ...env, HOP_SESSION: internalName }, timeout: 30000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr })));
        const [whole1, other] = await Promise.all([cli(ref), cli('1.1')]);
        assert.equal(whole1.code, 0, whole1.out);
        assert.match(whole1.out, /before · Your person[^\n]*\nHello from chat test[\s\S]*this message · You[^\n]*\nHi! Ready to help\./);
        assert.deepEqual([other.code, /not in this session's current conversation/.test(other.out)], [1, true]);

        // Words anywhere in the conversation, and the page they are on.
        const search = async (params) => (await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${encodeURIComponent(internalName)}&${params}`, null, userHeaders)).data;
        const { hits } = await search('find=' + encodeURIComponent('ready to HELP'));
        if (hits) { // (null where no ripgrep is installed)
            assert.deepEqual(hits.map((h) => [h.kind, h.before, h.match]), [['assistant', 'Hi! ', 'Ready to help']]);
            const found = await search('before=' + encodeURIComponent(hits[0].cursor));
            assert.equal(found.items.at(-1).id, hits[0].id);
        }
        const first = await search('after=' + encodeURIComponent(latest.data.older.split(':')[0] + ':0'));
        assert.deepEqual([first.items.length, first.later], [2, null]);

        // A starred message: in the snapshot, found again by its place, gone when unstarred.
        const base = await search('limit=5&reuse=1');
        assert.ok(base.page);
        const poll = (last) => search('limit=5&' + new URLSearchParams({ rev: last.rev, reuse: last.page }));
        const starred = latest.data.items[0];
        const star = (on, headers = userHeaders) => requestJson(state.port, secret, 'POST', '/api/sessions/star', { name: internalName, on, item: { ...starred, text: 'Hi! Ready' } }, headers);
        assert.equal((await star(true, { 'X-Hop-Actor': 'agent' })).status, 403);
        assert.equal((await star(true)).status, 200);
        const changed = await poll(base);
        assert.deepEqual(changed.shared, { start: 0, count: 2 });
        assert.deepEqual(changed.items, []);
        assert.equal(changed.stars[0].id, starred.id);
        const kept = (await search('limit=5')).stars;
        assert.deepEqual(kept.map((x) => [x.id, x.text]), [[starred.id, 'Hi! Ready']]);
        const place = await search('at=' + kept[0].pos);
        assert.equal((await search('before=' + encodeURIComponent(place.cursor))).items.at(-1).id, starred.id);
        await star(false);
        assert.equal((await search('limit=5')).stars, undefined);
        await fs.appendFile(transcriptFile, JSON.stringify({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'One more' } }) + '\n');
        const more = await poll(changed);
        assert.deepEqual(more.shared, { start: 0, count: 2 });
        assert.deepEqual(more.items.map((it) => it.text), ['One more']);
        assert.equal(more.stars, undefined);
        assert.deepEqual((await search('limit=5')).items, [...base.items, ...more.items]);

        // Both live and historical pages can start in the middle of a check-back.
        const rows = [
            ['assistant', 'Here is another.'], ['user', '[hop check-back] Run tests'],
            ['assistant', 'Checking the result.'], ['assistant', 'Tests passed.']
        ].map(([role, content], i) => JSON.stringify({ type: role, uuid: 'page-' + i, message: {
            role, content: role === 'user' ? content : [{ type: 'text', text: content }]
        } }));
        await fs.appendFile(transcriptFile, rows.join('\n') + '\n');
        const tail = await search('limit=1');
        assert.equal(tail.turnStart, 'agent');
        assert.equal((await search('limit=1&before=' + encodeURIComponent(tail.older))).turnStart, 'agent');
        const personal = await search('lastPrompt=1');
        if (hits) {
            assert.equal(personal.hits[0].id, 'u2');
            assert.equal((await search('before=' + encodeURIComponent(personal.hits[0].cursor))).items.at(-1).text, 'One more');
        }

        // Claude's conversation is filed here and only the shell runs: it ended.
        // Chat says so, and what is written is held, never run by the shell.
        let gone = null;
        for (let i = 0; i < 75 && gone?.kind !== 'exited'; i++) {
            gone = (await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${encodeURIComponent(internalName)}`, null, userHeaders)).data.trouble;
            await delay(400);
        }
        assert.deepEqual(gone, { kind: 'exited' });
        const held = await requestJson(state.port, secret, 'POST', '/api/sessions/send', { internalName, text: `touch ${path.join(workDir, 'ran')}`, from: 'you', mode: 'now', agentOnly: true }, userHeaders);
        assert.equal(held.data.status, 'queued', JSON.stringify(held.data));
        await delay(1500);
        await assert.rejects(fs.access(path.join(workDir, 'ran')));

        // The agents its agent sent out, and one's own conversation, as Chat reads it.
        const get = async (what, headers = userHeaders) => requestJson(state.port, secret, 'GET', `/api/sessions/${what}`, null, headers);
        const named = `name=${encodeURIComponent(internalName)}`;
        assert.deepEqual((await get(`subagents?${named}`)).data.agents, []);
        const subDir = path.join(projDir, 'sess-chat-1', 'subagents');
        await fs.mkdir(subDir, { recursive: true });
        await fs.writeFile(path.join(subDir, 'agent-a1234567.meta.json'), JSON.stringify({ description: 'Count the pages', toolUseId: 'call_9' }));
        await fs.writeFile(path.join(subDir, 'agent-a1234567.jsonl'), [
            JSON.stringify({ type: 'user', uuid: 's1', timestamp: '2026-12-28T05:01:00Z', message: { role: 'user', content: 'How many pages?' } }),
            JSON.stringify({ type: 'assistant', timestamp: '2026-12-28T05:01:02Z', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Forty.' }] } })
        ].join('\n') + '\n');
        const [sent] = (await get(`subagents?${named}`)).data.agents;
        assert.deepEqual([sent.name, sent.state, sent.step], ['Count the pages', 'done', 'Forty.']);
        const read = (await get(`subagent?${named}&id=call_9`)).data;
        assert.deepEqual([read.displayName, read.phase, read.items.map((i) => i.text || i.markdown), read.items[0].origin], ['Count the pages', 'done', ['How many pages?', 'Forty.'], 'agent']);
        assert.equal((await get(`subagent?${named}&id=${sent.id}&rev=${encodeURIComponent(read.rev)}`)).data.unchanged, true);
        assert.equal((await get(`subagent?${named}&id=../sess-chat-1`)).status, 404);
        for (const what of ['subagents', 'subagent']) assert.equal((await get(`${what}?${named}&id=call_9`, { 'X-Hop-Actor': 'agent' })).status, 403);

        // Antigravity's plain log cuts the middle out of a long answer. Chat
        // reads the whole one.
        const agyId = 'agy-conversation-1';
        const logs = path.join(env.HOP_GEMINI_HOME, 'antigravity-cli', 'brain', agyId, '.system_generated', 'logs');
        await fs.mkdir(logs, { recursive: true });
        const step = (content) => JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-28T06:00:00Z', content }) + '\n';
        await fs.writeFile(path.join(logs, 'transcript.jsonl'), step('Start <truncated 90 bytes> end'));
        await fs.writeFile(path.join(logs, 'transcript_full.jsonl'), step('Start, the drawing, end'));
        await fs.writeFile(path.join(claudeDir, `${internalName}.agy`), JSON.stringify({
            sessionId: agyId, updatedAt: new Date(Date.now() + 60_000).toISOString() }));
        const whole = await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${encodeURIComponent(internalName)}`, null, userHeaders);
        assert.equal(whole.data.items.at(-1).markdown, 'Start, the drawing, end');

        // A question on the agent's screen: Chat shows it, its person answers
        // it there step by step, and an agent may not.
        const asking = (await requestJson(state.port, secret, 'POST', '/api/sessions', {
            name: 'chat-asks', type: 'terminal', cwd: workDir
        })).data.internalName;
        await delay(1000);
        await requestJson(state.port, secret, 'POST', '/api/sessions/send', { internalName: asking, from: 'you', mode: 'now',
            text: `${process.execPath} ${path.join(__dirname, 'fixtures-dialog-app.cjs')}` }, userHeaders);
        await delay(1500);
        const ask = JSON.stringify({ count: 1, at: new Date(Date.now() + 500).toISOString(), type: 'question', message: 'Which color?' });
        await delay(700);
        await fs.writeFile(path.join(claudeDir, `${asking}.ask`), ask);
        let dialog = null;
        for (let i = 0; i < 40 && !dialog; i++) {
            dialog = (await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${asking}`, null, userHeaders)).data.pendingAsk?.dialog;
            if (!dialog) await delay(300);
        }
        assert.equal(dialog?.question, 'Which color should the chart use?');
        const answer = (body, headers = userHeaders) => requestJson(state.port, secret, 'POST', '/api/sessions/answer', { name: asking, sig: dialog.sig, ...body }, headers);
        assert.equal((await answer({ op: 'choose', n: 1 }, { 'X-Hop-Actor': 'agent' })).status, 403);
        assert.equal((await answer({ op: 'choose', n: 1, sig: 'another' })).status, 409);
        for (const step of [{ op: 'choose', n: 3, text: 'dark teal' }, { op: 'choose', n: 2 }, { op: 'next' }]) {
            const r = await answer(step);
            assert.equal(r.status, 200, JSON.stringify(r.data));
            dialog = r.data.dialog;
        }
        assert.match(dialog.detail, /Color: +dark teal\nExtras: +Grid$/);
        const last = await answer({ op: 'choose', n: 1 });
        assert.deepEqual([last.data.ok, last.data.dialog], [true, null]);

        // Agent actor is refused (private human UI)
        const denied = await requestJson(state.port, secret, 'GET', `/api/sessions/chat?name=${encodeURIComponent(internalName)}`, null, { 'X-Hop-Actor': 'agent' });
        assert.equal(denied.status, 403);
    } finally {
        await stopPid(daemonPid);
        try {
            const raw = await fs.readFile(path.join(hopHome, '.hay-host-state'), 'utf8');
            await stopPid(Number(JSON.parse(raw)?.pid));
        } catch { /* no hay host */ }
        await fs.rm(tmp, { recursive: true, force: true });
    }
});
