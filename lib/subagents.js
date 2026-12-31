'use strict';
// The agents a session's own agent sent out: who they are, what each is on
// now, and where its conversation is. Read from what the CLIs write anyway:
//   Claude Code   <conversation>/subagents/agent-<id>.jsonl, with a .meta.json
//                 naming the job and the call that started it
//   Codex         a rollout of its own, whose first line names its parent
//   Antigravity   a conversation of its own, named in the call's result
// Only the end of a file is read, and only when the file has changed.
const fs = require('fs');
const path = require('path');
const chat = require('./session-chat');

const DAY = 86_400_000;
const MOST = 24;
// Nothing written for this long and no ending: its CLI was closed under it.
const LOST_MS = 30 * 60_000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const small = (map) => { if (map.size > 4000) map.clear(); return map; };
const stat = (file) => { try { return fs.statSync(file); } catch { return null; } };
const names = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const line = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

function piece(file, from, length) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(length);
        return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, length, Math.max(0, from)));
    } catch { return ''; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}

const begun = new Map(); // file → when its first record was written
function startedAt(file, st) {
    if (!begun.has(file)) {
        const m = /"(?:timestamp|created_at)":"(\d{4}-[^"]+)"/.exec(piece(file, 0, 64 * 1024));
        small(begun).set(file, (m && Date.parse(m[1])) || st.birthtimeMs || st.mtimeMs);
    }
    return begun.get(file);
}

// The answer to the call Claude's agents end with is their last record.
const handedBack = (rows, i) => {
    const ids = [rows[i].message?.content].flat().map((b) => b?.type === 'tool_result' && b.tool_use_id).filter(Boolean);
    return ids.length > 0 && rows.slice(Math.max(0, i - 6), i).some((o) => o.type === 'assistant' && Array.isArray(o.message?.content)
        && o.message.content.some((b) => b?.name === 'SubagentHandback' && ids.includes(b.id)));
};
// How it ended, from the last records: 'done', 'stopped', or null while it runs.
function ending(rows, agent) {
    for (let i = rows.length - 1; i >= 0; i--) {
        const o = rows[i];
        if (agent === 'codex') {
            const t = o.type === 'event_msg' && o.payload?.type;
            if (t === 'task_complete') return 'done';
            if (t === 'turn_aborted') return 'stopped';
            if (t === 'task_started' || o.type === 'response_item') return null;
        } else if (agent === 'antigravity') {
            if (o.type === 'PLANNER_RESPONSE') return o.status === 'DONE' && !o.tool_calls?.length ? 'done' : null;
            if (o.type === 'USER_INPUT' || o.type === 'GENERIC') return null;
        } else if (o.type === 'assistant') {
            const handed = Array.isArray(o.message?.content) && o.message.content.some((b) => b?.name === 'SubagentHandback');
            return handed || /^(end_turn|stop_sequence)$/.test(o.message?.stop_reason) ? 'done' : null;
        } else if (o.type === 'user' && handedBack(rows, i)) return 'done';
        else if (o.type === 'user') return /\[Request interrupted by user/.test(JSON.stringify(o.message?.content ?? '').slice(0, 300)) ? 'stopped' : null;
    }
    return null;
}

const ends = new Map(); // file → { rev, state, step, said }
function lately(file, st, agent) {
    const rev = `${st.ino}:${st.mtimeMs}:${st.size}`;
    const had = ends.get(file);
    if (had?.rev === rev) return had;
    let out = { rev, state: null, step: '', said: '' };
    for (const size of [64 * 1024, 1024 * 1024]) {
        const lines = piece(file, st.size - size, size).split('\n');
        if (st.size > size) lines.shift();
        const rows = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        const { items } = chat.parseTranscriptLines(lines, { filePath: file, agent });
        const said = items.filter((it) => it.kind === 'assistant').pop();
        const tool = items.filter((it) => it.kind === 'tool').pop();
        const last = items[items.length - 1];
        out = { rev, state: ending(rows, agent), said: line(said?.markdown, 200),
            step: last?.kind === 'thinking' ? 'Thinking' : tool && last === tool ? line(tool.label, 100) : last?.kind === 'assistant' ? line(last.markdown, 100) : '' };
        if (items.length || st.size <= size) break;
    }
    small(ends).set(file, out);
    return out;
}

const metas = new Map(); // .meta.json → its words; it is written once
function claudeAgents(transcript) {
    const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
    const out = [];
    for (const n of names(dir)) {
        const id = /^agent-(a[\w-]{6,80})\.jsonl$/.exec(n)?.[1];
        if (!id) continue;
        const file = path.join(dir, `agent-${id}.meta.json`);
        if (!metas.has(file)) {
            try {
                const m = JSON.parse(fs.readFileSync(file, 'utf8'));
                small(metas).set(file, { name: line(m.description, 80), call: m.toolUseId, type: line(m.agentType, 40) });
            } catch { /* not written yet, or an old one without */ }
        }
        const m = metas.get(file);
        // (Claude's own helpers, e.g. for a summary, have no job of theirs to name.)
        if (m?.name) out.push({ id, file: path.join(dir, n), ...m });
    }
    return out;
}

const heads = new Map(); // rollout → { parent, name } or null: its first line never changes
function codexAgents(transcript, now) {
    const m = new RegExp(`^(.*/sessions)/\\d{4}/\\d\\d/\\d\\d/rollout-.*-(${UUID})\\.jsonl$`).exec(transcript);
    if (!m) return [];
    const out = [];
    for (let back = 0; back < 7; back++) {
        const d = new Date(now - back * DAY);
        const dir = path.join(m[1], String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
        for (const n of names(dir)) {
            const id = new RegExp(`^rollout-.*-(${UUID})\\.jsonl$`).exec(n)?.[1];
            if (!id) continue;
            const file = path.join(dir, n);
            if (!heads.has(file)) {
                const head = piece(file, 0, 64 * 1024);
                if (!head) continue; // just made
                const parent = /"parent_thread_id":"([^"]+)"/.exec(head)?.[1];
                const task = /"agent_path":"([^"]+)"/.exec(head)?.[1]?.split('/').pop();
                small(heads).set(file, parent && /"thread_spawn"/.test(head) ? { parent, task, nick: /"agent_nickname":"([^"]+)"/.exec(head)?.[1] } : null);
            }
            const h = heads.get(file);
            if (h?.parent === m[2]) out.push({ id, file, name: line((h.task || '').replace(/_/g, ' ') || h.nick || 'Subagent', 80), call: `task:${h.task}` });
        }
    }
    return out;
}

function agyAgents(transcript) {
    const at = new RegExp(`^(.*/brain)/${UUID}(/.*)$`).exec(transcript);
    if (!at) return [];
    const out = [];
    for (const it of chat.readSessionChat(transcript, { agent: 'antigravity', limit: 1000 }).items || []) {
        if (it.kind !== 'tool' || !it.sub) continue;
        // (Of its two logs the full one leaves nothing out; not every one has it.)
        const logs = path.join(at[1], it.sub, path.dirname(at[2]));
        const full = path.join(logs, 'transcript_full.jsonl');
        out.push({ id: it.sub, file: stat(full) ? full : path.join(logs, 'transcript.jsonl'), name: line(it.input?.Role, 80) || 'Subagent', call: it.sub });
    }
    return out;
}

function all(transcript, agent, now) {
    if (!transcript) return [];
    return agent === 'codex' ? codexAgents(transcript, now) : agent === 'antigravity' ? agyAgents(transcript) : claudeAgents(transcript);
}

/** The last day's, running ones first, then the newest. */
function listSubagents(transcript, agent, now = Date.now()) {
    const recent = [];
    for (const a of all(transcript, agent, now)) {
        const st = stat(a.file);
        if (st && now - st.mtimeMs < DAY) recent.push({ ...a, st });
    }
    recent.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
    return recent.slice(0, MOST).map(({ id, file, name, type, st }) => {
        const l = lately(file, st, agent);
        const state = l.state || (now - st.mtimeMs > LOST_MS ? 'stopped' : 'running');
        return { id, name, ...(type && type !== 'general-purpose' ? { type } : {}), state, startedAt: Math.round(startedAt(file, st)), at: Math.round(st.mtimeMs),
            step: state === 'running' ? l.step : state === 'done' ? l.said : '' };
    }).sort((a, b) => (b.state === 'running') - (a.state === 'running'));
}

/** One of them, by its id or by the call that started it: { id, name, file, state, from } or null. */
function findSubagent(transcript, agent, key, now = Date.now()) {
    const a = all(transcript, agent, now).filter((x) => x.id === key || x.call === key)
        .map((x) => ({ ...x, st: stat(x.file) })).filter((x) => x.st).sort((x, y) => y.st.mtimeMs - x.st.mtimeMs)[0];
    if (!a) return null;
    return { id: a.id, name: a.name, file: a.file, state: lately(a.file, a.st, agent).state || (now - a.st.mtimeMs > LOST_MS ? 'stopped' : 'running'),
        from: agent === 'codex' ? ownStart(a.file, a.st) : 0 };
}

// Codex copies its parent's conversation into the file first. Its own begins
// at its first turn.
const own = new Map();
function ownStart(file, st) {
    if (own.has(file)) return own.get(file);
    let at = 0, rest = Buffer.alloc(0);
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const mark = Buffer.from('"type":"task_started"'), buf = Buffer.alloc(1024 * 1024);
        while (at < st.size) {
            const n = fs.readSync(fd, buf, 0, buf.length, at);
            if (!n) break;
            const seen = Buffer.concat([rest, buf.subarray(0, n)]);
            const hit = seen.indexOf(mark);
            if (hit >= 0) {
                const from = at - rest.length + seen.lastIndexOf(10, hit) + 1;
                small(own).set(file, from);
                return from;
            }
            const nl = seen.lastIndexOf(10);
            rest = Buffer.from(seen.subarray(nl + 1));
            at += n;
        }
    } catch { /* read from the top */ }
    finally { if (fd !== undefined) fs.closeSync(fd); }
    return 0;
}

module.exports = { listSubagents, findSubagent, LOST_MS };
