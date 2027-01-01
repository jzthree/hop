'use strict';
// Structured Chat / GUI view parser for live agent transcripts.
//
// Reads append-only JSONL transcripts already written by Claude Code, Codex,
// and Antigravity (agy) and normalizes them into one clean ChatItem[] stream
// so hop's web & mobile UI can render a rich GUI view alongside the PTY.
//
// Pure parsing + bounded tail reader with a small rev cache so polling stays
// instant even on multi-hundred-MB transcripts.

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const answers = require('./answers');
const agents = require('./agents');

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024; // 4 MB tail window
const DEFAULT_LIMIT = 200;
const MAX_OUTPUT_CHARS = 12 * 1024;
const MAX_THINKING_CHARS = 16 * 1024;
const MAX_DIFF_CHARS = 16 * 1024;
const CACHE_MAX = 16;

// Codex injects harness/instructions blocks as user messages at turn start.
const CODEX_HARNESS_RE = /^\s*(<environment_context>|<INSTRUCTIONS>|<permissions instructions>|<collaboration_mode>|<turn_aborted>|# AGENTS\.md instructions\b)/i;
const VIEW_URL_RE = /(?:https?:\/\/[^\s)>"']+\/view\/([A-Za-z0-9._~%-]+)\/([A-Za-z0-9._~%-]+)(?:\/inline)?|\/view\/([A-Za-z0-9._~%-]+)\/([A-Za-z0-9._~%-]+)(?:\/inline)?)/g;
const HOP_FROM_RE = /^\[hop message from session "([^"]+)"[^\]]*\]\s*/;

const cache = new Map(); // filePath -> { rev, parsed }
const recentTails = new Map(); // decoded input for at most two active chats

function clip(text, max) {
    const s = String(text == null ? '' : text);
    return s.length > max ? s.slice(0, max) + '\n… (truncated)' : s;
}

function parseTimestamp(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
    if (typeof v === 'string' && v) {
        const t = Date.parse(v);
        if (Number.isFinite(t)) return t;
    }
    return 0;
}

function shortBase(p) {
    if (!p || typeof p !== 'string') return '';
    const cleaned = p.replace(/\/+$/, '');
    const parts = cleaned.split('/').filter(Boolean);
    if (!parts.length) return cleaned || '/';
    return parts.slice(-2).join('/');
}

function safeJsonParse(raw) {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch { return null; }
}

function unwrapAgyRequest(text) {
    const s = String(text || '');
    const m = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(s);
    return (m ? m[1] : s).trim();
}

// Claude's own wrapper around a message from one of its agents or another
// session: the sender, and for a subagent's report a paragraph to the model.
const AGENT_MESSAGE_RE = /^(?:Another Claude session sent a message:|The coordinator sent a message:)?\s*<agent-message\s+from="([^"\n]{1,200})"[^>]*>\n?([\s\S]*?)\n?<\/agent-message>/;
const HAND_BACK_RE = /^\[Subagent hand-back\][^\n]*The report follows:[ \t]*\n/;
const agentNames = new Map(); // meta file → what the agent was sent to do
function agentName(from, transcript) {
    if (!/^a[0-9a-f]{12,}$/.test(from)) return from;
    if (!transcript) return 'a subagent';
    const file = path.join(String(transcript).replace(/\.jsonl$/, ''), 'subagents', `agent-${from}.meta.json`);
    if (!agentNames.has(file)) {
        let name = null;
        try { name = JSON.parse(fs.readFileSync(file, 'utf8')).description; } catch { /* cleaned up */ }
        if (typeof name !== 'string' || !name.trim()) return 'a subagent';
        if (agentNames.size > 2000) agentNames.clear();
        agentNames.set(file, name.trim().slice(0, 80));
    }
    return agentNames.get(file);
}

function classifyUserPrompt(rawText, extraOrigin, transcript) {
    const cleaned = answers.unwrapPastes(String(rawText || '')).trim();
    if (!cleaned) return { skip: true };
    if (CODEX_HARNESS_RE.test(cleaned)) return { skip: true };

    const sent = AGENT_MESSAGE_RE.exec(cleaned);
    if (sent) {
        const report = HAND_BACK_RE.test(sent[2]);
        // (Claude Code indents every line of a report by two spaces.)
        const text = (report ? sent[2].replace(HAND_BACK_RE, '').replace(/^ {2}/gm, '') : sent[2]).trim();
        return text ? { skip: false, text, origin: 'agent', by: agentName(sent[1], transcript), ...(report ? { report: true } : {}) } : { skip: true };
    }
    const partner = answers.partnerSender(cleaned);
    if (partner) return { skip: false, text: cleaned.slice(partner.length).trim(), origin: 'agent', by: partner.by };
    const hopMatch = HOP_FROM_RE.exec(cleaned);
    if (hopMatch) {
        return {
            skip: false,
            text: cleaned.slice(hopMatch[0].length).trim() || cleaned,
            origin: 'agent',
            by: hopMatch[1]
        };
    }

    const d = answers.describe(cleaned, {});
    if (d.kind === 'internal') return { skip: true };
    if (d.source === 'scheduled') return { skip: false, text: cleaned, origin: 'checkback' };
    if (extraOrigin && answers.humanTurn([extraOrigin]) === false) {
        return { skip: false, text: cleaned, origin: d.source === 'loop' ? 'loop' : 'agent', by: d.by || extraOrigin };
    }
    if (d.from === 'agents') {
        const origin = d.source === 'loop' ? 'loop' : d.source === 'typed' ? 'checkback' : 'agent';
        return { skip: false, text: cleaned, origin, by: d.by || null };
    }
    return { skip: false, text: cleaned, origin: 'you', by: null };
}

function extractViews(text) {
    if (typeof text !== 'string' || !text.includes('/view/')) return [];
    const seen = new Set();
    const out = [];
    VIEW_URL_RE.lastIndex = 0;
    let m;
    while ((m = VIEW_URL_RE.exec(text)) !== null) {
        const session = decodeURIComponent(m[1] || m[3] || '');
        const name = decodeURIComponent(m[2] || m[4] || '');
        if (!session || !name) continue;
        const key = `${session}/${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ session, name, href: `/view/${encodeURIComponent(session)}/${encodeURIComponent(name)}/inline` });
    }
    return out;
}

// A tool's output can quote any address: source code, a log, a list of
// views. Only what `hop view` prints says that this step published one.
const PUBLISHED_RE = /(?:^|[\r\n])[ \t]*(?:\x1b\[[\d;]*m)*View: *(https?:\/\/\S+)/g;
function publishedViews(text) {
    if (typeof text === 'string' && !text.includes('View:')) return [];
    return extractViews(Array.from(String(text || '').matchAll(PUBLISHED_RE), (m) => m[1]).join('\n'));
}

/** Simple readable unified-style diff from old/new strings when a structured patch isn't present. */
function makeSimpleDiff(filePath, oldText, newText) {
    const before = String(oldText == null ? '' : oldText);
    const after = String(newText == null ? '' : newText);
    if (!before && !after) return null;
    const lines = [];
    if (filePath) lines.push(`--- ${filePath}`, `+++ ${filePath}`);
    if (before) for (const l of before.replace(/\r?\n$/, '').split(/\r?\n/)) lines.push(`- ${l}`);
    if (after) for (const l of after.replace(/\r?\n$/, '').split(/\r?\n/)) lines.push(`+ ${l}`);
    return clip(lines.join('\n'), MAX_DIFF_CHARS);
}

const EDIT_TOOL = /^(edit|edit_file|multiedit|replace_file_content|multi_replace_file_content)$/;
const WRITE_TOOL = /^(write|write_file|write_to_file|create_file)$/;
const toolPath = (obj) => obj.file_path || obj.Path || obj.TargetFile || obj.path || '';

// Some transcript writers encode the command separately from its arguments.
// Only unwrap a complete string. Backslashes inside a real command are literal.
function commandText(value) {
    if (Array.isArray(value)) return value.join(' ');
    if (typeof value !== 'string' || !/^\s*["“]/.test(value) || !/\\[nr"]/.test(value)) return value;
    const decoded = safeJsonParse(value.trim().replace(/^“|”$/g, '"'));
    return typeof decoded === 'string' ? decoded : value;
}

function toolInput(name, input) {
    const args = typeof input === 'string' ? (safeJsonParse(input) ?? input) : input;
    if (!args || typeof args !== 'object' || toolCategory(name) !== 'exec') return args;
    for (const key of ['CommandLine', 'cmd', 'command']) {
        if (typeof args[key] === 'string') {
            const decoded = commandText(args[key]);
            if (decoded !== args[key]) return { ...args, [key]: decoded };
        }
    }
    return args;
}

// A command's first real line: without the shell it is handed to, and without
// the settings and folder changes in front of it.
const SHELL_WRAP = /^(?:\/\S*\/)?(?:ba|z|da)?sh\s+-l?i?c\s+/;
const SETUP_STEP = /^(?:#[^\n]*\n|(?:(?:set|setopt|umask|export|unset|cd|source|ulimit)\b[^\n;&]*|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|(?:[^\s;&"'$`]|\$(?!\())*))[ \t]*(?:;|&&|\n))\s*/;
function commandLine(value) {
    let cmd = String(commandText(value) ?? '').trim();
    if (SHELL_WRAP.test(cmd)) cmd = cmd.replace(SHELL_WRAP, '').replace(/^(['"])([\s\S]*)\1$/, '$2').trim();
    const whole = cmd;
    while (SETUP_STEP.test(cmd)) cmd = cmd.replace(SETUP_STEP, '');
    return (cmd || whole).split('\n')[0].trim();
}
const runLabel = (command) => {
    const first = commandLine(command);
    return first ? `Run ${first.length > 64 ? first.slice(0, 64) + '…' : first}` : 'Run command';
};

// Codex's "exec" is a short script that calls its tools: name what it calls.
function scriptLabel(script) {
    const quoted = (m) => m && m[2].replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
    const typed = /\bwrite_stdin\(\{[\s\S]*?\bchars\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1/.exec(script);
    if (typed) return typed[2] ? 'Type into a running command' : 'Wait for a running command';
    const command = quoted(/\bcmd\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S])+)\1/.exec(script))
        || quoted(/\bload\([^)]*\)\)\(\s*(["'`])((?:\\.|(?!\1)[\s\S])+)\1/.exec(script));
    if (command) return runLabel(command);
    const file = /\*\*\* (?:Update|Add|Delete) File:\s*([^\n\\]+)/.exec(script);
    if (file) return `Patch ${shortBase(file[1].trim())}`;
    const tool = /\btools\.(\w+)\(/.exec(script);
    return tool ? tool[1].replace(/_+/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Run a script';
}

// agy records each argument as JSON, its quotation marks included.
const unquoted = (v) => typeof v === 'string' && /^".*"$/s.test(v) ? safeJsonParse(v) ?? v : v;

function buildToolLabel(name, input) {
    const n = String(name || 'tool');
    const obj = input && typeof input === 'object' && !Array.isArray(input)
        ? Object.fromEntries(Object.entries(input).map(([k, v]) => [k, unquoted(v)])) : {};
    const lc = n.toLowerCase();

    if (lc === 'exec' && typeof input === 'string') return scriptLabel(input);

    if (lc === 'read' || lc === 'read_file') {
        const p = obj.file_path || obj.Path || obj.path;
        return p ? `Read ${shortBase(p)}` : 'Read file';
    }
    if (EDIT_TOOL.test(lc)) {
        const p = toolPath(obj);
        return p ? `Edit ${shortBase(p)}` : 'Edit file';
    }
    if (WRITE_TOOL.test(lc)) {
        const p = toolPath(obj);
        return p ? `Write ${shortBase(p)}` : 'Write file';
    }
    if (lc === 'bash' || lc === 'run_command' || lc === 'exec_command' || lc === 'shell_command' || lc === 'shell') {
        const summary = obj.toolSummary || obj.description || obj.Description;
        if (summary) return String(commandText(summary)).trim().split('\n')[0];
        const cmd = obj.command || obj.CommandLine || obj.cmd || (typeof input === 'string' ? input : '');
        return runLabel(cmd);
    }
    if (lc === 'grep' || lc === 'glob' || lc === 'search' || lc === 'search_web') {
        const q = obj.pattern || obj.query || obj.glob || obj.path;
        return q ? `Search ${String(q).slice(0, 56)}` : `Search (${n})`;
    }
    if (lc === 'apply_patch') {
        const raw = typeof input === 'string' ? input : String(obj.patch || obj.input || '');
        const m = /\*\*\* (?:Update|Add|Delete) File:\s*(.+)/.exec(raw);
        return m ? `Patch ${shortBase(m[1].trim())}` : 'Apply patch';
    }
    if (lc === 'update_steps' || lc === 'todowrite' || lc === 'update_plan') {
        return 'Update plan';
    }
    if (SPAWN_TOOL.test(lc)) {
        const job = obj.Role || obj.description || (obj.task_name && String(obj.task_name).replace(/_/g, ' '));
        return job ? `Agent: ${String(job).slice(0, 52)}` : 'Run subagent';
    }
    return n;
}

// A call that sends out an agent. `sub` on its item finds that agent (lib/subagents.js).
const SPAWN_TOOL = /^(agent|task|invoke_subagent|spawn_agent)$/i;

function toolCategory(name) {
    const lc = String(name || '').toLowerCase();
    if (/^(read|read_file|view_file)$/.test(lc)) return 'read';
    if (EDIT_TOOL.test(lc) || WRITE_TOOL.test(lc) || lc === 'apply_patch') return 'edit';
    if (/^(bash|run_command|exec_command|shell_command|shell)$/.test(lc)) return 'exec';
    if (/^(grep|glob|search|search_web|find)$/.test(lc)) return 'search';
    return 'other';
}

function extractDiffFromTool(name, input) {
    const lc = String(name || '').toLowerCase();
    if (lc === 'apply_patch') {
        const raw = typeof input === 'string' ? input : (input?.patch || input?.input);
        if (!raw || typeof raw !== 'string') return null;
        const m = /\*\*\* (?:Update|Add|Delete) File:\s*(.+)/.exec(raw);
        return { path: m ? m[1].trim() : 'patch', patch: clip(raw, MAX_DIFF_CHARS) };
    }
    if (!input || typeof input !== 'object') return null;
    if (EDIT_TOOL.test(lc)) {
        const filePath = toolPath(input);
        const edits = input.Edits || input.edits || input.ReplacementChunks;
        const chunks = (Array.isArray(edits) && edits.length ? edits : [input])
            .map((e) => makeSimpleDiff('', e?.old_string ?? e?.Target ?? e?.TargetContent,
                e?.new_string ?? e?.Replacement ?? e?.ReplacementContent)).filter(Boolean);
        if (chunks.length) {
            const head = filePath ? `--- ${filePath}\n+++ ${filePath}\n` : '';
            return { path: filePath, patch: clip(head + chunks.join('\n@@\n'), MAX_DIFF_CHARS) };
        }
    }
    return null;
}

function formatClaudeToolResultContent(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map((c) => {
            if (!c) return '';
            if (typeof c === 'string') return c;
            if (c.type === 'text') return c.text || '';
            if (c.type === 'image') return '[image]';
            return '';
        }).filter(Boolean).join('\n');
    }
    return content ? JSON.stringify(content) : '';
}

function formatStructuredPatch(filePath, structuredPatch) {
    if (!Array.isArray(structuredPatch) || !structuredPatch.length) return null;
    const lines = [];
    if (filePath) lines.push(`--- ${filePath}`, `+++ ${filePath}`);
    for (const h of structuredPatch) {
        lines.push(`@@ -${h.oldStart || 1},${h.oldLines || 0} +${h.newStart || 1},${h.newLines || 0} @@`);
        if (Array.isArray(h.lines)) lines.push(...h.lines);
    }
    return clip(lines.join('\n'), MAX_DIFF_CHARS);
}

function detectAgentFromTranscript(filePath, lines, hintAgent) {
    if (agents.isKnown(hintAgent)) return hintAgent;
    const p = String(filePath || '');
    if (/rollout-.*\.jsonl/i.test(p) || /\/\.codex\//i.test(p)) return 'codex';
    if (/transcript(_full)?\.jsonl$/i.test(p) || /antigravity/i.test(p)) return 'antigravity';
    if (/\/\.claude\//i.test(p)) return 'claude';
    const head = Buffer.isBuffer(lines) ? lines.toString('utf8').split('\n', 40) : lines.slice(0, 40);
    for (const line of head) {
        const obj = safeJsonParse(line);
        if (!obj || typeof obj !== 'object') continue;
        if (obj.type === 'PLANNER_RESPONSE' || obj.type === 'USER_INPUT') return 'antigravity';
        if (obj.type === 'response_item' || obj.type === 'session_meta' || obj.type === 'event_msg') return 'codex';
        if (obj.type === 'assistant' || obj.type === 'user') return 'claude';
    }
    return 'claude';
}

// The transcript window slides forward as the file grows. Numbering from
// the start of the window would move a reader's selection to another message.
function* records(lines, start = 0) {
    let offset = start;
    for (const raw of lines) {
        const pos = offset;
        offset += typeof raw === 'string' ? Buffer.byteLength(raw) + 1 : 1;
        const obj = raw && safeJsonParse(raw);
        if (obj && typeof obj === 'object') yield [obj, pos];
    }
}

/** Messages say where in the file their line starts: a place to come back to. */
function* placed(rows, items) {
    for (const row of rows) {
        const from = items.length;
        yield row;
        for (let i = from; i < items.length; i++) if (items[i].kind === 'user' || items[i].kind === 'assistant') items[i].pos = row[1];
    }
}

function parseClaudeLines(rows, out) {
    const toolById = new Map();
    // Claude can split the text and tool blocks of one message across lines.
    let messageId, messageText = [];
    // Typed while Claude worked and not read yet: its own queue.
    const waiting = out.waiting = [];
    const leaves = (text) => {
        const i = waiting.findIndex((q) => q.text === text);
        if (i >= 0) waiting.splice(i, 1);
    };
    for (const [obj, pos] of rows) {
        const at = parseTimestamp(obj.timestamp);
        if (typeof obj.version === 'string') out.version = obj.version;
        if (obj.type === 'queue-operation') {
            const text = typeof obj.content === 'string' ? obj.content.trim() : '';
            if (obj.operation === 'enqueue') waiting.push({ text, at });
            else if (text) leaves(text);
            else waiting.shift();
            continue;
        }
        // Read in the middle of a turn: not a prompt of its own to Claude, but
        // a message all the same.
        if (obj.type === 'attachment' && obj.attachment?.type === 'queued_command') {
            const a = obj.attachment;
            const text = typeof a.prompt === 'string' ? a.prompt
                : Array.isArray(a.prompt) ? a.prompt.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
            leaves(text.trim());
            if (a.commandMode && a.commandMode !== 'prompt') continue;
            const cls = classifyUserPrompt(text, typeof a.origin === 'string' ? a.origin : a.origin?.kind, out.filePath);
            if (!cls.skip) out.items.push({
                id: obj.uuid || `c-us-${pos}`, kind: 'user', at, text: cls.text, origin: cls.origin, ...(cls.by ? { by: cls.by } : {}), ...(cls.report ? { report: true } : {})
            });
            continue;
        }
        if (obj.requestedModel && typeof obj.requestedModel === 'string') out.model = obj.requestedModel;
        if (obj.message && typeof obj.message.model === 'string') out.model = obj.message.model;

        if (obj.type === 'assistant' && obj.message && Array.isArray(obj.message.content)) {
            if (!obj.message.id || obj.message.id !== messageId) messageText = [];
            messageId = obj.message.id;
            const usesTool = obj.message.stop_reason === 'tool_use'
                || obj.message.content.some((b) => b?.type === 'tool_use');
            if (usesTool) {
                for (const item of messageText) item.progress = true;
                messageText = [];
            }
            for (const [index, block] of obj.message.content.entries()) {
                if (!block || typeof block !== 'object') continue;
                if (block.type === 'thinking' && block.thinking) {
                    out.items.push({
                        id: `c-th-${pos}-${index}`,
                        kind: 'thinking',
                        at,
                        text: clip(block.thinking, MAX_THINKING_CHARS),
                        durationMs: Number.isFinite(obj.thinkingDurationMs) ? obj.thinkingDurationMs : undefined
                    });
                } else if (block.type === 'text' && block.text && block.text.trim()) {
                    const md = block.text.trim();
                    const views = extractViews(md);
                    const item = {
                        id: `c-as-${pos}-${index}`,
                        kind: 'assistant',
                        at,
                        markdown: md,
                        ...(usesTool ? { progress: true } : {}),
                        ...(views.length ? { views } : {})
                    };
                    out.items.push(item);
                    if (!usesTool && messageId) messageText.push(item);
                } else if (block.name === 'SubagentHandback' && typeof block.input?.message === 'string') {
                    // How Claude's agents hand in their report: it is their answer.
                    out.items.push({ id: `c-hb-${pos}-${index}`, kind: 'assistant', at, markdown: block.input.message.trim() });
                } else if (block.type === 'tool_use') {
                    const id = block.id || `c-tu-${pos}-${index}`;
                    const diff = extractDiffFromTool(block.name, block.input);
                    const item = {
                        id,
                        kind: 'tool',
                        at,
                        name: block.name || 'tool',
                        category: toolCategory(block.name),
                        label: buildToolLabel(block.name, block.input),
                        input: block.input,
                        status: 'running',
                        ...(SPAWN_TOOL.test(block.name) ? { sub: id } : {}),
                        ...(diff ? { diff } : {})
                    };
                    toolById.set(id, item);
                    out.items.push(item);
                }
            }
            continue;
        }

        if (obj.type === 'user' && obj.message) {
            // Claude Code's own summary of a long conversation, not a message.
            // One from its agents is, marked the same way.
            if (obj.isCompactSummary || (obj.isMeta && obj.origin?.kind !== 'peer')) continue;
            const content = obj.message.content;
            if (Array.isArray(content)) {
                const textParts = [];
                for (const block of content) {
                    if (!block || typeof block !== 'object') continue;
                    if (block.type === 'tool_result') {
                        const target = block.tool_use_id ? toolById.get(block.tool_use_id) : null;
                        if (target) {
                            const textOut = formatClaudeToolResultContent(block.content);
                            target.output = clip(textOut, MAX_OUTPUT_CHARS);
                            target.status = block.is_error ? 'error' : 'done';
                            const views = publishedViews(textOut);
                            if (views.length) target.views = views;
                            if (obj.toolUseResult && typeof obj.toolUseResult === 'object') {
                                const tur = obj.toolUseResult;
                                const fp = tur.filePath || target.input?.file_path || '';
                                const patch = formatStructuredPatch(fp, tur.structuredPatch)
                                    || (!target.diff && (tur.oldString != null || tur.newString != null) ? makeSimpleDiff(fp, tur.oldString, tur.newString) : null);
                                if (patch) target.diff = { path: fp, patch };
                            }
                        }
                    } else if (block.type === 'text' && block.text) {
                        textParts.push(block.text);
                    }
                }
                if (textParts.length) {
                    const originTag = typeof obj.origin === 'string' ? obj.origin : obj.origin?.kind;
                    const cls = classifyUserPrompt(textParts.join('\n'), originTag, out.filePath);
                    if (!cls.skip) {
                        out.items.push({
                            id: obj.uuid || `c-us-${pos}`,
                            kind: 'user',
                            at,
                            text: cls.text,
                            origin: cls.origin,
                            ...(cls.by ? { by: cls.by } : {}),
                            ...(cls.report ? { report: true } : {})
                        });
                    }
                }
            } else if (typeof content === 'string') {
                const originTag = typeof obj.origin === 'string' ? obj.origin : obj.origin?.kind;
                const cls = classifyUserPrompt(content, originTag, out.filePath);
                if (!cls.skip) {
                    out.items.push({
                        id: obj.uuid || `c-us-${pos}`,
                        kind: 'user',
                        at,
                        text: cls.text,
                        origin: cls.origin,
                        ...(cls.by ? { by: cls.by } : {}),
                            ...(cls.report ? { report: true } : {})
                    });
                }
            }
        }
    }
}

// Rollouts store FileChange.changes as a path-keyed map. Some clients
// serialize the same event as a list. Keep one stable, bounded row per file.
function codexFileRows(it, id, at, durationMs) {
    const changes = Array.isArray(it.changes) ? it.changes.map((change) => [change?.path, change]) :
        Object.entries(it.changes && typeof it.changes === 'object' ? it.changes : {});
    const error = /^(failed|declined|rejected|aborted|cancelled|canceled|error)$/i.test(it.status) || it.success === false;
    const base = {
        kind: 'tool', at, name: 'apply_patch', category: 'edit', durationMs,
        status: error ? 'error' : 'done',
        ...(error && it.stderr ? { output: clip(it.stderr, MAX_OUTPUT_CHARS) } : {})
    };
    if (!changes.length) return [{ ...base, id, label: 'Apply patch' }];
    return changes.map(([file, change], i) => {
        const path = typeof file === 'string' ? file : '';
        const move = change?.move_path || change?.kind?.move_path || change?.kind?.movePath;
        const type = change?.type || change?.kind?.type || change?.kind;
        const action = move ? 'Move' : type === 'add' ? 'Add' : type === 'delete' ? 'Delete' : 'Edit';
        let patch = change?.unified_diff || change?.diff || '';
        if (!patch && typeof change?.content === 'string') {
            if (type === 'add') patch = makeSimpleDiff('', '', change.content);
            if (type === 'delete') patch = makeSimpleDiff('', change.content, '');
        }
        return {
            ...base, id: i ? `${id}:file:${i}` : id,
            label: `${action} ${shortBase(path) || 'file'}` + (move ? ` → ${shortBase(move)}` : ''),
            diff: { path: move ? `${path} → ${move}` : path, patch: clip(patch, MAX_DIFF_CHARS) }
        };
    });
}

function parseCodexLines(rows, out) {
    const toolById = new Map();
    const seenItemIds = new Set();
    let commentary = null;
    for (const [obj, pos] of rows) {
        const at = parseTimestamp(obj.timestamp);
        const p = obj.payload;
        if (!p || typeof p !== 'object') continue;

        // Some rollouts label only the companion event, not the response item.
        if (obj.type === 'event_msg' && p.type === 'agent_message') {
            commentary = p.phase === 'commentary' && typeof p.message === 'string' ? p.message.trim() : null;
            continue;
        }

        if (obj.type === 'turn_context' || obj.type === 'token_usage_record') {
            if (typeof p.model === 'string' && p.model) out.model = p.model;
            continue;
        }

        if (obj.type === 'response_item') {
            if (p.id && p.name !== 'apply_patch') seenItemIds.add(p.id);
            if (p.type === 'message') {
                const update = commentary;
                commentary = null;
                const blocks = Array.isArray(p.content) ? p.content : [];
                const text = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n').trim();
                if (!text) continue;
                if (p.role === 'user') {
                    const cls = classifyUserPrompt(text);
                    if (!cls.skip) {
                        out.items.push({
                            id: p.id || `x-us-${pos}`,
                            kind: 'user',
                            at,
                            text: cls.text,
                            origin: cls.origin,
                            ...(cls.by ? { by: cls.by } : {})
                        });
                    }
                } else if (p.role === 'assistant') {
                    const views = extractViews(text);
                    out.items.push({
                        id: p.id || `x-as-${pos}`,
                        kind: 'assistant',
                        at,
                        markdown: text,
                        ...(p.phase === 'commentary' || (!p.phase && update === text) ? { progress: true } : {}),
                        ...(views.length ? { views } : {})
                    });
                }
            } else if (p.type === 'reasoning') {
                const parts = [];
                if (Array.isArray(p.summary)) {
                    for (const s of p.summary) {
                        if (typeof s === 'string') parts.push(s);
                        else if (s && typeof s.text === 'string') parts.push(s.text);
                    }
                }
                const text = parts.join('\n').trim();
                if (text) {
                    out.items.push({
                        id: p.id || `x-th-${pos}`,
                        kind: 'thinking',
                        at,
                        text: clip(text, MAX_THINKING_CHARS)
                    });
                }
            } else if (p.type === 'custom_tool_call' || p.type === 'function_call' || p.type === 'local_shell_call') {
                const id = p.call_id || p.id || `x-tc-${pos}`;
                const name = p.name || (p.type === 'local_shell_call' ? 'shell' : 'tool');
                const rawInput = p.input !== undefined ? p.input : (p.arguments !== undefined ? p.arguments : p.action);
                let parsedInput = toolInput(name, rawInput);
                const diff = extractDiffFromTool(name, parsedInput);
                const task = name === 'spawn_agent' && typeof parsedInput?.task_name === 'string' ? parsedInput.task_name : null;
                // (What it was told is encrypted in the record.)
                if (task) {
                    parsedInput = { ...parsedInput };
                    delete parsedInput.message;
                }
                const item = {
                    id,
                    ...(task ? { sub: `task:${task}` } : {}),
                    kind: 'tool',
                    at,
                    name,
                    category: toolCategory(name),
                    label: buildToolLabel(name, parsedInput),
                    input: parsedInput,
                    status: 'running',
                    ...(diff ? { diff } : {})
                };
                toolById.set(id, item);
                if (name === 'apply_patch' && p.id) toolById.set(p.id, item);
                out.items.push(item);
            } else if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
                const target = p.call_id ? toolById.get(p.call_id) : null;
                if (target) {
                    let outText = typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '');
                    let exitCode = null;
                    const parsedOut = /^\s*\{/.test(outText) ? safeJsonParse(outText) : null;
                    if (parsedOut && typeof parsedOut === 'object' && typeof parsedOut.output === 'string') {
                        outText = parsedOut.output;
                        if (parsedOut.metadata && Number.isFinite(parsedOut.metadata.exit_code)) {
                            exitCode = parsedOut.metadata.exit_code;
                        }
                        if (parsedOut.metadata && Number.isFinite(parsedOut.metadata.duration_seconds)) {
                            target.durationMs = Math.round(parsedOut.metadata.duration_seconds * 1000);
                        }
                    }
                    target.output = clip(outText, MAX_OUTPUT_CHARS);
                    target.status = exitCode !== null && exitCode !== 0 ? 'error' : 'done';
                    const views = publishedViews(outText);
                    if (views.length) target.views = views;
                }
            }
            continue;
        }

        // Older rollouts use patch_apply_end for the same file-change map.
        if (obj.type === 'event_msg' && (p.type === 'patch_apply_end' ||
            (p.type === 'item_completed' && p.item && typeof p.item === 'object'))) {
            const it = p.type === 'patch_apply_end' ? { ...p, type: 'FileChange', id: p.call_id } : p.item;
            if (it.id && seenItemIds.has(it.id)) continue;
            if (it.id) seenItemIds.add(it.id);
            const dur = (Number.isFinite(p.started_at_ms) && Number.isFinite(p.completed_at_ms))
                ? Math.max(0, p.completed_at_ms - p.started_at_ms)
                : undefined;
            if (it.type === 'commandExecution' || it.type === 'CommandExecution') {
                out.items.push({
                    id: it.id || `x-cmd-${pos}`,
                    kind: 'tool',
                    at,
                    name: 'shell',
                    category: 'exec',
                    label: buildToolLabel('shell', { command: it.command }),
                    input: toolInput('shell', { command: it.command, cwd: it.cwd }),
                    output: it.aggregatedOutput ? clip(it.aggregatedOutput, MAX_OUTPUT_CHARS) : '',
                    status: it.exitCode && it.exitCode !== 0 ? 'error' : 'done',
                    durationMs: Number.isFinite(it.durationMs) ? it.durationMs : dur
                });
            } else if (it.type === 'fileChange' || it.type === 'FileChange' || it.type === 'file_change') {
                const call = toolById.get(it.id);
                const changes = codexFileRows(it, call?.id || it.id || `x-fc-${pos}`, at, dur);
                if (call?.category === 'edit') {
                    // The completion supersedes a proposal. A generic tool
                    // output that follows must not overwrite failure status.
                    Object.assign(call, changes.shift());
                    toolById.delete(it.id);
                    toolById.delete(call.id);
                }
                for (const change of changes) out.items.push(change);
            }
        }
    }
}

function parseAntigravityLines(rows, out) {
    const pendingTools = [];
    for (const [obj, pos] of rows) {
        const at = parseTimestamp(obj.created_at);
        if (typeof obj.model === 'string' && obj.model) out.model = obj.model;

        if (obj.type === 'USER_INPUT') {
            const unwrapped = unwrapAgyRequest(obj.content);
            const cls = classifyUserPrompt(unwrapped);
            if (!cls.skip) {
                out.items.push({
                    id: `a-us-${obj.step_index ?? pos}`,
                    kind: 'user',
                    at,
                    text: cls.text,
                    origin: cls.origin,
                    ...(cls.by ? { by: cls.by } : {})
                });
            }
            continue;
        }

        if (obj.type === 'PLANNER_RESPONSE') {
            if (typeof obj.thinking === 'string' && obj.thinking.trim()) {
                out.items.push({
                    id: `a-th-${obj.step_index ?? pos}`,
                    kind: 'thinking',
                    at,
                    text: clip(obj.thinking.trim(), MAX_THINKING_CHARS)
                });
            }
            if (Array.isArray(obj.tool_calls)) {
                for (let i = 0; i < obj.tool_calls.length; i++) {
                    const tc = obj.tool_calls[i];
                    if (!tc || typeof tc !== 'object') continue;
                    const args = tc.arguments || tc.args || {};
                    const parsedArgs = toolInput(tc.name, args);
                    const diff = extractDiffFromTool(tc.name, parsedArgs);
                    const item = {
                        id: tc.id || `a-tc-${obj.step_index ?? pos}-${i}`,
                        kind: 'tool',
                        at,
                        name: tc.name || 'tool',
                        category: toolCategory(tc.name),
                        label: buildToolLabel(tc.name, parsedArgs),
                        input: parsedArgs,
                        status: 'running',
                        ...(diff ? { diff } : {})
                    };
                    out.items.push(item);
                    pendingTools.push(item);
                }
            }
            if (typeof obj.content === 'string' && obj.content.trim()) {
                const md = obj.content.trim();
                const views = extractViews(md);
                out.items.push({
                    id: `a-as-${obj.step_index ?? pos}`,
                    kind: 'assistant',
                    at,
                    markdown: md,
                    ...(Array.isArray(obj.tool_calls) && obj.tool_calls.length ? { progress: true } : {}),
                    ...(views.length ? { views } : {})
                });
            }
            continue;
        }

        if (obj.type === 'GENERIC' && pendingTools.length > 0) {
            const target = pendingTools.shift();
            const content = typeof obj.content === 'string' ? obj.content : JSON.stringify(obj.content ?? '');
            target.output = clip(content, MAX_OUTPUT_CHARS);
            const sub = target.name === 'invoke_subagent' && /"conversationId":\s*"([0-9a-f-]{36})"/.exec(content);
            if (sub) target.sub = sub[1];
            const failed = /^Command exited with code [1-9]|^(?:Error|ENOENT|TypeError|SyntaxError):/m.test(content) || obj.status === 'ERROR';
            target.status = failed ? 'error' : 'done';
            const views = publishedViews(content);
            if (views.length) target.views = views;
        }
    }
}

// What an agent's own parser (lib/agents/) builds its items with.
const parserTools = {
    parseTimestamp, extractViews, publishedViews,
    clipOutput: (text) => clip(text, MAX_OUTPUT_CHARS),
    clipThinking: (text) => clip(text, MAX_THINKING_CHARS),
    /** A prompt's item, or null for words that are the harness's own. */
    userItem(text, { id, at }) {
        const cls = classifyUserPrompt(text);
        return cls.skip ? null : { id, kind: 'user', at, text: cls.text, origin: cls.origin, ...(cls.by ? { by: cls.by } : {}) };
    },
    /** A tool call's fields. `as`: the name Chat labels and groups it by. */
    tool(name, as, rawInput) {
        const input = toolInput(as, rawInput);
        const diff = extractDiffFromTool(as, input);
        return { name, category: toolCategory(as), label: buildToolLabel(as, input), input, ...(diff ? { diff } : {}) };
    }
};

function parseTranscriptLines(lines, opts = {}) {
    const agent = detectAgentFromTranscript(opts.filePath, lines, opts.agent);
    return parseRecords(agent, opts.filePath, records(lines, opts.start));
}

function parseRecords(agent, filePath, input) {
    const out = { agent, model: null, items: [], filePath };
    const rows = placed(input, out.items);
    if (agent === 'codex') parseCodexLines(rows, out);
    else if (agent === 'antigravity') parseAntigravityLines(rows, out);
    else if (agents.get(agent)) agents.get(agent).parse(rows, out, parserTools);
    else parseClaudeLines(rows, out);
    return out;
}

function readTail(filePath, maxBytes, end) {
    // Include the preceding newline when the boundary lands on a whole row.
    const start = Math.max(0, end - maxBytes - 1);
    const len = end - start;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(filePath, 'r');
    try {
        let got = 0;
        while (got < len) {
            const n = fs.readSync(fd, buf, got, len - got, start + got);
            if (n <= 0) break;
            got += n;
        }
        let slice = buf.subarray(0, got);
        if (start > 0) {
            const nl = slice.indexOf(10);
            if (nl < 0 || nl === slice.length - 1) {
                // A single oversized record. Advance even through a long attachment.
                return { bytes: Buffer.alloc(0), start: start + 1 };
            }
            slice = slice.subarray(nl + 1);
        }
        return { bytes: slice, start: start + got - slice.length };
    } finally {
        fs.closeSync(fd);
    }
}

// Verify the overlapping bytes before reusing decoded JSON. Replay the
// records in order: a tool result can update an earlier call, and the front
// of the window may have dropped a call or a queue entry since the last read.
function* tailRecords(filePath, { bytes, start }, active) {
    const old = active && recentTails.get(filePath);
    let save = active ? [] : null;
    let i = 0;
    if (old && start >= old.start) {
        const overlap = old.complete.subarray(start - old.start);
        if (overlap.length && overlap.equals(bytes.subarray(0, overlap.length))) {
            i = overlap.length;
            for (const row of old.rows) {
                if (row[1] < start) continue;
                save.push(row);
                yield row;
            }
        }
    }
    while (i < bytes.length) {
        const nl = bytes.indexOf(10, i);
        const end = nl < 0 ? bytes.length : nl;
        const obj = end > i && safeJsonParse(bytes.toString('utf8', i, end));
        if (obj && typeof obj === 'object') {
            const row = [obj, start + i];
            // A final line without a newline can still grow. Parse it again.
            if (save && nl >= 0) {
                if (save.length < 10000) save.push(row);
                else save = null;
            }
            yield row;
        }
        i = end + 1;
    }
    if (!active) return;
    recentTails.delete(filePath);
    if (save?.length) {
        if (recentTails.size >= 2) recentTails.delete(recentTails.keys().next().value);
        recentTails.set(filePath, { start, complete: bytes.subarray(0, bytes.lastIndexOf(10) + 1), rows: save });
    }
}

// Only a client holding this exact cached page may reuse its rows. A tool
// result, an edit or a progress flag can change without changing the row id.
function sharedPrefix(previous, items) {
    if (!items.length) return null;
    const start = previous.findIndex((item) => item.id === items[0].id);
    if (start < 0) return null;
    let count = 0;
    while (count < items.length && start + count < previous.length &&
        isDeepStrictEqual(previous[start + count], items[count])) count++;
    return count ? { start, count } : null;
}

function* precedingItems(filePath, cached, first, from) {
    const { items, agent } = cached.parsed;
    for (let i = first - 1; i >= 0; i--) yield items[i];
    // Only reached when the turn itself crosses the byte window. Bound the
    // extra read and never cross into a parent conversation in the same file.
    if (cached.start <= from) return;
    const tail = readTail(filePath, Math.min(cached.start - from, 1024 * 1024), cached.start);
    const prior = parseRecords(agent, filePath, tailRecords(filePath, tail, false)).items;
    for (let i = prior.length - 1; i >= 0; i--) yield prior[i];
}

// Carry the state of My chat just before the first row, without sending any
// previous prompt text. A check-back can interrupt a still unanswered prompt.
function turnBefore(rows) {
    let background = false, answered = false;
    for (const row of rows) {
        if (row.kind === 'assistant' && !row.progress) {
            if (background) return 'agent'; // The answer predates the latest agent prompt.
            answered = true;
        }
        if (row.kind !== 'user' || row.report) continue;
        if (row.origin === 'you' || (row.origin === 'agent' && row.by?.endsWith(' (direct)'))) {
            if (answered) return undefined;
            return background ? 'interrupted' : 'waiting';
        }
        background = true;
    }
    return background ? 'agent' : undefined;
}

function readSessionChat(filePath, opts = {}) {
    const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : DEFAULT_MAX_BYTES;
    const limit = Math.max(1, Math.min(1000, Math.floor(Number(opts.limit) || DEFAULT_LIMIT)));
    const sinceRev = typeof opts.sinceRev === 'string' ? opts.sinceRev : null;

    if (!filePath) {
        return { rev: 'none', agent: opts.agent || null, model: null, items: [], totalItems: 0, hasMore: false, transcriptFound: false };
    }
    let st;
    try { st = fs.statSync(filePath); } catch {
        return { rev: 'none', agent: opts.agent || null, model: null, items: [], totalItems: 0, hasMore: false, transcriptFound: false };
    }
    const rev = `${st.ino}:${Math.floor(st.mtimeMs)}:${st.size}`;
    if (!opts.before && sinceRev && sinceRev === rev) {
        return { rev, unchanged: true, transcriptFound: true };
    }

    // Pin an older page to its original byte range, even if the agent has
    // since appended output. Index zero starts the preceding range.
    const cursor = opts.before && /^(\d{1,20}):(\d{1,16}):(\d{1,8})$/.exec(opts.before);
    if (opts.before && (!cursor || cursor[1] !== String(st.ino) || +cursor[2] > st.size)) {
        return { expired: true };
    }
    const end = cursor ? +cursor[2] : st.size;
    // `from`: what is before it in the file is another conversation's.
    const reach = opts.from > 0 ? Math.min(maxBytes, Math.max(0, end - opts.from)) : maxBytes;
    const key = end === st.size ? filePath : filePath + '\0' + end;
    let cached = cache.get(key);
    const reuse = !cursor && opts.reuse;
    const previous = cached?.page && reuse === `${cached.page}:${limit}` ? cached.parsed.items : null;
    if (!cached || cached.rev !== rev || cached.reach !== reach || cached.hint !== opts.agent) {
        const tail = readTail(filePath, reach, end);
        const agent = detectAgentFromTranscript(filePath, tail.bytes, opts.agent);
        const active = !cursor && reach <= DEFAULT_MAX_BYTES && !!(reuse || cached);
        const parsed = parseRecords(agent, filePath, tailRecords(filePath, tail, active));
        cached = { rev, parsed, start: tail.start, reach, hint: opts.agent };
        cache.delete(key);
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
        cache.set(key, cached);
    }

    const all = cached.parsed.items;
    const until = cursor && +cursor[3] ? +cursor[3] : all.length;
    if (until > all.length) return { expired: true };
    const first = Math.max(0, until - limit);
    const older = first ? `${st.ino}:${end}:${first}` : cached.start > (opts.from || 0) ? `${st.ino}:${cached.start}:0` : null;
    const items = all.slice(first, until);
    const turnStart = items.length && older ? turnBefore(precedingItems(filePath, cached, first, opts.from || 0)) : undefined;
    if (reuse && !cached.page) cached.page = randomUUID();
    const shared = previous && sharedPrefix(previous.slice(-limit), items);
    return {
        rev,
        agent: cached.parsed.agent,
        model: cached.parsed.model,
        items: shared ? items.slice(shared.count) : items,
        ...(turnStart ? { turnStart } : {}),
        ...(reuse ? { page: `${cached.page}:${limit}` } : {}),
        ...(shared ? { shared } : {}),
        ...(cached.parsed.version ? { version: cached.parsed.version } : {}),
        // Only the person's and other agents' words: not Claude's own notices.
        waiting: (cached.parsed.waiting || []).map((q) => ({ at: q.at, ...classifyUserPrompt(q.text, null, filePath) }))
            .filter((q) => !q.skip && q.text).map(({ at, text, by, origin }) => ({ at, text, from: origin === 'you' ? 'you' : by || 'an agent' })),
        totalItems: all.length,
        hasMore: !!older,
        older,
        transcriptFound: true
    };
}

// The ask file is a notification counter. It survives replies, new turns
// and even a restart. Only interactive hooks can describe an open dialog.
const { readDialog } = require('./dialog');
const DIALOG_TYPES = new Set(['question', 'plan', 'permission', 'permission_prompt', 'elicitation_dialog']);
async function pendingChatAsk(ask, { turnAt, promptAt }, readScreen, now = Date.now()) {
    if (!ask || !DIALOG_TYPES.has(ask.type) || !ask.at || ask.at > now ||
        ask.at <= Math.max(turnAt || 0, promptAt || 0)) return null;
    const screen = await readScreen();
    // The hook can fire just before the dialog appears. A normal composer
    // or a resumed turn clears it even before the next Stop hook arrives.
    if (!screen?.state?.menu && (screen?.state?.found || screen?.working || now - ask.at >= 15 * 60_000)) return null;
    const dialog = Array.isArray(screen?.screen) && !screen.standing ? readDialog(screen.screen) : null;
    return { type: ask.type, reason: ask.message || '', at: ask.at, ...(dialog ? { dialog } : {}) };
}

// From a place in the conversation towards its end: whole lines after
// `after` ("inode:offset"), about a screenful or two at a time.
function readChatAfter(filePath, after, opts = {}) {
    const at = /^(\d{1,20}):(\d{1,16})$/.exec(String(after || ''));
    let st;
    try { st = fs.statSync(filePath); } catch { return { expired: true }; }
    if (!at || at[1] !== String(st.ino) || +at[2] > st.size) return { expired: true };
    const start = +at[2];
    const fd = fs.openSync(filePath, 'r');
    try {
        for (let size = 384 * 1024; ; size *= 2) {
            const buf = Buffer.alloc(Math.min(size, st.size - start));
            fs.readSync(fd, buf, 0, buf.length, start);
            const whole = buf.lastIndexOf(10) + 1;
            const atEnd = start + buf.length >= st.size;
            const items = whole ? parseTranscriptLines(buf.subarray(0, whole).toString('utf8').split('\n'), { filePath, agent: opts.agent, start }).items : [];
            if (items.length || atEnd || size >= 32 * 1024 * 1024) {
                return { items, later: atEnd ? null : `${st.ino}:${start + (whole || buf.length)}` };
            }
        }
    } finally { fs.closeSync(fd); }
}

/**
 * One message by the reference Chat quotes when its person answers it
 * ("place.time", base 36), with the `around` messages before and after.
 * The time has to match: another conversation has something else there.
 */
function messageAt(filePath, ref, { agent, around = 1 } = {}) {
    const m = /^([0-9a-z]{1,11})\.([0-9a-z]{1,9})$/.exec(String(ref || ''));
    if (!m || !filePath) return null;
    const pos = parseInt(m[1], 36), at = parseInt(m[2], 36);
    let ino;
    try { ino = fs.statSync(filePath).ino; } catch { return null; }
    const next = readChatAfter(filePath, `${ino}:${pos}`, { agent });
    const here = (next.items || []).filter((it) => it.pos === pos && it.at === at);
    if (!here.length) return null;
    const said = (it) => (it.kind === 'user' || it.kind === 'assistant') && !it.progress;
    // Hours of tool steps can lie between two messages: read on, within reason.
    const before = [], after = [];
    for (let cursor = `${ino}:${pos}:0`, i = 0; cursor && before.length < around && i < 8; i++) {
        const page = readSessionChat(filePath, { agent, before: cursor, limit: 1000 });
        before.unshift(...(page.items || []).filter(said));
        cache.delete(filePath + '\0' + cursor.split(':')[1]);
        cursor = page.older;
    }
    for (let page = next, i = 0; page && after.length < around && i < 8; i++) {
        after.push(...(page.items || []).filter((it) => it.pos > pos && said(it)));
        page = page.later && after.length < around ? readChatAfter(filePath, page.later, { agent }) : null;
    }
    const brief = (it) => ({ kind: it.kind, at: it.at, ...(it.by ? { by: it.by } : {}), ...(it.origin ? { origin: it.origin } : {}), text: it.text || it.markdown || '' });
    return {
        message: here.map(brief),
        before: around ? before.slice(-around).map(brief) : [],
        after: after.slice(0, around).map(brief)
    };
}

/** The cursor just after the line that starts at `pos`: its page ends with that message. */
function cursorAfterLine(filePath, pos) {
    if (!Number.isSafeInteger(pos) || pos < 0) return null;
    let fd;
    try { fd = fs.openSync(filePath, 'r'); } catch { return null; }
    try {
        const st = fs.fstatSync(fd), buf = Buffer.alloc(256 * 1024);
        for (let at = pos; at < st.size;) {
            const n = fs.readSync(fd, buf, 0, buf.length, at);
            const nl = buf.subarray(0, n).indexOf(10);
            if (nl >= 0) return `${st.ino}:${at + nl + 1}:0`;
            if (!n) break;
            at += n;
        }
        return pos < st.size ? `${st.ino}:${st.size}:0` : null;
    } finally { fs.closeSync(fd); }
}

const plainWords = (s) => String(s || '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** What to look for in the file's JSON lines: words apart by spaces, line breaks or emphasis marks. */
function findPattern(needle) {
    const word = (w) => JSON.stringify(w).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/[<>&]/g, (c) => `(?:${c}|\\\\u00${c.charCodeAt(0).toString(16)})`);
    return '^.*?' + plainWords(needle).split(' ').map(word).join('(?:[\\s*_`]|\\\\n)+');
}
/**
 * Messages anywhere in the conversation that say `needle`, newest first:
 * { hits: [{ id, kind, at, text, origin?, by?, progress?, at, cursor }], more }.
 * lines(pattern): resolves the byte offsets of the matching lines (ripgrep,
 * in its own process). Only those lines are read and parsed here.
 */
async function findInChat(filePath, needle, { agent, lines, max = 60, budgetMs = 1500, lastPrompt = false }) {
    const want = plainWords(needle);
    const st = fs.statSync(filePath);
    // Only shortlist possible prompts. The normal parser still decides who
    // sent each one, including queued messages and scheduled check-backs.
    const promptLine = '^.*?"(?:role|type|sessionUpdate)"\\s*:\\s*"(?:user|USER_INPUT|queued_command|user_message_chunk)"';
    const starts = await lines(lastPrompt ? promptLine : findPattern(needle));
    const hits = [], until = Date.now() + budgetMs;
    let i = starts.length - 1;
    const file = await fs.promises.open(filePath, 'r');
    try {
        for (; i >= 0 && hits.length < max && Date.now() < until; i--) {
            const start = starts[i];
            const parts = [];
            let end = start;
            for (let size = 64 * 1024; end - start < 8 * 1024 * 1024; size = 1024 * 1024) {
                const { buffer, bytesRead } = await file.read(Buffer.alloc(size), 0, size, end);
                const nl = buffer.subarray(0, bytesRead).indexOf(10);
                parts.push(buffer.subarray(0, nl < 0 ? bytesRead : nl));
                end += nl < 0 ? bytesRead : nl + 1;
                if (nl >= 0 || !bytesRead) break;
            }
            const line = Buffer.concat(parts).toString('utf8');
            for (const it of parseTranscriptLines([line], { filePath, agent, start }).items.reverse()) {
                if (lastPrompt) {
                    if (it.kind === 'user' && it.origin === 'you') return { hits: [{ id: it.id, cursor: `${st.ino}:${end}:0` }] };
                    continue;
                }
                if (it.kind !== 'user' && it.kind !== 'assistant') continue;
                const said = String(it.text || it.markdown || '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
                const at = said.toLowerCase().indexOf(want);
                if (at < 0) continue;
                const from = Math.max(0, at - 24);
                hits.push({ id: it.id, kind: it.kind, at: it.at, before: (from ? '…' : '') + said.slice(from, at), match: said.slice(at, at + want.length), after: said.slice(at + want.length, at + want.length + 160),
                    ...(it.origin ? { origin: it.origin } : {}), ...(it.by ? { by: it.by } : {}), ...(it.progress ? { progress: true } : {}), cursor: `${st.ino}:${end}:0` });
            }
        }
    } finally { await file.close(); }
    return { hits, more: i >= 0 };
}

function clearCache() {
    cache.clear();
    recentTails.clear();
}

module.exports = {
    pendingChatAsk,
    detectAgentFromTranscript,
    parseTranscriptLines,
    readSessionChat,
    readChatAfter,
    messageAt,
    cursorAfterLine,
    findInChat,
    findPattern,
    extractViews,
    buildToolLabel,
    clearCache
};
