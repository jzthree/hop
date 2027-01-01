'use strict';
// OpenCode (`opencode`), for any model provider, local ones included. Seen
// live with 2.5.1.
//
// Its conversations are in a database behind one server that all its windows
// share, and that server does not know which terminal a window is in. So hop's
// part runs in the window itself: a plug-in (scripts/opencode-plugin.mjs),
// found in <config>/plugins/hop without a line in anyone's settings, writes
// the conversation on screen to <HOP_HOME>/agent-transcripts/opencode/<id>.jsonl
// and files the same records as the other agents' hooks.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { keptFlags } = require('./flags');

const quote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const transcriptFile = (id, env = process.env) => path.join(env.HOP_HOME || path.join(os.homedir(), '.hop2'), 'agent-transcripts', 'opencode', `${id}.jsonl`);

const SUBCOMMANDS = new Set(['upgrade', 'update', 'uninstall', 'acp', 'api', 'debug', 'auth', 'mcp', 'plugin', 'models', 'stats', 'mini', 'run', 'session', 'service', 'reload', 'machine', 'pair', 'serve']);
const interactive = (launchCmd) => !SUBCOMMANDS.has(String(launchCmd || '').trim().split(/\s+/)[1]);
const KEEP = { alone: ['--auto', '--standalone'], valued: ['--server'], skip: ['-s', '--session', '-p', '--prompt', '--log-level'] };
// (`-c`, "the last session", is another one by now.)
const flags = (rec) => keptFlags(String(rec.launchCmd || '').replace(/\s(?:-c|--continue)(?=\s|$)/g, ''), KEEP);

const transcript = (rec) => [rec?.transcriptPath, rec && transcriptFile(rec.sessionId)].find((f) => f && isFile(f)) || null;

// Each line of the transcript is one message as it then was: a later line of
// the same message replaces it, in its place.
const TOOL = { shell: 'bash', subagent: 'agent', websearch: 'search_web', todowrite: 'update_plan', patch: 'apply_patch' };
const INPUT = { filePath: 'file_path', oldString: 'old_string', newString: 'new_string' };
function parse(rows, out, t) {
    const messages = new Map();
    for (const [m, pos] of rows) {
        if (!m?.id) continue;
        if (m.gone) messages.delete(m.id);
        else messages.set(m.id, { m, pos: messages.get(m.id)?.pos ?? pos });
    }
    let turn = []; // the assistant's words since the last prompt
    for (const { m, pos } of messages.values()) {
        const at = t.parseTimestamp(m.time?.created);
        if (m.type === 'user') {
            turn = [];
            const item = t.userItem(m.text, { id: m.id, at });
            if (item) out.items.push({ ...item, pos });
            continue;
        }
        if (m.type !== 'assistant') continue;
        if (m.model?.id) out.model = m.model.id;
        (m.content || []).forEach((c, i) => {
            const id = `${m.id}-${i}`;
            if (c.type === 'text' && c.text?.trim()) {
                const views = t.extractViews(c.text);
                const item = { id, kind: 'assistant', at, markdown: c.text.trim(), pos, ...(views.length ? { views } : {}) };
                turn.push(item); out.items.push(item);
            } else if (c.type === 'reasoning' && c.text?.trim()) {
                out.items.push({ id, kind: 'thinking', at, text: t.clipThinking(c.text.trim()) });
            } else if (c.type === 'tool') {
                // Words before a tool call are about the work, not the answer.
                for (const said of turn) said.progress = true;
                const s = c.state || {};
                const raw = s.input && typeof s.input === 'object' ? s.input : {};
                const input = Object.fromEntries(Object.entries(raw).map(([k, v]) => [INPUT[k] || k, v]));
                const text = [...(Array.isArray(s.content) ? s.content : []).map((p) => (p?.type === 'text' ? p.text : '')), s.error?.message].filter(Boolean).join('\n');
                const views = t.publishedViews(text);
                out.items.push({
                    id: c.id || id, kind: 'tool', at: c.time?.created || at, ...t.tool(c.name, TOOL[c.name] || c.name, input),
                    status: s.status === 'completed' ? (Number(s.metadata?.exit) > 0 ? 'error' : 'done') : s.status === 'error' || m.time?.completed ? 'error' : 'running',
                    ...(text ? { output: t.clipOutput(text) } : {}),
                    ...(c.time?.completed && c.time?.created ? { durationMs: c.time.completed - c.time.created } : {}),
                    ...(views.length ? { views } : {})
                });
            }
        });
    }
}

// Its box: rows behind a heavy bar, the model's name on the last, and a
// "╹▀▀▀" edge under them, which the prompts in its transcript do not have and
// a question, which takes the box's place, does not either.
const EDGE_RE = /^\s*╹▀{10,}/, BAR_RE = /^(\s*)┃ ?(.*)$/;
function readScreen({ screen }) {
    const rows = (screen || []).map((r) => r.replace(/\s+$/, ''));
    const working = rows.slice(-3).some((r) => /\besc (?:again to )?interrupt\b/.test(r));
    const menu = rows.some((r) => /^\s*┃\s+△ /.test(r)) || rows.slice(-4).some((r) => /\benter (?:confirm|submit|select)\b/.test(r));
    let end = rows.length - 1;
    while (end >= 0 && !EDGE_RE.test(rows[end])) end--;
    const col = end < 0 ? -1 : rows[end].indexOf('╹');
    const typed = [];
    for (let i = end - 1; i >= 0 && rows[i][col] === '┃'; i--) typed.unshift((BAR_RE.exec(rows[i].slice(col))?.[2] || '').replace(/^ /, ''));
    if (menu || typed.length < 3) return { box: null, menu, working };
    const text = typed.slice(1, -2).join('\n').replace(/\s+$/, '');
    const empty = !text.trim() || /^Ask anything… /.test(text);
    return { box: { text: empty ? '' : text, rows: typed.length - 3, collapsed: /\[(?:Pasted ~\d+ lines|Image \d+)\]/.test(text) }, menu, working };
}

// ---- hook ------------------------------------------------------------------
const SCRIPTS = path.join(__dirname, '..', '..', 'scripts');
const configDir = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode');
const pluginDir = () => path.join(configDir(), 'plugins', 'hop');
const FILES = {
    'package.json': () => JSON.stringify({ name: 'hop-opencode', version: '1.0.0', private: true, type: 'module', exports: { './tui': './tui.js' } }, null, 2) + '\n',
    'tui.js': () => `// hop (hop agent-hook remove opencode takes this folder away)\nimport hop from ${JSON.stringify(pathToFileURL(path.join(SCRIPTS, 'opencode-plugin.mjs')).href)};\nexport default hop(${JSON.stringify({ node: process.execPath, hook: path.join(SCRIPTS, 'agent-hook.js') })});\n`
};
const hook = {
    path: pluginDir,
    installed: () => Object.entries(FILES).every(([f, text]) => { try { return fs.readFileSync(path.join(pluginDir(), f), 'utf8') === text(); } catch { return false; } }),
    install() {
        if (hook.installed()) return { ok: true, already: true, path: pluginDir() };
        fs.mkdirSync(pluginDir(), { recursive: true, mode: 0o700 });
        for (const [f, text] of Object.entries(FILES)) fs.writeFileSync(path.join(pluginDir(), f), text(), { mode: 0o600 });
        return { ok: true, already: false, path: pluginDir() };
    },
    remove() {
        const there = fs.existsSync(pluginDir());
        for (const f of Object.keys(FILES)) fs.rmSync(path.join(pluginDir(), f), { force: true });
        if (there) { try { fs.rmdirSync(pluginDir()); } catch { /* something else is in it */ } }
        return { ok: true, already: !there, path: pluginDir() };
    },
    // (The plug-in says these in hop's words already.)
    event: (name, p) => ({ ...p, type: name })
};

module.exports = {
    id: 'opencode', name: 'OpenCode', title: 'OpenCode', command: 'opencode',
    color: { light: '#a14a2a', dark: '#e0916f' },
    // Enter goes into the turn now; Ctrl+X Enter waits for its end.
    enter: 'now', queueKey: ['\x18', '\r'], stopKey: ['\x1b', '\x1b'],
    interactive, transcript, transcriptFile, parse, readScreen, hook,
    exists: (rec) => !!transcript(rec),
    resume: (rec, bin) => [bin, '--session', rec.sessionId, ...flags(rec)].join(' '),
    start: (prompt, bin) => `${bin} --prompt ${quote(prompt)}`
};
