'use strict';
// Grok Build (xAI's `grok`). Seen live with 1.0.122.
//
// Conversations: <GROK_HOME>/sessions/<encoded folder>/<id>/updates.jsonl, one
// update a line; resuming adds to the same file. Hooks: any JSON file in
// <GROK_HOME>/hooks, run only in folders its person has trusted. Grok also
// runs the hooks in ~/.claude/settings.json, hop's Claude hook among them:
// that one leaves when it sees GROK_SESSION_ID.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { keptFlags } = require('./flags');

const quote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
const defaultHome = () => path.join(os.homedir(), '.grok');
const homeOf = (env = process.env) => env.GROK_HOME || defaultHome();
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

const SUBCOMMANDS = new Set(['agent', 'clone', 'completions', 'dashboard', 'doctor', 'du', 'disk-usage', 'export', 'help', 'inspect', 'leader',
    'login', 'logout', 'mcp', 'memory', 'models', 'plugin', 'sessions', 'setup', 'trace', 'update', 'usage', 'version', 'v', 'worker', 'worktree', 'wrap']);
const ONE_OFF = /(?:^|\s)(?:-p|--single|--prompt-file|--prompt-json|--output-format|--json-schema)(?:[=\s]|$)/;

function interactive(launchCmd) {
    const argv = String(launchCmd || '').trim().split(/\s+/);
    return !SUBCOMMANDS.has(argv[1]) && !ONE_OFF.test(String(launchCmd || ''));
}

const KEEP = {
    alone: ['--always-approve', '--no-plan', '--no-subagents', '--no-memory', '--disable-web-search', '--minimal', '--fullscreen', '--no-alt-screen'],
    valued: ['--permission-mode', '-m', '--model', '--reasoning-effort', '--effort', '--agent', '--sandbox'],
    skip: ['-r', '--resume', '-s', '--session-id', '--cwd', '--allow', '--deny', '--add-dir', '--rules', '--tools', '--disallowed-tools', '--debug-file', '--leader-socket']
};

function transcript(rec) {
    if (!rec) return null;
    if (rec.transcriptPath && isFile(rec.transcriptPath)) return rec.transcriptPath;
    const root = path.join(rec.home || homeOf(), 'sessions');
    let folders = [];
    try { folders = fs.readdirSync(root); } catch { return null; }
    return folders.map((f) => path.join(root, f, rec.sessionId, 'updates.jsonl')).find(isFile) || null;
}

const withHome = (rec, command) => (rec.home && rec.home !== defaultHome() ? `GROK_HOME=${quote(rec.home)} ${command}` : command);

// Its tools by the names Chat already knows how to label.
const TOOL = { run_terminal_command: 'bash', search_replace: 'edit', todo_write: 'update_plan', web_search: 'search_web', spawn_subagent: 'agent', monitor: 'bash' };
function toolOf(update) {
    const own = String(update._meta?.['x.ai/tool']?.name || update.title || 'tool');
    const input = { ...(update.rawInput && typeof update.rawInput === 'object' ? update.rawInput : {}) };
    // (`variant` is Grok's own tag, not an argument.)
    delete input.variant;
    if (own === 'use_tool' && input.tool_name) return { name: String(input.tool_name), as: String(input.tool_name).replace(/_+/g, ' '), input: input.tool_input || {} };
    if (own === 'list_dir') return { name: own, as: `List ${input.target_directory || 'folder'}`, input };
    if (input.target_file && !input.path) input.path = input.target_file;
    return { name: own, as: TOOL[own] || own, input };
}
const textOf = (content) => (Array.isArray(content) ? content : [content])
    .map((c) => (c?.type === 'content' ? c.content : c)).map((c) => (c?.type === 'text' ? c.text : '')).filter(Boolean).join('\n');

function parse(rows, out, t) {
    const calls = new Map();
    let said = null;     // the words being written: they come in several pieces
    let thought = null;
    for (const [row, pos] of rows) {
        const u = row?.params?.update;
        if (!u || typeof u !== 'object') continue;
        const at = Number(row.params._meta?.agentTimestampMs) || t.parseTimestamp(row.timestamp);
        const kind = u.sessionUpdate;
        if (kind !== 'agent_message_chunk' && kind !== 'hook_execution') said = null;
        if (kind !== 'agent_thought_chunk' && kind !== 'hook_execution') thought = null;
        if (kind === 'user_message_chunk') {
            if (u._meta?.modelId) out.model = u._meta.modelId;
            const item = t.userItem(textOf(u.content), { id: `g-us-${pos}`, at });
            if (item) out.items.push(item);
        } else if (kind === 'agent_message_chunk') {
            const text = textOf(u.content);
            if (!text) continue;
            if (said) said.markdown += text;
            else if (text.trim()) out.items.push(said = { id: `g-as-${pos}`, kind: 'assistant', at, markdown: text.replace(/^\s+/, '') });
            if (said) { const views = t.extractViews(said.markdown); if (views.length) said.views = views; }
        } else if (kind === 'agent_thought_chunk') {
            const text = textOf(u.content);
            if (thought) thought.text = t.clipThinking(thought.text + text);
            else if (text.trim()) out.items.push(thought = { id: `g-th-${pos}`, kind: 'thinking', at, text: t.clipThinking(text) });
        } else if (kind === 'tool_call') {
            // Words before a tool call are about the work, not the answer.
            for (let i = out.items.length - 1; i >= 0 && out.items[i].kind !== 'user'; i--) if (out.items[i].kind === 'assistant') out.items[i].progress = true;
            const { name, as, input } = toolOf(u);
            const item = { id: u.toolCallId || `g-tc-${pos}`, kind: 'tool', at, ...t.tool(name, as, input), status: 'running' };
            calls.set(u.toolCallId, item);
            out.items.push(item);
        } else if (kind === 'tool_call_update') {
            const item = calls.get(u.toolCallId);
            if (!item || (u.status !== 'completed' && u.status !== 'failed')) continue;
            const text = typeof u.rawOutput?.output_for_prompt === 'string' ? u.rawOutput.output_for_prompt.replace(/^exit: 0\n/, '') : textOf(u.content);
            item.output = t.clipOutput(text);
            item.status = u.status === 'failed' || Number(u.rawOutput?.exit_code) > 0 ? 'error' : 'done';
            if (at && item.at) item.durationMs = Math.max(0, at - item.at);
            const views = t.publishedViews(text);
            if (views.length) item.views = views;
        } else if (kind === 'turn_completed') {
            // Stopped partway: what had not come back never will.
            for (const item of calls.values()) if (item.status === 'running') item.status = 'error';
            calls.clear();
        }
    }
}

// Its box is always framed; a "❯" elsewhere is a prompt in its transcript. A
// question is a list of round buttons beside a heavy bar, and a folder's trust
// a list too: the box is gone while one is up.
const CHOICE_RE = /^\s*[┃│]?\s*(?:[❯›]\s*)?(?:\d{1,2}[.)]?\s+)?\([●○•]\)\s+\S/;
function readScreen({ screen, state }) {
    const rows = (screen || []).slice(-24);
    const menu = rows.filter((r) => CHOICE_RE.test(r)).length >= 2;
    const working = rows.some((r) => /\s\[stop\]\s*$/.test(r));
    return { box: !menu && state.strategy === 'box' ? true : null, menu, working };
}

// ---- hook ------------------------------------------------------------------
const HOOK_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'agent-hook.js');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'StopCancelled', 'Notification'];
const hookFile = () => path.join(homeOf(), 'hooks', 'hop.json');
const hookText = () => JSON.stringify({
    hooks: Object.fromEntries(EVENTS.map((ev) => [ev, [{ hooks: [{ type: 'command', command: `${quote(process.execPath)} ${quote(HOOK_SCRIPT)} grok ${ev}`, timeout: 10 }] }]]))
}, null, 2) + '\n';
const hook = {
    path: hookFile,
    installed: () => { try { return fs.readFileSync(hookFile(), 'utf8') === hookText(); } catch { return false; } },
    install() {
        if (hook.installed()) return { ok: true, already: true, path: hookFile() };
        fs.mkdirSync(path.dirname(hookFile()), { recursive: true, mode: 0o700 });
        fs.writeFileSync(hookFile(), hookText(), { mode: 0o600 });
        return { ok: true, already: false, path: hookFile() };
    },
    remove() {
        const there = fs.existsSync(hookFile());
        if (there) fs.unlinkSync(hookFile());
        return { ok: true, already: !there, path: hookFile() };
    },
    note: 'Grok runs hooks only in folders you have trusted.',
    /** One hook event in hop's words: { type: 'session' | 'prompt' | 'turn' | 'ask', … } or null. */
    event(name, p, env) {
        const common = {
            sessionId: p.sessionId, cwd: p.cwd || null, transcriptPath: p.transcriptPath || null,
            home: homeOf(env) === defaultHome() ? null : homeOf(env)
        };
        if (!common.sessionId || p.subagentType) return null;
        if (name === 'SessionStart') return { ...common, type: 'session' };
        if (name === 'UserPromptSubmit') return { ...common, type: 'prompt', text: p.prompt };
        // (A Stop of another reason is Grok closing, not a turn's end.)
        if (name === 'Stop') return p.reason === 'end_turn' ? { ...common, type: 'turn', text: p.lastAssistantMessage || '' } : null;
        if (name === 'StopFailure') return { ...common, type: 'turn', text: p.lastAssistantMessage || p.errorDetails || '', failed: true };
        if (name === 'StopCancelled') return { ...common, type: 'stopped' };
        if (name === 'Notification' && /^(?:permission_prompt|elicitation_dialog|question)$/.test(p.notificationType)) {
            return { ...common, type: 'ask', ask: p.notificationType, text: 'wants your permission to run something' };
        }
        return null;
    }
};

module.exports = {
    id: 'grok', name: 'Grok', title: 'Grok Build', command: 'grok',
    color: { light: '#475569', dark: '#a8b3c4' },
    enter: 'queue', stopKey: '\x03',
    // Enter in an empty box, with something queued, sends the queue now.
    sendQueuedKey: '\r', queuedOnScreen: /Enter to send now|Enter:send now/,
    interactive, transcript, parse, readScreen, hook,
    exists: (rec) => !!transcript(rec),
    resume: (rec, bin) => withHome(rec, [bin, '--resume', rec.sessionId, ...keptFlags(rec.launchCmd, KEEP)].join(' ')),
    fork: (rec, bin) => `${module.exports.resume(rec, bin)} --fork-session`,
    start: (prompt, bin) => `${bin} ${quote(prompt)}`
};
